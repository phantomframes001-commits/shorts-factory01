// engine/steps/sound.mjs — ЧАСТЬ 1/2
// Звукорежиссёр: синтез SFX через ffmpeg + микс.
// Не требует скачивания библиотек звуков.

import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import {
  updateProgress,
  failProgress,
} from "../lib/telegram.mjs";

const execFileAsync = promisify(execFile);

const MOTION_PATH = "engine/tmp/motion.json";
const VOICE_PATH = "engine/tmp/voiceover.mp3";
const OUTPUT_PATH = "engine/tmp/soundtrack.mp3";
const TMP_DIR = "engine/tmp/sfx";

const SAMPLE_RATE = 48_000;
const CHANNELS = 2;
const BITRATE = "192k";

const VOICE_LEVEL =
  Number(process.env.VOICE_LEVEL) || 1.0;

const AMBIENCE_LEVEL =
  Number(process.env.AMBIENCE_LEVEL) || 0.18;

const SFX_LEVEL =
  Number(process.env.SFX_LEVEL) || 0.65;

function sleep(ms) {
  return new Promise((resolve) =>
    setTimeout(resolve, ms),
  );
}

function safeMessage(value, max = 400) {
  return String(value || "").slice(0, max);
}

async function runFfmpeg(args, label) {
  try {
    const { stderr } = await execFileAsync(
      "ffmpeg",
      ["-y", ...args],
      { maxBuffer: 32 * 1024 * 1024 },
    );

    if (
      stderr &&
      stderr.toLowerCase().includes("error")
    ) {
      console.error(
        `ffmpeg (${label}) stderr:`,
        safeMessage(stderr),
      );
    }
  } catch (error) {
    throw new Error(
      `ffmpeg (${label}): ` +
        safeMessage(
          error.stderr || error.message,
        ),
    );
  }
}

