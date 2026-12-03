// engine/scripts/analyze-reference.mjs
import { execSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { updateProgress, failProgress } from "./telegram-progress.mjs";

const GEMINI_KEYS = (process.env.GEMINI_API_KEYS || "").split(",").map((k) => k.trim()).filter(Boolean);
const VIDEO_PATH = process.env.VIDEO_PATH || "engine/tmp/reference.mp4";
const FRAMES_DIR = "engine/tmp/frames";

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

function extractFrames() {
  execSync(`mkdir -p ${FRAMES_DIR}`);
  execSync(`ffmpeg -y -i "${VIDEO_PATH}" -t 4 -vf fps=2 "${FRAMES_DIR}/hook_%02d.jpg"`, { stdio: "pipe" });
  execSync(`ffmpeg -y -i "${VIDEO_PATH}" -t 120 -vf fps=0.5 "${FRAMES_DIR}/pace_%03d.jpg"`, { stdio: "pipe" });
}

async function loadFramesAsBase64() {
  const files = (await fs.readdir(FRAMES_DIR)).sort();
  const limited = files.slice(0, 26);
  const parts = [];
  for (const f of limited) {
    const buf = await fs.readFile(path.join(FRAMES_DIR, f));
    parts.push({ inlineData: { mimeType: "image/jpeg", data: buf.toString("base64") } });
  }
  return { parts, usedFiles: limited };
}

const PROMPT = `Ты анализируешь короткое вертикальное видео (референс для шортс) по кадрам, которые идут по порядку.
Первые кадры (hook_*) — это первые ~4 секунды видео, остальные (pace_*) — примерно раз в 2 секунды по всему ролику.
Ответь СТРОГО в формате JSON без markdown-обёртки:
{
  "hook_description": "что происходит в первые 0-2 секунды, что цепляет внимание",
  "hook_strength": "сильный/средний/слабый и почему",
  "estimated_cuts_per_10s": число (сколько смен кадра/сцены в среднем за 10 секунд),
  "pacing_notes": "общее ощущение темпа — быстрый/медленный, равномерный или ускоряется",
  "visual_style": "короткое описание стиля (2D, живое видео, текст на экране и т.п.)",
  "notes_for_scriptwriter": "1-2 практических вывода для своего сценария в этом темпе"
}`;

async function callGemini(apiKey, parts) {
  const model = "gemini-3.5-flash-lite";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
  const res = await fetchWithRetry(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ contents: [{ parts: [...parts, { text: PROMPT }] }] }),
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
  await updateProgress(35, "Режу видео на кадры...");
  extractFrames();

  const { parts, usedFiles } = await loadFramesAsBase64();
  if (usedFiles.length === 0) {
    await failProgress("Анализ референса: ОШИБКА — кадры не извлеклись.");
    process.exit(1);
  }

  await updateProgress(45, `Кадров извлечено: ${usedFiles.length}. Анализирую хук/темп через Gemini...`);

  let lastError = null;
  for (const key of GEMINI_KEYS) {
    try {
      const rawText = await callGemini(key, parts);
      const result = parseJsonLenient(rawText);
      await fs.writeFile("engine/tmp/analysis.json", JSON.stringify(result, null, 2));
      await updateProgress(60, "Анализ готов. Передаю сценаристу...");
      console.log("Готово: анализ сохранён");
      return;
    } catch (e) {
      lastError = e;
      console.error("Gemini ключ не сработал, пробую следующий:", e.message);
    }
  }

  await failProgress(`Анализ референса: ОШИБКА — все ключи Gemini не сработали. ${lastError?.message}`);
  process.exit(1);
}

main().catch(async (e) => {
  await failProgress(`Анализ референса: ИСКЛЮЧЕНИЕ — ${e.message}`);
  process.exit(1);
});
