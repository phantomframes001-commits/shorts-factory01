// engine/scripts/send-soundtrack.mjs
// Отправляет готовый саундтрек и сводку раскадровки в Telegram
// после прогона в режиме no-render.

import fs from "node:fs/promises";
import {
  sendAudio,
  sendMessage,
} from "../lib/telegram.mjs";

const SOUNDTRACK_PATH =
  "engine/tmp/soundtrack.mp3";

const STORYBOARD_PATH =
  "engine/tmp/storyboard.json";

const CAPTIONS_PATH =
  "engine/tmp/captions.json";

async function readJson(filePath) {
  try {
    return JSON.parse(
      await fs.readFile(filePath, "utf8"),
    );
  } catch {
    return null;
  }
}

async function exists(filePath) {
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile() && stat.size > 1024;
  } catch {
    return false;
  }
}

function summarize(storyboard, captions) {
  if (!storyboard) {
    return "Раскадровка не создана.";
  }

  const shots = Array.isArray(
    storyboard.shots,
  )
    ? storyboard.shots
    : [];

  const lines = shots
    .slice(0, 12)
    .map(
      (shot) =>
        `${shot.scene_number}. ` +
        `${shot.duration?.toFixed?.(1) ?? "?"}с | ` +
        `${shot.location} | ` +
        `${shot.camera?.move} | ` +
        `${shot.actor?.action || "без героя"}` +
        (shot.accent
          ? ` | акцент: ${shot.accent.type}`
          : ""),
    )
    .join("\n");

  const accents = shots.filter(
    (shot) => shot.accent,
  ).length;

  return [
    `🎬 Раскадровка: "${storyboard.title}"`,
    `Кадров: ${shots.length}`,
    `Физических акцентов: ${accents}`,
    `Длина: ${storyboard.audio_seconds?.toFixed?.(1) ?? "?"} сек`,
    captions
      ? `Слов с таймкодами: ${captions.word_count || 0}`
      : "Субтитры не созданы.",
    "",
    "Общий вид:",
    storyboard.overall_look || "не указан",
    "",
    lines,
  ].join("\n");
}

async function main() {
  const [storyboard, captions] =
    await Promise.all([
      readJson(STORYBOARD_PATH),
      readJson(CAPTIONS_PATH),
    ]);

  await sendMessage(
    summarize(storyboard, captions),
  );

  if (await exists(SOUNDTRACK_PATH)) {
    const title =
      storyboard?.title || "без названия";

    await sendAudio(
      SOUNDTRACK_PATH,
      `Саундтрек: голос + атмосфера + эффекты\n` +
        `"${title}"`,
    );
  } else {
    await sendMessage(
      "Саундтрек не создан: файл soundtrack.mp3 отсутствует.",
    );
  }
}

main().catch((error) => {
  console.error(
    "Отправка саундтрека не удалась:",
    error.message,
  );

  process.exitCode = 0;
});
