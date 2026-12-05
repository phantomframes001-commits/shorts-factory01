// engine/steps/render.mjs
// Рендер MP4 через Remotion Node API.
// Читает storyboard/motion/captions/soundtrack, передаёт props напрямую,
// отправляет готовое видео в Telegram.

import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import {
  updateProgress,
  finalizeProgress,
  failProgress,
  sendVideo,
  sendDocument,
} from "../lib/telegram.mjs";
import { llmCounterSummary } from "../lib/llm.mjs";

const execFileAsync = promisify(execFile);

const STORYBOARD_PATH = "engine/tmp/storyboard.json";
const MOTION_PATH = "engine/tmp/motion.json";
const CAPTIONS_PATH = "engine/tmp/captions.json";
const SOUNDTRACK_PATH = "engine/tmp/soundtrack.mp3";

const ENTRY_PATH = "engine/remotion/Entry.generated.tsx";
const PUBLIC_DIR = "engine/public";
const PUBLIC_AUDIO_DIR = "engine/public/generated";
const PUBLIC_AUDIO_PATH = "engine/public/generated/soundtrack.mp3";

const OUTPUT_PATH = "engine/tmp/final.mp4";
const META_PATH = "engine/tmp/render-metadata.json";

const COMPOSITION_ID = "Short25D";

const VIDEO_CODEC =
  process.env.REMOTION_CODEC || "h264";

const CRF =
  Number(process.env.REMOTION_CRF) || 18;

const CONCURRENCY =
  Number(process.env.REMOTION_CONCURRENCY) || 2;

const MAX_TELEGRAM_BYTES =
  49 * 1024 * 1024;

async function readJson(filePath) {
  return JSON.parse(
    await fs.readFile(filePath, "utf8"),
  );
}

async function writeJson(filePath, value) {
  await fs.mkdir(
    path.dirname(filePath),
    { recursive: true },
  );

  await fs.writeFile(
    filePath,
    JSON.stringify(value, null, 2),
  );
}

function safeMessage(value, max = 500) {
  return String(value || "").slice(0, max);
}

async function fileInfo(filePath) {
  const stat = await fs.stat(filePath);

  return {
    path: filePath,
    bytes: stat.size,
    mb:
      Math.round(
        (stat.size / 1024 / 1024) * 100,
      ) / 100,
  };
}

