// engine/steps/critic.mjs
// Строгий критик сценария. Референс не видит.
// Исправленный сценарий всегда проверяется повторно.
// Никакого принудительного approved на последней попытке.

import fs from "node:fs/promises";
import { pathToFileURL } from "node:url";
import {
  callGemini,
  callGroq,
  validateScriptShape,
} from "../lib/llm.mjs";
import {
  updateProgress,
  failProgress,
} from "../lib/telegram.mjs";

const SCRIPT_PATH = "engine/tmp/script.json";
const VERDICT_PATH = "engine/tmp/critic-verdict.json";
const HOOK_BANK_PATH = "engine/state/hook-bank.json";

const WORLD_BIBLE_PATH =
  process.env.WORLD_BIBLE_PATH ||
  "engine/world-bibles/survival_01.json";

const MAX_ATTEMPTS = 3;
const MAX_HOOKS = 20;
const HOOK_MAX_WORDS = 12;

const VALID_ROLES = new Set([
  "hook",
  "open_loop",
  "setup",
  "problem",
  "consequence",
  "inventory",
  "turn",
  "cliffhanger",
]);

const CLICHES = [
  "время уходит",
  "время на исходе",
  "сердце бьется быстрее",
  "сердце билось быстрее",
  "кровь застыла",
  "мурашки по коже",
  "знания спасают жизнь",
  "это может спасти вам жизнь",
  "судьба распорядилась иначе",
  "вы не поверите",
  "никто не ожидал",
  "не веря своим глазам",
  "холодный пот",
  "смертельная опасность",
  "роковая ошибка",
  "последний шанс",
  "страшная правда",
  "шокирующая правда",
  "главное не паниковать",
  "каждая секунда на счету",
  "на волоске от смерти",
];

