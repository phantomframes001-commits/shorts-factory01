// engine/steps/voice.mjs
// Живая русская озвучка: нормализация текста, карточка подачи,
// два дубля, выбор лучшего, срез длинных пауз, тёплая обработка.

import fs from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { updateProgress, failProgress, sendAudio } from "../lib/telegram.mjs";
import { normalizeForSpeech } from "../lib/text-normalize.mjs";

const execFileAsync = promisify(execFile);

const SCRIPT_PATH = "engine/tmp/script.json";
const VERDICT_PATH = "engine/tmp/critic-verdict.json";
const RAW_PATH = "engine/tmp/voiceover-raw.pcm";
const WAV_PATH = "engine/tmp/voiceover.wav";
const MP3_PATH = "engine/tmp/voiceover.mp3";
const META_PATH = "engine/tmp/voice-metadata.json";
const TEXT_PATH = "engine/tmp/voice-text.txt";
const DEBUG_DIR = "engine/tmp/debug/voice";

const GEMINI_KEYS = parseKeys(process.env.GEMINI_API_KEYS);
const MODEL = process.env.GEMINI_TTS_MODEL || "gemini-2.5-flash-preview-tts";
const VOICE = process.env.GEMINI_TTS_VOICE || "Fenrir";
const SPEED = Number(process.env.VOICE_SPEED) || 1.02;
const MAX_ATTEMPTS = Number(process.env.TTS_MAX_ATTEMPTS) || 3;
const TAKE_COUNT = Math.min(2, Math.max(1, Number(process.env.VOICE_TAKES) || 2));
const REQUEST_TIMEOUT_MS = Number(process.env.TTS_TIMEOUT_MS) || 120_000;
const MAX_PAUSE_SECONDS = Number(process.env.VOICE_MAX_PAUSE_SECONDS) || 0.2;
const TARGET_WPM_MIN = Number(process.env.VOICE_TARGET_WPM_MIN) || 115;
const TARGET_WPM_MAX = Number(process.env.VOICE_TARGET_WPM_MAX) || 135;

const MIN_AUDIO_BYTES = 48_000;
const ABS_MIN_SECONDS = 15;
const ABS_MAX_SECONDS = 120;

const TAKE_PROFILES = [
  {
    id: "A",
    temperature: 0.82,
    style: "плотный тревожный рассказ, энергично, чётко, без крика",
  },
  {
    id: "B",
    temperature: 0.92,
    style: "ниже, ближе, напряжённее; хук тише, финал холоднее",
  },
];

function parseKeys(value) {
  const raw = String(value || "").trim();
  if (!raw) return [];
  if (raw.startsWith("[")) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.map(String).map((key) => key.trim()).filter(Boolean);
      }
    } catch {}
  }
  return raw.split(/[\n,;]+/).map((key) => key.trim()).filter(Boolean);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function safeMessage(value, max = 420) {
  return String(value || "")
    .replace(/key=[^&\s]+/gi, "key=[СКРЫТО]")
    .slice(0, max);
}

async function readJson(filePath) {
  return JSON.parse(await fs.readFile(filePath, "utf8"));
}

