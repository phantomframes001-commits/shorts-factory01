// engine/steps/captions.mjs
// Word-level субтитры через Groq Whisper.
// Подсказка обрезается до лимита Groq в 896 символов.

import fs from "node:fs/promises";
import { pathToFileURL } from "node:url";
import {
  updateProgress,
  failProgress,
} from "../lib/telegram.mjs";

const AUDIO_PATH = "engine/tmp/voiceover.mp3";
const SCRIPT_PATH = "engine/tmp/script.json";
const META_PATH = "engine/tmp/voice-metadata.json";
const OUTPUT_PATH = "engine/tmp/captions.json";

const GROQ_KEYS = parseKeys(
  process.env.GROQ_API_KEYS,
);

const MODEL =
  process.env.WHISPER_MODEL ||
  "whisper-large-v3";

const API_URL =
  "https://api.groq.com/openai/v1/audio/transcriptions";

const MAX_ATTEMPTS =
  Number(process.env.WHISPER_MAX_ATTEMPTS) || 3;

const TIMEOUT_MS =
  Number(process.env.WHISPER_TIMEOUT_MS) || 120_000;

// Жёсткий лимит Groq: не больше 896 символов.
const MAX_PROMPT_CHARS = 880;

const MIN_TEXT_SIMILARITY = 0.7;
const MAX_END_TOLERANCE = 0.4;
const MIN_WORD_DURATION = 0.04;
const MAX_WORD_DURATION = 2.5;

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
      // Ниже обычное разделение.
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
    .replace(/Bearer\s+[^\s]+/gi, "Bearer [СКРЫТО]")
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
      "В script.json отсутствует scenes.",
    );
  }

  return script.scenes
    .map((scene) =>
      String(scene?.narration || "").trim(),
    )
    .filter(Boolean)
    .join(" ");
}

// Подсказка нужна Whisper только для имён и терминов.
// Берём начало текста и режем по границе слова.
function buildHint(narration) {
  const text = String(narration || "").trim();

  if (text.length <= MAX_PROMPT_CHARS) {
    return text;
  }

  const cut = text.slice(0, MAX_PROMPT_CHARS);
  const lastSpace = cut.lastIndexOf(" ");

  return lastSpace > MAX_PROMPT_CHARS * 0.6
    ? cut.slice(0, lastSpace)
    : cut;
}

function normalizeText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^a-zа-я0-9\s]/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function textTokens(value) {
  const normalized = normalizeText(value);

  return normalized
    ? normalized.split(" ")
    : [];
}

function levenshtein(left, right) {
  const a = textTokens(left);
  const b = textTokens(right);

  if (!a.length) return b.length;
  if (!b.length) return a.length;

  let previous = Array.from(
    { length: b.length + 1 },
    (_, index) => index,
  );

  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];

    for (let j = 1; j <= b.length; j += 1) {
      const cost =
        a[i - 1] === b[j - 1] ? 0 : 1;

      current[j] = Math.min(
        current[j - 1] + 1,
        previous[j] + 1,
        previous[j - 1] + cost,
      );
    }

    previous = current;
  }

  return previous[b.length];
}

function textSimilarity(expected, actual) {
  const expectedCount =
    textTokens(expected).length;

  const actualCount =
    textTokens(actual).length;

  const longest = Math.max(
    expectedCount,
    actualCount,
  );

  if (!longest) return 1;

  return Math.max(
    0,
    1 - levenshtein(expected, actual) / longest,
  );
}

function extractRawWords(payload) {
  if (Array.isArray(payload?.words)) {
    return payload.words;
  }

  if (Array.isArray(payload?.segments)) {
    return payload.segments.flatMap(
      (segment) =>
        Array.isArray(segment.words)
          ? segment.words
          : [],
    );
  }

  return [];
}

