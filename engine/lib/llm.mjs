// engine/lib/llm.mjs
// Общий клиент Gemini + Groq.
// Node.js 20+, внешние зависимости не нужны.

import fs from "node:fs/promises";

const COUNTER_PATH = "engine/tmp/llm-calls.json";

// Запасные Groq-модели. Если основная вернула model_not_found,
// автоматически пробуем следующую из списка.
const GROQ_FALLBACK_MODELS = [
  "llama-3.3-70b-versatile",
  "llama-3.1-8b-instant",
  "gemma2-9b-it",
];

const DEFAULTS = {
  geminiModel:
    process.env.GEMINI_MODEL ||
    "gemini-2.5-flash",

  groqModel:
    process.env.GROQ_MODEL ||
    GROQ_FALLBACK_MODELS[0],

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
    } catch {}
  }

  return raw.split(/[\n,;]+/).map((v) => v.trim()).filter(Boolean);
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

async function recordAttempt({ provider, step, model, ok, status, model_switched }) {
  const data = await readCounter();

  data.totalAttempts = (data.totalAttempts || 0) + 1;
  data.successful = (data.successful || 0) + (ok ? 1 : 0);
  data.failed = (data.failed || 0) + (ok ? 0 : 1);
  data.byProvider ||= {};
  data.byStep ||= {};

  data.byProvider[provider] ||= { attempts: 0, successful: 0, model_switches: 0 };
  data.byProvider[provider].attempts += 1;
  data.byProvider[provider].successful += ok ? 1 : 0;
  if (model_switched) {
    data.byProvider[provider].model_switches =
      (data.byProvider[provider].model_switches || 0) + 1;
  }

  data.byStep[step] ||= { attempts: 0, successful: 0 };
  data.byStep[step].attempts += 1;
  data.byStep[step].successful += ok ? 1 : 0;

  data.lastAttempt = {
    provider,
    model,
    step,
    ok,
    status,
    model_switched: model_switched || false,
    at: new Date().toISOString(),
  };

  await fs.mkdir("engine/tmp", { recursive: true });
  await fs.writeFile(COUNTER_PATH, JSON.stringify(data, null, 2));
}

export async function readLlmCounter() {
  return readCounter();
}

export async function llmCounterSummary() {
  const data = await readCounter();

  const providers = Object.entries(data.byProvider || {})
    .map(([name, v]) => `${name}: ${v.successful}/${v.attempts}`)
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
  } catch {}

  const objectStart = cleaned.indexOf("{");
  const arrayStart = cleaned.indexOf("[");

  let start = -1;
  if (objectStart === -1) start = arrayStart;
  else if (arrayStart === -1) start = objectStart;
  else start = Math.min(objectStart, arrayStart);

  if (start === -1) throw new Error("В ответе модели нет JSON.");

  const opening = cleaned[start];
  const closing = opening === "{" ? "}" : "]";

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < cleaned.length; i += 1) {
    const char = cleaned[i];

    if (escaped) { escaped = false; continue; }
    if (char === "\\" && inString) { escaped = true; continue; }
    if (char === '"') { inString = !inString; continue; }
    if (inString) continue;

    if (char === opening) depth += 1;
    if (char === closing) depth -= 1;

    if (depth === 0) {
      return JSON.parse(cleaned.slice(start, i + 1));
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
  return (
    status === 408 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504
  );
}

// Возвращает true если Groq вернул именно "модель не существует".
function isModelNotFound(status, rawBody) {
  if (status !== 404) return false;
  try {
    const body = typeof rawBody === "string" ? JSON.parse(rawBody) : rawBody;
    const code = body?.error?.code || "";
    const message = String(body?.error?.message || "").toLowerCase();
    return (
      code === "model_not_found" ||
      message.includes("does not exist") ||
      message.includes("model_not_found")
    );
  } catch {
    return false;
  }
}
function buildGeminiRequest({ apiKey, model, system, prompt, temperature, maxTokens, json }) {
  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/` +
    `${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const body = {
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: {
      temperature,
      maxOutputTokens: maxTokens,
      ...(json ? { responseMimeType: "application/json" } : {}),
    },
  };

  if (system) {
    body.systemInstruction = { parts: [{ text: system }] };
  }

  return {
    url,
    options: {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  };
}

function buildGroqRequest({ apiKey, model, system, prompt, temperature, maxTokens, json }) {
  const messages = [];
  if (system) messages.push({ role: "system", content: system });
  messages.push({ role: "user", content: prompt });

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
        ...(json ? { response_format: { type: "json_object" } } : {}),
      }),
    },
  };
}

function extractProviderResult(provider, payload) {
  if (provider === "gemini") {
    const parts = payload.candidates?.[0]?.content?.parts || [];
    const text = parts.map((p) => p.text || "").join("").trim();
    return { text, usage: payload.usageMetadata || null };
  }

  // Groq: проверяем что choices не пустой.
  const choices = payload.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new Error("Groq вернул пустой массив choices.");
  }

  return {
    text: choices[0]?.message?.content?.trim() || "",
    usage: payload.usage || null,
  };
}