async function writeJson(filePath, value) {
  await fs.mkdir("engine/tmp", { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(value, null, 2));
}

async function writeText(filePath, value) {
  await fs.mkdir("engine/tmp", { recursive: true });
  await fs.writeFile(filePath, String(value || ""), "utf8");
}

function countWords(text) {
  return String(text || "").trim().split(/\s+/).filter(Boolean).length;
}

function endSentence(text) {
  const value = String(text || "").trim();
  return /[.!?…]$/.test(value) ? value : `${value}.`;
}

function roleName(scene, index, total) {
  const raw = String(scene?.beat_role || "").toLowerCase();
  if (raw.includes("hook")) return "hook";
  if (raw.includes("twist")) return "twist";
  if (raw.includes("ending") || raw.includes("final")) return "ending";
  if (raw.includes("escalation") || raw.includes("rising")) return "escalation";
  if (index === 0) return "hook";
  if (index >= total - 1) return "ending";
  if (index >= Math.floor(total * 0.65)) return "twist";
  if (index >= Math.floor(total * 0.35)) return "escalation";
  return "setup";
}

function roleDirection(role) {
  const map = {
    hook: "сразу в странность; тише, плотнее, без крика",
    setup: "понятно и живо, без дикторской торжественности",
    escalation: "темп чуть выше, напряжение растёт, фразы короче",
    twist: `ключевую деталь сказать медленнее, пауза не длиннее ${MAX_PAUSE_SECONDS} сек`,
    ending: "ниже и холоднее, оборвать без театральной паузы",
  };
  return map[role] || map.setup;
}

function prepareNarration(script) {
  if (!Array.isArray(script?.scenes)) {
    throw new Error("В script.json отсутствует scenes.");
  }

  const scenes = [];
  const warnings = [];
  const rhythmNotes = [];
  const accentWords = [];

  script.scenes.forEach((scene, index) => {
    const raw = endSentence(scene?.narration || "");
    if (!raw.trim()) return;

    const normalized = normalizeForSpeech(raw, { split: true, stress: true });
    const role = roleName(scene, index, script.scenes.length);

    scenes.push({
      scene_number: scene.scene_number || index + 1,
      role,
      raw_text: raw,
      speech_text: normalized.text,
      direction: roleDirection(role),
      rhythm: normalized.rhythm,
    });

    warnings.push(...(normalized.warnings || []).map(
      (item) => `Сцена ${index + 1}: ${item}`,
    ));
    rhythmNotes.push(...(normalized.rhythm?.notes || []));
    accentWords.push(...(normalized.accent_words || []));
  });

  if (!scenes.length) {
    throw new Error("В сценарии нет текста для озвучки.");
  }

  return {
    text: scenes.map((scene) => scene.speech_text).join(" ").replace(/\s+/g, " ").trim(),
    scenes,
    warnings: [...new Set(warnings)],
    rhythm_notes: [...new Set(rhythmNotes)],
    accent_words: [...new Set(accentWords)].slice(0, 18),
  };
}
function buildPerformanceCard(prepared, profile) {
  const sceneLines = prepared.scenes
    .map((scene) => `- Сцена ${scene.scene_number}, ${scene.role}: ${scene.direction}`)
    .join("\n");

  const accents = prepared.accent_words.length
    ? prepared.accent_words.join(", ")
    : "слова в конце коротких фраз";

  return [
    "Ты озвучиваешь короткое русское TikTok-видео.",
    "Это не диктор новостей, не рекламный ролик и не пересказ статьи.",
    "Это живой рассказчик, который говорит близко к слушателю.",
    "",
    `Актёрская задача дубля ${profile.id}: ${profile.style}.`,
    "",
    "Манера:",
    "- мужской голос, низкий, спокойный, живой;",
    "- не тараторь, но держи энергию;",
    "- не кричи и не изображай трейлер;",
    "- важные слова должны разбираться;",
    "- обычные микропаузы 0.06–0.16 секунды;",
    `- длинные пустые паузы запрещены, максимум ${MAX_PAUSE_SECONDS.toFixed(2)} секунды;`,
    "- пауза должна звучать как вдох, а не как дырка;",
    "- не делай все предложения одинаковой силой;",
    "- если есть прямая речь, произнеси её естественно, но голос резко не меняй.",
    "",
    "Роли сцен:",
    sceneLines,
    "",
    "Слова, которые нельзя проглотить:",
    accents,
    "",
    "Запрещено произносить служебные слова: сцена, хук, текст.",
    "Не добавляй приветствие, прощание или комментарий.",
    "Начни сразу с первого слова.",
  ].join("\n");
}

function buildSpeechPrompt(prepared, profile) {
  return [
    buildPerformanceCard(prepared, profile),
    "",
    "ПРОЧИТАЙ ТОЛЬКО ЭТОТ ТЕКСТ:",
    prepared.text,
  ].join("\n");
}

function extractAudio(payload) {
  const parts = payload?.candidates?.[0]?.content?.parts || [];
  for (const part of parts) {
    const inline = part.inlineData || part.inline_data;
    if (inline?.data) {
      return {
        buffer: Buffer.from(inline.data, "base64"),
        mimeType: inline.mimeType || inline.mime_type || "audio/L16;rate=24000",
      };
    }
  }
  throw new Error("Gemini TTS не вернул аудиоданные.");
}

function sampleRateFromMime(mimeType) {
  const match = String(mimeType).match(/rate[=:_-]?(\d+)/i);
  const rate = Number(match?.[1]);
  return Number.isFinite(rate) && rate >= 8_000 ? rate : 24_000;
}

async function requestTts({ apiKey, prepared, profile }) {
  const url =
    "https://generativelanguage.googleapis.com/" +
    `v1beta/models/${encodeURIComponent(MODEL)}` +
    `:generateContent?key=${encodeURIComponent(apiKey)}`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      method: "POST",
      signal: controller.signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: buildSpeechPrompt(prepared, profile) }] }],
        generationConfig: {
          temperature: profile.temperature,
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: VOICE },
            },
          },
        },
      }),
    });

    const raw = await response.text();
    let payload;

    try {
      payload = JSON.parse(raw);
    } catch {
      throw new Error(`Gemini TTS вернул невалидный JSON: ${safeMessage(raw)}`);
    }

    if (!response.ok) {
      const error = new Error(`Gemini TTS HTTP ${response.status}: ${safeMessage(raw)}`);
      error.status = response.status;
      throw error;
    }

    return extractAudio(payload);
  } finally {
    clearTimeout(timeout);
  }
}

