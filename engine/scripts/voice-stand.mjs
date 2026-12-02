// engine/scripts/voice-stand.mjs
// Стенд голоса: 1 текст x 3 мужских голоса Gemini TTS x 2 скорости -> 6 mp3 в Telegram.
// Нужны переменные окружения: GEMINI_API_KEYS, TELEGRAM_BOT_TOKEN. Опционально: TELEGRAM_CHAT_ID, TTS_MODEL.

import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

const OUT = "voice-out";
const MODEL = process.env.TTS_MODEL || "gemini-2.5-flash-preview-tts";
const CHAT_ID = process.env.TELEGRAM_CHAT_ID || "5995234080";
const BOT = process.env.TELEGRAM_BOT_TOKEN;
const VOICES = ["Charon", "Fenrir", "Orus"];
const SPEEDS = [1.0, 1.12];

const TEXT =
  "В тысяча девятьсот девяносто восьмом году трое туристов ушли в тайгу с запасом еды на 5 дней. " +
  "Через 12 суток нашли только палатку и один рюкзак. Что случилось на самом деле? " +
  "Ответ вас удивит: 87 процентов следов вели не от лагеря, а к нему.";

function die(msg) {
  console.error("ОШИБКА:", msg);
  process.exit(1);
}

if (!BOT) die("нет TELEGRAM_BOT_TOKEN");

// Ключи: разделитель запятая, перенос строки или точка с запятой
const KEYS = (process.env.GEMINI_API_KEYS || "")
  .split(/[\s,;]+/)
  .map((k) => k.trim())
  .filter(Boolean);
if (KEYS.length === 0) die("нет GEMINI_API_KEYS");
console.log(`Ключей Gemini: ${KEYS.length}`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Один запрос TTS с ротацией ключей. Возвращает Buffer с PCM s16le 24 кГц моно.
async function tts(voice) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;
  const body = {
    contents: [{ parts: [{ text: "Say in a calm, confident, documentary tone: " + TEXT }] }],
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
    },
  };

  for (let round = 1; round <= 3; round++) {
    for (let i = 0; i < KEYS.length; i++) {
      const key = KEYS[i];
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
          console.log(`[${voice}] ключ #${i + 1}: HTTP ${res.status}, пробую следующий`);
          continue;
        }
        if (!res.ok) {
          const t = (await res.text()).slice(0, 300);
          console.log(`[${voice}] ключ #${i + 1}: HTTP ${res.status} ${t}`);
          continue;
        }
        const json = await res.json();
        const b64 = json?.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
        if (!b64) {
          console.log(`[${voice}] ключ #${i + 1}: пустой ответ без аудио`);
          continue;
        }
        return Buffer.from(b64, "base64");
      } catch (e) {
        console.log(`[${voice}] ключ #${i + 1}: ${e.name} ${e.message}`);
      }
    }
    console.log(`[${voice}] круг ${round} без успеха, жду 25 сек`);
    await sleep(25000);
  }
  die(`не удалось получить голос ${voice}: все ключи и попытки исчерпаны`);
}

function ffmpeg(args) {
  const r = spawnSync("ffmpeg", ["-y", "-loglevel", "error", ...args], { encoding: "utf8" });
  if (r.status !== 0) die("ffmpeg: " + (r.stderr || r.error));
}

// PCM -> обработанный mp3 с нужной скоростью
function process_(pcmPath, mp3Path, speed) {
  const filters = [
    "highpass=f=70",
    "acompressor=threshold=-18dB:ratio=3:attack=5:release=80",
    speed !== 1.0 ? `atempo=${speed}` : null,
    "loudnorm=I=-16:TP=-1.5:LRA=11",
  ]
    .filter(Boolean)
    .join(",");
  ffmpeg(["-f", "s16le", "-ar", "24000", "-ac", "1", "-i", pcmPath, "-af", filters, "-ar", "44100", "-b:a", "128k", mp3Path]);
}

async function tg(method, form) {
  const res = await fetch(`https://api.telegram.org/bot${BOT}/${method}`, { method: "POST", body: form });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.ok) die(`Telegram ${method}: HTTP ${res.status} ${JSON.stringify(j).slice(0, 300)}`);
  return j;
}

async function main() {
  mkdirSync(OUT, { recursive: true });

  const variants = [];
  for (const voice of VOICES) {
    console.log(`Озвучка: ${voice}`);
    const pcm = await tts(voice);
    const pcmPath = join(OUT, `${voice}.pcm`);
    writeFileSync(pcmPath, pcm);
    for (const speed of SPEEDS) {
      variants.push({ voice, speed, pcmPath });
    }
    await sleep(3000);
  }

  const letters = ["A", "B", "C", "D", "E", "F"];
  const mixed = shuffle(variants);
  const key = [];
  for (let i = 0; i < mixed.length; i++) {
    const v = mixed[i];
    const label = letters[i];
    const mp3 = join(OUT, `${label}.mp3`);
    process_(v.pcmPath, mp3, v.speed);
    key.push({ label, voice: v.voice, speed: v.speed, file: mp3 });
  }
  writeFileSync(join(OUT, "key.json"), JSON.stringify(key.map(({ file, ...r }) => r), null, 2));

  await tg("sendMessage", (() => {
    const f = new FormData();
    f.append("chat_id", CHAT_ID);
    f.append("text", "Стенд голоса: 6 файлов A-F. Слушайте вслепую, ключ будет последним сообщением.");
    return f;
  })());

  for (const k of key) {
    const f = new FormData();
    f.append("chat_id", CHAT_ID);
    f.append("title", k.label);
    f.append("performer", "Стенд");
    f.append("audio", new Blob([readFileSync(k.file)], { type: "audio/mpeg" }), `${k.label}.mp3`);
    await tg("sendAudio", f);
    console.log(`Отправлен ${k.label}`);
    await sleep(1000);
  }

  const lines = key.map((k) => `${k.label} = ${k.voice}, x${k.speed}`).join("\n");
  const f = new FormData();
  f.append("chat_id", CHAT_ID);
  f.append("parse_mode", "HTML");
  f.append("text", `Ключ (нажмите, чтобы открыть):\n<tg-spoiler>${lines}</tg-spoiler>`);
  await tg("sendMessage", f);
  console.log("Готово");
}

main().catch((e) => die(e.stack || String(e)));
