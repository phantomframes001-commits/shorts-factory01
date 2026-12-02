// engine/scripts/send-telegram.mjs
// Отправляет готовый mp4 владельцу в Telegram. Больше ничего не умеет.
// Адресат ровно один: TELEGRAM_OWNER_ID. Больше никому ничего не уходит.

import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";

const API_BASE = "https://api.telegram.org";
const MAX_BYTES = 50 * 1024 * 1024; // лимит Telegram для файлов от бота
const MAX_ATTEMPTS = 3;

class FatalError extends Error {}

const log = (msg) => console.log(`[telegram] ${msg}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readEnv(name, { required = true, fallback = "" } = {}) {
  const value = (process.env[name] ?? "").trim();
  if (!value && required) {
    throw new FatalError(`переменная ${name} пустая или не задана`);
  }
  return value || fallback;
}

function positiveInt(name, fallback) {
  const raw = readEnv(name, { required: false, fallback: String(fallback) });
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function hintFor(status, description) {
  if (status === 401) {
    return "Токен не принят. Проверь секрет TELEGRAM_BOT_TOKEN: токен целиком, без пробелов и переносов.";
  }
  if (status === 400 && /chat not found/i.test(description)) {
    return "Бот не видит чат. Открой бота в Telegram, нажми Start и перезапусти workflow.";
  }
  if (status === 403) {
    return "Бот не может написать в чат. Нажми Start у бота или разблокируй его.";
  }
  return "";
}

async function callApi(token, method, makeInit) {
  const url = `${API_BASE}/bot${token}/${method}`;
  let lastError = "неизвестная ошибка";

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    let waitMs = 2000 * attempt;
    try {
      const res = await fetch(url, {
        method: "POST",
        ...makeInit(),
        signal: AbortSignal.timeout(120_000),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) return data.result;

      const description = data?.description ?? `HTTP ${res.status}`;
      lastError = `${method}: ${description}`;

      if (res.status === 429) {
        const retryAfter = Number(data?.parameters?.retry_after ?? 5);
        waitMs = (retryAfter + 1) * 1000;
      } else if (res.status >= 400 && res.status < 500) {
        const hint = hintFor(res.status, description);
        throw new FatalError(hint ? `${lastError}. ${hint}` : lastError);
      }
    } catch (err) {
      if (err instanceof FatalError) throw err;
      // URL с токеном в лог не выводим никогда.
      const code = err?.cause?.code ?? err?.name ?? "Error";
      lastError = `${method}: сетевая ошибка (${code})`;
    }

    log(`попытка ${attempt}/${MAX_ATTEMPTS} не удалась: ${lastError}`);
    if (attempt < MAX_ATTEMPTS) await sleep(waitMs);
  }
  throw new Error(lastError);
}

async function sendText(token, ownerId, text) {
  await callApi(token, "sendMessage", () => ({
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: Number(ownerId), text }),
  }));
}

async function main() {
  const token = readEnv("TELEGRAM_BOT_TOKEN");
  const ownerId = readEnv("TELEGRAM_OWNER_ID");
  if (!/^\d{5,15}$/.test(ownerId)) {
    throw new FatalError("TELEGRAM_OWNER_ID должен быть числом (ID из @userinfobot)");
  }

  const videoPath = readEnv("VIDEO_PATH");
  const caption = readEnv("CAPTION", { required: false, fallback: "Готово" }).slice(0, 1000);
  const width = positiveInt("VIDEO_WIDTH", 1080);
  const height = positiveInt("VIDEO_HEIGHT", 1920);
  const duration = positiveInt("VIDEO_DURATION", 10);

  let info;
  try {
    info = await stat(videoPath);
  } catch {
    throw new FatalError(`видеофайл не найден: ${videoPath}`);
  }
  if (!info.isFile() || info.size === 0) {
    throw new FatalError(`видеофайл пустой или это не файл: ${videoPath}`);
  }

  const sizeMb = (info.size / 1024 / 1024).toFixed(1);
  log(`файл ${basename(videoPath)}, ${sizeMb} МБ`);

  if (info.size > MAX_BYTES) {
    await sendText(
      token,
      ownerId,
      `Видео ${sizeMb} МБ больше лимита Telegram (50 МБ). Оно лежит в Artifacts запуска.\n${caption}`
    );
    throw new FatalError(`видео ${sizeMb} МБ больше лимита 50 МБ, отправлено уведомление`);
  }

  const buffer = await readFile(videoPath);

  await callApi(token, "sendVideo", () => {
    const form = new FormData();
    form.set("chat_id", ownerId);
    form.set("caption", caption);
    form.set("supports_streaming", "true");
    form.set("width", String(width));
    form.set("height", String(height));
    form.set("duration", String(duration));
    form.set("video", new Blob([buffer], { type: "video/mp4" }), basename(videoPath));
    return { body: form };
  });

  log("видео отправлено");
}

main().catch((err) => {
  console.error(`[telegram] ОШИБКА: ${err.message}`);
  process.exit(1);
});