async function runFfmpeg(args) {
  try {
    await execFileAsync("ffmpeg", ["-y", ...args], {
      maxBuffer: 20 * 1024 * 1024,
    });
  } catch (error) {
    throw new Error(`ffmpeg: ${safeMessage(error.stderr || error.stdout || error.message)}`);
  }
}

async function runFfmpegCapture(args) {
  try {
    const result = await execFileAsync("ffmpeg", ["-hide_banner", ...args], {
      maxBuffer: 20 * 1024 * 1024,
    });
    return `${result.stdout || ""}\n${result.stderr || ""}`;
  } catch (error) {
    return String(error.stderr || error.stdout || error.message || "");
  }
}

async function audioDuration(filePath) {
  try {
    const { stdout } = await execFileAsync("ffprobe", [
      "-v", "error",
      "-show_entries", "format=duration",
      "-of", "default=noprint_wrappers=1:nokey=1",
      filePath,
    ]);
    const duration = Number(String(stdout).trim());
    return Number.isFinite(duration) ? duration : 0;
  } catch {
    return 0;
  }
}

function voiceFilters(includePauseTrim) {
  const filters = [
    "highpass=f=80",
    "lowpass=f=11500",
    SPEED !== 1 ? `atempo=${SPEED}` : null,
    includePauseTrim
      ? `silenceremove=stop_periods=-1:stop_duration=${Math.max(0.18, MAX_PAUSE_SECONDS + 0.03).toFixed(2)}:stop_threshold=-44dB:window=0.035`
      : null,
    "acompressor=threshold=-20dB:ratio=2.4:attack=12:release=140:makeup=1.4",
    "alimiter=limit=0.93:level=false",
    "loudnorm=I=-16:TP=-1.5:LRA=9",
  ];
  return filters.filter(Boolean).join(",");
}

