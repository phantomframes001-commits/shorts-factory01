// engine/scripts/telegram-progress.mjs
// Общая утилита: редактирует ОДНО сообщение в Telegram с прогресс-баром,
// вместо отправки нового сообщения на каждый шаг.
// Переменные окружения: TELEGRAM_BOT_TOKEN, CHAT_ID, PROGRESS_MESSAGE_ID

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.CHAT_ID;
const MESSAGE_ID = process.env.PROGRESS_MESSAGE_ID;

async function fetchWithRetry(url, options, retries = 2, delayMs = 1500) {
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    try {
      return await fetch(url, options);
    } catch (e) {
      lastErr = e;
      if (i < retries) await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastErr;
}

function buildProgressText(percent, statusLine) {
  const safe = Math.max(0, Math.min(100, Math.round(percent)));
  const filled = Math.round(safe / 10);
  const bar = "🟩".repeat(filled) + "⬜".repeat(10 - filled);
  return `Обработка референса\n${bar} ${safe}%\n\n${statusLine}`;
}

async function sendFallbackMessage(text) {
  if (!BOT_TOKEN || !CHAT_ID) return;
  try {
    await fetchWithRetry(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: CHAT_ID, text }),
    });
  } catch (e) {
    console.error("sendFallbackMessage не удалось:", e.message);
  }
}

export async function updateProgress(percent, statusLine) {
  const text = buildProgressText(percent, statusLine);
  if (!BOT_TOKEN || !CHAT_ID || !MESSAGE_ID) {
    await sendFallbackMessage(text);
    return;
  }
  try {
    const res = await fetchWithRetry(`https://api.telegram.org/bot${BOT_TOKEN}/editMessageText`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: CHAT_ID, message_id: Number(MESSAGE_ID), text }),
    });
    if (!res.ok) {
      const bodyText = await res.text().catch(() => "");
      if (!bodyText.includes("message is not modified")) {
        console.error("editMessageText HTTP", res.status, bodyText);
      }
    }
  } catch (e) {
    console.error("updateProgress не удалось (не фатально):", e.message);
  }
}

export async function finalizeProgress(finalText) {
  const text = `Обработка референса\n🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩 100%\n\n${finalText}`;
  if (!BOT_TOKEN || !CHAT_ID || !MESSAGE_ID) {
    await sendFallbackMessage(text);
    return;
  }
  try {
    await fetchWithRetry(`https://api.telegram.org/bot${BOT_TOKEN}/editMessageText`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: CHAT_ID, message_id: Number(MESSAGE_ID), text }),
    });
  } catch (e) {
    console.error("finalizeProgress не удалось:", e.message);
  }
}

export async function failProgress(errorText) {
  const text = `Обработка референса\n❌ ОШИБКА\n\n${errorText}`;
  if (!BOT_TOKEN || !CHAT_ID || !MESSAGE_ID) {
    await sendFallbackMessage(text);
    return;
  }
  try {
    await fetchWithRetry(`https://api.telegram.org/bot${BOT_TOKEN}/editMessageText`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: CHAT_ID, message_id: Number(MESSAGE_ID), text }),
    });
  } catch (e) {
    console.error("failProgress не удалось:", e.message);
  }
}