async function requestOnce({ provider, apiKey, model, system, prompt, temperature, maxTokens, json, step, attempt }) {
  const request = provider === "gemini"
    ? buildGeminiRequest({ apiKey, model, system, prompt, temperature, maxTokens, json })
    : buildGroqRequest({ apiKey, model, system, prompt, temperature, maxTokens, json });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), DEFAULTS.timeoutMs);

  let response;
  let raw = "";

  try {
    response = await fetch(request.url, { ...request.options, signal: controller.signal });
  } catch (error) {
    await recordAttempt({ provider, step, model, ok: false, status: error.name === "AbortError" ? "timeout" : "network" });
    throw error;
  } finally {
    clearTimeout(timeout);
  }

  raw = await response.text();

  await recordAttempt({ provider, step, model, ok: response.ok, status: response.status });

  if (!response.ok) {
    const error = new Error(`${provider} HTTP ${response.status}: ${safeMessage(raw)}`);
    error.status = response.status;
    error.rawBody = raw;
    error.retryAfterMs = retryAfterMs(response, attempt);
    throw error;
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new Error(`${provider} вернул невалидный JSON: ${safeMessage(raw)}`);
  }

  const result = extractProviderResult(provider, payload);

  if (!result.text) {
    throw new Error(`${provider} вернул пустой текст: ${safeMessage(raw)}`);
  }

  return { ...result, provider, model };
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
    throw new Error(`Нет ключей для ${provider}. Проверь GitHub Secret.`);
  }

  // Для Groq строим список моделей для перебора:
  // сначала запрошенная/дефолтная, потом fallback-ы.
  const requestedModel = model || config.model;

  const groqModelQueue = provider === "groq"
    ? [requestedModel, ...GROQ_FALLBACK_MODELS.filter((m) => m !== requestedModel)]
    : [requestedModel];

  const start = cursors[provider] % keys.length;
  const errors = [];

  for (const currentModel of groqModelQueue) {
    let modelNotFoundOnAllKeys = false;
    let triedAtLeastOneKey = false;

    for (let offset = 0; offset < keys.length; offset += 1) {
      const keyIndex = (start + offset) % keys.length;
      const apiKey = keys[keyIndex];
      triedAtLeastOneKey = true;

      for (let attempt = 0; attempt < DEFAULTS.retriesPerKey; attempt += 1) {
        try {
          const result = await requestOnce({
            provider,
            apiKey,
            model: currentModel,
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
              throw new Error(`${provider} вернул JSON неправильной схемы.`);
            }
          }

          // Если переключились на другую модель, логируем.
          const model_switched = currentModel !== requestedModel;
          if (model_switched) {
            await recordAttempt({
              provider,
              step,
              model: currentModel,
              ok: true,
              status: 200,
              model_switched: true,
            });
            console.warn(
              `[llm] Groq: модель "${requestedModel}" не найдена, ` +
              `использую "${currentModel}".`,
            );
          }

          cursors[provider] = (keyIndex + 1) % keys.length;
          return result;
        } catch (error) {
          const status = Number(error.status) || 0;

          // model_not_found: не тратим остальные ключи,
          // сразу идём к следующей модели в очереди.
          if (provider === "groq" && isModelNotFound(status, error.rawBody)) {
            errors.push(
              `модель "${currentModel}" не найдена на Groq.`,
            );
            modelNotFoundOnAllKeys = true;
            break;
          }

          errors.push(
            `ключ ${keyIndex + 1}, попытка ${attempt + 1}: ` +
            safeMessage(error.message, 250),
          );

          if (status === 401 || status === 403 || status === 429) break;

          const retryable =
            !status ||
            shouldRetrySameKey(status) ||
            error.name === "AbortError";

          if (!retryable || attempt + 1 >= DEFAULTS.retriesPerKey) break;

          await sleep(error.retryAfterMs || DEFAULTS.retryDelayMs * (attempt + 1));
        }
      }

      if (modelNotFoundOnAllKeys) break;
    }

    // Если модель не найдена, сразу пробуем следующую в очереди.
    if (modelNotFoundOnAllKeys) continue;

    // Если прошли все ключи без model_not_found — значит
    // исчерпали попытки по другой причине, дальше не пробуем.
    if (triedAtLeastOneKey && !modelNotFoundOnAllKeys) break;
  }

  throw new Error(
    `${provider}: все ключи или попытки исчерпаны.\n` +
    errors.slice(-8).join("\n"),
  );
}

export function callGemini(options) {
  return callLlm({ ...options, provider: "gemini" });
}

export function callGroq(options) {
  return callLlm({ ...options, provider: "groq" });
}

export function validateScriptShape(value) {
  if (!value || typeof value !== "object") return false;
  if (typeof value.title !== "string") return false;
  if (!Array.isArray(value.scenes)) return false;
  if (!value.scenes.length) return false;

  return value.scenes.every(
    (scene) =>
      typeof scene.scene_number === "number" &&
      typeof scene.narration === "string" &&
      typeof scene.visual === "string" &&
      typeof scene.estimated_seconds === "number",
  );
}

export function validateCriticShape(value) {
  if (!value || typeof value !== "object") return false;
  if (!["approved", "rejected"].includes(value.verdict)) return false;
  if (!Array.isArray(value.issues)) return false;
  return true;
}

// ===== КОНЕЦ ФАЙЛА =====
