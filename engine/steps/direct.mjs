// engine/steps/direct.mjs — ЧАСТЬ 1/2
// Режиссёр монтажа + Художник кадра.
// Режет озвучку на микропланы (1.2–2.8 сек) по реальным таймкодам слов
// и на каждый выдаёт производственную карточку кадра.

import fs from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { callGemini, callGroq } from "../lib/llm.mjs";
import {
  updateProgress,
  failProgress,
} from "../lib/telegram.mjs";
import {
  LOCATIONS,
  ACTIONS,
  CAMERA_MOVES,
  LIGHT_MOODS,
  AMBIENCE,
  PHYSICS_ACCENTS,
  TRANSITIONS,
  TEXT_STYLES,
  limitAccents,
  collectSoundEvents,
  CATALOG_KEYS,
} from "../lib/catalogs.mjs";

const SCRIPT_PATH = "engine/tmp/script.json";
const CAPTIONS_PATH = "engine/tmp/captions.json";
const META_PATH = "engine/tmp/voice-metadata.json";
const VERDICT_PATH = "engine/tmp/critic-verdict.json";
const OUTPUT_PATH = "engine/tmp/storyboard.json";
const DEBUG_DIR = "engine/tmp/debug";

const WORLD_BIBLE_PATH =
  process.env.WORLD_BIBLE_PATH ||
  "engine/world-bibles/survival_01.json";

const FPS = Number(process.env.VIDEO_FPS) || 30;
const WIDTH = Number(process.env.VIDEO_WIDTH) || 1080;
const HEIGHT = Number(process.env.VIDEO_HEIGHT) || 1920;

const TARGET_PLAN_SECONDS =
  Number(process.env.TARGET_PLAN_SECONDS) || 2.2;

const MAX_PLANS_PER_SCENE = 5;
const MIN_TOTAL_PLANS = 12;
const MAX_TOTAL_PLANS = 45;

const MAX_ACCENTS =
  Number(process.env.MAX_PHYSICS_ACCENTS) || 3;

const TAIL_SECONDS =
  Number(process.env.VIDEO_TAIL_SECONDS) || 0.6;

const FRAMINGS = ["wide", "medium", "closeup", "insert"];
const BRIGHTNESS = {
  dark: 0.26,
  dim: 0.46,
  lit: 0.68,
  bright: 0.9,
};

async function readJson(filePath, fallback = null) {
  try {
    return JSON.parse(
      await fs.readFile(filePath, "utf8"),
    );
  } catch {
    return fallback;
  }
}

async function writeJson(filePath, value) {
  await fs.mkdir("engine/tmp", { recursive: true });
  await fs.writeFile(
    filePath,
    JSON.stringify(value, null, 2),
  );
}

async function saveDebug(name, value) {
  try {
    await fs.mkdir(DEBUG_DIR, { recursive: true });
    await fs.writeFile(
      `${DEBUG_DIR}/${name}`,
      JSON.stringify(value, null, 2),
    );
  } catch (error) {
    console.error("debug не сохранён:", error.message);
  }
}

