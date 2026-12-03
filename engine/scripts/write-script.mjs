// engine/scripts/write-script.mjs
// Сценарист: читает мир-библию канала + разбор референса (хук/темп),
// пишет уникальный короткий сценарий (сцены с текстом и визуальным описанием).
// Переменные окружения:
//   GEMINI_API_KEYS    — ключи Gemini через запятую (ротация при ошибке/лимите)
//   TELEGRAM_BOT_TOKEN — токен бота
//   CHAT_ID            — куда писать результат
//   WORLD_BIBLE_PATH   — путь к JSON мир-библии (по умолчанию engine/world-bibles/survival_01.json)
//   REFERENCE_NOTES    — краткое текстовое резюме анализа референса (хук/темп/стиль)

import fs from "node:fs/promises";

const GEMINI_KEYS = (process.env.GEMINI_API_KEYS || "").split(",").map((k) => k.trim()).filter(Boolean);
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.CHAT_ID;
const WORLD_BIBLE_PATH = process.env.WORLD_BIBLE_PATH || "engine/world-bibles/survival_01.json";
const REFERENCE_NOTES = process.env.REFERENCE_NOTES || "Хук: внезапная угроза в первые 2 сек. Темп: ~7 смен кадра за 10 сек, быстрый.";

if (GEMINI_KEYS.length === 0 || !BOT_TOKEN || !CHAT_ID) {
  console.error("Нет обязательных переменных окружения (GEMINI_API_KEYS/TELEGRAM_BOT_TOKEN/CHAT_ID)");
  process.exit(1);
}

async function fetchWithRetry(url, options, retries = 2, delayMs = 1500) {
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    try {
      return await fetch(url, options);
    } catch (e) {
      lastErr = e;
      console.error(`fetch попытка ${i + 1} не удалась: ${e.message}`);
      if (i < retries) await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastErr;
}

async function sendMessage(text) {
  try {
    const res = await fetchWithRetry(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: CHAT_ID, text }),
    });
    if (!res.ok) console.error("Telegram sendMessage HTTP", res.status, await res.text());
  } catch (e) {
    console.error("Telegram sendMessage не удалось (не фатально):", e.message);
  }
}

function buildPrompt(worldBible) {
  return `Ты сценарист коротких вертикальных видео (40-80 секунд озвучки).

МИР-БИБЛИЯ КАНАЛА (жёсткие рамки, не нарушать):
${JSON.stringify(worldBible, null, 2)}

ПОДСКАЗКА РИТМА ОТ РЕФЕРЕНСА (только темп/хук, НЕ тема — тема фиксирована миром-библией выше):
${REFERENCE_NOTES}

ЗАДАЧА: напиши ОДИН уникальный короткий сценарий в жанре и тоне мира-библии, с темпом, похожим на референс.
Обязательно:
- Хук в первые 2 секунды, по силе не слабее референса.
- 5-9 сцен, каждая с РЕАЛЬНЫМ движением (камера/персонаж/фон/погода/свет — что-то меняется, не статичная картинка).
- Общая длительность озвучки 40-80 секунд (примерно 90-170 слов текста).

Ответь СТРОГО в формате JSON без markdown-обёртки:
{
  "title": "рабочее название",
  "total_estimated_seconds": число,
  "scenes": [
    {
      "scene_number": 1,
      "narration": "текст, который будет озвучен для этой сцены",
      "visual": "что происходит визуально, обязательно укажи конкретное движение",
      "estimated_seconds": число
    }
  ]
}`;
}

async function callGemini(apiKey, prompt) {
  const model = "gemini-3.5-flash-lite";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
  const res = await fetchWithRetry(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${JSON.stringify(json).slice(0, 300)}`);
  const text = json.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error(`Пустой ответ Gemini: ${JSON.stringify(json).slice(0, 300)}`);
  return text;
}

function parseJsonLenient(text) {
  return JSON.parse(text.replace(/```json/gi, "").replace(/```/g, "").trim());
}

async function main() {
  const worldBibleRaw = await fs.readFile(WORLD_BIBLE_PATH, "utf-8");
  const worldBible = JSON.parse(worldBibleRaw);

  await sendMessage(`Пишу сценарий для канала "${worldBible.channel_id}"...`);

  const prompt = buildPrompt(worldBible);

  let lastError = null;
  for (const key of GEMINI_KEYS) {
    try {
      const rawText = await callGemini(key, prompt);
      const result = parseJsonLenient(rawText);

      await fs.mkdir("engine/tmp", { recursive: true });
      await fs.writeFile("engine/tmp/script.json", JSON.stringify(result, null, 2));

      const scenesText = result.scenes
        .map((s) => `${s.scene_number}. [${s.estimated_seconds}с] ${s.narration}\n   Визуал: ${s.visual}`)
        .join("\n\n");

      await sendMessage(
        `Сценарий готов: "${result.title}" (~${result.total_estimated_seconds} сек)\n\n${scenesText}`
      );
      console.log("Готово:", result.title);
      return;
    } catch (e) {
      lastError = e;
      console.error("Gemini ключ не сработал, пробую следующий:", e.message);
    }
  }

  await sendMessage(`Сценарист: ОШИБКА — все ключи Gemini не сработали. Последняя ошибка: ${lastError?.message}`);
  process.exit(1);
}

main().catch(async (e) => {
  await sendMessage(`Сценарист: ИСКЛЮЧЕНИЕ — ${e.message}`);
  process.exit(1);
});