async function audioDuration(filePath) {
  try {
    const { stdout } = await execFileAsync(
      "ffprobe",
      [
        "-v", "error",
        "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1",
        filePath,
      ],
      { maxBuffer: 1024 * 1024 },
    );

    const value = Number(
      String(stdout).trim(),
    );

    return Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}

// Синтезирует звук через ffmpeg lavfi.
// Возвращает путь к созданному WAV-файлу.
// Каждый синтезатор — набор фильтров без внешних файлов.
const SYNTHESIZERS = {
  // Переходы
  tr_whoosh: async (outPath) => {
    await runFfmpeg([
      "-f", "lavfi",
      "-i",
      "anoisesrc=d=0.35:color=brown:a=0.5," +
        "aresample=48000," +
        "atempo=1.0," +
        "highpass=f=300," +
        "lowpass=f=5000," +
        "afade=t=in:st=0:d=0.05," +
        "afade=t=out:st=0.28:d=0.07",
      "-t", "0.35",
      "-ar", "48000", "-ac", "2",
      outPath,
    ], "tr_whoosh");
  },

  tr_light_snap: async (outPath) => {
    await runFfmpeg([
      "-f", "lavfi",
      "-i",
      "sine=f=1800:d=0.06:a=0.6," +
        "aresample=48000," +
        "afade=t=out:st=0.02:d=0.04",
      "-t", "0.1",
      "-ar", "48000", "-ac", "2",
      outPath,
    ], "tr_light_snap");
  },

  tr_blackout: async (outPath) => {
    await runFfmpeg([
      "-f", "lavfi",
      "-i",
      "anoisesrc=d=0.12:color=brown:a=0.3," +
        "lowpass=f=180," +
        "afade=t=in:st=0:d=0.02," +
        "afade=t=out:st=0.09:d=0.03",
      "-t", "0.14",
      "-ar", "48000", "-ac", "2",
      outPath,
    ], "tr_blackout");
  },

  tr_flash: async (outPath) => {
    await runFfmpeg([
      "-f", "lavfi",
      "-i",
      "sine=f=3200:d=0.04:a=0.8," +
        "aresample=48000," +
        "afade=t=out:st=0.01:d=0.03",
      "-t", "0.07",
      "-ar", "48000", "-ac", "2",
      outPath,
    ], "tr_flash");
  },

  tr_glitch: async (outPath) => {
    await runFfmpeg([
      "-f", "lavfi",
      "-i",
      "anoisesrc=d=0.08:color=white:a=0.7," +
        "bandpass=f=2000:width_type=o:w=2," +
        "afade=t=in:st=0:d=0.01," +
        "afade=t=out:st=0.06:d=0.02",
      "-t", "0.1",
      "-ar", "48000", "-ac", "2",
      outPath,
    ], "tr_glitch");
  },

  tr_zoom_blur: async (outPath) => {
    await runFfmpeg([
      "-f", "lavfi",
      "-i",
      "anoisesrc=d=0.25:color=pink:a=0.4," +
        "highpass=f=200," +
        "lowpass=f=4000," +
        "afade=t=in:st=0:d=0.04," +
        "afade=t=out:st=0.2:d=0.05",
      "-t", "0.28",
      "-ar", "48000", "-ac", "2",
      outPath,
    ], "tr_zoom_blur");
  },

  // Физические акценты
  fx_drop_impact: async (outPath) => {
    await runFfmpeg([
      "-f", "lavfi",
      "-i",
      "anoisesrc=d=0.5:color=brown:a=1.0," +
        "aresample=48000," +
        "lowpass=f=800," +
        "highpass=f=60," +
        "afade=t=in:st=0:d=0.005," +
        "afade=t=out:st=0.18:d=0.32," +
        "aeval=val(0)*abs(sin(t*120*2*PI)):c=same",
      "-t", "0.5",
      "-ar", "48000", "-ac", "2",
      outPath,
    ], "fx_drop_impact");
  },

  fx_door_slam: async (outPath) => {
    await runFfmpeg([
      "-f", "lavfi",
      "-i",
      "anoisesrc=d=0.8:color=brown:a=1.0," +
        "lowpass=f=600," +
        "highpass=f=40," +
        "afade=t=in:st=0:d=0.004," +
        "afade=t=out:st=0.2:d=0.6",
      "-t", "0.8",
      "-ar", "48000", "-ac", "2",
      outPath,
    ], "fx_door_slam");
  },

  fx_whoosh_pass: async (outPath) => {
    await runFfmpeg([
      "-f", "lavfi",
      "-i",
      "anoisesrc=d=0.6:color=pink:a=0.75," +
        "highpass=f=400," +
        "lowpass=f=6000," +
        "afade=t=in:st=0:d=0.08," +
        "afade=t=out:st=0.42:d=0.18",
      "-t", "0.6",
      "-ar", "48000", "-ac", "2",
      outPath,
    ], "fx_whoosh_pass");
  },

  fx_body_thud: async (outPath) => {
    await runFfmpeg([
      "-f", "lavfi",
      "-i",
      "anoisesrc=d=0.6:color=brown:a=0.9," +
        "lowpass=f=320," +
        "highpass=f=30," +
        "afade=t=in:st=0:d=0.006," +
        "afade=t=out:st=0.14:d=0.46",
      "-t", "0.6",
      "-ar", "48000", "-ac", "2",
      outPath,
    ], "fx_body_thud");
  },

  fx_metal_creak: async (outPath) => {
    await runFfmpeg([
      "-f", "lavfi",
      "-i",
      "anoisesrc=d=1.2:color=white:a=0.3," +
        "bandpass=f=1400:width_type=o:w=0.8," +
        "afade=t=in:st=0:d=0.1," +
        "afade=t=out:st=0.9:d=0.3",
      "-t", "1.2",
      "-ar", "48000", "-ac", "2",
      outPath,
    ], "fx_metal_creak");
  },

  fx_glass_break: async (outPath) => {
    await runFfmpeg([
      "-f", "lavfi",
      "-i",
      "anoisesrc=d=0.7:color=white:a=0.9," +
        "highpass=f=1200," +
        "afade=t=in:st=0:d=0.004," +
        "afade=t=out:st=0.18:d=0.52",
      "-t", "0.7",
      "-ar", "48000", "-ac", "2",
      outPath,
    ], "fx_glass_break");
  },

  // Атмосфера (лупы, зацикливаются на длину видео)
  amb_room_tone: async (outPath, duration) => {
    await runFfmpeg([
      "-f", "lavfi",
      "-i",
      `anoisesrc=d=${duration}:color=brown:a=0.04,` +
        "lowpass=f=320," +
        "highpass=f=30",
      "-t", String(duration),
      "-ar", "48000", "-ac", "2",
      outPath,
    ], "amb_room_tone");
  },

  amb_wind_low: async (outPath, duration) => {
    await runFfmpeg([
      "-f", "lavfi",
      "-i",
      `anoisesrc=d=${duration}:color=brown:a=0.08,` +
        "lowpass=f=220," +
        "highpass=f=20",
      "-t", String(duration),
      "-ar", "48000", "-ac", "2",
      outPath,
    ], "amb_wind_low");
  },

  amb_night_field: async (outPath, duration) => {
    await runFfmpeg([
      "-f", "lavfi",
      "-i",
      `anoisesrc=d=${duration}:color=brown:a=0.05,` +
        "lowpass=f=280," +
        "highpass=f=25",
      "-t", String(duration),
      "-ar", "48000", "-ac", "2",
      outPath,
    ], "amb_night_field");
  },

  amb_forest: async (outPath, duration) => {
    await runFfmpeg([
      "-f", "lavfi",
      "-i",
      `anoisesrc=d=${duration}:color=pink:a=0.06,` +
        "lowpass=f=800," +
        "highpass=f=60",
      "-t", String(duration),
      "-ar", "48000", "-ac", "2",
      outPath,
    ], "amb_forest");
  },

  amb_rain: async (outPath, duration) => {
    await runFfmpeg([
      "-f", "lavfi",
      "-i",
      `anoisesrc=d=${duration}:color=white:a=0.14,` +
        "lowpass=f=4000," +
        "highpass=f=200",
      "-t", String(duration),
      "-ar", "48000", "-ac", "2",
      outPath,
    ], "amb_rain");
  },

  amb_low_rumble: async (outPath, duration) => {
    await runFfmpeg([
      "-f", "lavfi",
      "-i",
      `anoisesrc=d=${duration}:color=brown:a=0.12,` +
        "lowpass=f=90," +
        "highpass=f=18",
      "-t", String(duration),
      "-ar", "48000", "-ac", "2",
      outPath,
    ], "amb_low_rumble");
  },

  amb_drip: async (outPath, duration) => {
    await runFfmpeg([
      "-f", "lavfi",
      "-i",
      `anoisesrc=d=${duration}:color=brown:a=0.03,` +
        "lowpass=f=180," +
        "highpass=f=20",
      "-t", String(duration),
      "-ar", "48000", "-ac", "2",
      outPath,
    ], "amb_drip");
  },
};

async function synthesize(sfxId, outPath, duration) {
  const synth = SYNTHESIZERS[sfxId];

  if (!synth) {
    console.error(
      `Нет синтезатора для ${sfxId}, пропускаю.`,
    );
    return false;
  }

  try {
    await synth(outPath, duration || 5);
    return true;
  } catch (error) {
    console.error(
      `Синтез ${sfxId} не удался:`,
      error.message,
    );
    return false;
  }
}// engine/steps/sound.mjs — ЧАСТЬ 2/2
// Сборка финального микса.

function isAmbience(sfxId) {
  return String(sfxId).startsWith("amb_");
}

function groupEvents(events) {
  const ambience = [];
  const accents = [];
  const transitions = [];

  for (const event of events) {
    if (isAmbience(event.sfx)) {
      ambience.push(event);
    } else if (event.kind === "accent") {
      accents.push(event);
    } else {
      transitions.push(event);
    }
  }

  return { ambience, accents, transitions };
}

async function buildAmbienceMix({
  events,
  totalDuration,
  tmpDir,
}) {
  const seen = new Set();
  const inputs = [];
  const filterParts = [];
  let idx = 0;

  for (const event of events) {
    if (seen.has(event.sfx)) continue;
    seen.add(event.sfx);

    const sfxPath = path.join(
      tmpDir,
      `${event.sfx}.wav`,
    );

    const ok = await synthesize(
      event.sfx,
      sfxPath,
      totalDuration + 1,
    );

    if (!ok) continue;

    inputs.push("-i", sfxPath);

    const density =
      Number(event.density) || 0.5;

    const volume =
      Math.round(AMBIENCE_LEVEL * density * 100) /
      100;

    filterParts.push(
      `[${idx}]volume=${volume}[amb${idx}]`,
    );

    idx += 1;
  }

  if (!idx) return null;

  const labels = Array.from(
    { length: idx },
    (_, i) => `[amb${i}]`,
  );

  const filter =
    filterParts.join(";") +
    ";" +
    labels.join("") +
    `amix=inputs=${idx}:normalize=0[amix]`;

  const outPath = path.join(tmpDir, "ambience.wav");

  await runFfmpeg(
    [
      ...inputs,
      "-filter_complex", filter,
      "-map", "[amix]",
      "-t", String(totalDuration),
      "-ar", "48000", "-ac", "2",
      outPath,
    ],
    "ambience_mix",
  );

  return outPath;
}

async function buildSfxTrack({
  events,
  totalDuration,
  tmpDir,
}) {
  if (!events.length) return null;

  const inputs = [];
  const delays = [];

  for (const event of events) {
    const sfxPath = path.join(
      tmpDir,
      `${event.sfx}_${event.scene_number}.wav`,
    );

    const ok = await synthesize(
      event.sfx,
      sfxPath,
      2,
    );

    if (!ok) continue;

    const startMs = Math.round(
      Number(event.time_seconds) * 1000,
    );

    inputs.push({ file: sfxPath, startMs });
  }

  if (!inputs.length) return null;

  const filterInputs = [];
  const filterParts = [];

  inputs.forEach(({ file, startMs }, index) => {
    filterInputs.push("-i", file);

    filterParts.push(
      `[${index}]` +
        `adelay=${startMs}|${startMs},` +
        `volume=${SFX_LEVEL}` +
        `[sfx${index}]`,
    );

    delays.push(`[sfx${index}]`);
  });

  const filter =
    filterParts.join(";") +
    ";" +
    delays.join("") +
    `amix=inputs=${delays.length}:normalize=0[sfxout]`;

  const outPath = path.join(tmpDir, "sfx.wav");

  await runFfmpeg(
    [
      ...filterInputs,
      "-filter_complex", filter,
      "-map", "[sfxout]",
      "-t", String(totalDuration),
      "-ar", "48000", "-ac", "2",
      outPath,
    ],
    "sfx_track",
  );

  return outPath;
}

async function mixFinal({
  voicePath,
  ambiencePath,
  sfxPath,
  totalDuration,
  outputPath,
}) {
  const inputs = [
    "-i", voicePath,
  ];

  const filterParts = [
    `[0]volume=${VOICE_LEVEL}[voice]`,
  ];

  const labels = ["[voice]"];

  if (ambiencePath) {
    inputs.push("-i", ambiencePath);
    const idx = inputs.length / 2 - 1;
    filterParts.push(`[${idx}]anull[amb]`);
    labels.push("[amb]");
  }

  if (sfxPath) {
    inputs.push("-i", sfxPath);
    const idx = inputs.length / 2 - 1;
    filterParts.push(`[${idx}]anull[sfx]`);
    labels.push("[sfx]");
  }

  const filter =
    filterParts.join(";") +
    ";" +
    labels.join("") +
    `amix=inputs=${labels.length}:normalize=0,` +
    "loudnorm=I=-16:TP=-1.5:LRA=11," +
    "alimiter=limit=0.95[out]";

  await runFfmpeg(
    [
      ...inputs,
      "-filter_complex", filter,
      "-map", "[out]",
      "-t", String(totalDuration),
      "-ar", String(SAMPLE_RATE),
      "-ac", String(CHANNELS),
      "-b:a", BITRATE,
      outputPath,
    ],
    "final_mix",
  );
}

export async function mixSound() {
  const motion = JSON.parse(
    await fs.readFile(MOTION_PATH, "utf8"),
  );

  const voiceDuration =
    await audioDuration(VOICE_PATH);

  if (!voiceDuration) {
    throw new Error(
      "Нет voiceover.mp3 или он пустой.",
    );
  }

  const totalDuration =
    Math.max(
      voiceDuration,
      motion.total_frames / motion.fps,
    ) + 0.3;

  await fs.mkdir(TMP_DIR, { recursive: true });

  await updateProgress(
    96,
    "Звукорежиссёр собирает микс...",
  );

  const events = Array.isArray(
    motion.sound_events,
  )
    ? motion.sound_events
    : [];

  const { ambience, accents, transitions } =
    groupEvents(events);

  const [ambiencePath, sfxPath] =
    await Promise.all([
      buildAmbienceMix({
        events: ambience,
        totalDuration,
        tmpDir: TMP_DIR,
      }),
      buildSfxTrack({
        events: [...transitions, ...accents],
        totalDuration,
        tmpDir: TMP_DIR,
      }),
    ]);

  await mixFinal({
    voicePath: VOICE_PATH,
    ambiencePath,
    sfxPath,
    totalDuration,
    outputPath: OUTPUT_PATH,
  });

  const finalDuration =
    await audioDuration(OUTPUT_PATH);

  await updateProgress(
    97,
    `Саундтрек готов: ` +
      `${finalDuration.toFixed(1)} сек. ` +
      "Запускаю рендер...",
  );

  console.log(
    "Звукорежиссёр завершён:",
    OUTPUT_PATH,
    finalDuration.toFixed(2),
    "сек.",
  );

  return {
    path: OUTPUT_PATH,
    duration: finalDuration,
  };
}

const isMain =
  process.argv[1] &&
  import.meta.url ===
    pathToFileURL(process.argv[1]).href;

if (isMain) {
  mixSound().catch(async (error) => {
    console.error(error);

    await failProgress(
      `Звук остановлен:\n${error.message}`,
    );

    process.exitCode = 1;
  });
}