function tokens(value) {
  const text = String(value || "")
    .toLowerCase()
    .replace(/[^a-zа-я0-9\s]/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  return text ? text.split(" ") : [];
}

// Сопоставляет каждую сцену с непрерывным диапазоном слов озвучки.
function mapScenesToWords(scenes, words) {
  const totalExpected = scenes.reduce(
    (sum, scene) =>
      sum + Math.max(1, tokens(scene.narration).length),
    0,
  );

  const ratio = words.length / (totalExpected || 1);
  const ranges = [];
  let cursor = 0;
  let consumed = 0;

  scenes.forEach((scene, index) => {
    consumed += Math.max(
      1,
      tokens(scene.narration).length,
    );

    const isLast = index === scenes.length - 1;

    let end = isLast
      ? words.length
      : Math.round(consumed * ratio);

    end = Math.min(
      Math.max(end, cursor + 1),
      words.length,
    );

    ranges.push({ from: cursor, to: end });
    cursor = end;
  });

  return ranges;
}

// Делит диапазон слов сцены на микропланы по целевой длительности.
function splitSceneIntoPlans({
  scene,
  range,
  words,
  audioDuration,
  isLastScene,
}) {
  const sceneWords = words.slice(range.from, range.to);

  const sceneStart =
    sceneWords[0]?.start ?? 0;

  const sceneEnd = isLastScene
    ? Math.max(
        sceneWords.at(-1)?.end ?? audioDuration,
        audioDuration,
      )
    : sceneWords.at(-1)?.end ?? sceneStart + 1;

  const duration = Math.max(
    0.8,
    sceneEnd - sceneStart,
  );

  const planCount = Math.min(
    MAX_PLANS_PER_SCENE,
    Math.max(1, Math.round(duration / TARGET_PLAN_SECONDS)),
  );

  const plans = [];

  for (let i = 0; i < planCount; i += 1) {
    const wordFrom =
      range.from +
      Math.floor((sceneWords.length * i) / planCount);

    const wordTo =
      i === planCount - 1
        ? range.to
        : range.from +
          Math.floor(
            (sceneWords.length * (i + 1)) / planCount,
          );

    const slice = words.slice(wordFrom, wordTo);

    const start =
      slice[0]?.start ??
      plans.at(-1)?.end ??
      sceneStart + (duration * i) / planCount;

    const end =
      i === planCount - 1
        ? sceneEnd
        : slice.at(-1)?.end ??
          sceneStart + (duration * (i + 1)) / planCount;

    plans.push({
      source_scene: scene.scene_number,
      beat_role: scene.beat_role,
      tension_level: scene.tension_level,
      fragment: slice
        .map((word) => word.word)
        .join(" ")
        .trim(),
      framing_hint:
        FRAMINGS[(scene.scene_number + i) % FRAMINGS.length],
      word_from: wordFrom,
      word_to: wordTo,
      start: Math.max(0, start),
      end: Math.max(start + 0.5, end),
    });
  }

  return plans;
}

// Собирает сквозной список микропланов и выравнивает их стыки по времени.
function buildPlanSlots({ scenes, ranges, words, audioDuration }) {
  const slots = [];

  scenes.forEach((scene, index) => {
    const plans = splitSceneIntoPlans({
      scene,
      range: ranges[index],
      words,
      audioDuration,
      isLastScene: index === scenes.length - 1,
    });

    slots.push(...plans);
  });

  if (slots.length) {
    slots[0].start = 0;

    for (let i = 1; i < slots.length; i += 1) {
      const boundary =
        (slots[i - 1].end + slots[i].start) / 2;

      slots[i - 1].end = boundary;
      slots[i].start = boundary;
    }

    slots.at(-1).end = Math.max(
      slots.at(-1).end,
      audioDuration + TAIL_SECONDS,
    );
  }

  return slots.map((slot, index) => {
    const duration = Math.max(0.6, slot.end - slot.start);

    return {
      ...slot,
      plan_index: index,
      start: Math.round(slot.start * 1000) / 1000,
      end:
        Math.round((slot.start + duration) * 1000) / 1000,
      duration: Math.round(duration * 1000) / 1000,
    };
  });
}

function buildPrompt({ worldBible, scenes, slots }) {
  const sceneBlocks = scenes.map((scene) => {
    const scenePlans = slots
      .filter(
        (slot) =>
          slot.source_scene === scene.scene_number,
      )
      .map(
        (slot) =>
          `  - plan_index ${slot.plan_index}, ` +
          `${slot.duration} сек, кадр-подсказка ` +
          `${slot.framing_hint}, говорится: ` +
          `"${slot.fragment || "(пауза)"}"`,
      )
      .join("\n");

    return (
      `Сцена ${scene.scene_number} [${scene.beat_role}], ` +
      `напряжение ${scene.tension_level}/8:\n` +
      `Текст: "${scene.narration}"\n` +
      `Детали: ${(scene.sensory_details || []).join("; ")}\n` +
      `Микропланы:\n${scenePlans}`
    );
  });

  return `
Ты художник-постановщик вертикальных 2.5D видео.
Озвучка уже готова и разбита на микропланы с таймкодами.
Твоя задача — спроектировать КАЖДЫЙ микроплан как настоящий кадр,
а не выбрать общую локацию.

МИР-БИБЛИЯ:
${JSON.stringify(worldBible, null, 2)}

ЛОКАЦИИ (выбирай одну на сцену, не меняй внутри сцены):
${Object.entries(LOCATIONS)
  .map(([key, value]) => `- ${key}: ${value.title}`)
  .join("\n")}

ДЕЙСТВИЯ ПЕРСОНАЖА: ${CATALOG_KEYS.actions.join(", ")}
КАМЕРА: ${CATALOG_KEYS.cameras.join(", ")}
СВЕТ: ${CATALOG_KEYS.lights.join(", ")}
АТМОСФЕРА: ${CATALOG_KEYS.ambiences.join(", ")}
ФИЗ. АКЦЕНТЫ: ${CATALOG_KEYS.accents.join(", ")}
ПЕРЕХОДЫ: ${CATALOG_KEYS.transitions.join(", ")}
СТИЛИ ТЕКСТА: ${CATALOG_KEYS.texts.join(", ")}
КАДР (framing): ${FRAMINGS.join(", ")}
ЯРКОСТЬ (brightness): dark, dim, lit, bright

СЦЕНЫ И МИКРОПЛАНЫ:
${sceneBlocks.join("\n\n")}

ЖЁСТКИЕ ПРАВИЛА:
1. Заполни КАЖДЫЙ микроплан по plan_index. Ничего не пропускай.
2. Внутри одной сцены локация одна, но кадр, камера и крупность меняются.
3. Соседние микропланы не должны иметь одинаковую пару framing и camera_move.
4. Каждый кадр должен ясно показывать то, что в этот момент звучит.
5. У каждого кадра есть главный видимый объект (prop) крупнее 15% экрана.
6. far_layer, mid_layer, foreground_layer, prop — конкретные предметы, не абстракции.
7. Герой виден не на всех планах: на insert и части closeup actor_present=false.
8. brightness не ниже dim, если в кадре нет источника света. Пустой чёрный кадр запрещён.
9. Физические акценты только там, где реально есть удар, падение, щелчок. Максимум ${MAX_ACCENTS} на ролик.
10. key_motion — 2-3 коротких события движения в этом кадре.

Ответь одним JSON:
{
  "overall_look": "одно предложение",
  "scenes": [
    {
      "scene_number": 1,
      "location": "одна из локаций",
      "plans": [
        {
          "plan_index": 0,
          "framing": "wide|medium|closeup|insert",
          "purpose": "что зритель должен понять",
          "far_layer": "что на дальнем плане",
          "mid_layer": "что в среде",
          "foreground_layer": "что на переднем плане",
          "prop": "главный видимый предмет",
          "actor_present": true,
          "actor_action": "из списка действий",
          "key_motion": ["движение 1", "движение 2"],
          "light_mood": "из списка света",
          "brightness": "dark|dim|lit|bright",
          "ambience": "из списка атмосферы",
          "camera_move": "из списка камеры",
          "accent_type": null,
          "transition_in": "из списка переходов",
          "text_style": "из списка стилей текста",
          "accent_word": "ключевое слово фрагмента",
          "sfx": ["звук 1"]
        }
      ]
    }
  ]
}
`.trim();
}// engine/steps/direct.mjs — ЧАСТЬ 2/2
// Проверка ответа модели, нормализация карточек,
// защита от пустого кадра и сборка storyboard.

const pick = (object, value, fallback) =>
  value && object[value] ? value : fallback;

function clamp(value, min, max, fallback) {
  const number = Number(value);

  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function text(value, max = 240) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function list(value, max = 4) {
  if (!Array.isArray(value)) return [];

  return [
    ...new Set(
      value
        .map((item) => text(item, 120))
        .filter((item) => item.length >= 3),
    ),
  ].slice(0, max);
}

function validDirection(value) {
  return Boolean(
    value &&
      typeof value === "object" &&
      Array.isArray(value.scenes) &&
      value.scenes.length > 0 &&
      value.scenes.some(
        (scene) =>
          Array.isArray(scene.plans) &&
          scene.plans.length > 0,
      ),
  );
}

async function askDirector(options) {
  const request = {
    step: "direct",
    temperature: 0.85,
    maxTokens: 16_000,
    json: true,
    validate: validDirection,
    system:
      "Ты художник-постановщик. Проектируй каждый кадр " +
      "конкретными предметами. Возвращай строгий JSON.",
    prompt: buildPrompt(options),
  };

  try {
    return (await callGemini(request)).data;
  } catch (error) {
    console.error(
      "Gemini-режиссёр недоступен, резервный Groq:",
      error.message,
    );

    return (
      await callGroq({
        ...request,
        step: "direct_groq",
      })
    ).data;
  }
}

// Достаёт карточку нужного микроплана из ответа модели.
function findCard(direction, slot) {
  const scenes = Array.isArray(direction?.scenes)
    ? direction.scenes
    : [];

  for (const scene of scenes) {
    const plans = Array.isArray(scene.plans)
      ? scene.plans
      : [];

    const byIndex = plans.find(
      (plan) =>
        Number(plan.plan_index) === slot.plan_index,
    );

    if (byIndex) {
      return {
        card: byIndex,
        location: scene.location,
      };
    }
  }

  const fallbackScene = scenes.find(
    (scene) =>
      Number(scene.scene_number) === slot.source_scene,
  );

  return {
    card: fallbackScene?.plans?.[0] || {},
    location: fallbackScene?.location,
  };
}

// Запасные слои, если модель поленилась описать кадр.
function fallbackLayers(location, framing) {
  const preset = LOCATIONS[location];

  return {
    far:
      preset?.layers?.far?.replace(/_/g, " ") ||
      "стена помещения",
    mid:
      preset?.layers?.mid?.replace(/_/g, " ") ||
      "мебель и предметы среды",
    near:
      framing === "insert"
        ? "размытая поверхность у камеры"
        : preset?.layers?.near?.replace(/_/g, " ") ||
          "край предмета у камеры",
  };
}

function normalizePlan({
  slot,
  card,
  location,
  previous,
  index,
}) {
  const safeLocation = pick(
    LOCATIONS,
    location,
    "void_focus",
  );

  const preset = LOCATIONS[safeLocation];

  const framing = FRAMINGS.includes(card.framing)
    ? card.framing
    : slot.framing_hint;

  const fallback = fallbackLayers(
    safeLocation,
    framing,
  );

  const tension = Math.round(
    clamp(slot.tension_level, 0, 8, 4),
  );

  let cameraMove = pick(
    CAMERA_MOVES,
    card.camera_move,
    framing === "insert" ? "slow_push" : "push_in",
  );

  // Два одинаковых кадра подряд запрещены.
  if (
    previous &&
    previous.framing === framing &&
    previous.camera.move === cameraMove
  ) {
    const alternatives = CATALOG_KEYS.cameras.filter(
      (name) =>
        name !== cameraMove && name !== "lock_off",
    );

    cameraMove =
      alternatives[index % alternatives.length];
  }

  const brightnessKey = BRIGHTNESS[card.brightness]
    ? card.brightness
    : tension >= 6
      ? "dim"
      : "lit";

  const accentType = pick(
    PHYSICS_ACCENTS,
    card.accent_type,
    null,
  );

  const actorPresent =
    card.actor_present === false
      ? false
      : framing === "insert"
        ? false
        : true;

  const plan = {
    scene_number: index + 1,
    source_scene: slot.source_scene,
    beat_role: slot.beat_role,
    plan_index: slot.plan_index,
    framing,
    purpose:
      text(card.purpose, 220) ||
      `Показать: ${slot.fragment || "продолжение сцены"}`,
    location: safeLocation,
    ground_y: preset.ground_y,
    layers_described: {
      far: text(card.far_layer, 200) || fallback.far,
      mid: text(card.mid_layer, 200) || fallback.mid,
      near:
        text(card.foreground_layer, 200) ||
        fallback.near,
    },
    prop:
      text(card.prop, 120) ||
      (framing === "insert"
        ? "ключевой предмет сцены"
        : "предмет среды рядом с героем"),
    key_motion: (() => {
      const motions = list(card.key_motion, 3);

      if (motions.length) return motions;

      return actorPresent
        ? ["дыхание героя", "движение камеры"]
        : ["движение предмета", "движение камеры"];
    })(),
    light_mood: pick(
      LIGHT_MOODS,
      card.light_mood,
      tension >= 6 ? "harsh" : "uneasy",
    ),
    brightness: brightnessKey,
    brightness_value: BRIGHTNESS[brightnessKey],
    ambience: pick(
      AMBIENCE,
      card.ambience,
      preset.layers.air === "dust_in_cone"
        ? "dust_in_light"
        : "dust_slow",
    ),
    camera: {
      move: cameraMove,
      shake: tension >= 6 ? 0.25 : 0.08,
    },
    actor: actorPresent
      ? {
          action: pick(
            ACTIONS,
            card.actor_action,
            "stand_still",
          ),
          x: framing === "closeup" ? 0 : clamp(
            card.actor_x,
            -0.3,
            0.3,
            0,
          ),
          scale:
            framing === "closeup"
              ? 1.6
              : framing === "medium"
                ? 1.15
                : 0.9,
          facing: "right",
        }
      : null,
    accent: accentType
      ? {
          type: accentType,
          at_second: clamp(
            card.accent_at_second,
            0,
            slot.duration,
            Math.min(0.4, slot.duration * 0.3),
          ),
        }
      : null,
    transition_in: pick(
      TRANSITIONS,
      card.transition_in,
      index === 0 ? "cut" : "whip_pan",
    ),
    text_style: pick(
      TEXT_STYLES,
      card.text_style,
      "impact_white",
    ),
    accent_word: text(card.accent_word, 40),
    sfx: list(card.sfx, 3),
    spoken_fragment: slot.fragment,
    detail_note: text(
      `${card.purpose || ""} ${card.prop || ""}`.trim(),
      380,
    ),
    tension_level: tension,
    palette: preset.palette,
    light: preset.light,
    layers: preset.layers,
    start: slot.start,
    end: slot.end,
    duration: slot.duration,
    duration_frames: Math.max(
      12,
      Math.round(slot.duration * FPS),
    ),
    start_frame: Math.round(slot.start * FPS),
    word_range: [slot.word_from, slot.word_to],
  };

  return enforceVisualDensity(plan);
}

// Защита от пустого кадра: камера живая, свет не чёрный,
// атмосфера есть всегда, движение минимум два источника.
function enforceVisualDensity(plan) {
  if (plan.camera.move === "lock_off" && !plan.accent) {
    plan.camera.move = "slow_push";
  }

  if (plan.tension_level >= 7) {
    plan.camera.shake = Math.max(
      plan.camera.shake,
      0.3,
    );
  }

  if (plan.accent) {
    plan.camera.shake = Math.max(
      plan.camera.shake,
      PHYSICS_ACCENTS[plan.accent.type].shake,
    );
  }

  if (plan.brightness_value < BRIGHTNESS.dim) {
    plan.brightness = "dim";
    plan.brightness_value = BRIGHTNESS.dim;
  }

  if (plan.key_motion.length < 2) {
    plan.key_motion.push("движение камеры");
  }

  if (!AMBIENCE[plan.ambience]) {
    plan.ambience = "dust_slow";
  }

  return plan;
}

export async function directStoryboard() {
  const [
    worldBible,
    script,
    captions,
    metadata,
    verdict,
  ] = await Promise.all([
    readJson(WORLD_BIBLE_PATH),
    readJson(SCRIPT_PATH),
    readJson(CAPTIONS_PATH, { words: [] }),
    readJson(META_PATH, {}),
    readJson(VERDICT_PATH, {}),
  ]);

  if (!worldBible || !script) {
    throw new Error(
      "Нет мир-библии или script.json.",
    );
  }

  const words = Array.isArray(captions.words)
    ? captions.words
    : [];

  const audioDuration =
    Number(metadata.actual_seconds) ||
    Number(captions.duration_seconds) ||
    0;

  if (!audioDuration) {
    throw new Error(
      "Неизвестна длительность озвучки.",
    );
  }

  if (words.length < 10) {
    throw new Error(
      "Недостаточно слов с таймкодами для нарезки планов.",
    );
  }

  await updateProgress(
    89,
    "Режиссёр режет ролик на микропланы...",
  );

  const ranges = mapScenesToWords(
    script.scenes,
    words,
  );

  let slots = buildPlanSlots({
    scenes: script.scenes,
    ranges,
    words,
    audioDuration,
  });

  if (slots.length > MAX_TOTAL_PLANS) {
    slots = slots.slice(0, MAX_TOTAL_PLANS);
    slots.at(-1).end = audioDuration + TAIL_SECONDS;
  }

  if (slots.length < MIN_TOTAL_PLANS) {
    console.error(
      `Планов мало: ${slots.length}. ` +
        "Озвучка слишком короткая или слов мало.",
    );
  }

  await saveDebug("plan-slots.json", slots);

  await updateProgress(
    90,
    `Художник кадра описывает ${slots.length} планов...`,
  );

  const direction = await askDirector({
    worldBible,
    scenes: script.scenes,
    slots,
  });

  await saveDebug("direction-raw.json", direction);

  const plans = [];

  slots.forEach((slot, index) => {
    const { card, location } = findCard(
      direction,
      slot,
    );

    plans.push(
      normalizePlan({
        slot,
        card: card || {},
        location,
        previous: plans.at(-1),
        index,
      }),
    );
  });

  const limited = limitAccents(plans, MAX_ACCENTS);

  const totalFrames = limited.reduce(
    (sum, plan) => sum + plan.duration_frames,
    0,
  );

  const framingCounts = limited.reduce(
    (acc, plan) => {
      acc[plan.framing] = (acc[plan.framing] || 0) + 1;
      return acc;
    },
    {},
  );

  const storyboard = {
    schema_version: "2.0",
    title: script.title,
    overall_look: text(
      direction.overall_look,
      300,
    ),
    fps: FPS,
    width: WIDTH,
    height: HEIGHT,
    audio_seconds: audioDuration,
    total_frames: totalFrames,
    shot_count: limited.length,
    plans_per_minute:
      Math.round(
        (limited.length / audioDuration) * 60,
      ),
    framing_counts: framingCounts,
    accent_count: limited.filter(
      (plan) => plan.accent,
    ).length,
    shots: limited,
    sound_events: collectSoundEvents(limited),
    generated_at: new Date().toISOString(),
  };

  await writeJson(OUTPUT_PATH, storyboard);

  await updateProgress(
    91,
    `Раскадровка готова: ${limited.length} планов ` +
      `(${storyboard.plans_per_minute} в минуту), ` +
      `${storyboard.accent_count} акцента.`,
  );

  console.log(
    "Режиссёр завершён:",
    limited.length,
    "планов,",
    totalFrames,
    "кадров видео.",
  );

  return storyboard;
}

const isMain =
  process.argv[1] &&
  import.meta.url ===
    pathToFileURL(process.argv[1]).href;

if (isMain) {
  directStoryboard().catch(async (error) => {
    console.error(error);

    await failProgress(
      `Режиссёр остановлен:\n${error.message}`,
    );

    process.exitCode = 1;
  });
}