function normalizeWords(rawWords, audioDuration) {
  const words = [];
  const warnings = [];
  let previousEnd = 0;

  rawWords.forEach((raw, index) => {
    const text = String(
      raw.word ?? raw.text ?? "",
    ).trim();

    if (!text) return;

    let start = Number(raw.start);
    let end = Number(raw.end);

    if (!Number.isFinite(start)) {
      start = previousEnd;
      warnings.push(
        `Слово ${index + 1}: восстановлен start.`,
      );
    }

    if (!Number.isFinite(end)) {
      end = start + 0.15;
      warnings.push(
        `Слово ${index + 1}: восстановлен end.`,
      );
    }

    start = Math.max(0, start);

    if (start < previousEnd) {
      const overlap = previousEnd - start;

      if (overlap > 0.2) {
        warnings.push(
          `Слово ${index + 1}: пересечение ` +
            `${overlap.toFixed(2)} сек.`,
        );
      }

      start = previousEnd;
    }

    if (end <= start) {
      end = start + MIN_WORD_DURATION;
    }

    if (end - start > MAX_WORD_DURATION) {
      warnings.push(
        `Слово ${index + 1}: слишком长 таймкод.`
          .replace("长", "длинный "),
      );

      end = start + MAX_WORD_DURATION;
    }

    if (
      audioDuration > 0 &&
      end > audioDuration
    ) {
      end = Math.min(end, audioDuration);
    }

    if (end <= start) return;

    words.push({
      index: words.length,
      word: text,
      normalized: normalizeText(text),
      start:
        Math.round(start * 1000) / 1000,
      end: Math.round(end * 1000) / 1000,
      duration:
        Math.round((end - start) * 1000) / 1000,
    });

    previousEnd = end;
  });

  return { words, warnings };
}

function groupWords(words) {
  const groups = [];
  let current = [];

  function flush() {
    if (!current.length) return;

    groups.push({
      group_index: groups.length,
      start: current[0].start,
      end: current.at(-1).end,
      text: current
        .map((item) => item.word)
        .join(" "),
      word_indexes: current.map(
        (item) => item.index,
      ),
    });

    current = [];
  }

  for (const word of words) {
    const previous = current.at(-1);

    const gap = previous
      ? word.start - previous.end
      : 0;

    const currentDuration = current.length
      ? word.end - current[0].start
      : 0;

    const previousEndsPhrase =
      previous &&
      /[.!?…,:;]$/.test(previous.word);

    if (
      current.length >= 4 ||
      gap > 0.35 ||
      currentDuration > 1.6 ||
      previousEndsPhrase
    ) {
      flush();
    }

    current.push(word);

    if (
      current.length >= 2 &&
      /[.!?…]$/.test(word.word)
    ) {
      flush();
    }
  }

  flush();
  return groups;
}

async function transcribe(apiKey, audio, hint) {
  const controller = new AbortController();

  const timeout = setTimeout(
    () => controller.abort(),
    TIMEOUT_MS,
  );

  try {
    const form = new FormData();

    form.append(
      "file",
      new Blob([audio], {
        type: "audio/mpeg",
      }),
      "voiceover.mp3",
    );

    form.append("model", MODEL);
    form.append("language", "ru");
    form.append("temperature", "0");
    form.append(
      "response_format",
      "verbose_json",
    );
    form.append(
      "timestamp_granularities[]",
      "word",
    );

    if (hint && hint.length <= MAX_PROMPT_CHARS) {
      form.append("prompt", hint);
    }

    const response = await fetch(API_URL, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      body: form,
    });

    const raw = await response.text();
    let payload;

    try {
      payload = JSON.parse(raw);
    } catch {
      throw new Error(
        `Whisper вернул невалидный JSON: ` +
          safeMessage(raw),
      );
    }

    if (!response.ok) {
      const error = new Error(
        `Whisper HTTP ${response.status}: ` +
          safeMessage(raw),
      );

      error.status = response.status;
      throw error;
    }

    return payload;
  } finally {
    clearTimeout(timeout);
  }
}

