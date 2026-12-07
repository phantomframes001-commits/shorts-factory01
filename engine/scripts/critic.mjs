// engine/scripts/critic.mjs
// Критик: оценивает сценарий по 5 критериям (мир, движение, клише, темп/логика,
// ОРИГИНАЛЬНОСТЬ/детализация против банка прошлых хуков). При критичных проблемах
// сам же переписывает сценарий в этом же ответе.
// ЧЕСТНО: на последней попытке НЕ ставится фиктивное "одобрено" — если критичная
// проблема не снята за MAX_ATTEMPTS, пайплайн реально останавливается перед озвучкой.
import fs from "node:fs/promises";
import { finalizeProgress, failProgress, updateProgress } from "./telegram-progress.mjs";
import { saveStateFile } from "./repo-state.mjs";
import { incrementCallCounter } from "./call-counter.mjs";

const GEMINI_KEYS = (process.env.GEMINI_API_KEYS || "").split(",").map((k) => k.trim()).filter(Boolean);
const WORLD_BIBLE_PATH = process.env.WORLD_BIBLE_PATH || "engine/world-bibles/survival_01.json";
const GITHUB_TOKEN = process.env.GITHUB_TOKEN;
const HOOK_BANK_PATH = "engine/state/hook-bank.json";
const MAX_HOOK_BANK_ENTRIES = 5;
const MAX_ATTEMPTS = 3;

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

async function readHookBank() {
  try {
    return JSON.parse(await fs.readFile(HOOK_BANK_PATH, "utf-8"));
  } catch (e) {
    return [];
  }
}

