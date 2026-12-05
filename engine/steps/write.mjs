// engine/steps/write.mjs — ЧАСТЬ 1/2
// Сценарист: Gemini пишет вариант A, Groq пишет вариант B,
// Gemini сваривает их в единый сценарий с битовой структурой.
// Требования: хук <= 2 сек, открытая петля, cliffhanger,
// минимум 2 сенсорные детали в каждой сцене.

import fs from "node:fs/promises";
import { callGemini, callGroq } from "../lib/llm.mjs";
import {
  updateProgress,
  failProgress,
  sendLongMessage,
} from "../lib/telegram.mjs";

const WORLD_BIBLE_PATH =
  process.env.WORLD_BIBLE_PATH ||
  "engine/world-bibles/survival_01.json";

const ANALYSIS_PATH = "engine/tmp/analysis.json";
const HOOK_BANK_PATH = "engine/state/hook-bank.json";
const OUTPUT_PATH = "engine/tmp/script.json";
const DEBUG_DIR = "engine/tmp/debug";

const TARGET_MIN_SECONDS = Number(process.env.TARGET_MIN_SECONDS) || 40;
const TARGET_MAX_SECONDS = Number(process.env.TARGET_MAX_SECONDS) || 80;

const MIN_SCENES = 5;
const MAX_SCENES = 12;
const MIN_SENSORY = 2;
const HOOK_MAX_SECONDS = 2;

export const BEAT_ROLES = [
  "hook",
  "open_loop",
  "setup",
  "problem",
  "consequence",
  "inventory",
  "turn",
  "cliffhanger",
];

const BEAT_GUIDE = `
- hook: первые <= 2 секунды. Конфликт или угроза сразу,
  без вступления и без представления героя.
- open_loop: обещание, которое пока не раскрывается.
  Например: "но только если не совершите одну ошибку".
- setup: имя героя, место, исходные условия.
- problem: конкретная проблема с конкретными числами.
- consequence: следствие проблемы, которое рождает новую проблему.
- inventory: что есть у героя и чего не хватает.
- turn: поворот, меняющий расклад.
- cliffhanger: последняя сцена обрывается на новой угрозе.
`.trim();

