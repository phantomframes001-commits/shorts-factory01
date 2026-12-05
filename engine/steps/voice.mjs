// engine/steps/voice.mjs
// Генерация единой озвучки через Gemini TTS.
// Голос Fenrir, скорость x1.12.
// Проверяет вердикт критика, размер аудио и реальную длительность.

import fs from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import {
  updateProgress,
  failProgress,
  sendAudio,
} from "../lib/telegram.mjs";

const execFileAsync = promisify(execFile);

const SCRIPT_PATH = "engine/tmp/script.json";
const VERDICT_PATH = "engine/tmp/critic-verdict.json";

const RAW_PATH = "engine/tmp/voiceover-raw.pcm";
const WAV_PATH = "engine/tmp/voiceover.wav";
const MP3_PATH = "engine/tmp/voiceover.mp3";
const META_PATH = "engine/tmp/voice-metadata.json";

const GEMINI_KEYS = parseKeys(
  process.env.GEMINI_API_KEYS,
);

const MODEL =
  process.env.GEMINI_TTS_MODEL ||
  "gemini-2.5-flash-preview-tts";

const VOICE =
  process.env.GEMINI_TTS_VOICE ||
  "Fenrir";

const SPEED =
  Number(process.env.VOICE_SPEED) || 1.12;

const MAX_ATTEMPTS =
  Number(process.env.TTS_MAX_ATTEMPTS) || 3;

const REQUEST_TIMEOUT_MS =
  Number(process.env.TTS_TIMEOUT_MS) || 120_000;

const MIN_PCM_BYTES = 48_000;
const ABSOLUTE_MIN_SECONDS = 15;
const ABSOLUTE_MAX_SECONDS = 120;

function parseKeys(value) {
  const raw = String(value || "").trim();
  if (!raw) return [];

  if (raw.startsWith("[")) {
    try {
      const parsed = JSON.parse(raw);

      if (Array.isArray(parsed)) {
        return parsed
          .map(String)
          .map((key) => key.trim())
          .filter(Boolean);
      }
    } catch {
      // Ниже пробуем обычное разделение.
    }
  }

  return raw
    .split(/[\n,;]+/)
    .map((key) => key.trim())
    .filter(Boolean);
}

function sleep(ms) {
  return new Promise((resolve) =>
    setTimeout(resolve, ms),
  );
}

function safeMessage(value, max = 400) {
  return String(value || "")
    .replace(/key=[^&\s]+/gi, "key=[СКРЫТО]")
    .slice(0, max);
}

async function readJson(filePath) {
  return JSON.parse(
    await fs.readFile(filePath, "utf8"),
  );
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

function narrationFromScript(script) {
  if (!Array.isArray(script?.scenes)) {
    throw new Error(
      "В script.json отсутствует массив scenes.",
    );
  }

  const parts = script.scenes
    .map((scene) =>
      String(scene?.narration || "").trim(),
    )
    .filter(Boolean);

  if (!parts.length) {
    throw new Error(
      "В сценарии нет текста для озвучки.",
    );
  }

  return parts.join("\n\n");
}

function countWords(text) {
  return String(text || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .length;
}

function buildSpeechPrompt(text) {
  return [
    "Озвучь следующий текст на русском языке.",
    "Манера: напряжённый кинематографичный рассказчик.",
    "Голос собранный, уверенный, без театрального переигрывания.",
    "Начни сразу с первой фразы, без приветствия.",
    "Не произноси инструкции, названия сцен и пояснения.",
    "На коротких фразах делай резкий ритм.",
    "Перед поворотами оставляй короткую естественную паузу.",
    "Финальную фразу оборви напряжённо, без морали.",
    "",
    "ТЕКСТ ДЛЯ ОЗВУЧКИ:",
    text,
  ].join("\n");
}

function extractAudio(payload) {
  const parts =
    payload?.candidates?.[0]?.content?.parts || [];

  for (const part of parts) {
    const inline =
      part.inlineData ||
      part.inline_data;

    if (inline?.data) {
      return {
        buffer: Buffer.from(
          inline.data,
          "base64",
        ),
        mimeType:
          inline.mimeType ||
          inline.mime_type ||
          "audio/L16;rate=24000",
      };
    }
  }

  throw new Error(
    "Gemini TTS не вернул аудиоданные.",
  );
}

function sampleRateFromMime(mimeType) {
  const match = String(mimeType).match(
    /rate[=:_-]?(\d+)/i,
  );

  const rate = Number(match?.[1]);

  return Number.isFinite(rate) && rate >= 8_000
    ? rate
    : 24_000;
}

async function requestTts(apiKey, text) {
  const url =
    "https://generativelanguage.googleapis.com/" +
    `v1beta/models/${encodeURIComponent(MODEL)}` +
    `:generateContent?key=${encodeURIComponent(apiKey)}`;

  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    REQUEST_TIMEOUT_MS,
  );

  try {
    const response = await fetch(url, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [
              {
                text: buildSpeechPrompt(text),
              },
            ],
          },
        ],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: VOICE,
              },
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
      throw new Error(
        `Gemini TTS вернул невалидный JSON: ` +
        safeMessage(raw),
      );
    }

    if (!response.ok) {
      const error = new Error(
        `Gemini TTS HTTP ${response.status}: ` +
        safeMessage(raw),
      );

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
    await execFileAsync(
      "ffmpeg",
      ["-y", ...args],
      {
        maxBuffer: 10 * 1024 * 1024,
      },
    );
  } catch (error) {
    const details =
      error.stderr ||
      error.stdout ||
      error.message;

    throw new Error(
      `ffmpeg: ${safeMessage(details)}`,
    );
  }
}