async function ffprobeDuration(filePath) {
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
      { maxBuffer: 1024 * 1024 },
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

async function ensureEntryFile() {
  await fs.mkdir("engine/remotion", {
    recursive: true,
  });

  await fs.writeFile(
    ENTRY_PATH,
    [
      'import { registerRoot } from "remotion";',
      'import { RemotionRoot } from "./Root";',
      "",
      "registerRoot(RemotionRoot);",
      "",
    ].join("\n"),
  );
}

async function copySoundtrackToPublic() {
  await fs.mkdir(PUBLIC_AUDIO_DIR, {
    recursive: true,
  });

  await fs.copyFile(
    SOUNDTRACK_PATH,
    PUBLIC_AUDIO_PATH,
  );
}

async function loadProps() {
  const [
    storyboard,
    motion,
    captions,
  ] = await Promise.all([
    readJson(STORYBOARD_PATH),
    readJson(MOTION_PATH),
    readJson(CAPTIONS_PATH),
  ]);

  return {
    storyboard,
    motion,
    captions,
    soundtrackSrc:
      "generated/soundtrack.mp3",
  };
}

async function importRemotionRenderer() {
  try {
    const bundler = await import(
      "@remotion/bundler"
    );

    const renderer = await import(
      "@remotion/renderer"
    );

    if (
      !bundler.bundle ||
      !renderer.renderMedia ||
      !renderer.selectComposition
    ) {
      throw new Error(
        "Remotion renderer API неполный.",
      );
    }

    return {
      bundle: bundler.bundle,
      renderMedia: renderer.renderMedia,
      selectComposition:
        renderer.selectComposition,
    };
  } catch (error) {
    throw new Error(
      "Не найдены @remotion/bundler или @remotion/renderer. " +
        "Нужно добавить их в engine/package.json той же версии, что Remotion: 4.0.200. " +
        `Исходная ошибка: ${safeMessage(error.message)}`,
    );
  }
}

async function renderWithRemotion(props) {
  const {
    bundle,
    renderMedia,
    selectComposition,
  } = await importRemotionRenderer();

  const entryPoint =
    path.resolve(ENTRY_PATH);

  const publicDir =
    path.resolve(PUBLIC_DIR);

  await updateProgress(
    98,
    "Remotion собирает проект...",
  );

  const serveUrl = await bundle({
    entryPoint,
    publicDir,
    onProgress: (progress) => {
      const percent =
        Math.round(progress * 100);

      if (
        percent === 25 ||
        percent === 50 ||
        percent === 75
      ) {
        console.log(
          `Bundle progress: ${percent}%`,
        );
      }
    },
  });

  await updateProgress(
    98,
    "Remotion выбирает композицию...",
  );

  const composition =
    await selectComposition({
      serveUrl,
      id: COMPOSITION_ID,
      inputProps: props,
    });

  await fs.mkdir("engine/tmp", {
    recursive: true,
  });

  let lastProgress = 0;

  await renderMedia({
    composition,
    serveUrl,
    codec: VIDEO_CODEC,
    outputLocation: OUTPUT_PATH,
    inputProps: props,
    crf: CRF,
    concurrency: CONCURRENCY,
    timeoutInMilliseconds: 240_000,
    onProgress: ({
      progress,
      renderedFrames,
      encodedFrames,
    }) => {
      const percent =
        Math.floor(progress * 100);

      if (
        percent >= lastProgress + 10 ||
        percent === 100
      ) {
        lastProgress = percent;

        console.log(
          `Render ${percent}% ` +
            `rendered=${renderedFrames} ` +
            `encoded=${encodedFrames}`,
        );
      }
    },
  });
}

function compactShotSummary(storyboard) {
  const shots = Array.isArray(
    storyboard?.shots,
  )
    ? storyboard.shots
    : [];

  return shots
    .map(
      (shot) =>
        `${shot.scene_number}. ` +
        `${shot.location} / ` +
        `${shot.camera?.move} / ` +
        `${shot.actor?.action || "no_actor"}`,
    )
    .join("\n");
}

async function sendResult({
  videoInfo,
  duration,
  storyboard,
}) {
  const calls =
    await llmCounterSummary().catch(
      () => "API-статистика недоступна",
    );

  const caption = [
    `✅ Видео готово: "${storyboard.title}"`,
    `Длина: ${duration.toFixed(1)} сек`,
    `Размер: ${videoInfo.mb} МБ`,
    "",
    calls,
  ].join("\n");

  if (videoInfo.bytes <= MAX_TELEGRAM_BYTES) {
    const sent = await sendVideo(
      OUTPUT_PATH,
      caption,
    );

    if (sent) return;
  }

  await sendDocument(
    OUTPUT_PATH,
    caption,
  );
}

export async function renderVideo() {
  await ensureEntryFile();
  await copySoundtrackToPublic();

  const props = await loadProps();
  const storyboard = props.storyboard;

  if (
    !Array.isArray(storyboard?.shots) ||
    storyboard.shots.length === 0
  ) {
    throw new Error(
      "storyboard.json не содержит shots.",
    );
  }

  await updateProgress(
    98,
    `Запускаю 2.5D-рендер: ` +
      `${storyboard.shots.length} сцен, ` +
      `${storyboard.total_frames} кадров...`,
  );

  await renderWithRemotion(props);

  const [
    videoInfo,
    duration,
    audioInfo,
  ] = await Promise.all([
    fileInfo(OUTPUT_PATH),
    ffprobeDuration(OUTPUT_PATH),
    fileInfo(SOUNDTRACK_PATH),
  ]);

  const metadata = {
    schema_version: "1.0",
    output: videoInfo,
    soundtrack: audioInfo,
    duration_seconds:
      Math.round(duration * 100) / 100,
    codec: VIDEO_CODEC,
    crf: CRF,
    concurrency: CONCURRENCY,
    composition_id: COMPOSITION_ID,
    width: storyboard.width,
    height: storyboard.height,
    fps: storyboard.fps,
    total_frames: storyboard.total_frames,
    shots: compactShotSummary(storyboard),
    rendered_at: new Date().toISOString(),
  };

  await writeJson(
    META_PATH,
    metadata,
  );

  await sendResult({
    videoInfo,
    duration,
    storyboard,
  });

  await finalizeProgress(
    [
      `✅ Полный ролик готов: "${storyboard.title}"`,
      `Длина: ${duration.toFixed(1)} сек`,
      `Размер: ${videoInfo.mb} МБ`,
      "",
      "Если в кадре что-то выглядит пусто, следующий прогон будем чинить через Режиссёра и каталоги, не через ручную правку видео.",
    ].join("\n"),
  );

  console.log(
    "Рендер готов:",
    OUTPUT_PATH,
    videoInfo.mb,
    "МБ,",
    duration.toFixed(2),
    "сек.",
  );

  return metadata;
}

const isMain =
  process.argv[1] &&
  import.meta.url ===
    pathToFileURL(process.argv[1]).href;

if (isMain) {
  renderVideo().catch(async (error) => {
    console.error(error);

    await failProgress(
      `Рендер остановлен:\n` +
        error.message,
    );

    process.exitCode = 1;
  });
}
