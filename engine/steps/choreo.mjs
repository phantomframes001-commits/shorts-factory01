// engine/steps/choreo.mjs — ЧАСТЬ 1/2
// Хореограф: превращает действия и акценты из storyboard
// в точные кривые суставов, камеры и физики по кадрам.
// Работает без запросов к ИИ — только математика.

import fs from "node:fs/promises";
import { pathToFileURL } from "node:url";
import {
  updateProgress,
  failProgress,
} from "../lib/telegram.mjs";
import {
  ACTIONS,
  PHYSICS_ACCENTS,
  CAMERA_MOVES,
} from "../lib/catalogs.mjs";

const STORYBOARD_PATH = "engine/tmp/storyboard.json";
const OUTPUT_PATH = "engine/tmp/motion.json";

// Все углы в градусах, относительно нейтральной позы.
// x и y — смещение от якоря в долях высоты кадра.
const NEUTRAL_RIG = {
  pelvis: { x: 0, y: 0, rot: 0 },
  torso: { rot: 0, lean: 0 },
  head: { rot: 0, tilt: 0 },
  shoulder_l: { rot: 0 },
  shoulder_r: { rot: 0 },
  elbow_l: { rot: 10 },
  elbow_r: { rot: 10 },
  hand_l: { rot: 0 },
  hand_r: { rot: 0 },
  hip_l: { rot: 0 },
  hip_r: { rot: 0 },
  knee_l: { rot: 5 },
  knee_r: { rot: 5 },
  foot_l: { rot: 0 },
  foot_r: { rot: 0 },
  eyelids: { open: 1 },
  mouth: { open: 0 },
  brow: { raise: 0 },
};

// Статические позы, которые модификатор "action"
// накладывает поверх нейтрали.
const POSE_OVERLAYS = {
  sit_tense: {
    pelvis: { y: 0.04 },
    torso: { lean: 4 },
    head: { tilt: -3 },
    shoulder_l: { rot: -18 },
    shoulder_r: { rot: -18 },
    elbow_l: { rot: 60 },
    elbow_r: { rot: 60 },
    hip_l: { rot: 70 },
    hip_r: { rot: 70 },
    knee_l: { rot: 85 },
    knee_r: { rot: 85 },
    brow: { raise: 0.35 },
  },
  sit_slumped: {
    pelvis: { y: 0.05 },
    torso: { lean: 18 },
    head: { tilt: 22 },
    shoulder_l: { rot: -5 },
    shoulder_r: { rot: -5 },
    elbow_l: { rot: 90 },
    elbow_r: { rot: 90 },
    hip_l: { rot: 65 },
    hip_r: { rot: 65 },
    knee_l: { rot: 80 },
    knee_r: { rot: 80 },
    eyelids: { open: 0.65 },
  },
  head_snap_up: {
    head: { tilt: -14 },
    torso: { lean: -4 },
    brow: { raise: 0.8 },
    eyelids: { open: 1 },
  },
  lean_forward: {
    torso: { lean: 14 },
    head: { tilt: 6 },
    shoulder_l: { rot: -12 },
    shoulder_r: { rot: -12 },
  },
  stand_still: {},
  walk_slow: {
    pelvis: { y: 0.005 },
  },
  run_away: {
    pelvis: { y: 0.01 },
    torso: { lean: 10 },
    head: { tilt: 4 },
  },
  crouch_hide: {
    pelvis: { y: 0.09 },
    torso: { lean: 10 },
    head: { tilt: 4 },
    hip_l: { rot: 70 },
    hip_r: { rot: 70 },
    knee_l: { rot: 95 },
    knee_r: { rot: 95 },
  },
  reach_for: {
    shoulder_r: { rot: 70 },
    elbow_r: { rot: 25 },
    hand_r: { rot: -10 },
    torso: { lean: 6 },
  },
  grab_sharp: {
    shoulder_r: { rot: 55 },
    elbow_r: { rot: 70 },
    hand_r: { rot: -25 },
    torso: { lean: 10 },
    brow: { raise: 0.5 },
  },
  look_back: {
    head: { rot: -45, tilt: -4 },
    torso: { rot: -10 },
  },
  stumble: {
    torso: { lean: 18, rot: 6 },
    head: { tilt: 10 },
    shoulder_l: { rot: 40 },
    shoulder_r: { rot: -20 },
  },
  push_door: {
    shoulder_l: { rot: 55 },
    shoulder_r: { rot: 55 },
    elbow_l: { rot: 15 },
    elbow_r: { rot: 15 },
    torso: { lean: 18 },
  },
  kneel_down: {
    pelvis: { y: 0.12 },
    hip_l: { rot: 95 },
    hip_r: { rot: 20 },
    knee_l: { rot: 110 },
    knee_r: { rot: 20 },
    torso: { lean: 6 },
  },
  raise_hands: {
    shoulder_l: { rot: 150 },
    shoulder_r: { rot: 150 },
    elbow_l: { rot: 20 },
    elbow_r: { rot: 20 },
    hand_l: { rot: 10 },
    hand_r: { rot: -10 },
  },
  freeze: {
    brow: { raise: 0.6 },
    eyelids: { open: 1 },
  },
};

