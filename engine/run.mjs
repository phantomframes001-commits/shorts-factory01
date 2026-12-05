// engine/run.mjs
// Дирижёр пайплайна: запускает шаги по порядку,
// сохраняет чекпоинты и не повторяет уже сделанную работу.

import fs from "node:fs/promises";
import { pathToFileURL } from "node:url";
import {
  updateProgress,
  finalizeProgress,
  failProgress,
  sendMessage,
} from "./lib/telegram.mjs";
import { llmCounterSummary } from "./lib/llm.mjs";

const STATE_PATH = "engine/tmp/run-state.json";
const TMP_DIR = "engine/tmp";

const FRESH =
  process.argv.includes("--fresh") ||
  process.env.FORCE_FRESH === "true";

const ONLY_SCRIPT =
  process.argv.includes("--script-only") ||
  process.env.SCRIPT_ONLY === "true";

const SKIP_RENDER =
  process.argv.includes("--no-render") ||
  process.env.SKIP_RENDER === "true";

// Каждый шаг: id, человеческое имя, процент прогресса,
// файл-результат (для чекпоинта) и загрузчик модуля.
const STEPS = [
  {
    id: "write",
    title: "Сценарист",
    percent: 50,
    produces: "engine/tmp/script.json",
    load: () => import("./steps/write.mjs"),
    run: (module) => module.writeScript(),
  },
  {
    id: "critic",
    title: "Критик",
    percent: 70,
    produces: "engine/tmp/critic-verdict.json",
    load: () => import("./steps/critic.mjs"),
    run: (module) => module.criticScript(),
    gate: true,
  },
  {
    id: "voice",
    title: "Озвучка",
    percent: 80,
    produces: "engine/tmp/voiceover.mp3",
    load: () => import("./steps/voice.mjs"),
    run: (module) => module.generateVoice(),
  },
  {
    id: "captions",
    title: "Субтитры",
    percent: 86,
    produces: "engine/tmp/captions.json",
    load: () => import("./steps/captions.mjs"),
    run: (module) => module.generateCaptions(),
  },
  {
    id: "direct",
    title: "Режиссёр",
    percent: 90,
    produces: "engine/tmp/storyboard.json",
    load: () => import("./steps/direct.mjs"),
    run: (module) => module.directStoryboard(),
  },
  {
    id: "choreo",
    title: "Хореограф",
    percent: 94,
    produces: "engine/tmp/motion.json",
    load: () => import("./steps/choreo.mjs"),
    run: (module) => module.choreographMotion(),
  },
  {
    id: "sound",
    title: "Звук",
    percent: 96,
    produces: "engine/tmp/soundtrack.mp3",
    load: () => import("./steps/sound.mjs"),
    run: (module) => module.mixSound(),
  },
  {
    id: "render",
    title: "Рендер",
    percent: 98,
    produces: "engine/tmp/final.mp4",
    load: () => import("./steps/render.mjs"),
    run: (module) => module.renderVideo(),
    heavy: true,
  },
];

const SCRIPT_ONLY_STEPS = [
  "write",
  "critic",
  "voice",
];

async function readState() {
  if (FRESH) {
    return { done: {}, started_at: null };
  }

  try {
    const raw = await fs.readFile(
      STATE_PATH,
      "utf8",
    );

    const parsed = JSON.parse(raw);

    return {
      done: parsed.done || {},
      started_at: parsed.started_at || null,
    };
  } catch {
    return { done: {}, started_at: null };
  }
}

async function writeState(state) {
  try {
    await fs.mkdir(TMP_DIR, {
      recursive: true,
    });

    await fs.writeFile(
      STATE_PATH,
      JSON.stringify(state, null, 2),
    );
  } catch (error) {
    console.error(
      "Чекпоинт не сохранён:",
      error.message,
    );
  }
}

async function fileReady(filePath) {
  if (!filePath) return false;

  try {
    const stat = await fs.stat(filePath);
    return stat.isFile() && stat.size > 64;
  } catch {
    return false;
  }
}

async function clearTmp() {
  try {
    await fs.rm(TMP_DIR, {
      recursive: true,
      force: true,
    });
  } catch (error) {
    console.error(
      "Не удалось очистить tmp:",
      error.message,
    );
  }

  await fs.mkdir(TMP_DIR, {
    recursive: true,
  });
}

