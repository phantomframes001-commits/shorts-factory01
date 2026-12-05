// engine/steps/write.mjs
// Сценарист: Gemini создаёт вариант A, Groq создаёт вариант B,
// Gemini объединяет их и исправляет структурные ошибки.
// Самостоятельно запускается только при прямом вызове файла.

import fs from "node:fs/promises";
import { pathToFileURL } from "node:url";
import {
  callGemini,
  callGroq,
} from "../lib/llm.mjs";
import {
  updateProgress,
  failProgress,
} from "../lib/telegram.mjs";

const WORLD_BIBLE_PATH =
  process.env.WORLD_BIBLE_PATH ||
  "engine/world-bibles/survival_01.json";

const ANALYSIS_PATH = "engine/tmp/analysis.json";
const HOOK_BANK_PATH = "engine/state/hook-bank.json";
const OUTPUT_PATH = "engine/tmp/script.json";
const DEBUG_DIR = "engine/tmp/debug";

const TARGET_MIN_SECONDS =
  Number(process.env.TARGET_MIN_SECONDS) || 40;

const TARGET_MAX_SECONDS =
  Number(process.env.TARGET_MAX_SECONDS) || 80;

const MIN_SCENES = 5;
const MAX_SCENES = 12;
const MIN_SENSORY_DETAILS = 2;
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
hook:
- первая сцена;
- максимум 2 секунды;
- конфликт, опасность или невозможное условие сразу;
- без вступления и представления героя.

open_loop:
- появляется не позже второй сцены;
- обещает важный ответ или опасность;
- не раскрывается сразу.

setup:
- конкретный герой, место и исходные условия.

problem:
- конкретная проблема с числом, сроком или ограничением.

consequence:
- следствие предыдущего решения;
- решённая проблема должна создавать следующую.

inventory:
- что есть у героя, чего не хватает и что можно потерять.

turn:
- новое обстоятельство меняет расклад.

cliffhanger:
- последняя сцена;
- новая угроза или открытие;
- резкий обрыв без морали и вывода.
`.trim();

const OUTPUT_SCHEMA = `
{
  "title": "рабочее название",
  "total_estimated_seconds": 60,
  "ending_type": "короткий_тег_развязки",
  "scenes": [
    {
      "scene_number": 1,
      "beat_role": "hook",
      "narration": "текст озвучки",
      "sensory_details": [
        "конкретная видимая или слышимая деталь",
        "вторая конкретная деталь"
      ],
      "estimated_seconds": 2,
      "tension_level": 5
    }
  ]
}
`.trim();

const COMMON_RULES = `
ЖЁСТКИЕ ТРЕБОВАНИЯ:

1. От ${MIN_SCENES} до ${MAX_SCENES} сцен.
2. Общая длительность: ${TARGET_MIN_SECONDS}-${TARGET_MAX_SECONDS} секунд.
3. Первая сцена имеет beat_role "hook".
4. Хук длится не больше ${HOOK_MAX_SECONDS} секунд.
5. Хук содержит максимум 8 коротких слов.
6. В первых двух сценах есть open_loop.
7. Последняя сцена имеет beat_role "cliffhanger".
8. В каждой сцене минимум ${MIN_SENSORY_DETAILS} сенсорные детали.
9. Сенсорные детали должны быть конкретными:
   свет, звук, температура, текстура, запах, предмет или движение.
10. Слова "опасно", "страшно" и "напряжённо" не считаются деталями.
11. Используй конкретные числа: время, расстояние, количество или вес.
12. Каждая сцена меняет ситуацию. Пустые описания запрещены.
13. Каждое решение героя создаёт новое последствие.
14. Не используй мораль, объяснение урока или итоговый совет.
15. Не используй штампы:
   "время уходит",
   "сердце бьётся быстрее",
   "каждая секунда на счету",
   "знания спасают жизнь",
   "вы не поверите, что было дальше".
16. Референс влияет только на ритм и тип хука.
17. Нельзя копировать тему, героев или события референса.
18. Ответ должен быть одним JSON-объектом без markdown.

РОЛИ БИТОВ:
${BEAT_GUIDE}