// Циклические модификаторы движения, которые
// накладываются поверх позы и дают жизнь кадру.
// amp — амплитуда, hz — частота в герцах.
const CYCLES = {
  breath_calm: {
    torso: { lean: { amp: 1.1, hz: 0.25 } },
    shoulder_l: { rot: { amp: 1.5, hz: 0.25 } },
    shoulder_r: { rot: { amp: 1.5, hz: 0.25 } },
  },
  breath_tense: {
    torso: { lean: { amp: 1.8, hz: 0.6 } },
    shoulder_l: { rot: { amp: 2.5, hz: 0.6 } },
    shoulder_r: { rot: { amp: 2.5, hz: 0.6 } },
    head: { tilt: { amp: 0.8, hz: 0.6 } },
  },
  blink_slow: {
    eyelids: { open: { amp: 0.5, hz: 0.2 } },
  },
  weight_shift: {
    pelvis: { x: { amp: 0.004, hz: 0.18 } },
    hip_l: { rot: { amp: 2, hz: 0.18 } },
    hip_r: { rot: { amp: 2, hz: 0.18 } },
  },
  walk_cycle: {
    pelvis: { y: { amp: 0.012, hz: 1.4 } },
    hip_l: { rot: { amp: 22, hz: 1.4, phase: 0 } },
    hip_r: { rot: { amp: 22, hz: 1.4, phase: 0.5 } },
    knee_l: { rot: { amp: 18, hz: 1.4, phase: 0.1 } },
    knee_r: { rot: { amp: 18, hz: 1.4, phase: 0.6 } },
    shoulder_l: { rot: { amp: 10, hz: 1.4, phase: 0.5 } },
    shoulder_r: { rot: { amp: 10, hz: 1.4, phase: 0 } },
  },
  run_cycle: {
    pelvis: { y: { amp: 0.024, hz: 2.6 } },
    hip_l: { rot: { amp: 38, hz: 2.6, phase: 0 } },
    hip_r: { rot: { amp: 38, hz: 2.6, phase: 0.5 } },
    knee_l: { rot: { amp: 32, hz: 2.6, phase: 0.1 } },
    knee_r: { rot: { amp: 32, hz: 2.6, phase: 0.6 } },
    shoulder_l: { rot: { amp: 28, hz: 2.6, phase: 0.5 } },
    shoulder_r: { rot: { amp: 28, hz: 2.6, phase: 0 } },
  },
};

// Какие циклы включает каждое действие.
const ACTION_CYCLES = {
  sit_tense: ["breath_tense", "blink_slow"],
  sit_slumped: ["breath_calm"],
  head_snap_up: ["breath_tense"],
  lean_forward: ["breath_tense", "blink_slow"],
  stand_still: ["breath_calm", "weight_shift"],
  walk_slow: ["walk_cycle", "breath_calm"],
  run_away: ["run_cycle", "breath_tense"],
  crouch_hide: ["breath_tense", "blink_slow"],
  reach_for: ["breath_tense"],
  grab_sharp: ["breath_tense"],
  look_back: ["breath_tense", "blink_slow"],
  stumble: ["breath_tense"],
  push_door: ["breath_tense"],
  kneel_down: ["breath_calm"],
  raise_hands: ["breath_tense"],
  freeze: ["blink_slow"],
};

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function mergeInto(target, patch) {
  for (const [joint, values] of Object.entries(
    patch,
  )) {
    target[joint] ||= {};

    for (const [key, number] of Object.entries(
      values,
    )) {
      target[joint][key] =
        (target[joint][key] || 0) + number;
    }
  }
}// engine/steps/choreo.mjs — ЧАСТЬ 2/2
// Генерация кривых кадра, камеры, акцентов и
// точек звуковых событий.

function easeOutCubic(t) {
  const x = Math.min(1, Math.max(0, t));
  return 1 - Math.pow(1 - x, 3);
}

function easeInOutSine(t) {
  const x = Math.min(1, Math.max(0, t));
  return 0.5 - Math.cos(Math.PI * x) / 2;
}

function easeOutBack(t) {
  const x = Math.min(1, Math.max(0, t));
  const s = 1.7;

  return (
    1 +
    (s + 1) * Math.pow(x - 1, 3) +
    s * Math.pow(x - 1, 2)
  );
}

