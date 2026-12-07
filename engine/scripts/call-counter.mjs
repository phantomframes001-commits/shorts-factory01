// engine/scripts/call-counter.mjs
// Локальный (не коммитится) счётчик LLM-вызовов за один прогон видео.
import fs from "node:fs/promises";

const COUNTER_PATH = "engine/tmp/llm-calls.json";

export async function incrementCallCounter(label) {
  let data = { total: 0, byStep: {} };
  try {
    data = JSON.parse(await fs.readFile(COUNTER_PATH, "utf-8"));
  } catch (e) {}
  data.total = (data.total || 0) + 1;
  data.byStep[label] = (data.byStep[label] || 0) + 1;
  try {
    await fs.mkdir("engine/tmp", { recursive: true });
    await fs.writeFile(COUNTER_PATH, JSON.stringify(data, null, 2));
  } catch (e) {
    console.error("Не удалось сохранить счётчик вызовов (не критично):", e.message);
  }
}

export async function readCallCounter() {
  try {
    return JSON.parse(await fs.readFile(COUNTER_PATH, "utf-8"));
  } catch (e) {
    return { total: 0, byStep: {} };
  }
}
