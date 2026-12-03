// engine/scripts/write-script.mjs
// Сценарист, всё в одном файле: Gemini пишет вариант A, Groq пишет вариант B,
// затем Gemini сваривает оба в ОДИН новый, самый сильный сценарий — не выбор победителя,
// а синтез лучших элементов обоих в цельную историю.
import fs from "node:fs/promises";
import { updateProgress, failProgress } from "./telegram-progress.mjs";

const GEMINI_KEYS = (process.env.GEMINI_API_KEYS || "").split(",").map((k) => k.trim()).filter(Boolean);
const GROQ_KEYS = (process.env.GROQ_API_KEYS || "").split(",").map((k) => k.trim()).filter(Boolean);
const WORLD_BIBLE_PATH = process.env.WORLD_BIBLE_PATH || "engine/world-bibles/survival_01.json";
const GROQ_MODEL = process.env.GROQ_MODEL || "meta-llama/llama-4-maverick-17b-128e-instruct";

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

// Общие требования к качеству, используются во всех трёх промптах (A, B, слияние).
const QUALITY_RULES = `
Обязательно:
- Хук в первые 2 секунды, по силе не слабее референса.
- 7-11 сцен (не меньше), КАЖДАЯ короче и динамичнее — никаких провисаний и статичных пауз.
- Каждая сцена должна заканчиваться микро-крючком: зритель должен хотеть узнать, что будет дальше (новая деталь, осложнение, частичный ответ, который сразу ставит новый вопрос).
- В описании "visual" ОБЯЗАТЕЛЬНО конкретное движение (камера/персонаж/фон/свет/погода) — ни одной статичной "открытки".
- Общая длительность озвучки 40-80 секунд (примерно 90-170 слов текста) — при 7-11 сценах это короче на сцену, темп выше.
- Никаких избитых штампов ("время уходит", "знания спасают жизнь", "сердце бьётся быстрее" и подобных).`;

function buildWriterPrompt(worldBible, referenceNotes) {
  return `Ты сценарист коротких вертикальных видео.

МИР-БИБЛИЯ КАНАЛА (жёсткие рамки, не нарушать):
${JSON.stringify(worldBible, null, 2)}

ПОДСКАЗКА РИТМА ОТ РЕФЕРЕНСА (только темп/хук, НЕ тема — тема фиксирована миром-библией выше):
${referenceNotes}

ЗАДАЧА: напиши ОДИН уникальный короткий сценарий в жанре и тоне мира-библии, с темпом, похожим на референс.
${QUALITY_RULES}

Ответь СТРОГО в формате чистого JSON без markdown-обёртки, без пояснений до или после:
{
  "title": "рабочее название",
  "total_estimated_seconds": число,
  "scenes": [
    { "scene_number": 1, "narration": "текст озвучки", "visual": "что происходит визуально с движением", "estimated_seconds": число }
  ]
}`;
}

function buildMergePrompt(worldBible, referenceNotes, scriptA, scriptB) {
  return `Ты главный сценарист-редактор. У тебя есть ДВА черновика одной и той же задачи от разных авторов.
Твоя работа — не выбрать один из них, а СВАРИТЬ из обоих ОДНУ новую, более сильную версию: забрать лучший хук, лучшие детали, лучшую динамику и развязку из каждого черновика и слить в цельную, связную историю. Результат должен читаться как единый сценарий, не как склейка кусков.

МИР-БИБЛИЯ КАНАЛА (жёсткие рамки, не нарушать):
${JSON.stringify(worldBible, null, 2)}

ПОДСКАЗКА РИТМА ОТ РЕФЕРЕНСА:
${referenceNotes}

ЧЕРНОВИК A:
${JSON.stringify(scriptA, null, 2)}

ЧЕРНОВИК B:
${JSON.stringify(scriptB, null, 2)}

${QUALITY_RULES}

Ответь СТРОГО в формате чистого JSON без markdown-обёртки:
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

async function callGroq(apiKey, prompt) {
  const url = "https://api.groq.com/openai/v1/chat/completions";
  const res = await fetchWithRetry(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: GROQ_MODEL, messages: [{ role: "user", content: prompt }], temperature: 0.9 }),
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

async function withGeminiRotation(prompt) {
  let lastError = null;
  for (const key of GEMINI_KEYS) {
    try {
      return parseJsonLenient(await callGemini(key, prompt));
    } catch (e) {
      lastError = e;
      console.error("Gemini ключ не сработал, пробую следующий:", e.message);
    }
  }
  throw lastError;
}

async function withGroqRotation(prompt) {
  let lastError = null;
  for (const key of GROQ_KEYS) {
    try {
      return parseJsonLenient(await callGroq(key, prompt));
    } catch (e) {
      lastError = e;
      console.error("Groq ключ не сработал, пробую следующий:", e.message);
    }
  }
  throw lastError;
}

async function main() {
  const worldBible = JSON.parse(await fs.readFile(WORLD_BIBLE_PATH, "utf-8"));
  const referenceNotes = await loadReferenceNotes();
  const writerPrompt = buildWriterPrompt(worldBible, referenceNotes);

  await updateProgress(55, "Сценарист A (Gemini) пишет черновик...");
  let scriptA;
  try {
    scriptA = await withGeminiRotation(writerPrompt);
  } catch (e) {
    await failProgress(`Сценарист A: ОШИБКА — все ключи Gemini не сработали. ${e.message}`);
    process.exit(1);
  }

  let scriptB = null;
  if (GROQ_KEYS.length > 0) {
    await updateProgress(65, `Черновик A готов: "${scriptA.title}". Сценарист B (Groq) пишет второй черновик...`);
    try {
      scriptB = await withGroqRotation(writerPrompt);
    } catch (e) {
      console.error("Сценарист B не сработал, продолжаем только с вариантом A:", e.message);
    }
  }

  if (!scriptB) {
    // Нет Groq-варианта (нет ключей или все не сработали) — используем A как финал без слияния.
    await fs.writeFile("engine/tmp/script.json", JSON.stringify(scriptA, null, 2));
    await updateProgress(80, `Сценарий готов (вариант B недоступен, используется A): "${scriptA.title}". Передаю критику...`);
    console.log("Готово (только A):", scriptA.title);
    return;
  }

  await updateProgress(75, `Черновик B готов: "${scriptB.title}". Сваю лучшее из обоих в финал...`);
  const mergePrompt = buildMergePrompt(worldBible, referenceNotes, scriptA, scriptB);

  let finalScript;
  try {
    finalScript = await withGeminiRotation(mergePrompt);
  } catch (e) {
    console.error("Слияние не удалось, использую вариант A как запасной:", e.message);
    finalScript = scriptA;
  }

  await fs.writeFile("engine/tmp/script.json", JSON.stringify(finalScript, null, 2));
  await updateProgress(80, `Финальный сценарий готов: "${finalScript.title}". Передаю критику на проверку...`);
  console.log("Готово (слияние A+B):", finalScript.title);
}

main().catch(async (e) => {
  await failProgress(`Сценарист: ИСКЛЮЧЕНИЕ — ${e.message}`);
  process.exit(1);
});
