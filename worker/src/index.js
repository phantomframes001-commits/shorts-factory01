// worker/src/index.js
// Приём вебхука Telegram: белый список по ID, защита от дублей (dedup через KV),
// единое прогресс-сообщение для видео (редактируется, не спамит), запуск GitHub Actions.
// Секреты/переменные (Settings -> Runtime variables and secrets):
//   TELEGRAM_BOT_TOKEN, ALLOWED_IDS, WEBHOOK_SECRET, GITHUB_TOKEN
// Binding (Settings -> Bindings): DEDUP_KV

const GITHUB_OWNER = "phantomframes001-commits";
const GITHUB_REPO = "shorts-factory01";
const DEDUP_TTL_SECONDS = 600;

export default {
  async fetch(request, env, ctx) {
    if (request.method === "GET") return new Response("ok", { status: 200 });
    if (request.method !== "POST") return new Response("method not allowed", { status: 405 });

    const secretHeader = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
    if (!env.WEBHOOK_SECRET || secretHeader !== env.WEBHOOK_SECRET) {
      return new Response("forbidden", { status: 403 });
    }

    let update;
    try {
      update = await request.json();
    } catch (e) {
      return new Response("bad json", { status: 200 });
    }

    const updateId = update.update_id;
    if (updateId !== undefined && env.DEDUP_KV) {
      const dedupKey = `update:${updateId}`;
      const seen = await env.DEDUP_KV.get(dedupKey);
      if (seen) return new Response("ignored: duplicate update", { status: 200 });
      ctx.waitUntil(env.DEDUP_KV.put(dedupKey, "1", { expirationTtl: DEDUP_TTL_SECONDS }));
    }

    const message = update.message || update.edited_message;
    if (!message) return new Response("ignored: no message", { status: 200 });

    const fromId = message.from && message.from.id;
    const chatId = message.chat && message.chat.id;

    let allowed = [];
    try {
      allowed = JSON.parse(env.ALLOWED_IDS || "[]");
    } catch (e) {
      allowed = [];
    }
    if (!allowed.includes(fromId)) return new Response("ignored: not whitelisted", { status: 200 });

    let kind = "текст";
    let fileId = null;
    if (message.video) { kind = "видео"; fileId = message.video.file_id; }
    else if (message.document) { kind = "документ"; fileId = message.document.file_id; }
    else if (message.photo && message.photo.length > 0) { kind = "фото"; fileId = message.photo[message.photo.length - 1].file_id; }

    const text = message.text || message.caption || null;
    const isVideo = kind === "видео";

    ctx.waitUntil(
      (async () => {
        if (isVideo) {
          const initialText = buildProgressText(0, "Видео принято. Запускаю проверку в GitHub Actions...");
          const sent = await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, initialText);
          const messageId = sent?.result?.message_id;

          const diag = await triggerGithubAction(env.GITHUB_TOKEN, "bot-message", {
            chat_id: String(chatId), kind, text: text ? text.slice(0, 500) : "", file_id: fileId || "",
            progress_message_id: messageId ? String(messageId) : "",
          });

          if (messageId) {
            await editMessage(env.TELEGRAM_BOT_TOKEN, chatId, messageId, buildProgressText(5, diag));
          } else {
            await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, diag);
          }
        } else {
          const replyText = `Принято. ID подтверждён. Тип сообщения: ${kind}. Запускаю проверку в GitHub Actions...`;
          await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, replyText);
          const diag = await triggerGithubAction(env.GITHUB_TOKEN, "bot-message", {
            chat_id: String(chatId), kind, text: text ? text.slice(0, 500) : "", file_id: fileId || "", progress_message_id: "",
          });
          await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, diag);
        }
      })()
    );

    return new Response("ok", { status: 200 });
  },
};

function buildProgressText(percent, statusLine) {
  const safe = Math.max(0, Math.min(100, Math.round(percent)));
  const filled = Math.round(safe / 10);
  const bar = "🟩".repeat(filled) + "⬜".repeat(10 - filled);
  return `Обработка референса\n${bar} ${safe}%\n\n${statusLine}`;
}

async function sendMessage(botToken, chatId, text) {
  const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) console.error("Telegram sendMessage HTTP", res.status, JSON.stringify(json));
    return json;
  } catch (e) {
    console.error("Telegram sendMessage ошибка:", e.message);
    return null;
  }
}

async function editMessage(botToken, chatId, messageId, text) {
  const url = `https://api.telegram.org/bot${botToken}/editMessageText`;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, message_id: messageId, text }),
    });
    if (!res.ok) {
      const bodyText = await res.text().catch(() => "");
      if (!bodyText.includes("message is not modified")) {
        console.error("Telegram editMessage HTTP", res.status, bodyText);
      }
    }
  } catch (e) {
    console.error("Telegram editMessage ошибка:", e.message);
  }
}

async function triggerGithubAction(githubToken, eventType, payload) {
  if (!githubToken) return "GitHub dispatch: ОШИБКА — нет GITHUB_TOKEN.";
  const url = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/dispatches`;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${githubToken}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "shorts-factory-bot",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ event_type: eventType, client_payload: payload }),
    });
    if (res.status === 204) return "Запуск подтверждён GitHub Actions.";
    const bodyText = await res.text().catch(() => "");
    return `GitHub dispatch: ОШИБКА HTTP ${res.status}. ${bodyText.slice(0, 300)}`;
  } catch (e) {
    return `GitHub dispatch: ИСКЛЮЧЕНИЕ — ${e.message}`;
  }
}
