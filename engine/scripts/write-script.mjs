// engine/scripts/write-script.mjs
import fs from "node:fs/promises";
import { updateProgress, finalizeProgress, failProgress } from "./telegram-progress.mjs";

const GEMINI_KEYS = (process.env.GEMINI_API_KEYS || "").split(",").map((k) => k.trim()).filter(Boolean);
const WORLD_BIBLE_PATH = process.env.WORLD_BIBLE_PATH || "engine/world-bibles/survival_01.json";

if (GEMINI_KEYS.length === 0) {
  console.error("Нет GEMINI_API_KEYS");
  process.exit(1);
}

async function fetchWithRetry(url, options, retries = 2, delayMs = 1500) {
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    try { return await fetch(url, options); }
    catch (e) { lastErr = e; if (i < retries) await new Promise((r) => setTimeout(r, delayMs)); }
  }
  throw lastErr;
}

async function loadReferenceNotes() {
  try {
    const raw = await fs.readFile("engine/tmp/analysis.json", "utf-8");
    const a = JSON.parse(raw);
    return `Хук: ${a.hook_description} (сила: ${a.hook_strength}). Темп: ${a.pacing_notes}, ~${a.estimated_cuts_per_10s} смен кадра за 10 сек. Стиль: ${a.visual_style}.`;
  } catch {
    return "Хук: внезапная угроза в первые 2 сек. Темп: быстрый, частая смена планов.";
  }
}

function buildPrompt(worldBible, referenceNotes) {
  return `Ты сценарист коротких вертикальных видео (40-80 секунд озвучки).

МИР-БИБЛИЯ КАНАЛА (жёсткие рамки, не нарушать):
${JSON.stringify(worldBible, null, 2)}

ПОДСКАЗКА РИТМА ОТ РЕФЕРЕНСА (только темп/хук, НЕ тема — тема фиксирована миром-библией выше):
${referenceNotes}

ЗАДАЧА: напиши ОДИН уникальный короткий сценарий в жанре и тоне мира-библии, с темпом, похожим на референс.
Обязательно:
- Хук в первые 2 секунды, по силе не слабее референса.
- 5-9 сцен, каждая с РЕАЛЬНЫМ движением (камера/персонаж/фон/погода/свет).
- Общая длительность озвучки 40-80 секунд (примерно 90-170 слов текста).

Ответь СТРОГО в формате JSON без markdown-обёртки:
{
  "title": "рабочее название",
  "total_estimated_seconds": число,
  "scenes": [
    { "scene_number": 1, "narration": "текст озвучки", "visual": "что происходит визуально с движением", "estimated_seconds": число }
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
  const worldBible = JSON.parse(await fs.readFile(WORLD_BIBLE_PATH, "utf-8"));
  const referenceNotes = await loadReferenceNotes();

  await updateProgress(70, `Пишу сценарий для канала "${worldBible.channel_id}"...`);

  const prompt = buildPrompt(worldBible, referenceNotes);

  let lastError = null;
  for (const key of GEMINI_KEYS) {
    try {
      const rawText = await callGemini(key, prompt);
      const result = parseJsonLenient(rawText);
      await fs.writeFile("engine/tmp/script.json", JSON.stringify(result, null, 2));

      const scenesText = result.scenes
        .map((s) => `${s.scene_number}. [${s.estimated_seconds}с] ${s.narration}\n   Визуал: ${s.visual}`)
        .join("\n\n");

      await finalizeProgress(`✅ Готово: "${result.title}" (~${result.total_estimated_seconds} сек)\n\n${scenesText}`);
      console.log("Готово:", result.title);
      return;
    } catch (e) {
      lastError = e;
      console.error("Gemini ключ не сработал, пробую следующий:", e.message);
    }
  }

  await failProgress(`Сценарист: ОШИБКА — все ключи Gemini не сработали. ${lastError?.message}`);
  process.exit(1);
}

main().catch(async (e) => {
  await failProgress(`Сценарист: ИСКЛЮЧЕНИЕ — ${e.message}`);
  process.exit(1);
});
