// engine/scripts/repo-state.mjs
// Сохраняет файлы "состояния" (банк хуков и т.п.) обратно в репозиторий
// через GitHub Contents API, используя встроенный secrets.GITHUB_TOKEN раннера.
const GITHUB_OWNER = "phantomframes001-commits";
const GITHUB_REPO = "shorts-factory01";

async function fetchWithRetry(url, options, retries = 2, delayMs = 1000) {
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    try { return await fetch(url, options); }
    catch (e) { lastErr = e; if (i < retries) await new Promise((r) => setTimeout(r, delayMs)); }
  }
  throw lastErr;
}

async function getFileShaIfExists(githubToken, filePath) {
  const url = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${filePath}`;
  try {
    const res = await fetchWithRetry(url, {
      headers: { Authorization: `Bearer ${githubToken}`, Accept: "application/vnd.github+json" },
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      console.error("Не удалось получить sha файла состояния:", res.status, await res.text().catch(() => ""));
      return null;
    }
    const json = await res.json();
    return json.sha || null;
  } catch (e) {
    console.error("Ошибка при получении sha:", e.message);
    return null;
  }
}

export async function saveStateFile(githubToken, filePath, data, commitMessage) {
  if (!githubToken) {
    console.error(`Нет GITHUB_TOKEN — пропускаю сохранение ${filePath}, не критично.`);
    return false;
  }
  const sha = await getFileShaIfExists(githubToken, filePath);
  const url = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${filePath}`;
  const contentBase64 = Buffer.from(JSON.stringify(data, null, 2), "utf-8").toString("base64");

  try {
    const res = await fetchWithRetry(url, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${githubToken}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ message: commitMessage, content: contentBase64, ...(sha ? { sha } : {}) }),
    });
    if (!res.ok) {
      console.error(`Не удалось сохранить ${filePath}:`, res.status, await res.text().catch(() => ""));
      return false;
    }
    console.log(`Сохранено в репозиторий: ${filePath}`);
    return true;
  } catch (e) {
    console.error(`Ошибка при сохранении ${filePath} (не критично):`, e.message);
    return false;
  }
}
