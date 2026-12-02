// worker/src/index.js
// Приём вебхука Telegram с проверкой секретного заголовка и белого списка Telegram ID.
// Секреты задаются через `wrangler secret put` (не в коде, не в wrangler.toml):
//   TELEGRAM_BOT_TOKEN — токен бота от @BotFather
//   ALLOWED_IDS        — JSON-массив разрешённых Telegram ID, например [5995234080]
//   WEBHOOK_SECRET      — любая случайная строка, та же, что передана в setWebhook

export default {
  async fetch(request, env, ctx) {
    if (request.method === "GET") {
      return new Response("ok", { status: 200 });
    }
    if (request.method !== "POST") {
      return new Response("method not allowed", { status: 405 });
    }

    // Только Telegram знает этот секрет — он передаётся заголовком при каждом вызове вебхука.
    const secretHeader = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
    if (!env.WEBHOOK_SECRET || secretHeader !== env.WEBHOOK_SECRET) {
      return new Response("forbidden", { status: 403 });
    }

    let update;
    try {
      update = await request.json();
    } catch (e) {
      return new Response("bad json", { status: 200 }); // 200, чтобы Telegram не повторял запрос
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
      allowed = []; // при ошибке парсинга — никого не пускаем (безопасный отказ)
    }

    if (!allowed.includes(fromId)) {
      // Чужой: отвечаем 200, но тихо, ничего не делаем и не пишем в чат.
      return new Response("ignored: not whitelisted", { status: 200 });
    }

    let kind = "текст";
    if (message.video) kind = "видео";
    else if (message.document) kind = "документ";
    else if (message.photo) kind = "фото";

    const replyText = `Принято. ID подтверждён. Тип сообщения: ${kind}.`;

    // Отвечаем Telegram сразу, а сообщение в чат отправляем в фоне — так вебхук не ждёт лишнего.
    ctx.waitUntil(sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, replyText));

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