ФОРМАТ:
${OUTPUT_SCHEMA}
`.trim();

const ANGLE_A = `
Создай сценарий с максимально сильной причинной цепочкой.
Каждое действие героя должно менять ситуацию.
Каждое решение должно создавать новую проблему.
Зритель должен понимать, почему события неизбежно ведут друг к другу.
`.trim();

const ANGLE_B = `
Создай независимый вариант с максимальным эффектом присутствия.
Используй свет, звук, температуру, текстуры, движение и точные числа.
Напряжение создавай конкретными наблюдаемыми деталями,
а не словами о страхе и опасности.
`.trim();

async function readJson(filePath, fallback) {
  try {
    return JSON.parse(
      await fs.readFile(filePath, "utf8"),
    );
  } catch {
    return fallback;
  }
}

async function writeJson(filePath, value) {
  await fs.mkdir(
    filePath.split("/").slice(0, -1).join("/"),
    { recursive: true },
  );

  await fs.writeFile(
    filePath,
    JSON.stringify(value, null, 2),
  );
}

async function saveDebug(fileName, value) {
  try {
    await fs.mkdir(DEBUG_DIR, {
      recursive: true,
    });

    await fs.writeFile(
      `${DEBUG_DIR}/${fileName}`,
      typeof value === "string"
        ? value
        : JSON.stringify(value, null, 2),
    );
  } catch (error) {
    console.error(
      "Отладочный файл не сохранён:",
      error.message,
    );
  }
}

function referenceNotes(analysis) {
  if (!analysis || typeof analysis !== "object") {
    return [
      "Хук: резкая угроза в первые 2 секунды.",
      "Темп: новый визуальный или сюжетный импульс каждые 2-4 секунды.",
      "Референс не определён, не копируй никакую конкретную тему.",
    ].join("\n");
  }

  const lines = [];

  if (analysis.hook_description) {
    lines.push(
      `Хук: ${analysis.hook_description}`,
    );
  }

  if (analysis.hook_strength) {
    lines.push(
      `Сила хука: ${analysis.hook_strength}`,
    );
  }

  if (analysis.pacing_notes) {
    lines.push(
      `Темп: ${analysis.pacing_notes}`,
    );
  }

  if (analysis.estimated_cuts_per_10s) {
    lines.push(
      `Монтаж: примерно ${analysis.estimated_cuts_per_10s} ` +
        "смен плана за 10 секунд.",
    );
  }

  if (analysis.visual_style) {
    lines.push(
      `Стиль подачи: ${analysis.visual_style}`,
    );
  }

  if (
    Array.isArray(analysis.techniques_detected) &&
    analysis.techniques_detected.length
  ) {
    lines.push(
      `Приёмы: ${analysis.techniques_detected.join(", ")}`,
    );
  }

  if (analysis.notes_for_scriptwriter) {
    lines.push(
      `Заметки сценаристу: ${analysis.notes_for_scriptwriter}`,
    );
  }

  return lines.length
    ? lines.join("\n")
    : "Полезных заметок из референса нет.";
}

function hookBankNote(hookBank) {
  if (
    !Array.isArray(hookBank) ||
    hookBank.length === 0
  ) {
    return "Банк прошлых сценариев пуст.";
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
    "ПРОШЛЫЕ ОДОБРЕННЫЕ ХУКИ И РАЗВЯЗКИ:",
    list,
    "",
    "Это список запрещённых повторов.",
    "Не копируй их формулировку, структуру или тип развязки.",
  ].join("\n");
}

function buildVariantPrompt({
  worldBible,
  notes,
  bankNote,
  angle,
}) {
  return `
Ты профессиональный сценарист вертикальных сюжетных видео.

МИР-БИБЛИЯ КАНАЛА:
${JSON.stringify(worldBible, null, 2)}

РИТМ РЕФЕРЕНСА:
${notes}

${bankNote}

ТВОЙ ТВОРЧЕСКИЙ УГОЛ:
${angle}

${COMMON_RULES}
`.trim();
}

function buildMergePrompt({
  worldBible,
  notes,
  bankNote,
  variantA,
  variantB,
}) {
  return `
Ты главный редактор вертикальных сюжетных видео.

МИР-БИБЛИЯ:
${JSON.stringify(worldBible, null, 2)}

РИТМ РЕФЕРЕНСА:
${notes}

${bankNote}

ВАРИАНТ A:
${JSON.stringify(variantA, null, 2)}

