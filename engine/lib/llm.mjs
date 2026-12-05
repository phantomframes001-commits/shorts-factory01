// engine/lib/llm.mjs
// Общий клиент Gemini + Groq.
// Node.js 20+, внешние зависимости не нужны.

import fs from "node:fs/promises";

const COUNTER_PATH = "engine/tmp/llm-calls.json";

const DEFAULTS = {
  geminiModel:
    process.env.GEMINI_MODEL ||
    "gemini-3.5-flash-lite",

  groqModel:
    process.env.GROQ_MODEL ||
    "meta-llama/llama-4-maverick-17b-128e-instruct",

  timeoutMs: Number(process.env.LLM_TIMEOUT_MS) || 90_000,
  retriesPerKey: Number(process.env.LLM_RETRIES_PER_KEY) || 2,
  retryDelayMs: Number(process.env.LLM_RETRY_DELAY_MS) || 1_500,
};

function parseKeys(value) {
  const raw = String(value || "").trim();
  if (!raw) return [];

  if (raw.startsWith("[")) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.map(String).map((v) => v.trim()).filter(Boolean);
      }
    } catch {
      // Ниже попробуем обычное разделение.
    }
  }

  return raw
    .split(/[\n,;]+/)
    .map((value) => value.trim())
    .filter(Boolean);
}

const PROVIDERS = {
  gemini: {
    keys: parseKeys(process.env.GEMINI_API_KEYS),
    model: DEFAULTS.geminiModel,
  },
  groq: {
    keys: parseKeys(process.env.GROQ_API_KEYS),
    model: DEFAULTS.groqModel,
  },
};

const cursors = {
  gemini: initialCursor("gemini"),
  groq: initialCursor("groq"),
};

function initialCursor(provider) {
  const keys = PROVIDERS[provider]?.keys || [];
  if (!keys.length) return 0;

  const runSeed =
    Number(process.env.GITHUB_RUN_NUMBER) ||
    Number(process.env.GITHUB_RUN_ATTEMPT) ||
    new Date().getUTCDate();

  return runSeed % keys.length;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function safeMessage(value, max = 500) {
  return String(value || "")
    .replace(/key=[^&\s]+/gi, "key=[СКРЫТО]")
    .replace(/Bearer\s+[^\s]+/gi, "Bearer [СКРЫТО]")
    .slice(0, max);
}

async function readCounter() {
  try {
    return JSON.parse(await fs.readFile(COUNTER_PATH, "utf8"));
  } catch {
    return {
      totalAttempts: 0,
      successful: 0,
      failed: 0,
      byProvider: {},
      byStep: {},
      startedAt: new Date().toISOString(),
    };
  }
}

async function recordAttempt({
  provider,
  step,
  model,
  ok,
  status,
}) {
  const data = await readCounter();

  data.totalAttempts = (data.totalAttempts || 0) + 1;
  data.successful = (data.successful || 0) + (ok ? 1 : 0);
  data.failed = (data.failed || 0) + (ok ? 0 : 1);

  data.byProvider ||= {};
  data.byStep ||= {};

  data.byProvider[provider] ||= {
    attempts: 0,
    successful: 0,
  };

  data.byProvider[provider].attempts += 1;
  data.byProvider[provider].successful += ok ? 1 : 0;

  data.byStep[step] ||= {
    attempts: 0,
    successful: 0,
  };

  data.byStep[step].attempts += 1;
  data.byStep[step].successful += ok ? 1 : 0;

  data.lastAttempt = {
    provider,
    model,
    step,
    ok,
    status,
    at: new Date().toISOString(),
  };

  await fs.mkdir("engine/tmp", { recursive: true });
  await fs.writeFile(
    COUNTER_PATH,
    JSON.stringify(data, null, 2),
  );
}

export async function readLlmCounter() {
  return readCounter();
}

export async function llmCounterSummary() {
  const data = await readCounter();

  const providers = Object.entries(data.byProvider || {})
    .map(
      ([name, value]) =>
        `${name}: ${value.successful}/${value.attempts}`,
    )
    .join(", ");

  return [
    `API-попыток: ${data.totalAttempts || 0}`,
    `Успешных: ${data.successful || 0}`,
    `По провайдерам: ${providers || "нет"}`,
  ].join("\n");
}

function cleanJsonWrapper(text) {
  return String(text || "")
    .replace(/^\s*```(?:json)?\s*/i, "")
    .replace(/\s*```\s*$/i, "")
    .trim();
}

function extractJson(text) {
  const cleaned = cleanJsonWrapper(text);

  try {
    return JSON.parse(cleaned);
  } catch {
    // Ищем первый полноценный JSON-объект или массив.
  }

  const objectStart = cleaned.indexOf("{");
  const arrayStart = cleaned.indexOf("[");

  let start = -1;

  if (objectStart === -1) start = arrayStart;
  else if (arrayStart === -1) start = objectStart;
  else start = Math.min(objectStart, arrayStart);

  if (start === -1) {
    throw new Error("В ответе модели нет JSON.");
  }

  const opening = cleaned[start];
  const closing = opening === "{" ? "}" : "]";

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < cleaned.length; i += 1) {
    const char = cleaned[i];

    if (escaped) {
      escaped = false;
      continue;
    }

    if (char === "\\" && inString) {
      escaped = true;
      continue;
    }

    if (char === '"') {
      inString = !inString;
      continue;
    }

    if (inString) continue;

    if (char === opening) depth += 1;
    if (char === closing) depth -= 1;

    if (depth === 0) {
      const candidate = cleaned.slice(start, i + 1);
      return JSON.parse(candidate);
    }
  }

  throw new Error("JSON в ответе модели обрезан.");
}