async function sourceToWav({ buffer, mimeType, takeId }) {
  if (!Buffer.isBuffer(buffer) || buffer.length < MIN_AUDIO_BYTES) {
    throw new Error(`Аудио слишком маленькое: ${buffer?.length || 0} байт.`);
  }

  await fs.mkdir(DEBUG_DIR, { recursive: true });
  const sourceRaw = `${DEBUG_DIR}/take-${takeId}-raw.pcm`;
  const sourceWav = `${DEBUG_DIR}/take-${takeId}-source.wav`;
  const isWav = String(mimeType).toLowerCase().includes("wav") ||
    (buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46);

  if (isWav) {
    await fs.writeFile(sourceWav, buffer);
    return sourceWav;
  }

  await fs.writeFile(sourceRaw, buffer);
  await fs.copyFile(sourceRaw, RAW_PATH);

  await runFfmpeg([
    "-f", "s16le",
    "-ar", String(sampleRateFromMime(mimeType)),
    "-ac", "1",
    "-i", sourceRaw,
    "-c:a", "pcm_s16le",
    sourceWav,
  ]);

  return sourceWav;
}
async function processVoice({ sourceWav, takeId }) {
  const outWav = `${DEBUG_DIR}/take-${takeId}-processed.wav`;
  const outMp3 = `${DEBUG_DIR}/take-${takeId}.mp3`;
  let pauseFilterApplied = true;

  try {
    await runFfmpeg([
      "-i", sourceWav,
      "-filter:a", voiceFilters(true),
      "-ar", "48000",
      "-ac", "2",
      "-c:a", "pcm_s16le",
      outWav,
    ]);
  } catch (error) {
    pauseFilterApplied = false;
    console.error("Срез пауз не прошёл, мягкая обработка:", safeMessage(error.message));
    await runFfmpeg([
      "-i", sourceWav,
      "-filter:a", voiceFilters(false),
      "-ar", "48000",
      "-ac", "2",
      "-c:a", "pcm_s16le",
      outWav,
    ]);
  }

  await runFfmpeg(["-i", outWav, "-b:a", "192k", outMp3]);
  return { wav: outWav, mp3: outMp3, pause_filter_applied: pauseFilterApplied };
}

async function detectPauses(filePath) {
  const output = await runFfmpegCapture([
    "-i", filePath,
    "-af", `silencedetect=noise=-42dB:d=${MAX_PAUSE_SECONDS.toFixed(2)}`,
    "-f", "null", "-",
  ]);

  const pauses = [];
  const starts = [];

  for (const line of output.split("\n")) {
    const start = line.match(/silence_start:\s*([0-9.]+)/);
    if (start) {
      starts.push(Number(start[1]));
      continue;
    }

    const end = line.match(/silence_end:\s*([0-9.]+)\s*\|\s*silence_duration:\s*([0-9.]+)/);
    if (end) {
      pauses.push({
        start: starts.shift() ?? null,
        end: Number(end[1]),
        duration: Number(end[2]),
      });
    }
  }

  const values = pauses.map((item) => item.duration).filter(Number.isFinite);
  return {
    count: pauses.length,
    max: values.length ? Math.max(...values) : 0,
    pauses: pauses.slice(0, 20),
  };
}

async function readDynamics(filePath) {
  const output = await runFfmpegCapture([
    "-i", filePath,
    "-af", "astats=metadata=1:reset=0",
    "-f", "null", "-",
  ]);

  const dynamic = [...output.matchAll(/Dynamic range:\s*([0-9.]+)/g)]
    .map((match) => Number(match[1]))
    .filter(Number.isFinite)
    .at(-1);

  const rms = [...output.matchAll(/RMS level dB:\s*(-?[0-9.]+)/g)]
    .map((match) => Number(match[1]))
    .filter(Number.isFinite)
    .at(-1);

  return { dynamic_range: dynamic ?? null, rms_db: rms ?? null };
}

function durationBounds(script) {
  const planned = Number(script.total_estimated_seconds) || 50;
  return {
    planned,
    minimum: Math.max(ABS_MIN_SECONDS, planned * 0.48),
    maximum: Math.min(ABS_MAX_SECONDS, Math.max(95, planned * 1.8)),
  };
}

function acceptableDuration(duration, bounds) {
  return Number.isFinite(duration) && duration >= bounds.minimum && duration <= bounds.maximum;
}

function scoreTake({ duration, bounds, wordCount, pauses, dynamics }) {
  const wpm = duration > 0 ? (wordCount / duration) * 60 : 0;
  const targetMid = (TARGET_WPM_MIN + TARGET_WPM_MAX) / 2;

  const wpmPenalty = wpm < TARGET_WPM_MIN
    ? (TARGET_WPM_MIN - wpm) * 1.2
    : wpm > TARGET_WPM_MAX
      ? (wpm - TARGET_WPM_MAX) * 1.2
      : Math.abs(wpm - targetMid) * 0.25;

  const pausePenalty = pauses.count * 8 + Math.max(0, pauses.max - MAX_PAUSE_SECONDS) * 40;
  const durationPenalty = acceptableDuration(duration, bounds) ? 0 : 35;
  const dynamic = Number(dynamics.dynamic_range);
  const dynamicPenalty = Number.isFinite(dynamic)
    ? dynamic < 5 ? 8 : dynamic > 35 ? 6 : 0
    : 3;

  return {
    score: Math.round(Math.max(0, 100 - wpmPenalty - pausePenalty - durationPenalty - dynamicPenalty) * 10) / 10,
    wpm: Math.round(wpm),
  };
}