function formatDuration(ms) {
  const seconds = Math.round(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;

  return minutes
    ? `${minutes} мин ${rest} сек`
    : `${rest} сек`;
}

function selectSteps() {
  let steps = STEPS;

  if (ONLY_SCRIPT) {
    steps = steps.filter((step) =>
      SCRIPT_ONLY_STEPS.includes(step.id),
    );
  }

  if (SKIP_RENDER) {
    steps = steps.filter(
      (step) => step.id !== "render",
    );
  }

  return steps;
}

async function runStep({
  step,
  state,
  index,
  total,
}) {
  const alreadyDone =
    state.done[step.id] &&
    (await fileReady(step.produces));

  if (alreadyDone) {
    console.log(
      `[${index + 1}/${total}] ${step.title}: ` +
        "пропущен, результат уже есть.",
    );

    return { skipped: true };
  }

  await updateProgress(
    step.percent,
    `${step.title}: работаю...`,
  );

  console.log(
    `[${index + 1}/${total}] ${step.title}: старт.`,
  );

  const startedAt = Date.now();
  const module = await step.load();
  const result = await step.run(module);

  const elapsed = Date.now() - startedAt;

  // Шаг-гейт возвращает false, когда дальше идти нельзя.
  if (step.gate && result === false) {
    return {
      stopped: true,
      elapsed,
    };
  }

  if (
    step.produces &&
    !(await fileReady(step.produces))
  ) {
    throw new Error(
      `${step.title} завершился, но файл ` +
        `${step.produces} не создан.`,
    );
  }

  state.done[step.id] = {
    at: new Date().toISOString(),
    ms: elapsed,
  };

  await writeState(state);

  console.log(
    `[${index + 1}/${total}] ${step.title}: ` +
      `готово за ${formatDuration(elapsed)}.`,
  );

  return { elapsed };
}

export async function runPipeline() {
  const startedAt = Date.now();

  if (FRESH) {
    await clearTmp();
  }

  const state = await readState();

  state.started_at =
    state.started_at ||
    new Date().toISOString();

  await writeState(state);

  const steps = selectSteps();

  await updateProgress(
    45,
    `Запускаю конвейер: ${steps.length} шагов.`,
  );

  const timings = [];

  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index];

    let outcome;

    try {
      outcome = await runStep({
        step,
        state,
        index,
        total: steps.length,
      });
    } catch (error) {
      console.error(
        `Шаг ${step.title} упал:`,
        error,
      );

      await failProgress(
        `${step.title} остановлен.\n\n` +
          `${error.message}\n\n` +
          "Повторный запуск продолжит с этого шага, " +
          "уже сделанная работа не пропадёт.",
      );

      process.exitCode = 1;
      return false;
    }

    if (outcome.stopped) {
      console.log(
        "Конвейер остановлен штатно на шаге:",
        step.title,
      );

      // Критик уже сам написал пользователю причину.
      return false;
    }

    if (!outcome.skipped) {
      timings.push({
        title: step.title,
        ms: outcome.elapsed,
      });
    }
  }

  const total = Date.now() - startedAt;

  if (ONLY_SCRIPT || SKIP_RENDER) {
    const calls =
      await llmCounterSummary().catch(
        () => "",
      );

    const report = timings
      .map(
        (item) =>
          `${item.title}: ${formatDuration(item.ms)}`,
      )
      .join("\n");

    await finalizeProgress(
      [
        "✅ Этап завершён без рендера.",
        `Общее время: ${formatDuration(total)}`,
        "",
        report,
        "",
        calls,
      ].join("\n"),
    );
  }

  console.log(
    "Конвейер завершён за",
    formatDuration(total),
  );

  return true;
}

const isMain =
  process.argv[1] &&
  import.meta.url ===
    pathToFileURL(process.argv[1]).href;

if (isMain) {
  runPipeline()
    .then((ok) => {
      if (!ok && !process.exitCode) {
        process.exitCode = 0;
      }
    })
    .catch(async (error) => {
      console.error(error);

      await sendMessage(
        `Конвейер упал неожиданно:\n${error.message}`,
      ).catch(() => {});

      process.exitCode = 1;
    });
}