function buildCombinedPrompt(worldBible, script, hookBank) {
  const bankText = hookBank.length === 0
    ? "Банк пуст — это один из первых сценариев канала."
    : hookBank.map((h, i) => `${i + 1}. Хук: "${h.hook}" | Развязка: ${h.ending_type}`).join("\n");

  return `Ты строгий критик-редактор сценариев коротких вертикальных видео.

МИР-БИБЛИЯ КАНАЛА (жёсткие рамки):
${JSON.stringify(worldBible, null, 2)}

БАНК ХУКОВ И РАЗВЯЗОК ИЗ ПРОШЛЫХ ОДОБРЕННЫХ ВИДЕО ЭТОГО КАНАЛА (для проверки на повтор/шаблон, НЕ для копирования):
${bankText}

СЦЕНАРИЙ НА ПРОВЕРКУ:
${JSON.stringify(script, null, 2)}

ПРОВЕРЬ ПО ПЯТИ КРИТЕРИЯМ, строго, без скидок на вежливость:
1. Соответствие миру (нарушения disallowed/physics_rules).
2. Движение в КАЖДОЙ сцене (критично) — статичное описание — провал.
3. Клише — штампованные фразы.
4. Темп, хук и ВНУТРЕННЯЯ ЛОГИЧЕСКАЯ НЕПРОТИВОРЕЧИВОСТЬ.
5. ОРИГИНАЛЬНОСТЬ И ДЕТАЛИЗАЦИЯ (КРИТИЧНО): сценарий не должен повторять структуру/хук/развязку из банка выше. Каждая сцена должна иметь минимум 2 конкретные, не общие детали (свет, звук, погода, конкретный предмет, текстура) — просто "показан город" или "герой бежит" без подробностей — ПРОВАЛ. Каждое новое видео должно быть НЕ ПРОЩЕ прошлых, в идеале детальнее.

ЕСЛИ находишь хотя бы одну CRITICAL проблему — не просто укажи её, а СРАЗУ В ЭТОМ ЖЕ ОТВЕТЕ перепиши сценарий так, чтобы проблема была устранена, сохранив стиль, темп и хук, но добавив недостающую детализацию.

Ответь СТРОГО в формате JSON без markdown-обёртки:
{
  "verdict": "approved" или "rejected",
  "overall_score": число от 1 до 10,
  "issues": [ { "scene_number": число или null, "severity": "critical|minor", "complaint": "конкретная претензия" } ],
  "ending_type": "короткий тег типа развязки, например 'успел_спастись', 'не_успел', 'интерактивный_выбор', 'частичный_провал'",
  "scene_complexity": [ { "scene_number": 1, "complexity": "simple|medium|complex", "render_notes": "короткая заметка, что будет сложно при рендере" } ],
  "corrected_script": null ИЛИ { "title": "...", "total_estimated_seconds": число, "scenes": [ { "scene_number": 1, "narration": "...", "visual": "...", "estimated_seconds": число } ] }
}
"corrected_script" оставь null, если verdict "approved". Заполни его, только если verdict "rejected".`;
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
  const cleaned = text.replace(/```json/gi, "").replace(/```/g, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  return JSON.parse(cleaned.slice(start, end + 1));
}

async function withGeminiRotation(prompt, label) {
  let lastError = null;
  for (const key of GEMINI_KEYS) {
    try {
      const result = parseJsonLenient(await callGemini(key, prompt));
      await incrementCallCounter(label);
      return result;
    } catch (e) {
      lastError = e;
      console.error("Gemini ключ не сработал, пробую следующий:", e.message);
    }
  }
  throw lastError;
}

function validateScript(script) {
  if (!script || typeof script !== "object" || !Array.isArray(script.scenes) || script.scenes.length < 5) return false;
  return script.scenes.every(
    (s) => s.narration && s.visual && typeof s.estimated_seconds === "number" && s.estimated_seconds > 0
  );
}

async function updateHookBank(script, verdict) {
  const hookBank = await readHookBank();
  const firstLine = script.scenes[0]?.narration?.slice(0, 120) || script.title;
  hookBank.push({ hook: firstLine, ending_type: verdict.ending_type || "неизвестно", title: script.title, saved_at: new Date().toISOString() });
  const trimmed = hookBank.slice(-MAX_HOOK_BANK_ENTRIES);
  await saveStateFile(GITHUB_TOKEN, HOOK_BANK_PATH, trimmed, `Банк хуков: добавлен "${script.title}"`);
}

async function main() {
  const worldBible = JSON.parse(await fs.readFile(WORLD_BIBLE_PATH, "utf-8"));
  let script = JSON.parse(await fs.readFile("engine/tmp/script.json", "utf-8"));
  const hookBank = await readHookBank();

  let verdict = null;
  const history = [];
  let trulyApproved = false;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    await updateProgress(85, attempt === 1 ? "Критик проверяет сценарий..." : `Дорабатываю детали (попытка ${attempt}/${MAX_ATTEMPTS})...`);

    try {
      verdict = await withGeminiRotation(buildCombinedPrompt(worldBible, script, hookBank), "critic");
    } catch (e) {
      await failProgress(`Критик: ОШИБКА — все ключи Gemini не сработали. ${e.message}`);
      process.exit(1);
    }

    history.push({ attempt, score: verdict.overall_score, verdict: verdict.verdict });

    if (verdict.verdict === "approved") {
      trulyApproved = true;
      break;
    }

    const hasCritical = (verdict.issues || []).some((i) => i.severity === "critical");
    if (!hasCritical) {
      verdict.verdict = "approved";
      trulyApproved = true;
      break;
    }

    if (attempt === MAX_ATTEMPTS) {
      // Честно: все попытки потрачены, критичная проблема не снята. Не подделываем "одобрено".
      break;
    }

    if (verdict.corrected_script && validateScript(verdict.corrected_script)) {
      script = verdict.corrected_script;
      await fs.writeFile("engine/tmp/script.json", JSON.stringify(script, null, 2));
    } else {
      console.error("Критик не предоставил валидную корректировку, следующая попытка пойдёт с тем же сценарием.");
    }
  }

  await fs.writeFile("engine/tmp/critic-verdict.json", JSON.stringify({ final: verdict, history }, null, 2));

  if (!trulyApproved) {
    await finalizeProgress(
      `Не получилось довести этот сценарий до нужного качества за ${MAX_ATTEMPTS} попытки — осталась критичная проблема.\nПришлите видео заново, сценарист попробует с чистого листа.`
    );
    console.log("Остановлено честно: не одобрено после", history.length, "попыток.");
    return;
  }

  await updateHookBank(script, verdict);

  const scenesText = script.scenes
    .map((s) => `${s.scene_number}. [${s.estimated_seconds}с] ${s.narration}\n   Визуал: ${s.visual}`)
    .join("\n\n");

  const finalText = `Сценарий готов: "${script.title}" (~${script.total_estimated_seconds} сек)\n\n${scenesText}`;
  await updateProgress(88, finalText);

  console.log("Готово. Финальный вердикт: approved. Попыток:", history.length);
}

main().catch(async (e) => {
  await failProgress(`Критик: ИСКЛЮЧЕНИЕ — ${e.message}`);
  process.exit(1);
});