function retryAfterMs(response, attempt) {
  const raw = response.headers.get("retry-after");
  const seconds = Number(raw);

  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(seconds * 1_000, 30_000);
  }

  return DEFAULTS.retryDelayMs * (attempt + 1);
}

function shouldRetrySameKey(status) {
  return status === 408 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504;
}

function buildGeminiRequest({
  apiKey,
  model,
  system,
  prompt,
  temperature,
  maxTokens,
  json,
}) {
  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/` +
    `${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const body = {
    contents: [
      {
        role: "user",
        parts: [{ text: prompt }],
      },
    ],
    generationConfig: {
      temperature,
      maxOutputTokens: maxTokens,
      ...(json
        ? { responseMimeType: "application/json" }
        : {}),
    },
  };

  if (system) {
    body.systemInstruction = {
      parts: [{ text: system }],
    };
  }

  return {
    url,
    options: {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    },
  };
}

function buildGroqRequest({
  apiKey,
  model,
  system,
  prompt,
  temperature,
  maxTokens,
  json,
}) {
  const messages = [];

  if (system) {
    messages.push({
      role: "system",
      content: system,
    });
  }

  messages.push({
    role: "user",
    content: prompt,
  });

  return {
    url: "https://api.groq.com/openai/v1/chat/completions",
    options: {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages,
        temperature,
        max_tokens: maxTokens,
        ...(json
          ? { response_format: { type: "json_object" } }
          : {}),
      }),
    },
  };
}

function extractProviderResult(provider, payload) {
  if (provider === "gemini") {
    const parts =
      payload.candidates?.[0]?.content?.parts || [];

    const text = parts
      .map((part) => part.text || "")
      .join("")
      .trim();

    return {
      text,
      usage: payload.usageMetadata || null,
    };
  }

  return {
    text:
      payload.choices?.[0]?.message?.content?.trim() || "",
    usage: payload.usage || null,
  };
}

