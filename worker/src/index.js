// worker/src/index.js
// Приём вебхука Telegram: белый список по ID, ответ в чат + запуск GitHub Actions (repository_dispatch).
// Секреты (Settings -> Runtime variables and secrets), не в этом файле:
//   TELEGRAM_BOT_TOKEN — токен бота от @BotFather
//   ALLOWED_IDS        — JSON-массив разрешённых Telegram ID, например [5995234080]
//   WEBHOOK_SECRET      — случайная строка, та же, что передана в setWebhook
//   GITHUB_TOKEN        — fine-grained personal access token, права Actions: Read and write

const GITHUB_OWNER = "phantomframes001-commits";
const GITHUB_REPO = "shorts-factory01";

export default {
  async fetch(request, env, ctx) {
    if (request.method === "GET") {
      return new Response("ok", { status: 200 });
    }
    if (request.method !== "POST") {
      return new Response("method not allowed", { status: 405 });
    }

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

    const message = update.message || update.edited_message;
    if (!message) {
      return new Response("ignored: no message", { status: 200 });
    }

    const fromId = message.from && message.from.id;
    const chatId = message.chat && message.chat.id;

    let allowed = [];
    try {
      allowed = JSON.parse(env.ALLOWED_IDS || "[]");
    } catch (e) {
      allowed = [];
    }

    if (!allowed.includes(fromId)) {
      return new Response("ignored: not whitelisted", { status: 200 });
    }

    // Определяем тип и, если есть, file_id — пригодится на шаге приёма видео-референса.
    let kind = "текст";
    let fileId = null;
    if (message.video) {
      kind = "видео";
      fileId = message.video.file_id;
    } else if (message.document) {
      kind = "документ";
      fileId = message.document.file_id;
    } else if (message.photo && message.photo.length > 0) {
      kind = "фото";
      fileId = message.photo[message.photo.length - 1].file_id; // самое крупное превью
    }

    const text = message.text || message.caption || null;

    const replyText = `Принято. ID подтверждён. Тип сообщения: ${kind}. Запускаю проверку в GitHub Actions...`;
    ctx.waitUntil(sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, replyText));

    // Толчок в GitHub Actions. Пока тестовый тип события — bot-message.
    ctx.waitUntil(
      triggerGithubAction(env.GITHUB_TOKEN, "bot-message", {
        chat_id: String(chatId),
        kind,
        text: text ? text.slice(0, 500) : "",
        file_id: fileId || "",
      })
    );

    return new Response("ok", { status: 200 });
  },
};

async function sendMessage(botToken, chatId, text) {
  const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text }),
    });
    if (!res.ok) {
      console.error("Telegram sendMessage HTTP", res.status, await res.text());
    }
  } catch (e) {
    console.error("Telegram sendMessage ошибка:", e.message);
  }
}

async function triggerGithubAction(githubToken, eventType, payload) {
  if (!githubToken) {
    console.error("Нет GITHUB_TOKEN, dispatch не отправлен");
    return;
  }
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
    // GitHub отвечает 204 без тела при успехе
    if (res.status !== 204) {
      const t = await res.text().catch(() => "");
      console.error("GitHub dispatch HTTP", res.status, t.slice(0, 300));
    }
  } catch (e) {
    console.error("GitHub dispatch ошибка:", e.message);
  }
}
