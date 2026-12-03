// engine/scripts/voice-intonation-stand.mjs
// Тест интонаций: один и тот же текст, один голос (Orus) и одна скорость (x1.12),
// но 4 разные текстовые инструкции по стилю подачи — чтобы на слух понять,
// что Gemini TTS реально умеет менять в интонации, а что нет.
import { execSync } from "node:child_process";
import fs from "node:fs/promises";

const GEMINI_KEYS = (process.env.GEMINI_API_KEYS || "").split(",").map((k) => k.trim()).filter(Boolean);
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.CHAT_ID;

const VOICE = "Orus";
const SPEED = 1.12;
const BASE_TEXT = "Датчик в прихожей срывается в красную зону. Сеть мертва. До выброса ровно восемь минут.";

// Четыре варианта инструкции по стилю — сам текст один и тот же, меняется только подача.
const STYLES = [
  { label: "A", instruction: `Произнеси нейтрально и спокойно, как диктор новостей: "${BASE_TEXT}"` },
  { label: "B", instruction: `Произнеси с нарастающей тревогой и паникой в голосе, будто времени совсем не остаётся: "${BASE_TEXT}"` },
  { label: "C", instruction: `Произнеси низким, напряжённым шёпотом, будто боишься, что тебя услышат: "${BASE_TEXT}"` },
  { label: "D", instruction: `Произнеси резко и отрывисто, как военная команда, чеканя каждое слово: "${BASE_TEXT}"` },
];

if (GEMINI_KEYS.length === 0 || !BOT_TOKEN || !CHAT_ID) {
  console.error("Нет обязательных переменных окружения");
  process.exit(1);
}

async function fetchWithRetry(url, options, retries = 2, delayMs = 1500) {
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    try { return await fetch(url, options); }
    catch (e) { lastErr = e; if (i < retries) await new Promise((r) => setTimeout(r, delayMs)); }
  }
  throw lastErr;
}

async function sendMessage(text) {
  try {
    await fetchWithRetry(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: CHAT_ID, text }),
    });
  } catch (e) {
    console.error("sendMessage не удалось:", e.message);
  }
}

async function sendAudio(filePath, caption) {
  const buf = await fs.readFile(filePath);
  const form = new FormData();
  form.append("chat_id", CHAT_ID);
  form.append("audio", new Blob([buf], { type: "audio/mpeg" }), filePath.split("/").pop());
  form.append("caption", caption);
  const res = await fetchWithRetry(`https://api.telegram.org/bot${BOT_TOKEN}/sendAudio`, { method: "POST", body: form });
  if (!res.ok) console.error("sendAudio HTTP", res.status, await res.text().catch(() => ""));
}

async function callGeminiTTS(apiKey, instructionText) {
  const model = "gemini-2.5-flash-preview-tts";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
  const res = await fetchWithRetry(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: instructionText }] }],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: VOICE } } },
      },
    }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${JSON.stringify(json).slice(0, 300)}`);
  const audioData = json.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
  if (!audioData) throw new Error(`Нет аудио в ответе: ${JSON.stringify(json).slice(0, 300)}`);
  return Buffer.from(audioData, "base64");
}

async function main() {
  await sendMessage("Тест интонаций: один текст, один голос (Orus x1.12), 4 разные подачи. Жди файлы A-D...");
  await fs.mkdir("engine/tmp/voice-test", { recursive: true });

  for (const style of STYLES) {
    let lastError = null;
    let done = false;
    for (const key of GEMINI_KEYS) {
      try {
        const pcmBuffer = await callGeminiTTS(key, style.instruction);
        const rawPath = `engine/tmp/voice-test/${style.label}_raw.pcm`;
        const wavPath = `engine/tmp/voice-test/${style.label}.wav`;
        const finalPath = `engine/tmp/voice-test/${style.label}_final.mp3`;

        await fs.writeFile(rawPath, pcmBuffer);
        // Gemini TTS отдаёт PCM 24kHz 16-bit mono — оборачиваем в WAV, затем ускоряем через ffmpeg.
        execSync(`ffmpeg -y -f s16le -ar 24000 -ac 1 -i "${rawPath}" "${wavPath}"`, { stdio: "pipe" });
        execSync(`ffmpeg -y -i "${wavPath}" -filter:a "atempo=${SPEED}" "${finalPath}"`, { stdio: "pipe" });

        await sendAudio(finalPath, `Вариант ${style.label}`);
        done = true;
        break;
      } catch (e) {
        lastError = e;
        console.error(`Ключ не сработал для ${style.label}, пробую следующий:`, e.message);
      }
    }
    if (!done) {
      await sendMessage(`Вариант ${style.label}: ОШИБКА — все ключи не сработали. ${lastError?.message}`);
    }
  }

  const answerKey = STYLES.map((s) => `${s.label} — ${s.instruction.split(":")[0]}`).join("\n");
  await sendMessage(`Ответы (спойлер):\n\n<span class="tg-spoiler">${answerKey}</span>`, { parse_mode: "HTML" });

  console.log("Готово: тест интонаций завершён.");
}

main().catch(async (e) => {
  await sendMessage(`Тест интонаций: ИСКЛЮЧЕНИЕ — ${e.message}`);
  process.exit(1);
});