async function analyzeTake({ filePath, script, wordCount }) {
  const bounds = durationBounds(script);
  const duration = await audioDuration(filePath);
  const pauses = await detectPauses(filePath);
  const dynamics = await readDynamics(filePath);
  return {
    duration,
    bounds,
    pauses,
    dynamics,
    ...scoreTake({ duration, bounds, wordCount, pauses, dynamics }),
  };
}

async function buildTake({ prepared, script, profile, takeIndex }) {
  const errors = [];
  const start = (Number(process.env.GITHUB_RUN_NUMBER) || takeIndex) % GEMINI_KEYS.length;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    await updateProgress(79, `Озвучка: дубль ${profile.id}, попытка ${attempt}/${MAX_ATTEMPTS}...`);

    for (let offset = 0; offset < GEMINI_KEYS.length; offset += 1) {
      const keyIndex = (start + offset) % GEMINI_KEYS.length;

      try {
        const audio = await requestTts({ apiKey: GEMINI_KEYS[keyIndex], prepared, profile });
        const sourceWav = await sourceToWav({
          buffer: audio.buffer,
          mimeType: audio.mimeType,
          takeId: profile.id,
        });
        const files = await processVoice({ sourceWav, takeId: profile.id });
        const metrics = await analyzeTake({
          filePath: files.mp3,
          script,
          wordCount: countWords(prepared.text),
        });

        return {
          id: profile.id,
          take_index: takeIndex,
          key_index: keyIndex + 1,
          attempt,
          profile: profile.style,
          mime_type: audio.mimeType,
          source_bytes: audio.buffer.length,
          files,
          ...metrics,
        };
      } catch (error) {
        errors.push(`дубль ${profile.id}, попытка ${attempt}, ключ ${keyIndex + 1}: ${safeMessage(error.message, 180)}`);
        console.error("TTS дубль не прошёл:", safeMessage(error.message));
        if (Number(error.status) === 429) break;
      }
    }

    if (attempt < MAX_ATTEMPTS) await sleep(1500 * attempt);
  }

  throw new Error(`Дубль ${profile.id} не получился.\n${errors.slice(-3).join("\n")}`);
}

function chooseBestTake(takes) {
  const best = [...takes].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.pauses.count !== b.pauses.count) return a.pauses.count - b.pauses.count;
    return Math.abs(a.wpm - 126) - Math.abs(b.wpm - 126);
  })[0];

  return {
    best,
    reason: `score ${best.score}, ${best.wpm} слов/мин, длинных пауз: ${best.pauses.count}, макс. пауза: ${best.pauses.max.toFixed(2)} сек`,
  };
}

function buildCaption({ script, meta }) {
  const lines = [
    `Озвучка: "${script.title}"`,
    `${meta.actual_seconds} сек, ${meta.word_count} слов`,
    `${meta.voice} x${meta.speed}, дубль ${meta.chosen_take}`,
    `Оценка: ${meta.voice_score}/100`,
    `Темп: ${meta.wpm} слов/мин`,
    `Паузы >${MAX_PAUSE_SECONDS.toFixed(2)} сек: ${meta.long_pause_count}`,
  ];

  const notes = [...new Set(meta.warnings || [])].slice(0, 3);
  if (notes.length) lines.push("", "Заметки:", notes.map((x) => `• ${x}`).join("\n"));
  return lines.join("\n");
}

