// engine/lib/text-normalize.mjs
// Подготовка русского текста к озвучке:
// ё, сокращения, числа, ударения, ритм, акцентные слова.

// ===== ЧАСТЬ 1/3: словари =====

const words = (s) => s.trim().split(/\s+/).filter(Boolean);
const plain = (w) => w.replace(/\u0301/g, "").replace(/ё/g, "е");

// Слова с ё. Ключ строится автоматически: ё -> е.
const YO_LIST = words(`
  её ещё идёт идёшь идёте живёт живёшь несёт несёшь зовёт зовёшь
  твоё моё своё чёрный чёрная чёрное чёрные чёрного чёрной
  тёмный тёмная тёмное тёмные тёмного тёмной
  тёплый тёплая тёплое тёплые тёплой тёплого
  лёгкий лёгкая лёгкое лёгкие жёлтый жёлтая жёлтое жёлтые
  жёсткий жёсткая жёсткое шёл нашёл пришёл ушёл вошёл зашёл
  произошёл отвёл привёл привёз берёт ведёт кладёт растёт течёт
  жжёт поймёт придёт найдёт уйдёт войдёт счёт слёзы ребёнок
  щёлкает щёлкнул щёлкнула шёпотом пьёт льёт поёт встаёт даёт
  ждёт врёт мёртвый мёртвая мёртвое лёд зачёркнуто тяжёлый
  тяжёлая тяжёлое жёны пёс серьёзно
`);

// Слова с однозначным ударением, где TTS часто ошибается.
const STRESS_LIST = words(`
  звони́т звони́шь звоня́т догово́р догово́ры катало́г кварта́л
  жалюзи́ краси́вее обеспе́чение мусоропрово́д щаве́ль балова́ть
  включи́т включи́шь облегчи́ть занята́ поняла́ приняла́ создала́
  начался́ то́рты ба́нты свёкла
`);

const YO_WORDS = new Map(YO_LIST.map((w) => [plain(w), w]));
const STRESS_WORDS = new Map(STRESS_LIST.map((w) => [plain(w), w]));

// Омографы: контекст не угадываем, отдаём в предупреждения.
const HOMOGRAPHS = new Set(words(`
  замок замка замки мука муки плачу орган органа атлас дорога
  дороги белок пропасть духи кружки село косит вести виски хлопок
  пили гвоздики ирис пасть жаркое образы стоит полки парить начала
`));

const ABBREVIATIONS = [
  ["т.к.", "так как"], ["т.е.", "то есть"], ["т.д.", "так далее"],
  ["т.п.", "тому подобное"], ["см.", "смотри"], ["ул.", "улица"],
  ["руб.", "рублей"], ["кв.", "квартира"], ["эт.", "этаж"],
  ["мин.", "минут"], ["сек.", "секунд"], ["чел.", "человек"],
];

const SYMBOLS = [
  ["%", " процентов"], ["₽", " рублей"], ["$", " долларов"],
  ["€", " евро"], ["№", "номер "], ["&", " и "], ["°", " градусов"],
];

const ONES_M = ["", ...words("один два три четыре пять шесть семь восемь девять")];
const ONES_F = ["", ...words("одна две три четыре пять шесть семь восемь девять")];
const TEENS = words(`десять одиннадцать двенадцать тринадцать четырнадцать
  пятнадцать шестнадцать семнадцать восемнадцать девятнадцать`);
const TENS = ["", "", ...words(`двадцать тридцать сорок пятьдесят
  шестьдесят семьдесят восемьдесят девяносто`)];
const HUNDREDS = ["", ...words(`сто двести триста четыреста пятьсот
  шестьсот семьсот восемьсот девятьсот`)];

// Слова женского рода: "одна минута", "две двери".
const FEMININE_WORDS = new Set(words(`
  минута минуты секунда секунды неделя недели банка банки дверь
  двери комната комнаты квартира квартиры капля капли ночь ночи
  стена стены ступень ступени тысяча тысячи ложка ложки чашка чашки
`));

const ACCENT_STOP_WORDS = new Set(words(`
  ты вы он она они мы я это тот эта эти что как когда если потом
  тогда уже ещё еще тут там был была были будет есть нет его её
  их для под над при про без между очень просто только снова
`));

// --- конец части 1 ---
// ===== ЧАСТЬ 2/3: ё, сокращения, числа, ударения =====

