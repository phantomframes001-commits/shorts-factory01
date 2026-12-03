// engine/scripts/critic.mjs
// Критик: проверяет сценарий на соответствие мир-библии, наличие движения в каждой сцене,
// отсутствие клише. Выносит вердикт approved/rejected с конкретными претензиями по сценам.
// Переменные окружения:
//   GEMINI_API_KEYS, WORLD_BIBLE_PATH (по умолчанию engine/world-bibles/survival_01.json)

import fs from "node:fs/promises";
import { finalizeProgress, failProgress, updateProgress } from "./telegram-progress.mjs";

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

function buildPrompt(worldBible, script) {
  return `Ты строгий критик сценариев коротких вертикальных видео. Твоя работа — находить реальные проблемы, не хвалить из вежливости.

МИР-БИБЛИЯ КАНАЛА (жёсткие рамки):
${JSON.stringify(worldBible, null, 2)}

СЦЕНАРИЙ НА ПРОВЕРКУ:
${JSON.stringify(script, null, 2)}

ПРОВЕРЬ ПО ЧЕТЫРЁМ КРИТЕРИЯМ, строго:
1. СООТВЕТСТВИЕ МИРУ: нарушает ли что-то из "disallowed" или "physics_rules" мира-библии?
2. ДВИЖЕНИЕ В КАЖДОЙ СЦЕНЕ (КРИТИЧНО, обязательная проверка): у каждой сцены в поле "visual" должно быть явное, конкретное движение камеры/персонажа/фона/света/погоды. Если описание статично (просто "показан город" без движения) — это провал, видео будет выглядеть как слайд-шоу и зритель пролистнёт. Отметь номер каждой сцены без движения.
3. КЛИШЕ: есть ли штампованные фразы ("время уходит", "сердце бьётся быстрее" и подобные избитые обороты), которые встречаются в сотнях подобных видео?
4. ТЕМП И ХУК: соответствует ли хук первой сцены силе, заданной референсом? Не провисает ли темп в середине (сцены 3-5 часто проседают)?

Ответь СТРОГО в формате JSON без markdown-обёртки:
{
  "verdict": "approved" или "rejected",
  "overall_score": число от 1 до 10,
  "issues": [
    { "scene_number": число или null (если проблема общая), "category": "world_rules|motion|cliche|pacing", "severity": "critical|minor", "complaint": "конкретная претензия, не общие слова" }
  ],
  "summary": "короткий итог в 1-2 предложения"
}
Если сценарий хороший — issues может быть пустым массивом, verdict "approved".
Выноси "rejected" только если есть хотя бы одна critical проблема.`;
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

function formatVerdict(script, verdict) {
  const icon = verdict.verdict === "approved" ? "✅ ОДОБРЕНО" : "❌ ОТКЛОНЕНО";
  const issuesText = verdict.issues.length === 0
    ? "Замечаний нет."
    : verdict.issues
        .map((i) => `• [${i.severity === "critical" ? "КРИТИЧНО" : "мелочь"}] ${i.scene_number ? `Сцена ${i.scene_number}: ` : ""}${i.complaint}`)
        .join("\n");

  return [
    `Критик: ${icon} (оценка ${verdict.overall_score}/10)`,
    "",
    `Сценарий: "${script.title}"`,
    "",
    issuesText,
    "",
    `Итог: ${verdict.summary}`,
  ].join("\n");
}

async function main() {
  await updateProgress(85, "Критик проверяет сценарий...");

  const worldBible = JSON.parse(await fs.readFile(WORLD_BIBLE_PATH, "utf-8"));
  const script = JSON.parse(await fs.readFile("engine/tmp/script.json", "utf-8"));

  const prompt = buildPrompt(worldBible, script);

  let lastError = null;
  for (const key of GEMINI_KEYS) {
    try {
      const rawText = await callGemini(key, prompt);
      const verdict = parseJsonLenient(rawText);

      await fs.writeFile("engine/tmp/critic-verdict.json", JSON.stringify(verdict, null, 2));

      const scenesText = script.scenes
        .map((s) => `${s.scene_number}. [${s.estimated_seconds}с] ${s.narration}\n   Визуал: ${s.visual}`)
        .join("\n\n");

      const finalText = `${formatVerdict(script, verdict)}\n\n---\nСценарий целиком:\n\n${scenesText}`;

      await finalizeProgress(finalText);
      console.log("Готово. Вердикт:", verdict.verdict, "Оценка:", verdict.overall_score);
      return;
    } catch (e) {
      lastError = e;
      console.error("Gemini ключ не сработал, пробую следующий:", e.message);
    }
  }

  await failProgress(`Критик: ОШИБКА — все ключи Gemini не сработали. ${lastError?.message}`);
  process.exit(1);
}

main().catch(async (e) => {
  await failProgress(`Критик: ИСКЛЮЧЕНИЕ — ${e.message}`);
  process.exit(1);
});
