// engine/steps/direct.mjs — ЧАСТЬ 1/2
// Режиссёр: раскладывает одобренный сценарий на кадры
// по реальным таймкодам слов из озвучки.
// Выбирает локацию, свет, камеру, действия персонажа,
// физические акценты и переходы.

import fs from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { callGemini, callGroq } from "../lib/llm.mjs";
import {
  updateProgress,
  failProgress,
} from "../lib/telegram.mjs";
import {
  LOCATIONS,
  catalogsForPrompt,
  sanitizeShot,
  limitAccents,
  collectSoundEvents,
  CATALOG_KEYS,
} from "../lib/catalogs.mjs";

const SCRIPT_PATH = "engine/tmp/script.json";
const CAPTIONS_PATH = "engine/tmp/captions.json";
const META_PATH = "engine/tmp/voice-metadata.json";
const VERDICT_PATH = "engine/tmp/critic-verdict.json";
const OUTPUT_PATH = "engine/tmp/storyboard.json";

const WORLD_BIBLE_PATH =
  process.env.WORLD_BIBLE_PATH ||
  "engine/world-bibles/survival_01.json";

const FPS = Number(process.env.VIDEO_FPS) || 30;
const WIDTH = Number(process.env.VIDEO_WIDTH) || 1080;
const HEIGHT = Number(process.env.VIDEO_HEIGHT) || 1920;

const MAX_ACCENTS =
  Number(process.env.MAX_PHYSICS_ACCENTS) || 3;

const TAIL_SECONDS =
  Number(process.env.VIDEO_TAIL_SECONDS) || 0.6;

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
  await fs.mkdir("engine/tmp", {
    recursive: true,
  });

  await fs.writeFile(
    filePath,
    JSON.stringify(value, null, 2),
  );
}

function normalize(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^a-zа-я0-9\s]/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokens(value) {
  const text = normalize(value);
  return text ? text.split(" ") : [];
}

// Подбирает границу сцены рядом с ожидаемой позицией.
// Сравнивает последнее слово сцены с реальными словами
// в окне поиска и выбирает лучшее совпадение.
function refineBoundary({
  words,
  expectedIndex,
  lastToken,
  minIndex,
  maxIndex,
  window = 3,
}) {
  if (!lastToken) {
    return Math.min(
      Math.max(expectedIndex, minIndex),
      maxIndex,
    );
  }

  let best = expectedIndex;
  let bestScore = -1;

  const from = Math.max(
    minIndex,
    expectedIndex - window,
  );

  const to = Math.min(
    maxIndex,
    expectedIndex + window,
  );

  for (let index = from; index <= to; index += 1) {
    const word = words[index - 1];
    if (!word) continue;

    const candidate = word.normalized;
    let score = 0;

    if (candidate === lastToken) {
      score = 3;
    } else if (
      candidate.startsWith(lastToken.slice(0, 4)) &&
      lastToken.length >= 4
    ) {
      score = 2;
    } else if (
      lastToken.startsWith(candidate.slice(0, 4)) &&
      candidate.length >= 4
    ) {
      score = 1;
    }

    const distancePenalty =
      Math.abs(index - expectedIndex) * 0.4;

    const total = score - distancePenalty;

    if (total > bestScore) {
      bestScore = total;
      best = index;
    }
  }

  return best;
}

// Сопоставляет сцены сценария с реальными словами озвучки.
// Возвращает для каждой сцены точные start и end в секундах.
function alignScenes({ scenes, words, audioDuration }) {
  const totalExpected = scenes.reduce(
    (sum, scene) =>
      sum + tokens(scene.narration).length,
    0,
  );

  if (!words.length || !totalExpected) {
    return fallbackAlign({
      scenes,
      audioDuration,
    });
  }

  const ratio = words.length / totalExpected;
  const timeline = [];

  let cursor = 0;
  let consumed = 0;

  scenes.forEach((scene, index) => {
    const sceneTokens = tokens(scene.narration);
    const isLast = index === scenes.length - 1;

    consumed += sceneTokens.length;

    let endIndex = isLast
      ? words.length
      : Math.round(consumed * ratio);

    if (!isLast) {
      endIndex = refineBoundary({
        words,
        expectedIndex: endIndex,
        lastToken: sceneTokens.at(-1),
        minIndex: cursor + 1,
        maxIndex: words.length - (scenes.length - index - 1),
      });
    }

    endIndex = Math.min(
      Math.max(endIndex, cursor + 1),
      words.length,
    );

    const sliced = words.slice(cursor, endIndex);

    const start =
      sliced[0]?.start ??
      timeline.at(-1)?.end ??
      0;

    const end = isLast
      ? Math.max(
          sliced.at(-1)?.end ?? audioDuration,
          audioDuration,
        )
      : sliced.at(-1)?.end ?? start + 1;

    timeline.push({
      scene_number: scene.scene_number,
      start: Math.max(0, start),
      end: Math.max(start + 0.4, end),
      word_from: cursor,
      word_to: endIndex,
      spoken_words: sliced.length,
    });

    cursor = endIndex;
  });

  return stitchTimeline(timeline, audioDuration);
}