async function transcribeWithRotation({
  audio,
  narration,
  audioDuration,
}) {
  const errors = [];
  const hint = buildHint(narration);

  for (
    let attempt = 1;
    attempt <= MAX_ATTEMPTS;
    attempt += 1
  ) {
    // На второй попытке убираем подсказку совсем:
    // иногда именно она мешает распознаванию.
    const currentHint =
      attempt === 1 ? hint : "";

    const start =
      (Number(process.env.GITHUB_RUN_NUMBER) ||
        attempt) % GROQ_KEYS.length;

    for (
      let offset = 0;
      offset < GROQ_KEYS.length;
      offset += 1
    ) {
      const keyIndex =
        (start + offset) % GROQ_KEYS.length;

      try {
        const payload = await transcribe(
          GROQ_KEYS[keyIndex],
          audio,
          currentHint,
        );

        const rawWords =
          extractRawWords(payload);

        if (!rawWords.length) {
          throw new Error(
            "Whisper не вернул word-level таймкоды.",
          );
        }

        const normalized = normalizeWords(
          rawWords,
          audioDuration,
        );

        if (normalized.words.length < 10) {
          throw new Error(
            `Слишком мало слов: ` +
              `${normalized.words.length}.`,
          );
        }

        const transcript =
          payload.text ||
          normalized.words
            .map((item) => item.word)
            .join(" ");

        const similarity = textSimilarity(
          narration,
          transcript,
        );

        if (similarity < MIN_TEXT_SIMILARITY) {
          throw new Error(
            `Точность текста ` +
              `${Math.round(similarity * 100)}%, ` +
              `нужно ` +
              `${Math.round(
                MIN_TEXT_SIMILARITY * 100,
              )}%.`,
          );
        }

        const lastEnd =
          normalized.words.at(-1)?.end || 0;

        if (
          audioDuration > 0 &&
          lastEnd >
            audioDuration + MAX_END_TOLERANCE
        ) {
          throw new Error(
            `Последний таймкод ${lastEnd} сек ` +
              `дальше аудио ${audioDuration} сек.`,
          );
        }

        return {
          payload,
          words: normalized.words,
          warnings: normalized.warnings,
          transcript,
          similarity,
          attempt,
          keyIndex: keyIndex + 1,
        };
      } catch (error) {
        errors.push(
          `Попытка ${attempt}, ключ ` +
            `${keyIndex + 1}: ` +
            safeMessage(error.message, 200),
        );

        console.error(
          "Whisper не прошёл:",
          safeMessage(error.message),
        );

        if (Number(error.status) === 429) {
          break;
        }
      }
    }

    if (attempt < MAX_ATTEMPTS) {
      await sleep(attempt * 2_000);
    }
  }

  throw new Error(
    "Не удалось получить точные таймкоды.\n" +
      errors.slice(-4).join("\n"),
  );
}

export async function generateCaptions() {
  if (!GROQ_KEYS.length) {
    throw new Error(
      "Нет GROQ_API_KEYS для Whisper.",
    );
  }

  const [script, metadata, audio] =
    await Promise.all([
      readJson(SCRIPT_PATH),
      readJson(META_PATH),
      fs.readFile(AUDIO_PATH),
    ]);

  if (!audio.length) {
    throw new Error("voiceover.mp3 пустой.");
  }

  const narration =
    narrationFromScript(script);

  const audioDuration =
    Number(metadata.actual_seconds) || 0;

  await updateProgress(
    84,
    "Whisper расставляет таймкоды слов...",
  );

  const result = await transcribeWithRotation({
    audio,
    narration,
    audioDuration,
  });

  const groups = groupWords(result.words);

  const output = {
    schema_version: "1.0",
    model: MODEL,
    language:
      result.payload.language || "ru",
    duration_seconds: audioDuration,
    transcript: result.transcript,
    expected_text: narration,
    text_similarity:
      Math.round(result.similarity * 1000) /
      1000,
    word_count: result.words.length,
    group_count: groups.length,
    warnings: result.warnings,
    words: result.words,
    groups,
    generated_at: new Date().toISOString(),
  };

  await writeJson(OUTPUT_PATH, output);

  await updateProgress(
    87,
    `Субтитры готовы: ` +
      `${result.words.length} слов, ` +
      `${groups.length} блоков, ` +
      `точность ` +
      `${Math.round(result.similarity * 100)}%.`,
  );

  console.log(
    "Субтитры готовы:",
    result.words.length,
    "слов,",
    groups.length,
    "групп.",
  );

  return output;
}

const isMain =
  process.argv[1] &&
  import.meta.url ===
    pathToFileURL(process.argv[1]).href;

if (isMain) {
  generateCaptions().catch(
    async (error) => {
      console.error(error);

      await failProgress(
        `Субтитры остановлены:\n` +
          error.message,
      );

      process.exitCode = 1;
    },
  );
}