async function readJson(filePath, fallback = null) {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

async function writeJson(filePath, value) {
  await fs.mkdir(filePath.split("/").slice(0, -1).join("/"), {
    recursive: true,
  });

  await fs.writeFile(filePath, JSON.stringify(value, null, 2));
}

function clean(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^a-zа-я0-9\s]/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function words(value) {
  return clean(value)
    .split(" ")
    .filter((word) => word.length > 2);
}

function similarity(left, right) {
  const a = new Set(words(left));
  const b = new Set(words(right));

  if (!a.size || !b.size) return 0;

  let common = 0;

  for (const word of a) {
    if (b.has(word)) common += 1;
  }

  return common / (a.size + b.size - common);
}

function issue({ scene = null, category, severity, complaint }) {
  return {
    scene_number: scene,
    category,
    severity,
    complaint,
  };
}

function deterministicIssues(script, hookBank) {
  const found = [];
  const scenes = script?.scenes;

  if (!Array.isArray(scenes) || scenes.length < 5) {
    return [
      issue({
        category: "structure",
        severity: "critical",
        complaint: "Нужно минимум 5 сцен.",
      }),
    ];
  }

  if (scenes.length > 12) {
    found.push(
      issue({
        category: "pacing",
        severity: "critical",
        complaint: "Больше 12 сцен: история раздроблена.",
      }),
    );
  }

  const first = scenes[0];
  const last = scenes.at(-1);

  if (first.beat_role !== "hook") {
    found.push(
      issue({
        scene: 1,
        category: "retention",
        severity: "critical",
        complaint: "Первая сцена не является hook.",
      }),
    );
  }

  if (Number(first.estimated_seconds) > 2) {
    found.push(
      issue({
        scene: 1,
        category: "retention",
        severity: "critical",
        complaint: "Хук длиннее 2 секунд.",
      }),
    );
  }

  const hookWordCount = words(first.narration).length;

  if (hookWordCount > HOOK_MAX_WORDS) {
    found.push(
      issue({
        scene: 1,
        category: "retention",
        severity: "critical",
        complaint:
          `В хуке ${hookWordCount} значимых слов, максимум ${HOOK_MAX_WORDS}. ` +
          "Сожми первую фразу до короткого удара.",
      }),
    );
  }

  const earlyLoop = scenes
    .slice(0, 2)
    .some((scene) => scene.beat_role === "open_loop");

  if (!earlyLoop) {
    found.push(
      issue({
        category: "retention",
        severity: "critical",
        complaint: "В первых двух сценах нет open_loop.",
      }),
    );
  }

  if (last.beat_role !== "cliffhanger") {
    found.push(
      issue({
        scene: scenes.length,
        category: "retention",
        severity: "critical",
        complaint: "Финал не является cliffhanger.",
      }),
    );
  }

  scenes.forEach((scene, index) => {
    const number = index + 1;
    const narration = clean(scene.narration);
    const details = Array.isArray(scene.sensory_details)
      ? scene.sensory_details.filter(Boolean)
      : [];

    if (!VALID_ROLES.has(scene.beat_role)) {
      found.push(
        issue({
          scene: number,
          category: "structure",
          severity: "critical",
          complaint: `Неизвестная роль: ${scene.beat_role}.`,
        }),
      );
    }

    if (!narration) {
      found.push(
        issue({
          scene: number,
          category: "logic",
          severity: "critical",
          complaint: "Пустой текст озвучки.",
        }),
      );
    }

    if (details.length < 2) {
      found.push(
        issue({
          scene: number,
          category: "detail",
          severity: "critical",
          complaint: "Меньше двух сенсорных деталей.",
        }),
      );
    }

    for (const phrase of CLICHES) {
      if (narration.includes(clean(phrase))) {
        found.push(
          issue({
            scene: number,
            category: "cliche",
            severity: "critical",
            complaint: `Штампованная фраза: «${phrase}».`,
          }),
        );
      }
    }
  });

  const duration = scenes.reduce(
    (sum, scene) => sum + (Number(scene.estimated_seconds) || 0),
    0,
  );

  if (duration < 40 || duration > 80) {
    found.push(
      issue({
        category: "pacing",
        severity: "critical",
        complaint:
          `Плановая длина ${duration.toFixed(1)} сек, ` +
          "нужна длина 40–80 сек.",
      }),
    );
  }

  const hook = first.narration || "";

  for (const saved of hookBank.slice(-10)) {
    const score = similarity(hook, saved.hook);

    if (score >= 0.58) {
      found.push(
        issue({
          scene: 1,
          category: "originality",
          severity: "critical",
          complaint:
            `Хук слишком похож на прошлый ` +
            `(${Math.round(score * 100)}%).`,
        }),
      );
      break;
    }
  }

  return found;
}

function buildPrompt({ worldBible, script, hookBank, automaticIssues }) {
  return `
Ты строгий критик-редактор сюжетных вертикальных видео.
Ты НЕ видишь референс и не должен с ним сравнивать.
Проверяй только качество и внутреннюю логику сценария.

МИР-БИБЛИЯ:
${JSON.stringify(worldBible, null, 2)}

ПРОШЛЫЕ ХУКИ И РАЗВЯЗКИ, КОТОРЫЕ НЕЛЬЗЯ ПОВТОРЯТЬ:
${JSON.stringify(hookBank.slice(-10), null, 2)}

СЦЕНАРИЙ:
${JSON.stringify(script, null, 2)}

ПРОБЛЕМЫ, НАЙДЕННЫЕ ОБЫЧНЫМ КОДОМ:
${JSON.stringify(automaticIssues, null, 2)}

ПРОВЕРЬ ПЯТЬ НАПРАВЛЕНИЙ:
1. Мир: physics_rules, allowed и disallowed.
2. Визуальное действие: в каждой сцене должно происходить
   наблюдаемое изменение, а не только описание состояния.
3. Клише и расплывчатые формулировки.
4. Удержание и логика: хук, open_loop, причинная цепочка,
   рост напряжения, отсутствие противоречий, cliffhanger.
5. Оригинальность и конкретика относительно банка.

ВАЖНО ПРО ХУК:
- Хук — это только первая фраза первой сцены, не весь ролик.
- Он должен быть коротким ударом, максимум ${HOOK_MAX_WORDS} значимых слов.
- Это ограничение не относится к остальным фразам ролика.

Если есть хотя бы одна critical-проблема:
- verdict должен быть rejected;
- верни исправленный сценарий в corrected_script;
- сохрани основной сюжет, но реально устрани все проблемы.

Если critical-проблем нет:
- verdict должен быть approved;
- corrected_script должен быть null.

Ответь одним JSON:
{
  "verdict": "approved или rejected",
  "overall_score": 1,
  "issues": [
    {
      "scene_number": null,
      "category": "world_rules|motion|cliche|pacing|logic|retention|originality|detail",
      "severity": "critical|minor",
      "complaint": "конкретная проблема"
    }
  ],
  "ending_type": "короткий тег развязки",
  "scene_complexity": [
    {
      "scene_number": 1,
      "complexity": "simple|medium|complex",
      "render_notes": "что потребует внимания при анимации"
    }
  ],
  "corrected_script": null
}
`.trim();
}

function validCriticResponse(value) {
  return Boolean(
    value &&
      typeof value === "object" &&
      ["approved", "rejected"].includes(value.verdict) &&
      Array.isArray(value.issues) &&
      Array.isArray(value.scene_complexity),
  );
}

async function callCritic(options) {
  const request = {
    step: `critic_${options.attempt}`,
    temperature: 0.25,
    maxTokens: 12_000,
    json: true,
    validate: validCriticResponse,
    system:
      "Ты строгий редактор. Не одобряй сценарий из вежливости.",
    prompt: buildPrompt(options),
  };

  try {
    return (await callGemini(request)).data;
  } catch (error) {
    console.error(
      "Gemini-критик недоступен, резервный Groq:",
      error.message,
    );

    return (
      await callGroq({
        ...request,
        step: `critic_${options.attempt}_groq`,
      })
    ).data;
  }
}

function correctedScriptValid(value) {
  return (
    validateScriptShape(value) &&
    value.scenes.length >= 5 &&
    value.scenes.every(
      (scene) =>
        VALID_ROLES.has(scene.beat_role) &&
        Array.isArray(scene.sensory_details) &&
        scene.sensory_details.length >= 2 &&
        Number(scene.estimated_seconds) > 0,
    )
  );
}

async function saveApprovedHook(script, verdict) {
  const bank = await readJson(HOOK_BANK_PATH, []);
  const safeBank = Array.isArray(bank) ? bank : [];

  safeBank.push({
    title: script.title,
    hook: script.scenes[0].narration,
    ending_type:
      verdict.ending_type ||
      script.ending_type ||
      "неизвестно",
    saved_at: new Date().toISOString(),
  });

  await writeJson(HOOK_BANK_PATH, safeBank.slice(-MAX_HOOKS));
}

export async function criticScript() {
  const worldBible = await readJson(WORLD_BIBLE_PATH, null);
  let script = await readJson(SCRIPT_PATH, null);
  const hookBank = await readJson(HOOK_BANK_PATH, []);

  if (!worldBible || !script) {
    throw new Error("Не найдена мир-библия или script.json.");
  }

  const history = [];
  let finalVerdict = null;
  let approved = false;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    await updateProgress(
      70 + attempt,
      attempt === 1
        ? "Критик проверяет сценарий..."
        : `Проверяю исправление ${attempt}/${MAX_ATTEMPTS}...`,
    );

    const automaticIssues = deterministicIssues(
      script,
      Array.isArray(hookBank) ? hookBank : [],
    );

    const verdict = await callCritic({
      worldBible,
      script,
      hookBank: Array.isArray(hookBank) ? hookBank : [],
      automaticIssues,
      attempt,
    });

    const modelIssues = Array.isArray(verdict.issues) ? verdict.issues : [];
    const allIssues = [...automaticIssues, ...modelIssues];

    const critical = allIssues.some((item) => item.severity === "critical");

    finalVerdict = {
      verdict:
        verdict.verdict === "approved" && !critical
          ? "approved"
          : "rejected",
      overall_score: Number(verdict.overall_score) || 0,
      issues: allIssues,
      ending_type:
        verdict.ending_type ||
        script.ending_type ||
        "неизвестно",
      scene_complexity: verdict.scene_complexity || [],
    };

    history.push({
      attempt,
      verdict: finalVerdict.verdict,
      score: finalVerdict.overall_score,
      critical_issues: allIssues.filter((item) => item.severity === "critical")
        .length,
    });

    if (finalVerdict.verdict === "approved") {
      approved = true;
      break;
    }

    if (attempt < MAX_ATTEMPTS && correctedScriptValid(verdict.corrected_script)) {
      script = verdict.corrected_script;
      await writeJson(SCRIPT_PATH, script);
      continue;
    }

    break;
  }

  const output = {
    schema_version: "2.1",
    ...finalVerdict,
    history,
    approved_at: approved ? new Date().toISOString() : null,
  };

  await writeJson(VERDICT_PATH, output);

  if (!approved) {
    const complaints = output.issues
      .filter((item) => item.severity === "critical")
      .slice(0, 5)
      .map(
        (item) =>
          `• ${item.scene_number ? `Сцена ${item.scene_number}: ` : ""}` +
          item.complaint,
      )
      .join("\n");

    await failProgress(
      `Сценарий честно отклонён после ${history.length} проверок.\n\n` +
        (complaints || "Критические проблемы не сняты."),
    );

    return false;
  }

  await saveApprovedHook(script, finalVerdict);

  await updateProgress(
    76,
    `Критик одобрил сценарий: ${finalVerdict.overall_score}/10. Перехожу к озвучке...`,
  );

  console.log(
    "Критик: approved.",
    "Оценка:",
    finalVerdict.overall_score,
    "Попыток:",
    history.length,
  );

  return true;
}

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  criticScript()
    .then((approved) => {
      if (!approved) process.exitCode = 2;
    })
    .catch(async (error) => {
      console.error(error);
      await failProgress(`Критик остановлен:\n${error.message}`);
      process.exitCode = 1;
    });
}