async function audioDuration(filePath) {
  try {
    const { stdout } = await execFileAsync(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        filePath,
      ],
      {
        maxBuffer: 1024 * 1024,
      },
    );

    const duration = Number(
      String(stdout).trim(),
    );

    return Number.isFinite(duration)
      ? duration
      : 0;
  } catch {
    return 0;
  }
}

async function convertAudio({
  buffer,
  mimeType,
}) {
  if (
    !Buffer.isBuffer(buffer) ||
    buffer.length < MIN_PCM_BYTES
  ) {
    throw new Error(
      `Аудио слишком маленькое: ` +
      `${buffer?.length || 0} байт.`,
    );
  }

  const sampleRate =
    sampleRateFromMime(mimeType);

  await fs.mkdir("engine/tmp", {
    recursive: true,
  });

  const isWav =
    String(mimeType)
      .toLowerCase()
      .includes("wav") ||
    (
      buffer[0] === 0x52 &&
      buffer[1] === 0x49 &&
      buffer[2] === 0x46 &&
      buffer[3] === 0x46
    );

  if (isWav) {
    await fs.writeFile(WAV_PATH, buffer);
  } else {
    await fs.writeFile(RAW_PATH, buffer);

    await runFfmpeg([
      "-f",
      "s16le",
      "-ar",
      String(sampleRate),
      "-ac",
      "1",
      "-i",
      RAW_PATH,
      "-c:a",
      "pcm_s16le",
      WAV_PATH,
    ]);
  }

  await runFfmpeg([
    "-i",
    WAV_PATH,
    "-filter:a",
    `atempo=${SPEED}`,
    "-ar",
    "48000",
    "-ac",
    "2",
    "-b:a",
    "192k",
    MP3_PATH,
  ]);

  return audioDuration(MP3_PATH);
}

function durationBounds(script) {
  const planned =
    Number(
      script.total_estimated_seconds,
    ) || 50;

  return {
    planned,
    minimum: Math.max(
      ABSOLUTE_MIN_SECONDS,
      planned * 0.55,
    ),
    maximum: Math.min(
      ABSOLUTE_MAX_SECONDS,
      Math.max(90, planned * 1.65),
    ),
  };
}

function acceptableDuration(
  duration,
  bounds,
) {
  return (
    Number.isFinite(duration) &&
    duration >= bounds.minimum &&
    duration <= bounds.maximum
  );
}