function preserveCase(source, replacement) {
  if (!source || !replacement) return replacement;
  const upper = source[0] !== source[0].toLowerCase();
  return upper
    ? replacement[0].toUpperCase() + replacement.slice(1)
    : replacement;
}

function replaceWords(text, map) {
  return String(text || "").replace(/[А-Яа-яЁё\u0301]+/g, (word) => {
    const found = map.get(plain(word.toLowerCase()));
    return found ? preserveCase(word, found) : word;
  });
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function restoreYo(text) {
  return replaceWords(text, YO_WORDS);
}

export function applyStress(text) {
  return replaceWords(text, STRESS_WORDS);
}

export function expandAbbreviations(text) {
  let result = String(text || "");

  for (const [short, full] of ABBREVIATIONS) {
    const pattern = new RegExp(
      `(^|\\s)${escapeRegExp(short)}(?=[\\s,!?]|$)`,
      "gi",
    );
    result = result.replace(pattern, (_, prefix) => `${prefix}${full}`);
  }

  for (const [symbol, full] of SYMBOLS) {
    result = result.split(symbol).join(full);
  }

  return result.replace(/\s+/g, " ").trim();
}

function triadToWords(value, feminine = false) {
  const ones = feminine ? ONES_F : ONES_M;
  const parts = [HUNDREDS[Math.floor(value / 100)]];
  const rest = value % 100;

  if (rest >= 10 && rest <= 19) {
    parts.push(TEENS[rest - 10]);
  } else {
    parts.push(TENS[Math.floor(rest / 10)], ones[rest % 10]);
  }

  return parts.filter(Boolean).join(" ");
}

function pluralForm(value, forms) {
  const lastTwo = value % 100;
  const last = value % 10;
  if (lastTwo >= 11 && lastTwo <= 14) return forms[2];
  if (last === 1) return forms[0];
  if (last >= 2 && last <= 4) return forms[1];
  return forms[2];
}

function integerToWords(value, feminine = false) {
  if (value === 0) return "ноль";

  const millions = Math.floor(value / 1_000_000);
  const thousands = Math.floor((value % 1_000_000) / 1_000);
  const rest = value % 1_000;
  const parts = [];

  if (millions) {
    parts.push(
      triadToWords(millions),
      pluralForm(millions, ["миллион", "миллиона", "миллионов"]),
    );
  }

  if (thousands) {
    parts.push(
      triadToWords(thousands, true),
      pluralForm(thousands, ["тысяча", "тысячи", "тысяч"]),
    );
  }

  if (rest) parts.push(triadToWords(rest, feminine));

  return parts.filter(Boolean).join(" ");
}

export function numbersToWords(text) {
  const source = String(text || "");
  const warnings = [];

  if (/\d[.,]\d/.test(source)) {
    warnings.push("Дробное число: лучше написать его словами.");
  }
  if (/\d{8,}/.test(source)) {
    warnings.push("Слишком длинное число: перепиши словами.");
  }

  const result = source.replace(
    /(?<![\d.,])(\d{1,7})(?!\d|[.,]\d)(?:\s+([А-Яа-яЁё]+))?/g,
    (match, digits, nextWord = "") => {
      const value = Number(digits);

      if (digits.length === 4 && /^год/i.test(nextWord)) {
        warnings.push(`Год "${digits} ${nextWord}" лучше написать словами.`);
        return match;
      }

      const feminine = FEMININE_WORDS.has(nextWord.toLowerCase());
      const spoken = integerToWords(value, feminine);
      return nextWord ? `${spoken} ${nextWord}` : spoken;
    },
  );

  return { text: result, warnings };
}

export function findHomographs(text) {
  const found = new Set();
  const list = String(text || "").toLowerCase().match(/[а-яё]+/g) || [];
  for (const word of list) {
    if (HOMOGRAPHS.has(word)) found.add(word);
  }
  return [...found];
}

// --- конец части 2 ---
// ===== ЧАСТЬ 3/3: речь, ритм, главная функция =====

function capitalizeFirst(text) {
  const value = String(text || "").trim();
  return value ? value[0].toUpperCase() + value.slice(1) : "";
}

function splitSentences(text) {
  return String(text || "")
    .split(/(?<=[.!?…])\s+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function countWords(sentence) {
  return (String(sentence || "").match(/[А-Яа-яЁё\u0301-]+/g) || []).length;
}

// Длинную фразу режем по запятой ближе к середине.
function splitLongSentence(sentence, maxWords) {
  const list = sentence.trim().split(/\s+/);
  if (list.length <= maxWords) return [sentence.trim()];

  const centre = Math.floor(list.length / 2);
  const cut = list
    .map((word, index) => (/[,;:]$/.test(word) ? index : -1))
    .filter((index) => index >= 5 && index < list.length - 3)
    .sort((a, b) => Math.abs(a - centre) - Math.abs(b - centre))[0];

  if (cut === undefined) return [sentence.trim()];

  const first = list.slice(0, cut + 1).join(" ").replace(/[,;:]+$/, "");
  const second = capitalizeFirst(list.slice(cut + 1).join(" "));
  return [`${first}.`, second];
}

export function splitForSpeech(text, options = {}) {
  const maxWords = Number(options.maxWords) || 14;
  return splitSentences(String(text || "").replace(/\s+/g, " "))
    .flatMap((sentence) => splitLongSentence(sentence, maxWords))
    .join(" ")
    .trim();
}

// 1-2 слова во фразе, которые нельзя проглотить.
export function pickAccentWords(sentence) {
  const candidates = (String(sentence || "").match(/[А-Яа-яЁё\u0301-]+/g) || [])
    .filter((w) => w.length >= 5 && !ACCENT_STOP_WORDS.has(plain(w.toLowerCase())));

  if (!candidates.length) return [];

  const last = candidates.at(-1);
  const longest = [...candidates].sort((a, b) => b.length - a.length)[0];
  return [...new Set([last, longest])].slice(0, 2);
}

// Метрики живости: разброс длины фраз, короткие удары, вопросы, реплики.
export function analyzeRhythm(text) {
  const sentences = splitSentences(text);
  const lengths = sentences.map(countWords);
  const total = Math.max(1, lengths.length);
  const average = lengths.reduce((s, v) => s + v, 0) / total;
  const variance = lengths.reduce((s, v) => s + (v - average) ** 2, 0) / total;
  const shortCount = lengths.filter((v) => v > 0 && v <= 4).length;
  const longCount = lengths.filter((v) => v >= 12).length;
  const notes = [];

  if (sentences.length >= 3 && variance < 3) {
    notes.push("Фразы почти одной длины: речь может звучать ровно.");
  }
  if (sentences.length >= 4 && longCount > sentences.length * 0.5) {
    notes.push("Больше половины фраз длинные: возможна тараторка.");
  }
  if (sentences.length >= 4 && shortCount === 0) {
    notes.push("Нет коротких фраз для смены ритма.");
  }

  return {
    sentences: sentences.length,
    average_words: Math.round(average * 10) / 10,
    variance: Math.round(variance * 10) / 10,
    short_phrases: shortCount,
    long_phrases: longCount,
    has_question: /\?/.test(String(text || "")),
    has_direct_speech: /[«"].{2,}[»"]/.test(String(text || "")),
    monotone: sentences.length >= 3 && variance < 3 && shortCount === 0,
    notes,
  };
}

function cleanText(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .replace(/\s+([,.!?;:])/g, "$1")
    .replace(/([,.!?;:]){3,}/g, "$1")
    .trim();
}

// Главная функция: полный прогон текста перед TTS.
export function normalizeForSpeech(rawText, options = {}) {
  const { split = true, stress = true, maxWords = 14 } = options;
  const warnings = [];
  let text = cleanText(rawText);

  if (!text) {
    return {
      text: "",
      warnings: ["Передан пустой текст."],
      homographs: [],
      rhythm: analyzeRhythm(""),
      accent_words: [],
    };
  }

  text = expandAbbreviations(text);

  const numbers = numbersToWords(text);
  text = numbers.text;
  warnings.push(...numbers.warnings);

  text = restoreYo(text);
  if (stress) text = applyStress(text);
  if (split) text = splitForSpeech(text, { maxWords });
  text = cleanText(text);

  const homographs = findHomographs(text);
  for (const word of homographs) {
    warnings.push(`Неоднозначное ударение "${word}": проверь фразу.`);
  }

  const rhythm = analyzeRhythm(text);
  warnings.push(...rhythm.notes);

  const accentWords = [
    ...new Set(splitSentences(text).flatMap(pickAccentWords)),
  ].slice(0, 16);

  return {
    text,
    warnings: [...new Set(warnings)],
    homographs,
    rhythm,
    accent_words: accentWords,
  };
}

// ===== КОНЕЦ ФАЙЛА =====