async function requestOnce({
  provider,
  apiKey,
  model,
  system,
  prompt,
  temperature,
  maxTokens,
  json,
  step,
  attempt,
}) {
  const request =
    provider === "gemini"
      ? buildGeminiRequest({
          apiKey,
          model,
          system,
          prompt,
          temperature,
          maxTokens,
          json,
        })
      : buildGroqRequest({
          apiKey,
          model,
          system,
          prompt,
          temperature,
          maxTokens,
          json,
        });

  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    DEFAULTS.timeoutMs,
  );

  let response;

  try {
    response = await fetch(request.url, {
      ...request.options,
      signal: controller.signal,
    });
  } catch (error) {
    await recordAttempt({
      provider,
      step,
      model,
      ok: false,
      status: error.name === "AbortError"
        ? "timeout"
        : "network",
    });

    throw error;
  } finally {
    clearTimeout(timeout);
  }

  const raw = await response.text();

  await recordAttempt({
    provider,
    step,
    model,
    ok: response.ok,
    status: response.status,
  });

  if (!response.ok) {
    const error = new Error(
      `${provider} HTTP ${response.status}: ${safeMessage(raw)}`,
    );

    error.status = response.status;
    error.retryAfterMs = retryAfterMs(response, attempt);
    throw error;
  }

  let payload;

  try {
    payload = JSON.parse(raw);
  } catch {
    throw new Error(
      `${provider} вернул невалидный HTTP JSON: ${safeMessage(raw)}`,
    );
  }

  const result = extractProviderResult(provider, payload);

  if (!result.text) {
    throw new Error(
      `${provider} вернул пустой текст: ${safeMessage(raw)}`,
    );
  }

  return {
    ...result,
    provider,
    model,
  };
}

export async function callLlm({
  provider,
  system = "",
  prompt,
  step = "unknown",
  model,
  temperature = 0.7,
  maxTokens = 8_192,
  json = false,
  validate,
}) {
  if (!["gemini", "groq"].includes(provider)) {
    throw new Error(`Неизвестный LLM-провайдер: ${provider}`);
  }

  if (!String(prompt || "").trim()) {
    throw new Error("Пустой prompt.");
  }

  const config = PROVIDERS[provider];
  const keys = config.keys;

  if (!keys.length) {
    throw new Error(
      `Нет ключей для ${provider}. Проверь GitHub Secret.`,
    );
  }

  const selectedModel = model || config.model;
  const start = cursors[provider] % keys.length;
  const errors = [];

  for (let offset = 0; offset < keys.length; offset += 1) {
    const keyIndex = (start + offset) % keys.length;
    const apiKey = keys[keyIndex];

    for (
      let attempt = 0;
      attempt < DEFAULTS.retriesPerKey;
      attempt += 1
    ) {
      try {
        const result = await requestOnce({
          provider,
          apiKey,
          model: selectedModel,
          system,
          prompt,
          temperature,
          maxTokens,
          json,
          step,
          attempt,
        });

        if (json) {
          result.data = extractJson(result.text);

          if (validate && !validate(result.data)) {
            throw new Error(
              `${provider} вернул JSON неправильной схемы.`,
            );
          }
        }

        cursors[provider] = (keyIndex + 1) % keys.length;
        return result;
      } catch (error) {
        errors.push(
          `ключ ${keyIndex + 1}, попытка ${attempt + 1}: ` +
          safeMessage(error.message, 250),
        );

        const status = Number(error.status) || 0;

        if (
          status === 401 ||
          status === 403 ||
          status === 429
        ) {
          break;
        }

        const retryable =
          !status ||
          shouldRetrySameKey(status) ||
          error.name === "AbortError";

        if (
          !retryable ||
          attempt + 1 >= DEFAULTS.retriesPerKey
        ) {
          break;
        }

        await sleep(
          error.retryAfterMs ||
          DEFAULTS.retryDelayMs * (attempt + 1),
        );
      }
    }
  }

  throw new Error(
    `${provider}: все ключи или попытки исчерпаны.\n` +
    errors.slice(-8).join("\n"),
  );
}

export function callGemini(options) {
  return callLlm({
    ...options,
    provider: "gemini",
  });
}

export function callGroq(options) {
  return callLlm({
    ...options,
    provider: "groq",
  });
}

export function validateScriptShape(value) {
  if (!value || typeof value !== "object") return false;
  if (typeof value.title !== "string") return false;
  if (!Array.isArray(value.scenes)) return false;
  if (value.scenes.length < 3) return false;

  return value.scenes.every((scene) =>
    scene &&
    Number.isFinite(Number(scene.scene_number)) &&
    typeof scene.narration === "string" &&
    scene.narration.trim().length > 0,
  );
    }
