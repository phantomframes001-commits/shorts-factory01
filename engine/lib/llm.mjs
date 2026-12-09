// engine/lib/llm.mjs
// Новое: circuit breaker per key, dead key detection,
// exponential backoff с jitter, JSON-ремонт, sanitize prompt,
// request ID в логах, поддержка image для Gemini.

import fs from "node:fs/promises";
import crypto from "node:crypto";

const COUNTER_PATH = "engine/tmp/llm-calls.json";
const PREFERRED_GEMINI = "gemini-3.5-flash-lite";

const RETIRED_GEMINI = new Set([
  "gemini-2.5-flash",
  "gemini-2.5-flash-preview",
]);

export const GROQ_FALLBACK_MODELS = unique([
  process.env.GROQ_MODEL,
  ...parseList(process.env.GROQ_FALLBACK_MODELS),
  "llama-3.3-70b-versatile",
  "llama-3.1-8b-instant",
  "gemma2-9b-it",
]);

export const GEMINI_FALLBACK_MODELS = unique([
  normalizeGemini(process.env.GEMINI_MODEL),
  PREFERRED_GEMINI,
  ...parseList(process.env.GEMINI_FALLBACK_MODELS)
    .map(normalizeGemini),
]);

const CFG = {
  timeoutMs: Number(process.env.LLM_TIMEOUT_MS) || 90_000,
  retriesPerKey: Math.max(
    1, Number(process.env.LLM_RETRIES_PER_KEY) || 2,
  ),
  baseDelayMs: Number(process.env.LLM_RETRY_DELAY_MS) || 1_200,
  maxDelayMs: 20_000,
  circuitThreshold:
    Number(process.env.LLM_CIRCUIT_THRESHOLD) || 3,
  circuitCooldownMs:
    Number(process.env.LLM_CIRCUIT_COOLDOWN_MS) ||
    5 * 60_000,
  maxPromptChars:
    Number(process.env.LLM_MAX_PROMPT_CHARS) || 80_000,
};

const PROVIDERS = {
  gemini: {
    keys: parseKeys(process.env.GEMINI_API_KEYS),
    model: GEMINI_FALLBACK_MODELS[0],
  },
  groq: {
    keys: parseKeys(process.env.GROQ_API_KEYS),
    model: GROQ_FALLBACK_MODELS[0],
  },
};

// Circuit breaker: consecutive failures per key.
const circuitState = new Map();
// Dead keys: 401/403 → никогда не пробовать снова в этом сеансе.
const deadKeys = new Set();

const cursors = {
  gemini: initialCursor("gemini"),
  groq: initialCursor("groq"),
};

let counterQueue = Promise.resolve();

function parseList(value) {
  return String(value || "")
    .split(/[\n,;]+/)
    .map((v) => v.trim())
    .filter(Boolean);
}