// Запасной вариант, если таймкодов нет:
// делим аудио пропорционально плановым секундам.
function fallbackAlign({ scenes, audioDuration }) {
  const planned = scenes.reduce(
    (sum, scene) =>
      sum + (Number(scene.estimated_seconds) || 1),
    0,
  );

  const scale = audioDuration / (planned || 1);
  const timeline = [];
  let cursor = 0;

  scenes.forEach((scene) => {
    const length =
      (Number(scene.estimated_seconds) || 1) * scale;

    timeline.push({
      scene_number: scene.scene_number,
      start: cursor,
      end: cursor + length,
      word_from: null,
      word_to: null,
      spoken_words: null,
    });

    cursor += length;
  });

  return stitchTimeline(timeline, audioDuration);
}

// Убирает разрывы и пересечения между сценами.
// Первая сцена всегда стартует с нуля,
// последняя доходит до конца аудио плюс хвост.
function stitchTimeline(timeline, audioDuration) {
  if (!timeline.length) return timeline;

  timeline[0].start = 0;

  for (let index = 1; index < timeline.length; index += 1) {
    const previous = timeline[index - 1];
    const current = timeline[index];

    const middle =
      (previous.end + current.start) / 2;

    const boundary = Number.isFinite(middle)
      ? middle
      : previous.end;

    previous.end = boundary;
    current.start = boundary;
  }

  const last = timeline.at(-1);

  last.end = Math.max(
    last.end,
    audioDuration + TAIL_SECONDS,
  );

  return timeline.map((item) => {
    const duration = Math.max(
      0.5,
      item.end - item.start,
    );

    return {
      ...item,
      start: Math.round(item.start * 1000) / 1000,
      end:
        Math.round((item.start + duration) * 1000) /
        1000,
      duration:
        Math.round(duration * 1000) / 1000,
      duration_frames: Math.max(
        15,
        Math.round(duration * FPS),
      ),
    };
  });
}

// Выбирает ключевое слово сцены для акцента в субтитрах.
function pickAccentWord(scene, sceneWords) {
  const candidates = sceneWords
    .map((word) => word.word.replace(/[.,!?…:;]/g, ""))
    .filter((word) => word.length >= 4);

  const numeric = candidates.find((word) =>
    /\d/.test(word),
  );

  if (numeric) return numeric;

  const longest = candidates
    .slice()
    .sort((a, b) => b.length - a.length)[0];

  return longest || "";
}// engine/steps/direct.mjs — ЧАСТЬ 2/2
// Промпт Режиссёра, вызов модели и сборка storyboard.

function buildPrompt({
  worldBible,
  script,
  timeline,
  verdict,
}) {
  const scenes = script.scenes.map((scene) => {
    const timing = timeline.find(
      (item) =>
        item.scene_number === scene.scene_number,
    );

    const complexity =
      verdict?.scene_complexity?.find(
        (item) =>
          Number(item.scene_number) ===
          Number(scene.scene_number),
      );

    return {
      scene_number: scene.scene_number,
      beat_role: scene.beat_role,
      narration: scene.narration,
      sensory_details: scene.sensory_details,
      tension_level: scene.tension_level,
      real_seconds: timing?.duration ?? null,
      starts_at: timing?.start ?? null,
      render_notes: complexity?.render_notes || "",
    };
  });

  return `
Ты режиссёр коротких вертикальных видео.
Озвучка уже готова, менять текст нельзя.
Твоя задача — решить, КАК снять каждую сцену.

МИР-БИБЛИЯ КАНАЛА:
${JSON.stringify(worldBible, null, 2)}

СЦЕНЫ С РЕАЛЬНЫМИ ТАЙМКОДАМИ:
${JSON.stringify(scenes, null, 2)}

ДОСТУПНЫЕ СРЕДСТВА, ВЫБИРАЙ ТОЛЬКО ИЗ НИХ:
${catalogsForPrompt()}

ПРАВИЛА РЕЖИССУРЫ:
1. Это единая 2.5D-декорация, а не коллаж.
   Выбирай локацию целиком, не отдельные объекты.
2. Соседние сцены не должны иметь одинаковую
   пару location и camera.move подряд.
3. Хук снимается крупно и жёстко: сильное движение
   камеры и резкий переход на следующей сцене.
4. Камера служит смыслу: наезд на признании,
   отъезд на раскрытии масштаба, рывок на обрыве.
5. Физические акценты ставь только там,
   где в тексте реально что-то происходит:
   удар, падение, захлопнутая дверь, разбитое стекло.
   Максимум ${MAX_ACCENTS} акцента на весь ролик.
   Поле at_second считается от начала своей сцены.
6. Если в сцене нет героя, ставь actor равным null.
   Например в сценах со схемами и крупными планами.
7. light_mood растёт вместе с tension_level.
8. Последняя сцена обязана обрываться резко:
   transition_in следующей сцены не нужен,
   но сама сцена должна иметь сильное движение камеры.
9. detail_note — одно предложение о том,
   что конкретно видно в кадре: предметы, свет,
   что движется. Без общих слов.

Ответь одним JSON:
{
  "overall_look": "одно предложение об общем визуальном тоне",
  "shots": [
    {
      "scene_number": 1,
      "location": "одна из доступных локаций",
      "light_mood": "один из доступных",
      "ambience": "одна из доступных",
      "camera": { "move": "один из доступных", "shake": 0 },
      "actor": { "action": "одно из доступных", "x": 0, "scale": 1, "facing": "right" },
      "accent": null,
      "transition_in": "один из доступных",
      "text_style": "один из доступных",
      "accent_word": "ключевое слово сцены",
      "detail_note": "что конкретно в кадре",
      "tension_level": 4
    }
  ]
}
`.trim();
}