ВАРИАНТ B:
${JSON.stringify(variantB, null, 2)}

Создай один цельный сценарий.

Возьми:
- причинную цепочку из варианта A;
- сенсорную конкретику из варианта B;
- сильнейший хук;
- наиболее напряжённую развязку.

Не склеивай варианты механически.
Удали повторы и сцены, которые не меняют ситуацию.
Сохрани один сюжет, одного главного героя и непрерывную логику.

${COMMON_RULES}
`.trim();
}function cleanString(value, maxLength = 1000) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function countWords(value) {
  return cleanString(value)
    .split(/\s+/)
    .filter(Boolean)
    .length;
}

function clamp(value, min, max, fallback) {
  const number = Number(value);

  if (!Number.isFinite(number)) {
    return fallback;
  }

  return Math.min(
    max,
    Math.max(min, number),
  );
}

function uniqueStrings(values, maximum = 6) {
  if (!Array.isArray(values)) {
    return [];
  }

  return [
    ...new Set(
      values
        .map((value) =>
          cleanString(value, 140),
        )
        .filter((value) => value.length >= 3),
    ),
  ].slice(0, maximum);
}

function validBasicShape(value) {
  return Boolean(
    value &&
      typeof value === "object" &&
      typeof value.title === "string" &&
      Array.isArray(value.scenes) &&
      value.scenes.length >= MIN_SCENES,
  );
}

function fallbackRole(index, total) {
  if (index === 0) return "hook";
  if (index === 1) return "open_loop";
  if (index === 2) return "setup";
  if (index === total - 1) {
    return "cliffhanger";
  }

  if (index === total - 2) {
    return "turn";
  }

  return index % 2 === 0
    ? "problem"
    : "consequence";
}

function normalizeScene(
  rawScene,
  index,
  total,
) {
  const rawRole = cleanString(
    rawScene?.beat_role,
    40,
  );

  return {
    scene_number: index + 1,
    beat_role: BEAT_ROLES.includes(rawRole)
      ? rawRole
      : fallbackRole(index, total),
    narration: cleanString(
      rawScene?.narration,
      1200,
    ),
    sensory_details: uniqueStrings(
      rawScene?.sensory_details,
    ),
    estimated_seconds: clamp(
      rawScene?.estimated_seconds,
      0.5,
      20,
      index === 0 ? 2 : 6,
    ),
    tension_level: Math.round(
      clamp(
        rawScene?.tension_level,
        0,
        8,
        4,
      ),
    ),
  };
}

function normalizeScript(rawScript) {
  const rawScenes = Array.isArray(
    rawScript?.scenes,
  )
    ? rawScript.scenes.slice(0, MAX_SCENES)
    : [];

  const scenes = rawScenes.map(
    (scene, index) =>
      normalizeScene(
        scene,
        index,
        rawScenes.length,
      ),
  );

  if (scenes.length) {
    scenes[0].beat_role = "hook";
    scenes[0].estimated_seconds = Math.min(
      scenes[0].estimated_seconds,
      HOOK_MAX_SECONDS,
    );

    const hasEarlyLoop = scenes
      .slice(0, 2)
      .some(
        (scene) =>
          scene.beat_role === "open_loop",
      );

    if (
      scenes.length > 1 &&
      !hasEarlyLoop
    ) {
      scenes[1].beat_role = "open_loop";
    }

    scenes.at(-1).beat_role =
      "cliffhanger";
  }

  const totalSeconds = scenes.reduce(
    (sum, scene) =>
      sum + scene.estimated_seconds,
    0,
  );

  return {
    title:
      cleanString(rawScript?.title, 120) ||
      "Без названия",
    total_estimated_seconds:
      Math.round(totalSeconds * 10) / 10,
    ending_type:
      cleanString(
        rawScript?.ending_type,
        80,
      ) || "неизвестно",
    scenes,
  };
}

function collectProblems(script) {
  const problems = [];

  if (!validBasicShape(script)) {
    return [
      `Сцен должно быть минимум ${MIN_SCENES}.`,
    ];
  }

  const scenes = script.scenes;
  const first = scenes[0];
  const last = scenes.at(-1);

  if (scenes.length > MAX_SCENES) {
    problems.push(
      `Сцен больше максимума ${MAX_SCENES}.`,
    );
  }

  if (first.beat_role !== "hook") {
    problems.push(
      "Первая сцена не является hook.",
    );
  }

  if (
    Number(first.estimated_seconds) >
    HOOK_MAX_SECONDS
  ) {
    problems.push(
      `Хук длиннее ${HOOK_MAX_SECONDS} секунд.`,
    );
  }

  if (countWords(first.narration) > 8) {
    problems.push(
      "В хуке больше 8 слов.",
    );
  }

  const hasEarlyLoop = scenes
    .slice(0, 2)
    .some(
      (scene) =>
        scene.beat_role === "open_loop",
    );

  if (!hasEarlyLoop) {
    problems.push(
      "В первых двух сценах нет open_loop.",
    );
  }

  if (last.beat_role !== "cliffhanger") {
    problems.push(
      "Последняя сцена не является cliffhanger.",
    );
  }

  scenes.forEach((scene, index) => {
    const number = index + 1;

    if (!scene.narration) {
      problems.push(
        `Сцена ${number}: пустая озвучка.`,
      );
    }

    if (
      !BEAT_ROLES.includes(scene.beat_role)
    ) {
      problems.push(
        `Сцена ${number}: неизвестная роль.`,
      );
    }

    if (
      !Array.isArray(
        scene.sensory_details,
      ) ||
      scene.sensory_details.length <
        MIN_SENSORY_DETAILS
    ) {
      problems.push(
        `Сцена ${number}: меньше двух ` +
          "сенсорных деталей.",
      );
    }

    if (
      !Number.isFinite(
        Number(scene.estimated_seconds),
      ) ||
      Number(scene.estimated_seconds) <= 0
    ) {
      problems.push(
        `Сцена ${number}: неверная длительность.`,
      );
    }
  });

  const totalSeconds = scenes.reduce(
    (sum, scene) =>
      sum +
      (Number(scene.estimated_seconds) || 0),
    0,
  );

  if (
    totalSeconds < TARGET_MIN_SECONDS ||
    totalSeconds > TARGET_MAX_SECONDS
  ) {
    problems.push(
      `Длительность ${totalSeconds.toFixed(1)} сек. ` +
        `Нужно ${TARGET_MIN_SECONDS}-${TARGET_MAX_SECONDS} сек.`,
    );
  }

  const totalWords = scenes.reduce(
    (sum, scene) =>
      sum + countWords(scene.narration),
    0,
  );

  if (totalWords < 90) {
    problems.push(
      `Текста слишком мало: ${totalWords} слов.`,
    );
  }

  if (totalWords > 210) {
    problems.push(
      `Текста слишком много: ${totalWords} слов.`,
    );
  }

  return problems;
}

function buildRepairPrompt({
  script,
  problems,
  worldBible,
  bankNote,
}) {
  return `
