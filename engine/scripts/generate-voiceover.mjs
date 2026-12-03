// engine/scripts/generate-voiceover.mjs
// Озвучивает финальный, одобренный критиком сценарий целиком через Gemini TTS (Fenrir, x1.12).
// Если критик отклонил сценарий — озвучка не запускается, пайплайн останавливается с пояснением.
import { execSync } from "node:child_process";
import fs from "node:fs/promises";
import { updateProgress, finalizeProgress, failProgress } from "./telegram-progress.mjs";

const GEMINI_KEYS = (process.env.GEMINI_API_KEYS || "").split(",").map((k) => k.trim()).filter(Boolean);
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.CHAT_ID;

const VOICE = "Fenrir";
const SPEED = 1.12;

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

async function sendAudio(filePath, caption) {
  const buf = await fs.readFile(filePath);
  const form = new FormData();
  form.append("chat_id", CHAT_ID);
  form.append("audio", new Blob([buf], { type: "audio/mpeg" }), "voiceover.mp3");
  form.append("caption", caption);
  const res = await fetchWithRetry(`https://api.telegram.org/bot${BOT_TOKEN}/sendAudio`, { method: "POST", body: form });
  if (!res.ok) console.error("sendAudio HTTP", res.status, await res.text().catch(() => ""));
}

async function callGeminiTTS(apiKey, text) {
  const model = "gemini-2.5-flash-preview-tts";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
  const res = await fetchWithRetry(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text }] }],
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

function getAudioDurationSeconds(path) {
  const out = execSync(`ffprobe -v error -show_entries format=duration -of csv=p=0 "${path}"`).toString().trim();
  return parseFloat(out);
}

async function main() {
  let verdict = null;
  try {
    verdict = JSON.parse(await fs.readFile("engine/tmp/critic-verdict.json", "utf-8"));
  } catch (e) {
    await failProgress(`Озвучка: не найден вердикт критика — ${e.message}`);
    process.exit(1);
  }

  if (verdict.verdict !== "approved") {
    await finalizeProgress(
      `⛔ Озвучка не запущена: критик отклонил сценарий (оценка ${verdict.overall_score}/10).\nНужен новый прогон сценариста — пришлите видео заново.`
    );
    console.log("Остановлено: сценарий отклонён критиком, озвучка не запускается.");
    return;
  }

  const script = JSON.parse(await fs.readFile("engine/tmp/script.json", "utf-8"));

  // Склеиваем текст всех сцен подряд, с паузой между ними (двойной перевод строки помогает TTS выдержать паузу).
  const fullNarration = script.scenes.map((s) => s.narration).join("\n\n");

  await updateProgress(90, `Критик одобрил сценарий. Озвучиваю голосом Fenrir (x${SPEED})...`);

  let lastError = null;
  for (const key of GEMINI_KEYS) {
    try {
      const pcmBuffer = await callGeminiTTS(key, fullNarration);

      await fs.mkdir("engine/tmp", { recursive: true });
      const rawPath = "engine/tmp/voiceover_raw.pcm";
      const wavPath = "engine/tmp/voiceover.wav";
      const finalPath = "engine/tmp/voiceover.mp3";

      await fs.writeFile(rawPath, pcmBuffer);
      execSync(`ffmpeg -y -f s16le -ar 24000 -ac 1 -i "${rawPath}" "${wavPath}"`, { stdio: "pipe" });
      execSync(`ffmpeg -y -i "${wavPath}" -filter:a "atempo=${SPEED}" "${finalPath}"`, { stdio: "pipe" });

      const durationSeconds = getAudioDurationSeconds(finalPath);

      await sendAudio(finalPath, `Озвучка готова: "${script.title}" (~${durationSeconds.toFixed(1)} сек реально, план был ~${script.total_estimated_seconds} сек)`);
      await finalizeProgress(
        `✅ Озвучка готова: "${script.title}"\nРеальная длина: ${durationSeconds.toFixed(1)} сек (план был ${script.total_estimated_seconds} сек)\n\nСледующий шаг — субтитры и сборка видео.`
      );

      console.log("Готово: озвучка сгенерирована,", durationSeconds, "сек");
      return;
    } catch (e) {
      lastError = e;
      console.error("Gemini TTS ключ не сработал, пробую следующий:", e.message);
    }
  }

  await failProgress(`Озвучка: ОШИБКА — все ключи Gemini не сработали. ${lastError?.message}`);
  process.exit(1);
}

main().catch(async (e) => {
  await failProgress(`Озвучка: ИСКЛЮЧЕНИЕ — ${e.message}`);
  process.exit(1);
});