export async function generateVoice() {
  if (!GEMINI_KEYS.length) throw new Error("Нет GEMINI_API_KEYS.");

  const verdict = await readJson(VERDICT_PATH);
  if (verdict.verdict !== "approved") {
    throw new Error("Озвучка запрещена: критик не одобрил сценарий.");
  }

  const script = await readJson(SCRIPT_PATH);

  await updateProgress(78, "Готовлю текст к озвучке: ё, числа, ударения, ритм...");

  const prepared = prepareNarration(script);
  const wordCount = countWords(prepared.text);

  await fs.mkdir(DEBUG_DIR, { recursive: true });
  await writeText(TEXT_PATH, prepared.text);
  await writeJson(`${DEBUG_DIR}/prepared.json`, prepared);

  const takes = [];
  for (let i = 0; i < TAKE_PROFILES.slice(0, TAKE_COUNT).length; i += 1) {
    const profile = TAKE_PROFILES[i];
    try {
      const take = await buildTake({ prepared, script, profile, takeIndex: i + 1 });
      takes.push(take);
      console.log(`Дубль ${take.id}: score ${take.score}, ${take.wpm} wpm, ${take.duration.toFixed(2)} сек.`);
    } catch (error) {
      console.error(`Дубль ${profile.id} провален:`, safeMessage(error.message));
      if (!takes.length && i === TAKE_COUNT - 1) throw error;
    }
  }

  if (!takes.length) throw new Error("Не удалось получить ни одного дубля озвучки.");

  const { best, reason } = chooseBestTake(takes);
  if (!acceptableDuration(best.duration, best.bounds)) {
    throw new Error(
      `Лучший дубль ${best.id} вне диапазона: ${best.duration.toFixed(1)} сек, ` +
      `надо ${best.bounds.minimum.toFixed(1)}–${best.bounds.maximum.toFixed(1)} сек.`,
    );
  }

  await fs.copyFile(best.files.wav, WAV_PATH);
  await fs.copyFile(best.files.mp3, MP3_PATH);

  const meta = {
    schema_version: "2.0",
    model: MODEL,
    voice: VOICE,
    speed: SPEED,
    language: "ru",
    word_count: wordCount,
    planned_seconds: Number(script.total_estimated_seconds) || null,
    actual_seconds: Math.round(best.duration * 100) / 100,
    chosen_take: best.id,
    chosen_reason: reason,
    voice_score: best.score,
    wpm: best.wpm,
    target_wpm: [TARGET_WPM_MIN, TARGET_WPM_MAX],
    long_pause_count: best.pauses.count,
    max_pause_seconds: Math.round(best.pauses.max * 100) / 100,
    pause_filter_applied: best.files.pause_filter_applied,
    warnings: prepared.warnings,
    rhythm_notes: prepared.rhythm_notes,
    accent_words: prepared.accent_words,
    dynamics: best.dynamics,
    takes: takes.map((take) => ({
      id: take.id,
      score: take.score,
      wpm: take.wpm,
      duration_seconds: Math.round(take.duration * 100) / 100,
      long_pause_count: take.pauses.count,
      max_pause_seconds: Math.round(take.pauses.max * 100) / 100,
      key_index: take.key_index,
      attempt: take.attempt,
    })),
    source_mime_type: best.mime_type,
    source_bytes: best.source_bytes,
    generation_attempt: best.attempt,
    generated_at: new Date().toISOString(),
    files: { wav: WAV_PATH, mp3: MP3_PATH, speech_text: TEXT_PATH },
  };

  await writeJson(META_PATH, meta);
  await writeJson(`${DEBUG_DIR}/takes.json`, meta.takes);

  await updateProgress(82, `Озвучка готова: дубль ${best.id}, ${best.duration.toFixed(1)} сек, ${best.wpm} слов/мин, score ${best.score}.`);

  if (process.env.SEND_VOICE_PREVIEW !== "false") {
    await sendAudio(MP3_PATH, buildCaption({ script, meta }));
  }

  console.log("Озвучка готова:", MP3_PATH, best.duration.toFixed(2), "секунд.", reason);
  return meta;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  generateVoice().catch(async (error) => {
    console.error(error);
    await failProgress(`Озвучка остановлена:\n${error.message}`);
    process.exitCode = 1;
  });
}

// ===== КОНЕЦ ФАЙЛА =====