Ты финальный редактор вертикального сюжетного видео.

МИР-БИБЛИЯ:
${JSON.stringify(worldBible, null, 2)}

${bankNote}

ТЕКУЩИЙ СЦЕНАРИЙ:
${JSON.stringify(script, null, 2)}

АВТОМАТИЧЕСКАЯ ПРОВЕРКА НАШЛА ОШИБКИ:
${problems
  .map((problem) => `- ${problem}`)
  .join("\n")}

Исправь все перечисленные ошибки.
Сохрани основной сюжет, героя, причинную цепочку и сильные детали.
Не добавляй мораль или вывод.
Верни полный исправленный сценарий.

${COMMON_RULES}
`.trim();
}

async function generateVariantA(context) {
  await updateProgress(
    52,
    "Сценарист A строит причинную цепочку...",
  );

  const result = await callGemini({
    step: "write_variant_a",
    temperature: 0.9,
    maxTokens: 8192,
    json: true,
    validate: validBasicShape,
    system:
      "Пиши один цельный сценарий. " +
      "Не объясняй ответ.",
    prompt: buildVariantPrompt({
      ...context,
      angle: ANGLE_A,
    }),
  });

  await saveDebug(
    "script-variant-a.json",
    result.data,
  );

  return result.data;
}

async function generateVariantB(context) {
  await updateProgress(
    57,
    "Сценарист B усиливает детали...",
  );

  const options = {
    step: "write_variant_b",
    temperature: 0.95,
    maxTokens: 8192,
    json: true,
    validate: validBasicShape,
    system:
      "Создай независимый конкретный сценарий. " +
      "Не объясняй ответ.",
    prompt: buildVariantPrompt({
      ...context,
      angle: ANGLE_B,
    }),
  };

  try {
    const result = await callGroq(options);

    await saveDebug(
      "script-variant-b.json",
      result.data,
    );

    return result.data;
  } catch (error) {
    console.error(
      "Groq не создал вариант B. " +
        "Использую резервный Gemini:",
      error.message,
    );

    const fallback = await callGemini({
      ...options,
      step: "write_variant_b_fallback",
    });

    await saveDebug(
      "script-variant-b.json",
      fallback.data,
    );

    return fallback.data;
  }
}

async function mergeVariants({
  worldBible,
  notes,
  bankNote,
  variantA,
  variantB,
}) {
  await updateProgress(
    62,
    "Главный редактор объединяет варианты...",
  );

  const result = await callGemini({
    step: "write_merge",
    temperature: 0.65,
    maxTokens: 10000,
    json: true,
    validate: validBasicShape,
    system:
      "Собери один цельный сценарий. " +
      "Не склеивай черновики механически.",
    prompt: buildMergePrompt({
      worldBible,
      notes,
      bankNote,
      variantA,
      variantB,
    }),
  });

  return normalizeScript(result.data);
}

async function repairIfNeeded({
  script,
  worldBible,
  bankNote,
}) {
  let current = script;

  for (
    let attempt = 1;
    attempt <= 2;
    attempt += 1
  ) {
    const problems =
      collectProblems(current);

    if (!problems.length) {
      return current;
    }

    await saveDebug(
      `script-validation-${attempt}.json`,
      {
        problems,
        script: current,
      },
    );

    await updateProgress(
      65,
      `Исправляю структуру сценария ` +
        `(${attempt}/2)...`,
    );

    const result = await callGemini({
      step: `write_repair_${attempt}`,
      temperature: 0.4,
      maxTokens: 10000,
      json: true,
      validate: validBasicShape,
      system:
        "Исправь перечисленные ошибки и " +
        "верни полный JSON.",
      prompt: buildRepairPrompt({
        script: current,
        problems,
        worldBible,
        bankNote,
      }),
    });

    current = normalizeScript(
      result.data,
    );
  }

  const remaining =
    collectProblems(current);

  if (remaining.length) {
    throw new Error(
      "Сценарий не прошёл проверку:\n" +
        remaining.join("\n"),
    );
  }

  return current;
}

export async function writeScript() {
  const worldBible = await readJson(
    WORLD_BIBLE_PATH,
    null,
  );

  if (!worldBible) {
    throw new Error(
      `Не найдена мир-библия: ${WORLD_BIBLE_PATH}`,
    );
  }

  const analysis = await readJson(
    ANALYSIS_PATH,
    {},
  );

  const hookBank = await readJson(
    HOOK_BANK_PATH,
    [],
  );

  const context = {
    worldBible,
    notes: referenceNotes(analysis),
    bankNote: hookBankNote(hookBank),
  };

  await fs.mkdir("engine/tmp", {
    recursive: true,
  });

  const variantA =
    await generateVariantA(context);

  const variantB =
    await generateVariantB(context);

  const merged = await mergeVariants({
    ...context,
    variantA,
    variantB,
  });

  const finalScript =
    await repairIfNeeded({
      script: merged,
      worldBible,
      bankNote: context.bankNote,
    });

  await writeJson(
    OUTPUT_PATH,
    finalScript,
  );

  await saveDebug(
    "script-final.json",
    finalScript,
  );

  await updateProgress(
    67,
    `Сценарий "${finalScript.title}" готов. ` +
      `Проверяю качество...`,
  );

  console.log(
    "Сценарист завершён:",
    finalScript.title,
    finalScript.total_estimated_seconds,
    "секунд,",
    finalScript.scenes.length,
    "сцен.",
  );

  return finalScript;
}

const isMain =
  process.argv[1] &&
  import.meta.url ===
    pathToFileURL(
      process.argv[1],
    ).href;

if (isMain) {
  writeScript().catch(
    async (error) => {
      console.error(error);

      await failProgress(
        `Сценарист остановлен:\n` +
          error.message,
      );

      process.exitCode = 1;
    },
  );
}