function parseKeys(value) {
  const raw = String(value || "").trim();
  if (!raw) return [];
  if (raw.startsWith("[")) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed
          .map(String)
          .map((v) => v.trim())
          .filter(Boolean);
      }
    } catch {}
  }
  return parseList(raw);
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function normalizeGemini(model) {
  const clean = String(model || "")
    .trim()
    .replace(/^models\//, "");
  return !clean || RETIRED_GEMINI.has(clean)
    ? PREFERRED_GEMINI
    : clean;
}

function initialCursor(provider) {
  const keys = PROVIDERS[provider]?.keys || [];
  if (!keys.length) return 0;
  const seed =
    Number(process.env.GITHUB_RUN_NUMBER) ||
    Number(process.env.GITHUB_RUN_ATTEMPT) ||
    new Date().getUTCDate();
  return seed % keys.length;
}

function jitter(ms) {
  return ms + Math.floor(Math.random() * 500);
}

function backoffMs(attempt) {
  return Math.min(
    CFG.maxDelayMs,
    jitter(CFG.baseDelayMs * Math.pow(2, attempt)),
  );
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function safeMsg(value, max = 400) {
  return String(value || "")
    .replace(/key=[^&\s]+/gi, "key=[СКРЫТО]")
    .replace(/Bearer\s+[^\s]+/gi, "Bearer [СКРЫТО]")
    .slice(0, max);
}

function sanitizePrompt(text) {
  // eslint-disable-next-line no-control-regex
  return String(text || "")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
    .slice(0, CFG.maxPromptChars);
}

function rid() {
  return crypto.randomBytes(4).toString("hex");
}

function ckKey(provider, index) {
  return `${provider}:${index}`;
}

function isCircuitOpen(provider, index) {
  const state = circuitState.get(ckKey(provider, index));
  if (!state || state.count < CFG.circuitThreshold) {
    return false;
  }
  if (Date.now() - state.openedAt > CFG.circuitCooldownMs) {
    circuitState.delete(ckKey(provider, index));
    return false;
  }
  return true;
}

function recordCircuitFailure(provider, index) {
  const key = ckKey(provider, index);
  const state = circuitState.get(key) ||
    { count: 0, openedAt: 0 };
  state.count += 1;
  if (state.count >= CFG.circuitThreshold) {
    state.openedAt = Date.now();
  }
  circuitState.set(key, state);
}

function resetCircuit(provider, index) {
  circuitState.delete(ckKey(provider, index));
}

function markDead(provider, index) {
  deadKeys.add(ckKey(provider, index));
}

function isDead(provider, index) {
  return deadKeys.has(ckKey(provider, index));
}
async function readCounter() {
  try {
    return JSON.parse(
      await fs.readFile(COUNTER_PATH, "utf8"),
    );
  } catch {
    return {
      totalAttempts: 0,
      successful: 0,
      failed: 0,
      modelSwitches: 0,
      byProvider: {},
      byStep: {},
      startedAt: new Date().toISOString(),
    };
  }
}

async function recordAttemptNow(info) {
  const {
    provider, step, model, ok, status,
    switched = false,
  } = info;
  const data = await readCounter();
  data.totalAttempts = (data.totalAttempts || 0) + 1;
  data.successful = (data.successful || 0) + (ok ? 1 : 0);
  data.failed = (data.failed || 0) + (ok ? 0 : 1);
  data.modelSwitches =
    (data.modelSwitches || 0) + (switched && ok ? 1 : 0);
  data.byProvider ||= {};
  data.byStep ||= {};
  data.byProvider[provider] ||=
    { attempts: 0, successful: 0 };
  data.byProvider[provider].attempts += 1;
  data.byProvider[provider].successful += ok ? 1 : 0;
  data.byStep[step] ||= { attempts: 0, successful: 0 };
  data.byStep[step].attempts += 1;
  data.byStep[step].successful += ok ? 1 : 0;
  data.lastAttempt = {
    provider, model, step, ok, status, switched,
    at: new Date().toISOString(),
  };
  await fs.mkdir("engine/tmp", { recursive: true });
  await fs.writeFile(
    COUNTER_PATH, JSON.stringify(data, null, 2),
  );
}

function recordAttempt(info) {
  counterQueue = counterQueue.then(
    () => recordAttemptNow(info),
    () => recordAttemptNow(info),
  );
}

export async function readLlmCounter() {
  await counterQueue;
  return readCounter();
}

export async function llmCounterSummary() {
  const data = await readLlmCounter();
  const providers = Object.entries(data.byProvider || {})
    .map(([name, v]) =>
      `${name}: ${v.successful}/${v.attempts}`,
    )
    .join(", ");
  return [
    `API-попыток: ${data.totalAttempts || 0}`,
    `Успешных: ${data.successful || 0}`,
    `Смен моделей: ${data.modelSwitches || 0}`,
    `По провайдерам: ${providers || "нет"}`,
  ].join("\n");
}

// JSON-ремонт: trailing commas, одинарные кавычки, лишний текст.
function repairJson(text) {
  let clean = String(text || "")
    .replace(/^\s*```(?:json)?\s*/i, "")
    .replace(/\s*```\s*$/i, "")
    .replace(/,\s*([}\]])/g, "$1")
    .trim();
  try { return JSON.parse(clean); } catch {}
  const starts = [clean.indexOf("{"), clean.indexOf("[")]
    .filter((i) => i >= 0);
  if (!starts.length) throw new Error("В ответе нет JSON.");
  const start = Math.min(...starts);
  const opening = clean[start];
  const closing = opening === "{" ? "}" : "]";
  let depth = 0, inString = false, escaped = false;
  for (let i = start; i < clean.length; i++) {
    const c = clean[i];
    if (escaped) { escaped = false; continue; }
    if (c === "\\" && inString) { escaped = true; continue; }
    if (c === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (c === opening) depth++;
    if (c === closing) depth--;
    if (depth === 0) {
      return JSON.parse(clean.slice(start, i + 1));
    }
  }
  throw new Error("JSON в ответе обрезан.");
}

function isModelNotFound(error) {
  if (Number(error?.status) !== 404) return false;
  const raw = String(error.rawBody || "").toLowerCase();
  return (
    raw.includes("model_not_found") ||
    raw.includes("does not exist") ||
    raw.includes("no longer available") ||
    raw.includes("not found")
  );
}

function isKeyInvalid(status) {
  return status === 401 || status === 403;
}

function shouldRetry(status) {
  return !status || status === 408 ||
    (status >= 500 && status <= 504);
}

function buildGeminiRequest(opts) {
  const { apiKey, model, system, prompt,
    temperature, maxTokens, json, image } = opts;
  const parts = [{ text: prompt }];
  if (image?.data) {
    parts.push({ inlineData: {
      mimeType: image.mimeType || "image/jpeg",
      data: image.data,
    } });
  }
  const body = {
    contents: [{ role: "user", parts }],
    generationConfig: {
      temperature, maxOutputTokens: maxTokens,
      ...(json ? { responseMimeType: "application/json" } : {}),
    },
  };
  if (system) {
    body.systemInstruction = { parts: [{ text: system }] };
  }
  return {
    url: "https://generativelanguage.googleapis.com/v1beta" +
      `/models/${encodeURIComponent(model)}` +
      `:generateContent?key=${encodeURIComponent(apiKey)}`,
    options: {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  };
}

function buildGroqRequest(opts) {
  const { apiKey, model, system, prompt,
    temperature, maxTokens, json } = opts;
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
        model, messages, temperature,
        max_tokens: maxTokens,
        ...(json ? { response_format: { type: "json_object" } } : {}),
      }),
    },
  };
}

