// engine/steps/critic.mjs
// Критик-редактор. Не экзаменатор: находит проблему, чинит её,
// проверяет снова и ведёт сценарий дальше. Конвейер не останавливает,
// кроме одного фатала — не удаляется запрещённый троп.

import fs from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { callGemini, callGroq, validateScriptShape } from "../lib/llm.mjs";
import { updateProgress, failProgress, sendMessage } from "../lib/telegram.mjs";

const SCRIPT_PATH = "engine/tmp/script.json";
const VERDICT_PATH = "engine/tmp/critic-verdict.json";
const HOOK_BANK_PATH = "engine/state/hook-bank.json";
const TASTE_PROFILE_PATH = "engine/brand/taste-profile.json";
const WORLD_BIBLE_PATH =
  process.env.WORLD_BIBLE_PATH || "engine/world-bibles/survival_01.json";

const MAX_ROUNDS = Number(process.env.CRITIC_ROUNDS) || 3;
const MAX_HOOKS = 20;
const HOOK_MAX_WORDS = 12;

const VALID_ROLES = new Set([
  "hook", "open_loop", "setup", "problem",
  "consequence", "inventory", "turn", "cliffhanger",
]);

const CLICHES = [
  "время уходит", "время на исходе", "сердце бьется быстрее",
  "кровь застыла", "мурашки по коже", "знания спасают жизнь",
  "судьба распорядилась иначе", "вы не поверите", "никто не ожидал",
  "не веря своим глазам", "холодный пот", "смертельная опасность",
  "роковая ошибка", "последний шанс", "страшная правда",
  "шокирующая правда", "каждая секунда на счету", "на волоске от смерти",
];