function entryBlend(frame, fps) {
  const window = Math.max(1, Math.round(fps * 0.4));
  return easeOutCubic(frame / window);
}

function rigAtFrame({
  frame,
  fps,
  action,
  tension,
  seedOffset,
}) {
  const overlay = POSE_OVERLAYS[action] || {};
  const blend = entryBlend(frame, fps);
  const rig = clone(NEUTRAL_RIG);

  for (const [joint, values] of Object.entries(
    overlay,
  )) {
    for (const [key, number] of Object.entries(
      values,
    )) {
      rig[joint][key] =
        (rig[joint][key] || 0) + number * blend;
    }
  }

  const cycles = ACTION_CYCLES[action] || [
    "breath_calm",
  ];

  const time = frame / fps + seedOffset;

  for (const name of cycles) {
    const definition = CYCLES[name];
    if (!definition) continue;

    for (const [joint, values] of Object.entries(
      definition,
    )) {
      for (const [key, params] of Object.entries(
        values,
      )) {
        const phase = params.phase || 0;
        const amplitude =
          params.amp *
          (name === "blink_slow"
            ? 1
            : 1 + tension * 0.05);

        rig[joint][key] =
          (rig[joint][key] || 0) +
          amplitude *
            Math.sin(
              2 *
                Math.PI *
                (params.hz * time + phase),
            );
      }
    }
  }

  rig.eyelids.open = Math.max(
    0,
    Math.min(1, rig.eyelids.open),
  );

  return rig;
}

function accentFrame({
  frame,
  accentFrame: hitFrame,
  type,
  fps,
}) {
  const preset = PHYSICS_ACCENTS[type];
  if (!preset) return { impulse: 0, phase: "settle" };

  const anticipateFrames = Math.round(fps * 0.18);
  const impactFrames = Math.round(fps * 0.1);
  const settleFrames = Math.round(fps * 0.9);

  const distance = frame - hitFrame;

  if (
    distance >= -anticipateFrames &&
    distance < 0
  ) {
    const t =
      (distance + anticipateFrames) /
      anticipateFrames;

    return {
      phase: "anticipate",
      impulse: -0.3 * easeInOutSine(t),
    };
  }

  if (distance >= 0 && distance < impactFrames) {
    return {
      phase: "impact",
      impulse: 1 - distance / impactFrames,
    };
  }

  if (
    distance >= impactFrames &&
    distance < impactFrames + settleFrames
  ) {
    const t =
      (distance - impactFrames) / settleFrames;

    const decay = Math.exp(-4 * t);
    const wobble = Math.sin(t * 22) * decay;

    return {
      phase:
        distance < impactFrames + settleFrames * 0.4
          ? "spray"
          : "settle",
      impulse: wobble * 0.7,
    };
  }

  return { phase: "idle", impulse: 0 };
}

function cameraFrame({
  frame,
  totalFrames,
  move,
  shake,
  fps,
  tension,
  accent,
  seedOffset,
}) {
  const definition =
    CAMERA_MOVES[move] || CAMERA_MOVES.slow_push;

  const progress =
    totalFrames > 1
      ? frame / (totalFrames - 1)
      : 0;

  const zoomTrack = definition.zoom || [1, 1];
  let zoom = zoomTrack[0];

  if (move === "snap_push") {
    const hold = 1 - (definition.hint || 0.22);

    if (progress < hold) {
      zoom = zoomTrack[0];
    } else {
      const t = (progress - hold) / (1 - hold);
      zoom =
        zoomTrack[0] +
        (zoomTrack[1] - zoomTrack[0]) *
          easeOutBack(t);
    }
  } else {
    const t = easeInOutSine(progress);
    zoom = zoomTrack[0] + (zoomTrack[1] - zoomTrack[0]) * t;
  }

  const panTrack = definition.pan || [0, 0];
  const tiltTrack = definition.tilt || [0, 0];

  const pan =
    panTrack[0] +
    (panTrack[1] - panTrack[0]) *
      easeInOutSine(progress);

  const tilt =
    tiltTrack[0] +
    (tiltTrack[1] - tiltTrack[0]) *
      easeInOutSine(progress);

  const seconds = frame / fps + seedOffset;

  const baseShake =
    shake * (1 + tension * 0.05);

  const noiseX =
    Math.sin(seconds * 17.3) +
    Math.sin(seconds * 9.1 + 1.3);

  const noiseY =
    Math.cos(seconds * 14.7) +
    Math.sin(seconds * 6.4 + 0.7);

  let shakeX = baseShake * noiseX * 6;
  let shakeY = baseShake * noiseY * 6;
  let shakeRot = baseShake * noiseX * 0.6;

  if (accent) {
    const kick = accentFrame({
      frame,
      accentFrame: accent.frame,
      type: accent.type,
      fps,
    });

    const strength = Math.abs(kick.impulse) * 18;

    shakeX += noiseX * strength;
    shakeY += (noiseY - 1.2) * strength;
    shakeRot += kick.impulse * 2.2;
  }

  return {
    zoom: Math.round(zoom * 10000) / 10000,
    pan_px: Math.round(pan * 100) / 100,
    tilt_px: Math.round(tilt * 100) / 100,
    shake_x: Math.round(shakeX * 100) / 100,
    shake_y: Math.round(shakeY * 100) / 100,
    rotation: Math.round(shakeRot * 100) / 100,
  };
}

