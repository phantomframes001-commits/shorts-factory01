// engine/scripts/download-reference.mjs
// Скачивает видео-референс с Telegram по file_id, сохраняет локально
// и пересылает скачанные байты обратно в чат как подтверждение.
//
// Переменные окружения:
//   TELEGRAM_BOT_TOKEN — секрет бота
//   CHAT_ID            — куда писать результат
//   FILE_ID            — file_id видео, пришедший от Telegram

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.CHAT_ID;
const FILE_ID = process.env.FILE_ID;

if (!BOT_TOKEN || !CHAT_ID || !FILE_ID) {
  console.error("Нет обязательных переменных окружения (TELEGRAM_BOT_TOKEN/CHAT_ID/FILE_ID)");
  process.exit(1);
}

async function sendMessage(text) {
  await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: CHAT_ID, text }),
  });
}

async function main() {
  // Шаг 1: узнаём реальный путь файла на серверах Telegram.
  const getFileRes = await fetch(
    `https://api.telegram.org/bot${BOT_TOKEN}/getFile?file_id=${FILE_ID}`
  );
  const getFileJson = await getFileRes.json();

  if (!getFileJson.ok) {
    await sendMessage(`Скачивание референса: ОШИБКА getFile — ${JSON.stringify(getFileJson)}`);
    process.exit(1);
  }

  const filePath = getFileJson.result.file_path;
  const fileSizeExpected = getFileJson.result.file_size;

  // Шаг 2: скачиваем сам файл.
  const fileUrl = `https://api.telegram.org/file/bot${BOT_TOKEN}/${filePath}`;
  const fileRes = await fetch(fileUrl);
  if (!fileRes.ok) {
    await sendMessage(`Скачивание референса: ОШИБКА загрузки файла — HTTP ${fileRes.status}`);
    process.exit(1);
  }
  const arrayBuffer = await fileRes.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);

  const fs = await import("node:fs/promises");
  await fs.mkdir("engine/tmp", { recursive: true });
  await fs.writeFile("engine/tmp/reference.mp4", bytes);

  await sendMessage(
    `Референс скачан на раннере. Размер: ${bytes.length} байт (ожидалось ${fileSizeExpected || "?"}). Пересылаю обратно для проверки...`
  );

  // Шаг 3: пересылаем скачанные байты обратно как подтверждение (реальный re-upload, не кэш).
  const form = new FormData();
  form.append("chat_id", CHAT_ID);
  form.append("video", new Blob([bytes], { type: "video/mp4" }), "reference.mp4");
  form.append("caption", "Это именно то, что скачал раннер — байты реальные, не из кэша Telegram.");

  const sendVideoRes = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendVideo`, {
    method: "POST",
    body: form,
  });
  const sendVideoJson = await sendVideoRes.json();

  if (!sendVideoJson.ok) {
    await sendMessage(`Скачивание референса: файл скачан, но re-upload не удался — ${JSON.stringify(sendVideoJson).slice(0, 400)}`);
    process.exit(1);
  }

  console.log("Готово: референс скачан и переслан обратно для проверки.");
}

main().catch(async (e) => {
  await sendMessage(`Скачивание референса: ИСКЛЮЧЕНИЕ — ${e.message}`);
  process.exit(1);
});