async function readJson(filePath, fallback) {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function saveDebug(name, value) {
  try {
    await fs.mkdir(DEBUG_DIR, { recursive: true });
    const body =
      typeof value === "string"
        ? value
        : JSON.stringify(value, null, 2);
    await fs.writeFile(`${DEBUG_DIR}/${name}`, body);
  } catch (error) {
    console.error("Отладочный файл не сохранён:", error.message);
  }
}

function referenceNotes(analysis) {
  if (!analysis || typeof analysis !== "object") {
    return [
      "Хук: резкая угроза в первые 2 секунды.",
      "Темп: быстрый, смена плана каждые 2-4 секунды.",
      "Подача: обращение на вы, короткие рубленые фразы.",
    ].join("\n");
  }

  const lines = [];

  if (analysis.hook_description) {
    lines.push(
      `Хук референса: ${analysis.hook_description}` +
        (analysis.hook_strength
          ? ` (сила ${analysis.hook_strength})`
          : ""),
    );
  }

  if (analysis.pacing_notes) {
    lines.push(`Темп: ${analysis.pacing_notes}`);
  }

  if (analysis.estimated_cuts_per_10s) {
    lines.push(
      `Плотность монтажа: около ` +
        `${analysis.estimated_cuts_per_10s} смен плана за 10 секунд.`,
    );
  }

  if (analysis.visual_style) {
    lines.push(`Визуальный стиль: ${analysis.visual_style}`);
  }

  const techniques = Array.isArray(analysis.techniques_detected)
    ? analysis.techniques_detected.filter(Boolean)
    : [];

  if (techniques.length) {
    lines.push(`Приёмы референса: ${techniques.join(", ")}`);
  }

  if (analysis.notes_for_scriptwriter) {
    lines.push(`Заметка: ${analysis.notes_for_scriptwriter}`);
  }

  return lines.length
    ? lines.join("\n")
    : "Референс не дал полезных деталей, пиши по жанру канала.";
}

function hookBankNote(hookBank) {
  if (!Array.isArray(hookBank) || hookBank.length === 0) {
    return "Банк пуст. Это одно из первых видео канала.";
  }

  const list = hookBank
    .slice(-8)
    .map(
      (item, index) =>
        `${index + 1}. Хук: "${item.hook}" | ` +
        `Развязка: ${item.ending_type || "неизвестно"}`,
    )
    .join("\n");

  return [
    "Хуки и развязки прошлых одобренных видео канала:",
    list,
    "",
    "Это ЗАПРЕТ НА ПОВТОР, а не образец.",
    "Новый сценарий обязан иметь другой тип хука",
    "и другой тип развязки.",
  ].join("\n");
}

const SCHEMA_BLOCK = `
{
  "title": "рабочее название",
  "total_estimated_seconds": число,
  "ending_type": "короткий тег развязки, например успел_спастись",
  "scenes": [
    {
      "scene_number": 1,
      "beat_role": "hook",
      "narration": "текст озвучки этой сцены",
      "sensory_details": ["деталь 1", "деталь 2"],
      "estimated_seconds": число,
      "tension_level": число от 0 до 8
    }
  ]
}
`.trim();

const COMMON_RULES = `
ЖЁСТКИЕ ТРЕБОВАНИЯ:
1. Сцен от ${MIN_SCENES} до ${MAX_SCENES}.
2. Общая длительность озвучки
   ${TARGET_MIN_SECONDS}-${TARGET_MAX_SECONDS} секунд.
   Это примерно 100-200 слов текста всего.
3. Первая сцена имеет beat_role "hook"
   и estimated_seconds не больше ${HOOK_MAX_SECONDS}.
4. В первых двух сценах обязана быть сцена
   с beat_role "open_loop".
5. Последняя сцена имеет beat_role "cliffhanger"
   и обрывается на новой угрозе, без морали и без вывода.
6. В каждой сцене массив sensory_details содержит
   минимум ${MIN_SENSORY} конкретные детали:
   звук, свет, запах, текстура, температура, предмет.
   "страшно" и "опасно" деталями НЕ считаются.
7. Используй конкретные числа: количество, расстояние,
   время, вес. Без них сценарий выглядит пустым.
8. Каждая сцена двигает историю. Сцена-описание запрещена.
9. Никаких штампов: "время уходит", "сердце бьётся быстрее",
   "знания спасают жизнь", "каждая секунда на счету".
10. Обращение на "вы" в хуке допустимо,
    дальше переходи к истории конкретного героя с именем.

РОЛИ БИТОВ:
${BEAT_GUIDE}

Ответь СТРОГО одним JSON-объектом без markdown:
${SCHEMA_BLOCK}
`.trim();

function buildVariantPrompt({
  worldBible,
  notes,
  bankNote,
  angle,
}) {
  return `
Ты сценарист коротких вертикальных видео для TikTok и Shorts.

МИР-БИБЛИЯ КАНАЛА (жёсткие рамки, нарушать нельзя):
${JSON.stringify(worldBible, null, 2)}

РИТМ И ХУК РЕФЕРЕНСА
(берём только темп и структуру, тема фиксирована миром-библией):
${notes}

${bankNote}

ТВОЙ УГОЛ ЗАХОДА НА ЭТОТ СЦЕНАРИЙ:
${angle}

${COMMON_RULES}
`.trim();
}

const ANGLE_A = `
Сделай упор на причинную цепочку.
Каждое решение героя рождает новую проблему:
решил одно, сломалось другое.
Зритель должен понимать, почему каждый шаг неизбежен.
`.trim();

const ANGLE_B = `
Сделай упор на сенсорное присутствие и конкретику.
Зритель должен слышать, видеть и чувствовать сцену:
звуки, свет, температура, вес предметов, точные числа.
Напряжение растёт через детали, а не через слова об опасности.
`.trim();

function buildMergePrompt({
  worldBible,
  notes,
  bankNote,
  variantA,
  variantB,
}) {
  return `
Ты главный редактор. Перед тобой два черновика сценария
одного видео, написанные разными сценаристами.

МИР-БИБЛИЯ КАНАЛА:
${JSON.stringify(worldBible, null, 2)}

РИТМ РЕФЕРЕНСА:
${notes}

${bankNote}

ЧЕРНОВИК A (сильная причинная цепочка):
${JSON.stringify(variantA, null, 2)}

ЧЕРНОВИК B (сильная сенсорная детализация):
${JSON.stringify(variantB, null, 2)}

ЗАДАЧА: не выбирай победителя.
Собери ОДИН цельный сценарий, который берёт
логику причин из A и плотность деталей из B.
Результат обязан быть сильнее каждого черновика
по отдельности: более связный, более конкретный,
с более резким хуком и более злым обрывом в конце.

Убери всё, что повторяется между черновиками.
Убери всё, что не двигает историю.

${COMMON_RULES}
`.trim();
}// engine/steps/write.mjs — ЧАСТЬ 2/2

function countWords(text) {
  return String(text || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .length;
}

function cleanString(value, maxLength = 500) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function clamp(value, min, max, fallback) {
  const number = Number(value);

  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function uniqueStrings(values, maxItems = 6) {
  if (!Array.isArray(values)) return [];

  return [
    ...new Set(
      values
        .map((value) => cleanString(value, 120))
        .filter((value) => value.length >= 3),
    ),
  ].slice(0, maxItems);
}

function basicScriptShape(value) {
  return Boolean(
    value &&
      typeof value === "object" &&
      typeof
