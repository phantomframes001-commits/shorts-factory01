// engine/scripts/write-script-groq.mjs
// Сценарист-B (Groq): пишет второй вариант того же сценария, для последующей сверки.
import fs from "node:fs/promises";
import { updateProgress, failProgress } from "./telegram-progress.mjs";

const GROQ_KEYS = (process.env.GROQ_API_KEYS || "").split(",").map((k) => k.trim()).filter(Boolean);
const WORLD_BIBLE_PATH = process.env.WORLD_BIBLE_PATH || "engine/world-bibles/survival_01.json";
const GROQ_MODEL = process.env.GROQ_MODEL || "llama-3.3-70b-versatile";

if (GROQ_KEYS.length === 0) {
  console.error("Нет GROQ_API_KEYS");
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

ПОДСКАЗКА РИТМА ОТ РЕФЕРЕНСА (только темп/хук, НЕ тема):
${referenceNotes}

ЗАДАЧА: напиши ОДИН уникальный короткий сценарий в жанре и тоне мира-библии, с темпом, похожим на референс.
Обязательно:
- Хук в первые 2 секунды, по силе не слабее референса.
- 5-9 сцен, каждая с РЕАЛЬНЫМ движением (камера/персонаж/фон/погода/свет).
- Общая длительность озвучки 40-80 секунд (примерно 90-170 слов текста).
- Никаких избитых штампов.

Ответь СТРОГО в формате чистого JSON без markdown-обёртки, без пояснений до или после:
{
  "title": "рабочее название",
  "total_estimated_seconds": число,
  "scenes": [
    { "scene_number": 1, "narration": "текст озвучки", "visual": "что происходит визуально с движением", "estimated_seconds": число }
  ]
}`;
}

async function callGroq(apiKey, prompt) {
  const url = "https://api.groq.com/openai/v1/chat/completions";
  const res = await fetchWithRetry(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: GROQ_MODEL,
      messages: [{ role: "user", content: prompt }],
      temperature: 0.9,
    }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${JSON.stringify(json).slice(0, 300)}`);
  const text = json.choices?.[0]?.message?.content;
  if (!text) throw new Error(`Пустой ответ Groq: ${JSON.stringify(json).slice(0, 300)}`);
  return text;
}

function parseJsonLenient(text) {
  const cleaned = text.replace(/```json/gi, "").replace(/```/g, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  return JSON.parse(cleaned.slice(start, end + 1));
}

async function main() {
  const worldBible = JSON.parse(await fs.readFile(WORLD_BIBLE_PATH, "utf-8"));
  const referenceNotes = await loadReferenceNotes();

  await updateProgress(70, "Сценарист B (Groq) пишет второй вариант...");

  const prompt = buildPrompt(worldBible, referenceNotes);

  let lastError = null;
  for (const key of GROQ_KEYS) {
    try {
      const rawText = await callGroq(key, prompt);
      const result = parseJsonLenient(rawText);

      await fs.writeFile("engine/tmp/script-b.json", JSON.stringify(result, null, 2));
      await updateProgress(75, `Вариант B готов: "${result.title}". Передаю на сверку...`);
      console.log("Готово: script-b.json,", result.title);
      return;
    } catch (e) {
      lastError = e;
      console.error("Groq ключ не сработал, пробую следующий:", e.message);
    }
  }

  await failProgress(`Сценарист B: ОШИБКА — все ключи Groq не сработали. ${lastError?.message}`);
  process.exit(1);
}

main().catch(async (e) => {
  await failProgress(`Сценарист B: ИСКЛЮЧЕНИЕ — ${e.message}`);
  process.exit(1);
});