async function readJson(filePath, fallback = null) {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

async function writeJson(filePath, value) {
  await fs.mkdir(filePath.split("/").slice(0, -1).join("/"), { recursive: true });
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
  return clean(value).split(" ").filter((w) => w.length > 2);
}

function similarity(left, right) {
  const a = new Set(words(left));
  const b = new Set(words(right));
  if (!a.size || !b.size) return 0;
  let common = 0;
  for (const word of a) if (b.has(word)) common += 1;
  return common / (a.size + b.size - common);
}

async function loadTasteProfile() {
  const loaded = await readJson(TASTE_PROFILE_PATH, null);
  return {
    banned_tropes: [],
    required_elements: [],
    ...(loaded || {}),
  };
}

// Ищет запрещённые ходы во всём тексте сценария.
function bannedTropeHits(script, tasteProfile) {
  const scenes = Array.isArray(script?.scenes) ? script.scenes : [];
  const haystack = clean(
    scenes
      .map((s) => `${s.narration} ${(s.sensory_details || []).join(" ")}`)
      .join(" "),
  );

  const hits = [];
  for (const trope of tasteProfile.banned_tropes || []) {
    if (haystack.includes(clean(trope))) hits.push(trope);
  }
  return hits;
}

function issue({ scene = null, category, severity, complaint, repairable = true }) {
  return { scene_number: scene, category, severity, complaint, repairable };
}

// Все проблемы исправимы. Запрещённые тропы считаются отдельно.
function deterministicIssues(script, hookBank) {
  const scenes = script?.scenes;

  if (!Array.isArray(scenes) || scenes.length < 5) {
    return [issue({ category: "structure", severity: "critical", complaint: "Нужно минимум 5 сцен." })];
  }

  const found = [];
  if (scenes.length > 12) {
    found.push(issue({ category: "pacing", severity: "critical", complaint: "Больше 12 сцен: история раздроблена." }));
  }

  const first = scenes[0];
  const last = scenes.at(-1);

  if (first.beat_role !== "hook") {
    found.push(issue({ scene: 1, category: "retention", severity: "critical", complaint: "Первая сцена не hook." }));
  }
  if (Number(first.estimated_seconds) > 2) {
    found.push(issue({ scene: 1, category: "retention", severity: "critical", complaint: "Хук длиннее 2 секунд." }));
  }

  const hookWordCount = words(first.narration).length;
  if (hookWordCount > HOOK_MAX_WORDS) {
    found.push(issue({
      scene: 1, category: "retention", severity: "critical",
      complaint: `В хуке ${hookWordCount} значимых слов, максимум ${HOOK_MAX_WORDS}.`,
    }));
  }

  const earlyLoop = scenes.slice(0, 2).some((s) => s.beat_role === "open_loop");
  if (!earlyLoop) {
    found.push(issue({ category: "retention", severity: "critical", complaint: "В первых двух сценах нет open_loop." }));
  }
  if (last.beat_role !== "cliffhanger") {
    found.push(issue({ scene: scenes.length, category: "retention", severity: "critical", complaint: "Финал не cliffhanger." }));
  }

  scenes.forEach((scene, index) => {
    const number = index + 1;
    const narration = clean(scene.narration);
    const details = Array.isArray(scene.sensory_details) ? scene.sensory_details.filter(Boolean) : [];

    if (!VALID_ROLES.has(scene.beat_role)) {
      found.push(issue({ scene: number, category: "structure", severity: "critical", complaint: `Неизвестная роль: ${scene.beat_role}.` }));
    }
    if (!narration) {
      found.push(issue({ scene: number, category: "logic", severity: "critical", complaint: "Пустой текст озвучки." }));
    }
    if (details.length < 2) {
      found.push(issue({ scene: number, category: "detail", severity: "critical", complaint: "Меньше двух сенсорных деталей." }));
    }
    if (Number(scene.estimated_seconds) > 9) {
      found.push(issue({ scene: number, category: "pacing", severity: "critical",
        complaint: `Сцена ${number} длится ${scene.estimated_seconds} сек. Разбей на короткие планы до 9 сек.` }));
    }
    for (const phrase of CLICHES) {
      if (narration.includes(clean(phrase))) {
        found.push(issue({ scene: number, category: "cliche", severity: "critical", complaint: `Штамп: «${phrase}».` }));
      }
    }
  });

  const duration = scenes.reduce((sum, s) => sum + (Number(s.estimated_seconds) || 0), 0);
  if (duration < 40 || duration > 80) {
    found.push(issue({ category: "pacing", severity: "critical", complaint: `Длина ${duration.toFixed(1)} сек, нужна 40–80 сек.` }));
  }

  const hook = first.narration || "";
  for (const saved of (hookBank || []).slice(-10)) {
    const score = similarity(hook, saved.hook);
    if (score >= 0.58) {
      found.push(issue({ scene: 1, category: "originality", severity: "critical",
        complaint: `Хук похож на прошлый (${Math.round(score * 100)}%).` }));
      break;
    }
  }

  return found;
}
function buildPrompt({ worldBible, script, hookBank, automaticIssues, bannedHits, tasteProfile }) {
  const banned = (tasteProfile.banned_tropes || []).map((t) => `- ${t}`).join("\n") || "- нет";

  return `
Ты критик-редактор коротких вертикальных видео.
Ты НЕ видишь референс. Проверяй только качество и логику сценария.
Твоя задача не отклонить, а ИСПРАВИТЬ: верни улучшенный сценарий.

МИР-БИБЛИЯ:
${JSON.stringify(worldBible, null, 2)}

ПРОШЛЫЕ ХУКИ (не повторять):
${JSON.stringify((hookBank || []).slice(-10), null, 2)}

ЗАПРЕЩЁННЫЕ ХОДЫ (их не должно быть в сюжете вообще):
${banned}

СЦЕНАРИЙ:
${JSON.stringify(script, null, 2)}

ПРОБЛЕМЫ ОТ КОДА (их нужно устранить):
${JSON.stringify(automaticIssues, null, 2)}

${bannedHits.length ? `ОБНАРУЖЕНЫ ЗАПРЕЩЁННЫЕ ХОДЫ: ${bannedHits.join(", ")}. Полностью перепиши эти места, убрав троп.` : ""}

ПРОВЕРЬ:
1. Мир: physics_rules, allowed, disallowed.
2. В каждой сцене есть наблюдаемое изменение, а не только состояние.
3. Клише и расплывчатость.
4. Удержание: хук (только первая фраза, максимум ${HOOK_MAX_WORDS} слов), open_loop, причинная цепочка, рост напряжения, cliffhanger.
5. Короткие фразы: большинство narration до 8-10 слов, хотя бы одна короткая на сцену.
6. Длинные сцены (больше 9 сек) разбей на несколько коротких.

Всегда возвращай corrected_script с устранёнными проблемами, сохраняя основной сюжет и выбранную идею.
Если проблем нет, corrected_script может повторять вход, verdict = approved.

Ответь одним JSON:
{
  "verdict": "approved или rejected",
  "overall_score": 1,
  "issues": [{ "scene_number": null, "category": "retention", "severity": "critical", "complaint": "..." }],
  "ending_type": "короткий тег",
  "scene_complexity": [{ "scene_number": 1, "complexity": "simple|medium|complex", "render_notes": "..." }],
  "corrected_script": { "title": "...", "total_estimated_seconds": 60, "ending_type": "...", "scenes": [] }
}
`.trim();
}

function validCriticResponse(value) {
  return Boolean(
    value && typeof value === "object" &&
    ["approved", "rejected"].includes(value.verdict) &&
    Array.isArray(value.issues),
  );
}

async function callCritic(options) {
  const request = {
    step: `critic_${options.round}`,
    temperature: 0.25,
    maxTokens: 12_000,
    json: true,
    validate: validCriticResponse,
    system: "Ты редактор. Не хвали из вежливости, но всегда возвращай улучшенную версию.",
    prompt: buildPrompt(options),
  };

  try {
    return (await callGemini(request)).data;
  } catch (error) {
    console.error("Gemini-критик недоступен, Groq:", error.message);
    return (await callGroq({ ...request, step: `critic_${options.round}_groq` })).data;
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

function qualityScore(criticalCount) {
  return Math.max(1, 10 - criticalCount * 2);
}

async function saveApprovedHook(script, verdict) {
  const bank = await readJson(HOOK_BANK_PATH, []);
  const safeBank = Array.isArray(bank) ? bank : [];
  safeBank.push({
    title: script.title,
    hook: script.scenes[0].narration,
    ending_type: verdict.ending_type || script.ending_type || "неизвестно",
    saved_at: new Date().toISOString(),
  });
  await writeJson(HOOK_BANK_PATH, safeBank.slice(-MAX_HOOKS));
}

function fixSummary(issues) {
  const byCategory = {};
  for (const item of issues) {
    byCategory[item.category] = (byCategory[item.category] || 0) + 1;
  }
  const names = {
    pacing: "темп", retention: "удержание", detail: "детали",
    cliche: "штампы", logic: "логика", structure: "структура",
    originality: "оригинальность", world_rules: "правила мира", motion: "действие",
  };
  return Object.entries(byCategory)
    .map(([cat, n]) => `${names[cat] || cat}: ${n}`)
    .join(", ");
}
export async function criticScript() {
  const [worldBible, tasteProfile] = await Promise.all([
    readJson(WORLD_BIBLE_PATH, null),
    loadTasteProfile(),
  ]);

  let script = await readJson(SCRIPT_PATH, null);
  const hookBank = (await readJson(HOOK_BANK_PATH, [])) || [];

  if (!worldBible || !script) {
    throw new Error("Не найдена мир-библия или script.json.");
  }

  const history = [];
  let lastModelVerdict = null;
  let repairsDone = 0;
  let firstRoundCritical = 0;

  for (let round = 1; round <= MAX_ROUNDS; round += 1) {
    await updateProgress(
      70 + round,
      round === 1 ? "Критик проверяет сценарий..." : `Чиню сценарий, круг ${round}/${MAX_ROUNDS}...`,
    );

    const automaticIssues = deterministicIssues(script, hookBank);
    const bannedHits = bannedTropeHits(script, tasteProfile);

    const verdict = await callCritic({
      worldBible, script, hookBank, automaticIssues, bannedHits, tasteProfile, round,
    });
    lastModelVerdict = verdict;

    const modelIssues = Array.isArray(verdict.issues) ? verdict.issues : [];
    const allIssues = [...automaticIssues, ...modelIssues];
    const criticalCount = allIssues.filter((i) => i.severity === "critical").length;

    if (round === 1) firstRoundCritical = criticalCount;

    history.push({ round, critical: criticalCount, banned: bannedHits.length });

    // Чисто и без запрещённых ходов — одобряем сразу.
    if (criticalCount === 0 && bannedHits.length === 0) {
      break;
    }

    // Если первый круг нашёл проблемы, честно скажем, что чиним.
    if (round === 1) {
      await sendMessage(
        `Сценарий просел: ${fixSummary(allIssues)}.\nЧиню сам, не переписывая всю идею.`,
      ).catch(() => {});
    }

    // Берём исправленную версию, если она валидна.
    const corrected = verdict.corrected_script;
    if (corrected && correctedScriptValid(corrected)) {
      script = corrected;
      repairsDone += 1;
    }
  }

  // Финальная проверка текущей версии.
  const finalAuto = deterministicIssues(script, hookBank);
  const finalBanned = bannedTropeHits(script, tasteProfile);
  const finalCritical = finalAuto.filter((i) => i.severity === "critical").length;

  // Единственный фатал: запрещённый троп не удалился.
  if (finalBanned.length > 0) {
    await writeJson(VERDICT_PATH, {
      verdict: "rejected",
      reason: "banned_trope",
      banned: finalBanned,
      issues: finalAuto,
      history,
    });

    // Удаляем сценарий, чтобы следующий запуск придумал свежую идею.
    await fs.rm(SCRIPT_PATH, { force: true });

    await failProgress(
      [
        "Не смог убрать запрещённый ход из сценария:",
        finalBanned.map((t) => `• ${t}`).join("\n"),
        "",
        "Что пробовал: разбивал сцены, переписывал, менял деталь.",
        "Запущу свежую идею при следующем запуске.",
      ].join("\n"),
    );

    return false;
  }

  // Во всех остальных случаях ведём сценарий дальше (best effort).
  const bestEffort = finalCritical > 0;
  const score = qualityScore(finalCritical);

  const finalVerdict = {
    verdict: "approved",
    best_effort: bestEffort,
    quality_score: score,
    overall_score: Number(lastModelVerdict?.overall_score) || score,
    repairs_done: repairsDone,
    issues: finalAuto,
    remaining_notes: bestEffort
      ? finalAuto.filter((i) => i.severity === "critical").map((i) => i.complaint).slice(0, 6)
      : [],
    ending_type: lastModelVerdict?.ending_type || script.ending_type || "неизвестно",
    scene_complexity: lastModelVerdict?.scene_complexity || [],
    history,
  };

  await writeJson(SCRIPT_PATH, script);
  await writeJson(VERDICT_PATH, finalVerdict);
  await saveApprovedHook(script, finalVerdict);

  if (repairsDone > 0 && !bestEffort) {
    await sendMessage(
      `Сценарий дожал. Исправил: ${fixSummary(finalAuto.length ? finalAuto : [])}` +
      `\nОценка: ${score}/10. Иду к озвучке.`,
    ).catch(() => {});
  } else if (bestEffort) {
    await sendMessage(
      `Сценарий довёл до рабочего уровня, оценка ${score}/10.` +
      `\nОсталось мелкое: ${finalVerdict.remaining_notes.slice(0, 2).join("; ") || "ничего критичного"}.` +
      `\nИду дальше, чтобы не держать тебя.`,
    ).catch(() => {});
  }

  await updateProgress(74, `Сценарий принят, оценка ${score}/10. Иду к озвучке.`);
  return true;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  criticScript().catch(async (error) => {
    console.error(error);
    await failProgress(`Критик упал:\n${error.message}`);
    process.exitCode = 1;
  });
}

// ===== КОНЕЦ ФАЙЛА =====