function validDirection(value) {
  return Boolean(
    value &&
      typeof value === "object" &&
      Array.isArray(value.shots) &&
      value.shots.length > 0,
  );
}

async function askDirector(options) {
  const request = {
    step: "direct",
    temperature: 0.8,
    maxTokens: 12_000,
    json: true,
    validate: validDirection,
    system:
      "Ты режиссёр. Выбирай только из предложенных " +
      "вариантов и возвращай строгий JSON.",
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

// Разводит одинаковые локации и движения камеры подряд,
// чтобы соседние кадры не выглядели одним планом.
function diversify(shots) {
  const cameras = CATALOG_KEYS.cameras.filter(
    (name) => name !== "lock_off",
  );

  return shots.map((shot, index) => {
    if (index === 0) return shot;

    const previous = shots[index - 1];

    if (
      shot.location === previous.location &&
      shot.camera.move === previous.camera.move
    ) {
      const alternatives = cameras.filter(
        (name) => name !== previous.camera.move,
      );

      const next =
        alternatives[index % alternatives.length];

      return {
        ...shot,
        camera: { ...shot.camera, move: next },
      };
    }

    return shot;
  });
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

  await updateProgress(
    89,
    "Режиссёр раскладывает ролик на кадры...",
  );

  const timeline = alignScenes({
    scenes: script.scenes,
    words,
    audioDuration,
  });

  const direction = await askDirector({
    worldBible,
    script,
    timeline,
    verdict,
  });

  const rawShots = Array.isArray(direction.shots)
    ? direction.shots
    : [];

  const sanitized = script.scenes.map(
    (scene, index) => {
      const raw =
        rawShots.find(
          (item) =>
            Number(item.scene_number) ===
            Number(scene.scene_number),
        ) || rawShots[index] || {};

      return sanitizeShot(
        {
          ...raw,
          scene_number: scene.scene_number,
          tension_level:
            raw.tension_level ??
            scene.tension_level,
        },
        index,
      );
    },
  );

  const limited = limitAccents(
    diversify(sanitized),
    MAX_ACCENTS,
  );

  const shots = limited.map((shot, index) => {
    const timing = timeline[index];
    const location = LOCATIONS[shot.location];

    const sceneWords =
      timing.word_from === null
        ? []
        : words.slice(
            timing.word_from,
            timing.word_to,
          );

    const accent = shot.accent
      ? {
          ...shot.accent,
          at_second: Math.min(
            shot.accent.at_second,
            Math.max(
              0,
              timing.duration - 0.3,
            ),
          ),
        }
      : null;

    return {
      ...shot,
      accent,
      accent_word:
        shot.accent_word ||
        pickAccentWord(
          script.scenes[index],
          sceneWords,
        ),
      layers: location.layers,
      palette: location.palette,
      light: location.light,
      start: timing.start,
      end: timing.end,
      duration: timing.duration,
      duration_frames: timing.duration_frames,
      start_frame: Math.round(
        timing.start * FPS,
      ),
      word_range: [
        timing.word_from,
        timing.word_to,
      ],
    };
  });

  const totalFrames = shots.reduce(
    (sum, shot) => sum + shot.duration_frames,
    0,
  );

  const storyboard = {
    schema_version: "1.0",
    title: script.title,
    overall_look:
      String(direction.overall_look || "").slice(
        0,
        300,
      ),
    fps: FPS,
    width: WIDTH,
    height: HEIGHT,
    audio_seconds: audioDuration,
    total_frames: totalFrames,
    shot_count: shots.length,
    accent_count: shots.filter(
      (shot) => shot.accent,
    ).length,
    shots,
    sound_events: collectSoundEvents(shots),
    generated_at: new Date().toISOString(),
  };

  await writeJson(OUTPUT_PATH, storyboard);

  await updateProgress(
    91,
    `Раскадровка готова: ${shots.length} кадров, ` +
      `${storyboard.accent_count} физических акцента. ` +
      "Готовлю движение и звук...",
  );

  console.log(
    "Режиссёр завершён:",
    shots.length,
    "кадров,",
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
