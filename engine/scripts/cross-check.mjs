// engine/scripts/cross-check.mjs
// Арбитр: сравнивает два варианта сценария (A от Gemini, B от Groq) по тем же критериям критика
// (соответствие миру, движение в каждой сцене, клише, темп/хук) и выбирает лучший.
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

function buildPrompt(worldBible, scriptA, scriptB) {
  return `Ты строгий арбитр-критик сценариев коротких вертикальных видео. Сравни ДВА варианта и выбери лучший.

МИР-БИБЛИЯ КАНАЛА (жёсткие рамки):
${JSON.stringify(worldBible, null, 2)}

ВАРИАНТ A:
${JSON.stringify(scriptA, null, 2)}

ВАРИАНТ B:
${JSON.stringify(scriptB, null, 2)}

ПРОВЕРЬ ОБА ПО ЧЕТЫРЁМ КРИТЕРИЯМ:
1. Соответствие миру (нарушения disallowed/physics_rules).
2. Движение в КАЖДОЙ сцене (критично) — отметь номера сцен без явного движения.
3. Клише — штампованные фразы.
4. Темп и хук — силён ли хук, не провисает ли середина.

Ответь СТРОГО в формате JSON без markdown-обёртки:
{
  "script_a": { "score": число от 1 до 10, "issues": ["конкретная претензия", "..."] },
  "script_b": { "score": число от 1 до 10, "issues": ["конкретная претензия", "..."] },
  "winner": "A" или "B",
  "reason": "короткое объяснение, почему именно этот вариант лучше"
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

function formatScenes(script) {
  return script.scenes
    .map((s) => `${s.scene_number}. [${s.estimated_seconds}с] ${s.narration}\n   Визуал: ${s.visual}`)
    .join("\n\n");
}

async function main() {
  await updateProgress(85, "Арбитр сравнивает вариант A и вариант B...");

  const worldBible = JSON.parse(await fs.readFile(WORLD_BIBLE_PATH, "utf-8"));
  const scriptA = JSON.parse(await fs.readFile("engine/tmp/script-a.json", "utf-8"));
  const scriptB = JSON.parse(await fs.readFile("engine/tmp/script-b.json", "utf-8"));

  const prompt = buildPrompt(worldBible, scriptA, scriptB);

  let lastError = null;
  for (const key of GEMINI_KEYS) {
    try {
      const rawText = await callGemini(key, prompt);
      const verdict = parseJsonLenient(rawText);

      const winnerScript = verdict.winner === "B" ? scriptB : scriptA;
      await fs.writeFile("engine/tmp/script.json", JSON.stringify(winnerScript, null, 2));
      await fs.writeFile("engine/tmp/cross-check-verdict.json", JSON.stringify(verdict, null, 2));

      const finalText = [
        `Сверка моделей завершена. Победитель: Вариант ${verdict.winner}`,
        "",
        `A (Gemini) — "${scriptA.title}", оценка ${verdict.script_a.score}/10`,
        verdict.script_a.issues.length ? verdict.script_a.issues.map((i) => `  • ${i}`).join("\n") : "  Замечаний нет.",
        "",
        `B (Groq) — "${scriptB.title}", оценка ${verdict.script_b.score}/10`,
        verdict.script_b.issues.length ? verdict.script_b.issues.map((i) => `  • ${i}`).join("\n") : "  Замечаний нет.",
        "",
        `Почему победил ${verdict.winner}: ${verdict.reason}`,
        "",
        "---",
        `Финальный сценарий: "${winnerScript.title}"`,
        "",
        formatScenes(winnerScript),
      ].join("\n");

      await finalizeProgress(finalText);
      console.log("Готово. Победитель:", verdict.winner);
      return;
    } catch (e) {
      lastError = e;
      console.error("Gemini ключ не сработал, пробую следующий:", e.message);
    }
  }

  await failProgress(`Сверка моделей: ОШИБКА — все ключи Gemini не сработали. ${lastError?.message}`);
  process.exit(1);
}

main().catch(async (e) => {
  await failProgress(`Сверка моделей: ИСКЛЮЧЕНИЕ — ${e.message}`);
  process.exit(1);
});