function extractResult(provider, payload) {
  if (provider === "gemini") {
    const parts =
      payload?.candidates?.[0]?.content?.parts || [];
    const text = parts.map((p) => p.text || "").join("").trim();
    if (!text) {
      const reason =
        payload?.promptFeedback?.blockReason ||
        payload?.candidates?.[0]?.finishReason ||
        "пустой ответ";
      throw new Error(`Gemini не вернул текст: ${reason}.`);
    }
    return { text, usage: payload.usageMetadata || null };
  }
  const choices = payload?.choices;
  if (!Array.isArray(choices) || !choices.length) {
    throw new Error("Groq вернул пустой choices.");
  }
  const text = choices[0]?.message?.content?.trim() || "";
  if (!text) throw new Error("Groq вернул пустой текст.");
  return { text, usage: payload.usage || null };
}

async function requestOnce(opts) {
  const {
    provider, apiKey, model, step, attempt,
    switched, reqId, keyIndex,
  } = opts;
  const req = provider === "gemini"
    ? buildGeminiRequest(opts)
    : buildGroqRequest(opts);
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(), CFG.timeoutMs,
  );
  let response;
  try {
    response = await fetch(req.url, {
      ...req.options, signal: controller.signal,
    });
  } catch (error) {
    recordAttempt({
      provider, step, model, ok: false,
      status: error.name === "AbortError" ? "timeout" : "network",
      switched,
    });
    throw error;
  } finally {
    clearTimeout(timeout);
  }
  const raw = await response.text();
  recordAttempt({
    provider, step, model, ok: response.ok,
    status: response.status, switched,
  });
  if (!response.ok) {
    const error = new Error(
      `${provider} HTTP ${response.status}: ${safeMsg(raw)}`,
    );
    error.status = response.status;
    error.rawBody = raw;
    const retryAfter = Number(
      response.headers.get("retry-after"),
    );
    error.retryAfterMs =
      Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(retryAfter * 1_000, 30_000)
        : backoffMs(attempt);
    console.warn(
      `[llm:${reqId}] ${provider} k=${keyIndex + 1}` +
      ` m=${model} HTTP ${response.status}`,
    );
    throw error;
  }
  let payload;
  try { payload = JSON.parse(raw); }
  catch {
    throw new Error(
      `${provider} невалидный JSON: ${safeMsg(raw)}`,
    );
  }
  return { ...extractResult(provider, payload), provider, model };
}
async function discoverGeminiModels(apiKey) {
  try {
    const res = await fetch(
      "https://generativelanguage.googleapis.com/v1beta" +
      `/models?key=${encodeURIComponent(apiKey)}`,
      { signal: AbortSignal.timeout(15_000) },
    );
    if (!res.ok) return [];
    const payload = await res.json();
    return (Array.isArray(payload.models) ? payload.models : [])
      .filter((m) =>
        (m.supportedGenerationMethods || [])
          .includes("generateContent"),
      )
      .map((m) =>
        String(m.name || "").replace(/^models\//, ""),
      )
      .filter((name) => /gemini/i.test(name))
      .sort((a, b) => {
        const score = (n) =>
          n === PREFERRED_GEMINI ? 100
          : /flash-lite/i.test(n) ? 80
          : /flash/i.test(n) ? 60
          : /pro/i.test(n) ? 40
          : 10;
        return score(b) - score(a);
      })
      .slice(0, 4);
  } catch { return []; }
}

function buildModelQueue(provider, requested) {
  if (provider === "gemini") {
    return unique([
      normalizeGemini(requested),
      ...GEMINI_FALLBACK_MODELS,
    ]);
  }
  return unique([requested, ...GROQ_FALLBACK_MODELS]);
}

export async function callLlm(options) {
  const {
    provider, system = "", prompt, step = "unknown",
    model, temperature = 0.7, maxTokens = 8_192,
    json = false, validate, image,
  } = options;

  if (!["gemini", "groq"].includes(provider)) {
    throw new Error(`Неизвестный провайдер: ${provider}`);
  }
  if (!String(prompt || "").trim()) {
    throw new Error("Пустой prompt.");
  }
  if (image && provider !== "gemini") {
    throw new Error(
      "Изображения поддерживает только Gemini.",
    );
  }

  const keys = PROVIDERS[provider].keys;
  if (!keys.length) {
    throw new Error(
      `Нет ключей для ${provider}. Проверь GitHub Secrets.`,
    );
  }

  const cleanPrompt = sanitizePrompt(prompt);
  const cleanSystem = sanitizePrompt(system);
  const reqId = rid();
  const requested = model ||
    PROVIDERS[provider].model ||
    (provider === "gemini"
      ? PREFERRED_GEMINI
      : GROQ_FALLBACK_MODELS[0]);

  const modelQueue = buildModelQueue(provider, requested);
  const start = cursors[provider] % keys.length;
  const errors = [];

  for (let mi = 0; mi < modelQueue.length; mi++) {
    const currentModel = modelQueue[mi];
    let modelUnavailable = false;

    for (let offset = 0; offset < keys.length; offset++) {
      const keyIndex = (start + offset) % keys.length;

      if (isDead(provider, keyIndex)) {
        errors.push(`k${keyIndex + 1}: мёртвый`);
        continue;
      }
      if (isCircuitOpen(provider, keyIndex)) {
        errors.push(`k${keyIndex + 1}: circuit open`);
        continue;
      }

      const apiKey = keys[keyIndex];

      for (let attempt = 0; attempt < CFG.retriesPerKey; attempt++) {
        try {
          const result = await requestOnce({
            provider, apiKey, model: currentModel,
            system: cleanSystem, prompt: cleanPrompt,
            temperature, maxTokens, json, image,
            step, attempt,
            switched: currentModel !== requested,
            reqId, keyIndex,
          });

          if (json) {
            result.data = repairJson(result.text);
            if (validate && !validate(result.data)) {
              throw new Error(
                `${provider} JSON не прошёл validate.`,
              );
            }
          }

          resetCircuit(provider, keyIndex);
          cursors[provider] = (keyIndex + 1) % keys.length;

          if (currentModel !== requested) {
            console.warn(
              `[llm:${reqId}] переключился с` +
              ` "${requested}" → "${currentModel}"`,
            );
          }

          return result;
        } catch (error) {
          const status = Number(error.status) || 0;

          if (isModelNotFound(error)) {
            errors.push(`модель "${currentModel}" недоступна`);
            modelUnavailable = true;
            if (provider === "gemini") {
              const found = await discoverGeminiModels(apiKey);
              for (const m of found) {
                if (!modelQueue.includes(m)) modelQueue.push(m);
              }
            }
            break;
          }

          if (isKeyInvalid(status)) {
            markDead(provider, keyIndex);
            errors.push(`k${keyIndex + 1}: мёртвый (${status})`);
            break;
          }

          recordCircuitFailure(provider, keyIndex);
          errors.push(
            `k${keyIndex + 1} m="${currentModel}"` +
            ` p${attempt + 1}: ${safeMsg(error.message, 180)}`,
          );

          if (status === 429) break;
          if (!shouldRetry(status) ||
            attempt + 1 >= CFG.retriesPerKey) break;

          await sleep(error.retryAfterMs || backoffMs(attempt));
        }
      }

      if (modelUnavailable) break;
    }
  }

  throw new Error(
    `${provider}: все ключи и модели исчерпаны.\n` +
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
  if (!Array.isArray(value.scenes) || !value.scenes.length) {
    return false;
  }
  return value.scenes.every((scene) => {
    const hasVisual =
      Array.isArray(scene.sensory_details) ||
      typeof scene.visual === "string";
    return (
      typeof scene.scene_number === "number" &&
      typeof scene.beat_role === "string" &&
      typeof scene.narration === "string" &&
      scene.narration.trim().length > 0 &&
      Number.isFinite(Number(scene.estimated_seconds)) &&
      hasVisual
    );
  });
}

export function validateCriticShape(value) {
  return Boolean(
    value &&
    typeof value === "object" &&
    ["approved", "rejected"].includes(value.verdict) &&
    Array.isArray(value.issues),
  );
}

// ===== КОНЕЦ ФАЙЛА =====
