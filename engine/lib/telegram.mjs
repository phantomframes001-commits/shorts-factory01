// engine/lib/telegram.mjs
// Единый интерфейс Telegram: прогресс-бар, сообщения, отправка медиа.
// Ни одна ошибка Telegram не должна ронять пайплайн.

import fs from "node:fs/promises";
import path from "node:path";

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || "";
const CHAT_ID = process.env.CHAT_ID || "";

const PROGRESS_MESSAGE_ID =
  process.env.PROGRESS_MESSAGE_ID || "";

const API = `https://api.telegram.org/bot${BOT_TOKEN}`;

const MAX_TEXT = 4_000;
const MAX_CAPTION = 1_000;
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const MIN_EDIT_INTERVAL_MS = 2_000;
const REQUEST_TIMEOUT_MS = 60_000;

const state = {
  lastEditAt: 0,
  lastText: "",
  messageId: PROGRESS_MESSAGE_ID || null,
  disabled: !BOT_TOKEN || !CHAT_ID,
};

if (state.disabled) {
  console.error(
    "Telegram отключён: нет TELEGRAM_BOT_TOKEN или CHAT_ID. " +
    "Пайплайн продолжит работу без уведомлений.",
  );
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function safeLog(value, max = 300) {
  return String(value || "")
    .replace(/bot\d+:[A-Za-z0-9_-]+/g, "bot[СКРЫТО]")
    .slice(0, max);
}

function trim(text, limit) {
  const value = String(text ?? "").trim();
  if (value.length <= limit) return value;
  return `${value.slice(0, limit - 20)}\n\n[...обрезано]`;
}

async function request(method, body, isForm = false) {
  if (state.disabled) return null;

  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    REQUEST_TIMEOUT_MS,
  );

  try {
    const response = await fetch(`${API}/${method}`, {
      method: "POST",
      signal: controller.signal,
      ...(isForm
        ? { body }
        : {
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify(body),
          }),
    });

    const raw = await response.text();
    let payload = null;

    try {
      payload = JSON.parse(raw);
    } catch {
      payload = null;
    }

    if (!response.ok || !payload?.ok) {
      const description =
        payload?.description || safeLog(raw);

      if (description.includes("message is not modified")) {
        return null;
      }

      console.error(
        `Telegram ${method}: ${response.status} ${safeLog(description)}`,
      );

      const retryAfter =
        payload?.parameters?.retry_after;

      if (retryAfter) {
        await sleep(Math.min(retryAfter * 1_000, 10_000));
      }

      return null;
    }

    return payload.result;
  } catch (error) {
    console.error(
      `Telegram ${method} не отправлен: ${safeLog(error.message)}`,
    );
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function bar(percent) {
  const value = Math.min(100, Math.max(0, Number(percent) || 0));
  const filled = Math.round(value / 10);

  return (
    "🟩".repeat(filled) +
    "⬜".repeat(10 - filled) +
    ` ${value}%`
  );
}

export async function sendMessage(text) {
  const result = await request("sendMessage", {
    chat_id: CHAT_ID,
    text: trim(text, MAX_TEXT),
    disable_web_page_preview: true,
  });

  return result?.message_id || null;
}

async function editMessage(messageId, text) {
  return request("editMessageText", {
    chat_id: CHAT_ID,
    message_id: messageId,
    text: trim(text, MAX_TEXT),
    disable_web_page_preview: true,
  });
}

// Обновляет единственное сообщение с прогрессом.
// Если исходного сообщения нет, создаёт новое и запоминает его.
export async function updateProgress(percent, status) {
  if (state.disabled) return;

  const text = `${bar(percent)}\n\n${String(status || "").trim()}`;
  const trimmed = trim(text, MAX_TEXT);

  if (trimmed === state.lastText) return;

  const sinceLastEdit = Date.now() - state.lastEditAt;

  if (sinceLastEdit < MIN_EDIT_INTERVAL_MS) {
    await sleep(MIN_EDIT_INTERVAL_MS - sinceLastEdit);
  }

  if (!state.messageId) {
    state.messageId = await sendMessage(trimmed);
  } else {
    const edited = await editMessage(
      state.messageId,
      trimmed,
    );

    if (!edited) {
      // Сообщение могли удалить — создаём новое.
      const fresh = await sendMessage(trimmed);
      if (fresh) state.messageId = fresh;
    }
  }

  state.lastEditAt = Date.now();
  state.lastText = trimmed;
}

// Финальное состояние прогресса: пишем результат и больше не трогаем.
export async function finalizeProgress(text) {
  if (state.disabled) return;

  const trimmed = trim(text, MAX_TEXT);

  if (state.messageId) {
    const edited = await editMessage(
      state.messageId,
      trimmed,
    );

    if (edited) {
      state.lastText = trimmed;
      return;
    }
  }

  await sendMessage(trimmed);
  state.lastText = trimmed;
}

export async function failProgress(reason) {
  const text = `❌ Остановлено\n\n${String(reason || "").trim()}`;
  await finalizeProgress(text);
}

async function readFileSafe(filePath) {
  try {
    const stat = await fs.stat(filePath);

    if (!stat.isFile()) {
      console.error(`Это не файл: ${filePath}`);
      return null;
    }

    if (stat.size === 0) {
      console.error(`Файл пустой: ${filePath}`);
      return null;
    }

    if (stat.size > MAX_UPLOAD_BYTES) {
      console.error(
        `Файл больше лимита Telegram в 50 МБ: ` +
        `${(stat.size / 1024 / 1024).toFixed(1)} МБ, ${filePath}`,
      );
      return null;
    }

    return {
      buffer: await fs.readFile(filePath),
      size: stat.size,
    };
  } catch (error) {
    console.error(
      `Не прочитан файл ${filePath}: ${safeLog(error.message)}`,
    );
    return null;
  }
}

async function sendFile({
  method,
  field,
  filePath,
  caption,
  mime,
  extra = {},
}) {
  if (state.disabled) return false;

  const file = await readFileSafe(filePath);
  if (!file) return false;

  const form = new FormData();
  form.append("chat_id", CHAT_ID);

  if (caption) {
    form.append("caption", trim(caption, MAX_CAPTION));
  }

  for (const [key, value] of Object.entries(extra)) {
    form.append(key, String(value));
  }

  form.append(
    field,
    new Blob([file.buffer], { type: mime }),
    path.basename(filePath),
  );

  const result = await request(method, form, true);
  return Boolean(result);
}

export async function sendAudio(filePath, caption) {
  return sendFile({
    method: "sendAudio",
    field: "audio",
    filePath,
    caption,
    mime: "audio/mpeg",
  });
}

export async function sendVideo(filePath, caption) {
  const sent = await sendFile({
    method: "sendVideo",
    field: "video",
    filePath,
    caption,
    mime: "video/mp4",
    extra: { supports_streaming: true },
  });

  if (sent) return true;

  // Если видео не ушло как медиа, пробуем отправить файлом.
  console.error(
    "sendVideo не прошёл, пробую отправить как документ.",
  );

  return sendDocument(filePath, caption);
}

export async function sendDocument(filePath, caption) {
  return sendFile({
    method: "sendDocument",
    field: "document",
    filePath,
    caption,
    mime: "application/octet-stream",
  });
}

// Отправляет длинный текст частями, не трогая прогресс-бар.
export async function sendLongMessage(text) {
  const value = String(text || "").trim();
  if (!value) return;

  const chunks = [];
  let rest = value;

  while (rest.length > MAX_TEXT) {
    let cut = rest.lastIndexOf("\n\n", MAX_TEXT);
    if (cut < MAX_TEXT / 2) cut = rest.lastIndexOf("\n", MAX_TEXT);
    if (cut < MAX_TEXT / 2) cut = MAX_TEXT;

    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut).trim();
  }

  if (rest) chunks.push(rest);

  for (const chunk of chunks) {
    await sendMessage(chunk);
    await sleep(400);
  }
}

export function telegramEnabled() {
  return !state.disabled;
}

export function progressMessageId() {
  return state.messageId;
}