function roundRig(rig) {
  const rounded = {};

  for (const [joint, values] of Object.entries(
    rig,
  )) {
    rounded[joint] = {};

    for (const [key, number] of Object.entries(
      values,
    )) {
      rounded[joint][key] =
        Math.round(number * 100) / 100;
    }
  }

  return rounded;
}

function buildShotMotion({
  shot,
  shotIndex,
  fps,
}) {
  const totalFrames = shot.duration_frames;
  const action =
    shot.actor && ACTIONS[shot.actor.action]
      ? shot.actor.action
      : null;

  const accent = shot.accent
    ? {
        type: shot.accent.type,
        frame: Math.round(
          shot.accent.at_second * fps,
        ),
      }
    : null;

  const seedOffset = shotIndex * 0.37;

  const frames = [];

  for (let frame = 0; frame < totalFrames; frame += 1) {
    const rig = action
      ? rigAtFrame({
          frame,
          fps,
          action,
          tension: shot.tension_level,
          seedOffset,
        })
      : null;

    if (accent && rig) {
      const kick = accentFrame({
        frame,
        accentFrame: accent.frame,
        type: accent.type,
        fps,
      });

      rig.torso.lean =
        (rig.torso.lean || 0) +
        kick.impulse * 8;

      rig.head.tilt =
        (rig.head.tilt || 0) +
        kick.impulse * 6;

      rig.pelvis.y =
        (rig.pelvis.y || 0) +
        Math.max(0, kick.impulse) * 0.015;
    }

    const camera = cameraFrame({
      frame,
      totalFrames,
      move: shot.camera.move,
      shake: shot.camera.shake,
      fps,
      tension: shot.tension_level,
      accent,
      seedOffset,
    });

    frames.push({
      f: frame,
      rig: rig ? roundRig(rig) : null,
      camera,
      accent_phase: accent
        ? accentFrame({
            frame,
            accentFrame: accent.frame,
            type: accent.type,
            fps,
          }).phase
        : null,
    });
  }

  return {
    scene_number: shot.scene_number,
    start: shot.start,
    end: shot.end,
    duration_frames: totalFrames,
    action,
    accent,
    frames,
  };
}

function soundTimeline(storyboard) {
  return storyboard.sound_events.map((event) => {
    const shot = storyboard.shots.find(
      (item) =>
        item.scene_number === event.scene_number,
    );

    const offset = Number(event.offset_seconds) || 0;

    return {
      ...event,
      time_seconds:
        Math.round((shot.start + offset) * 1000) /
        1000,
    };
  });
}

export async function choreographMotion() {
  const storyboard = JSON.parse(
    await fs.readFile(STORYBOARD_PATH, "utf8"),
  );

  const fps = storyboard.fps;

  await updateProgress(
    93,
    "Хореограф строит движение персонажа и камеры...",
  );

  const motionShots = storyboard.shots.map(
    (shot, index) =>
      buildShotMotion({
        shot,
        shotIndex: index,
        fps,
      }),
  );

  const motion = {
    schema_version: "1.0",
    fps,
    width: storyboard.width,
    height: storyboard.height,
    total_frames: storyboard.total_frames,
    shot_count: motionShots.length,
    shots: motionShots,
    sound_events: soundTimeline(storyboard),
    generated_at: new Date().toISOString(),
  };

  await fs.writeFile(
    OUTPUT_PATH,
    JSON.stringify(motion, null, 2),
  );

  await updateProgress(
    95,
    `Движение готово: ${motionShots.length} кадров, ` +
      `${motion.sound_events.length} звуковых событий.`,
  );

  console.log(
    "Хореограф завершён:",
    motionShots.length,
    "кадров.",
  );

  return motion;
}

const isMain =
  process.argv[1] &&
  import.meta.url ===
    pathToFileURL(process.argv[1]).href;

if (isMain) {
  choreographMotion().catch(async (error) => {
    console.error(error);

    await failProgress(
      `Хореограф остановлен:\n${error.message}`,
    );

    process.exitCode = 1;
  });
}
