// engine/scripts/captions-stand.mjs
// Стенд пословных субтитров: озвучка -> ускорение -> Groq Whisper (word timestamps) -> проверка -> Telegram.
// Тайминг слов считается на ФИНАЛЬНОМ (ускоренном) аудио, иначе субтитры не совпадут со звуком в видео.
// Нужны переменные окружения: GEMINI_API_KEYS, GROQ_API_KEYS, TELEGRAM_BOT_TOKEN.
// Опционально: TELEGRAM_CHAT_ID, TTS_MODEL, TTS_VOICE (по умолчанию Orus), TTS_SPEED (по умолчанию 1.12).

import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

const OUT = "captions-out";
const TTS_MODEL = process.env.TTS_MODEL || "gemini-2.5-flash-preview-tts";
const VOICE = process.env.TTS_VOICE || "Orus";
const SPEED = Number(process.env.TTS_SPEED || "1.12");
const CHAT_ID = process.env.TELEGRAM_CHAT_ID || "5995234080";
const BOT = process.env.TELEGRAM_BOT_TOKEN;

const TEXT =
  "В тысяча девятьсот девяносто восьмом году трое туристов ушли в тайгу с запасом еды на 5 дней. " +
  "Через 12 суток нашли только палатку и один рюкзак. Что случилось на самом деле? " +
  "Ответ вас удивит: 87 процентов следов вели не от лагеря, а к нему.";

function die(msg) {
  console.error("ОШИБКА:", msg);
  process.exit(1);
}

if (!BOT) die("нет TELEGRAM_BOT_TOKEN");

const GEMINI_KEYS = (process.env.GEMINI_API_KEYS || "")
  .split(/[\s,;]+/).map((k) => k.trim()).filter(Boolean);
const GROQ_KEYS = (process.env.GROQ_API_KEYS || "")
  .split(/[\s,;]+/).map((k) => k.trim()).filter(Boolean);
if (GEMINI_KEYS.length === 0) die("нет GEMINI_API_KEYS");
if (GROQ_KEYS.length === 0) die("нет GROQ_API_KEYS");
console.log(`Ключей Gemini: ${GEMINI_KEYS.length}, ключей Groq: ${GROQ_KEYS.length}`);
console.log(`Голос: ${VOICE}, скорость: ${SPEED}`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ttsGemini(voice) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${TTS_MODEL}:generateContent`;
  const body = {
    contents: [{ parts: [{ text: "Say in a calm, confident, documentary tone: " + TEXT }] }],
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
    },
  };
  for (let round = 1; round <= 3; round++) {
    for (let i = 0; i < GEMINI_KEYS.length; i++) {
      const key = GEMINI_KEYS[i];
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 90000);
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": key },
          body: JSON.stringify(body),
          signal: ctrl.signal,
        });
        clearTimeout(timer);
        if (res.status === 429 || res.status >= 500) {
          console.log(`[tts] ключ #${i + 1}: HTTP ${res.status}, пробую следующий`);
          continue;
        }
        if (!res.ok) {
          const t = (await res.text()).slice(0, 300);
          console.log(`[tts] ключ #${i + 1}: HTTP ${res.status} ${t}`);
          continue;
        }
        const json = await res.json();
        const b64 = json?.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
        if (!b64) {
          console.log(`[tts] ключ #${i + 1}: пустой ответ без аудио`);
          continue;
        }
        return Buffer.from(b64, "base64");
      } catch (e) {
        console.log(`[tts] ключ #${i + 1}: ${e.name} ${e.message}`);
      }
    }
    console.log(`[tts] круг ${round} без успеха, жду 20 сек`);
    await sleep(20000);
  }
  die("не удалось получить озвучку: все ключи и попытки исчерпаны");
}

function ffmpeg(args) {
  const r = spawnSync("ffmpeg", ["-y", "-loglevel", "error", ...args], { encoding: "utf8" });
  if (r.status !== 0) die("ffmpeg: " + (r.stderr || r.error));
}

// PCM -> финальный mp3 с ускорением. Whisper потом анализирует именно этот файл,
// чтобы тайминг слов совпадал с тем, что реально услышит зритель.
function toFinalMp3(pcmPath, mp3Path, speed) {
  const filters = [
    "highpass=f=70",
    "acompressor=threshold=-18dB:ratio=3:attack=5:release=80",
    speed !== 1.0 ? `atempo=${speed}` : null,
    "loudnorm=I=-16:TP=-1.5:LRA=11",
  ].filter(Boolean).join(",");
  ffmpeg(["-f", "s16le", "-ar", "24000", "-ac", "1", "-i", pcmPath, "-af", filters, "-ar", "44100", "-b:a", "128k", mp3Path]);
}