async function generateValidVoice({
  narration,
  script,
}) {
  const bounds = durationBounds(script);
  const errors = [];

  for (
    let attempt = 1;
    attempt <= MAX_ATTEMPTS;
    attempt += 1
  ) {
    await updateProgress(
      79,
      `Озвучиваю голосом ${VOICE} ` +
      `(попытка ${attempt}/${MAX_ATTEMPTS})...`,
    );

    const start =
      (
        Number(process.env.GITHUB_RUN_NUMBER) ||
        attempt
      ) % GEMINI_KEYS.length;

    for (
      let offset = 0;
      offset < GEMINI_KEYS.length;
      offset += 1
    ) {
      const keyIndex =
        (start + offset) %
        GEMINI_KEYS.length;

      try {
        const audio = await requestTts(
          GEMINI_KEYS[keyIndex],
          narration,
        );

        const duration =
          await convertAudio(audio);

        if (
          !acceptableDuration(
            duration,
            bounds,
          )
        ) {
          throw new Error(
            `Аномальная длительность ` +
            `${duration.toFixed(1)} сек. ` +
            `Допустимо ${bounds.minimum.toFixed(1)}` +
            `–${bounds.maximum.toFixed(1)} сек.`,
          );
        }

        return {
          duration,
          bounds,
          mimeType: audio.mimeType,
          bytes: audio.buffer.length,
          attempt,
          keyIndex: keyIndex + 1,
        };
      } catch (error) {
        errors.push(
          `Попытка ${attempt}, ключ ` +
          `${keyIndex + 1}: ` +
          safeMessage(error.message, 240),
        );

        console.error(
          "TTS не прошёл:",
          safeMessage(error.message),
        );

        if (
          Number(error.status) === 429
        ) {
          break;
        }
      }
    }

    if (attempt < MAX_ATTEMPTS) {
      await sleep(2_000 * attempt);
    }
  }

  throw new Error(
    "Не удалось получить корректную озвучку.\n" +
    errors.slice(-6).join("\n"),
  );
}

export async function generateVoice() {
  if (!GEMINI_KEYS.length) {
    throw new Error(
      "Нет GEMINI_API_KEYS.",
    );
  }

  const verdict =
    await readJson(VERDICT_PATH);

  if (verdict.verdict !== "approved") {
    throw new Error(
      "Озвучка запрещена: критик не одобрил сценарий.",
    );
  }

  const script =
    await readJson(SCRIPT_PATH);

  const narration =
    narrationFromScript(script);

  const result =
    await generateValidVoice({
      narration,
      script,
    });

  const metadata = {
    schema_version: "1.0",
    model: MODEL,
    voice: VOICE,
    speed: SPEED,
    language: "ru",
    word_count: countWords(narration),
    planned_seconds:
      Number(
        script.total_estimated_seconds,
      ) || null,
    actual_seconds:
      Math.round(result.duration * 100) / 100,
    source_mime_type:
      result.mimeType,
    source_bytes:
      result.bytes,
    generation_attempt:
      result.attempt,
    generated_at:
      new Date().toISOString(),
    files: {
      wav: WAV_PATH,
      mp3: MP3_PATH,
    },
  };

  await writeJson(
    META_PATH,
    metadata,
  );

  await updateProgress(
    82,
    `Озвучка готова: ` +
      `${result.duration.toFixed(1)} сек. ` +
      "Получаю таймкоды слов...",
  );

  if (
    process.env.SEND_VOICE_PREVIEW !==
    "false"
  ) {
    await sendAudio(
      MP3_PATH,
      `Озвучка: "${script.title}"\n` +
      `${result.duration.toFixed(1)} сек, ` +
      `${metadata.word_count} слов, ` +
      `${VOICE} x${SPEED}`,
    );
  }

  console.log(
    "Озвучка готова:",
    MP3_PATH,
    result.duration.toFixed(2),
    "секунд.",
  );

  return metadata;
}

const isMain =
  process.argv[1] &&
  import.meta.url ===
    pathToFileURL(process.argv[1]).href;

if (isMain) {
  generateVoice().catch(
    async (error) => {
      console.error(error);

      await failProgress(
        `Озвучка остановлена:\n` +
        error.message,
      );

      process.exitCode = 1;
    },
  );
}