async function whisperWords(mp3Path) {
  for (let round = 1; round <= 3; round++) {
    for (let i = 0; i < GROQ_KEYS.length; i++) {
      const key = GROQ_KEYS[i];
      try {
        const f = new FormData();
        f.append("file", new Blob([readFileSync(mp3Path)], { type: "audio/mpeg" }), "audio.mp3");
        f.append("model", "whisper-large-v3");
        f.append("response_format", "verbose_json");
        f.append("timestamp_granularities[]", "word");
        f.append("language", "ru");

        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 60000);
        const res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
          method: "POST",
          headers: { Authorization: `Bearer ${key}` },
          body: f,
          signal: ctrl.signal,
        });
        clearTimeout(timer);

        if (res.status === 429 || res.status >= 500) {
          console.log(`[whisper] ключ #${i + 1}: HTTP ${res.status}, пробую следующий`);
          continue;
        }
        if (!res.ok) {
          const t = (await res.text()).slice(0, 300);
          console.log(`[whisper] ключ #${i + 1}: HTTP ${res.status} ${t}`);
          continue;
        }
        const json = await res.json();
        if (!json.words || json.words.length === 0) {
          console.log(`[whisper] ключ #${i + 1}: пустой список слов`);
          continue;
        }
        return json.words;
      } catch (e) {
        console.log(`[whisper] ключ #${i + 1}: ${e.name} ${e.message}`);
      }
    }
    console.log(`[whisper] круг ${round} без успеха, жду 15 сек`);
    await sleep(15000);
  }
  die("не удалось получить распознавание: все ключи и попытки исчерпаны");
}

function checkWords(words) {
  const warnings = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const dur = w.end - w.start;
    if (dur < 0.08) warnings.push(`слово "${w.word}" короче 80 мс (${Math.round(dur * 1000)} мс) — риск съехавшего тайминга`);
    if (i > 0) {
      const gap = w.start - words[i - 1].end;
      if (gap > 0.7) warnings.push(`пауза ${Math.round(gap * 1000)} мс перед "${w.word}"`);
    }
  }
  return warnings;
}

async function tg(method, form) {
  const res = await fetch(`https://api.telegram.org/bot${BOT}/${method}`, { method: "POST", body: form });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.ok) die(`Telegram ${method}: HTTP ${res.status} ${JSON.stringify(j).slice(0, 300)}`);
  return j;
}

async function main() {
  mkdirSync(OUT, { recursive: true });

  console.log(`Озвучка голосом ${VOICE}`);
  const pcm = await ttsGemini(VOICE);
  const pcmPath = join(OUT, "voice.pcm");
  writeFileSync(pcmPath, pcm);

  const mp3Path = join(OUT, "voice.mp3");
  toFinalMp3(pcmPath, mp3Path, SPEED);

  console.log("Распознавание слов (Groq Whisper) на финальном (ускоренном) аудио...");
  const words = await whisperWords(mp3Path);
  console.log(`Слов распознано: ${words.length}`);

  const warnings = checkWords(words);
  const jsonPath = join(OUT, "words.json");
  writeFileSync(jsonPath, JSON.stringify(words, null, 2));

  const preview = words.slice(0, 15).map((w) => `${w.word} [${w.start.toFixed(2)}-${w.end.toFixed(2)}]`).join("  ");
  const summary = [
    `Голос: ${VOICE}, скорость: ${SPEED}`,
    `Слов: ${words.length}`,
    warnings.length ? `Предупреждений: ${warnings.length}` : "Предупреждений нет",
    ...warnings.slice(0, 10).map((w) => `- ${w}`),
    "",
    "Первые слова с таймингом:",
    preview,
  ].join("\n");

  const f1 = new FormData();
  f1.append("chat_id", CHAT_ID);
  f1.append("text", summary.slice(0, 4000));
  await tg("sendMessage", f1);

  const f2 = new FormData();
  f2.append("chat_id", CHAT_ID);
  f2.append("document", new Blob([readFileSync(jsonPath)], { type: "application/json" }), "words.json");
  await tg("sendDocument", f2);

  const f3 = new FormData();
  f3.append("chat_id", CHAT_ID);
  f3.append("audio", new Blob([readFileSync(mp3Path)], { type: "audio/mpeg" }), "voice.mp3");
  f3.append("title", `${VOICE} x${SPEED}`);
  await tg("sendAudio", f3);

  console.log("Готово");
}

main().catch((e) => die(e.stack || String(e)));
