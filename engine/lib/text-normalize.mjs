// engine/lib/text-normalize.mjs — ЧАСТЬ 1/2
// Подготовка русского текста к озвучке:
// ё, сокращения, числа, ударения и предупреждения.

const YO_WORDS = {
  ее: "её",
  еще: "ещё",
  идет: "идёт",
  идешь: "идёшь",
  идете: "идёте",
  идет: "идёт",
  живет: "живёт",
  живешь: "живёшь",
  несет: "несёт",
  несешь: "несёшь",
  зовет: "зовёт",
  зовешь: "зовёшь",
  твое: "твоё",
  мое: "моё",
  свое: "своё",
  черный: "чёрный",
  черная: "чёрная",
  черное: "чёрное",
  черные: "чёрные",
  темный: "тёмный",
  темная: "тёмная",
  темное: "тёмное",
  темные: "тёмные",
  теплый: "тёплый",
  теплая: "тёплая",
  теплое: "тёплое",
  теплые: "тёплые",
  легкий: "лёгкий",
  легкая: "лёгкая",
  легкое: "лёгкое",
  легкие: "лёгкие",
  желтый: "жёлтый",
  желтая: "жёлтая",
  желтое: "жёлтое",
  желтые: "жёлтые",
  жесткий: "жёсткий",
  жесткая: "жёсткая",
  шел: "шёл",
  нашел: "нашёл",
  пришел: "пришёл",
  ушел: "ушёл",
  вошел: "вошёл",
  зашел: "зашёл",
  произошел: "произошёл",
  отвел: "отвёл",
  привел: "привёл",
  привез: "привёз",
  берет: "берёт",
  ведет: "ведёт",
  кладет: "кладёт",
  растет: "растёт",
  течет: "течёт",
  жжет: "жжёт",
  поймет: "поймёт",
  придет: "придёт",
  найдет: "найдёт",
  уйдет: "уйдёт",
  войдет: "войдёт",
  счет: "счёт",
  слезы: "слёзы",
  ребенок: "ребёнок",
  дети: "дети",
  щелкает: "щёлкает",
  щелкнул: "щёлкнул",
  щелкнула: "щёлкнула",
  шепотом: "шёпотом",
  шепчет: "шепчет",
};

const STRESS_WORDS = {
  звонит: "звони́т",
  звонишь: "звони́шь",
  звонят: "звоня́т",
  договор: "догово́р",
  договоры: "догово́ры",
  договоров: "догово́ров",
  каталог: "катало́г",
  квартал: "кварта́л",
  жалюзи: "жалюзи́",
  красивее: "краси́вее",
  обеспечение: "обеспе́чение",
  мусоропровод: "мусоропрово́д",
  щавель: "щаве́ль",
  баловать: "балова́ть",
  включит: "включи́т",
  облегчить: "облегчи́ть",
  занята: "занята́",
  начала: "начала́",
  поняла: "поняла́",
  приняла: "приняла́",
  создала: "создала́",
  начался: "начался́",
  торты: "то́рты",
  банты: "ба́нты",
  средства: "сре́дства",
  свекла: "свёкла",
};

const HOMOGRAPHS = new Set([
  "замок",
  "замка",
  "замки",
  "мука",
  "муки",
  "плачу",
  "орган",
  "органа",
  "атлас",
  "дорога",
  "дороги",
  "белок",
  "пропасть",
  "духи",
  "кружки",
  "уже",
  "село",
  "косит",
  "вести",
  "виски",
  "хлопок",
  "пили",
  "гвоздики",
  "ирис",
  "пасть",
  "жаркое",
  "образы",
  "стоит",
  "полки",
  "парить",
]);

const ABBREVIATIONS = new Map([
  ["т.к.", "так как"],
  ["т.е.", "то есть"],
  ["т.д.", "так далее"],
  ["т.п.", "тому подобное"],
  ["см.", "смотри"],
  ["ул.", "улица"],
  ["руб.", "рублей"],
  ["кв.", "квартира"],
  ["эт.", "этаж"],
  ["мин.", "минут"],
  ["сек.", "секунд"],
  ["чел.", "человек"],
]);

const SYMBOLS = new Map([
  ["%", " процентов"],
  ["₽", " рублей"],
  ["$", " долларов"],
  ["€", " евро"],
  ["№", "номер "],
  ["&", " и "],
  ["+", " плюс "],
  ["°", " градусов"],
]);

const ONES_M = [
  "",
  "один",
  "два",
  "три",
  "четыре",
  "пять",
  "шесть",
  "семь",
  "восемь",
  "девять",
];

const ONES_F = [
  "",
  "одна",
  "две",
  "три",
  "четыре",
  "пять",
  "шесть",
  "семь",
  "восемь",
  "девять",
];

const TEENS = [
  "десять",
  "одиннадцать",
  "двенадцать",
  "тринадцать",
  "четырнадцать",
  "пятнадцать",
  "шестнадцать",
  "семнадцать",
  "восемнадцать",
  "девятнадцать",
];

const TENS = [
  "",
  "",
  "двадцать",
  "тридцать",
  "сорок",
  "пятьдесят",
  "шестьдесят",
  "семьдесят",
  "восемьдесят",
  "девяносто",
];

const HUNDREDS = [
  "",
  "сто",
  "двести",
  "триста",
  "четыреста",
  "пятьсот",
  "шестьсот",
  "семьсот",
  "восемьсот",
  "девятьсот",
];

const FEMININE_WORDS = new Set([
  "минута",
  "минуты",
  "секунда",
  "секунды",
  "неделя",
  "недели",
  "банка",
  "банки",
  "дверь",
  "двери",
  "комната",
  "комнаты",
  "квартира",
  "квартиры",
  "капля",
  "капли",
  "ночь",
  "ночи",
  "стена",
  "стены",
  "ступень",
  "ступени",
  "тысяча",
  "тысячи",
]);

function preserveCase(source, replacement) {
  if (!source) return replacement;

  const first = source[0];
  const upper = first === first.toUpperCase();

  return upper
    ? replacement[0].toUpperCase() + replacement.slice(1)
    : replacement;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function triadToWords(value, feminine = false) {
  const ones = feminine ? ONES_F : ONES_M;
  const parts = [];

  const hundreds = Math.floor(value / 100);
  const rest = value % 100;

  if (hundreds) parts.push(HUNDREDS[hundreds]);

  if (rest >= 10 && rest <= 19) {
    parts.push(TEENS[rest - 10]);
  } else {
    const tens = Math.floor(rest / 10);
    const units = rest % 10;

    if (tens) parts.push(TENS[tens]);
    if (units) parts.push(ones[units]);
  }

  return parts.filter(Boolean).join(" ");
}

function pluralForm(value, forms) {
  const lastTwo = value % 100;
  const last = value % 10;

  if (lastTwo >= 11 && lastTwo <= 14) {
    return forms[2];
  }

  if (last === 1) return forms[0];
  if (last >= 2 && last <= 4) return forms[1];

  return forms[2];
}

function integerToWords(value, feminine = false) {
  if (value === 0) return "ноль";
  if (value < 0) {
    return `минус ${integerToWords(Math.abs(value), feminine)}`;
  }

  const millions = Math.floor(value / 1_000_000);
  const thousands = Math.floor((value % 1_000_000) / 1_000);
  const remainder = value % 1_000;
  const parts = [];

  if (millions) {
    parts.push(
      triadToWords(millions, false),
      pluralForm(millions, [
        "миллион",
        "миллиона",
        "миллионов",
      ]),
    );
  }

  if (thousands) {
    parts.push(
      triadToWords(thousands, true),
      pluralForm(thousands, [
        "тысяча",
        "тысячи",
        "тысяч",
      ]),
    );
  }

  if (remainder) {
    parts.push(triadToWords(remainder, feminine));
  }

  return parts.filter(Boolean).join(" ");
}

export function restoreYo(text) {
  return String(text || "").replace(
    /[А-Яа-яЁё]+/g,
    (word) => {
      const replacement = YO_WORDS[word.toLowerCase()];
      return replacement
        ? preserveCase(word, replacement)
        : word;
    },
  );
}

export function expandAbbreviations(text) {
  let result = String(text || "");

  for (const [short, full] of ABBREVIATIONS) {
    const pattern = new RegExp(
      `(^|\\s)${escapeRegExp(short)}(?=\\s|$)`,
      "gi",
    );

    result = result.replace(
      pattern,
      (_, prefix) => `${prefix}${full}`,
    );
  }

  for (const [symbol, replacement] of SYMBOLS) {
    result = result.split(symbol).join(replacement);
  }

  return result.replace(/\s+/g, " ").trim();
}

export function numbersToWords(text) {
  const warnings = [];

  const result = String(text || "").replace(
    /\b(\d{1,7})(?:\s+([А-Яа-яЁё]+))?/g,
    (match, digits, nextWord = "") => {
      const value = Number(digits);
      const next = nextWord.toLowerCase();

      if (!Number.isSafeInteger(value)) return match;

      if (
        digits.length === 4 &&
        /^год(?:а|у|ом|е|ы)?$/i.test(nextWord)
      ) {
        warnings.push(
          `Год "${digits} ${nextWord}" лучше написать словами.`,
        );

        return match;
      }

      const feminine = FEMININE_WORDS.has(next);
      const words = integerToWords(value, feminine);

      return nextWord ? `${words} ${nextWord}` : words;
    },
  );

  return { text: result, warnings };
}

export function applyStress(text) {
  return String(text || "").replace(
    /[А-Яа-яЁё]+/g,
    (word) => {
      const replacement = STRESS_WORDS[word.toLowerCase()];
      return replacement
        ? preserveCase(word, replacement)
        : word;
    },
  );
}

export function findHomographs(text) {
  const found = new Set();

  const words =
    String(text || "")
      .toLowerCase()
      .match(/[а-яё]+/g) || [];

  for (const word of words) {
    if (HOMOGRAPHS.has(word)) found.add(word);
  }

  return [...found];
}// engine/lib/text-normalize.mjs — ЧАСТЬ 2/2
// Вставить сразу после части 1/2 в тот же файл.

function capitalizeFirst(text) {
  const value = String(text || "").trim();
  if (!value) return "";

  return value[0].toUpperCase() + value.slice(1);
}

function splitLongSentence(sentence, maxWords = 14) {
  const words = sentence.trim().split(/\s+/);

  if (words.length <= maxWords) {
    return [sentence.trim()];
  }

  const candidates = [];

  for (let index = 0; index < words.length; index += 1) {
    if (/[,;:]$/.test(words[index])) {
      candidates.push(index);
    }
  }

  const centre = Math.floor(words.length / 2);

  const splitIndex = candidates
    .filter((index) => index >= 6)
    .sort(
      (left, right) =>
        Math.abs(left - centre) -
        Math.abs(right - centre),
    )[0];

  if (!Number.isInteger(splitIndex)) {
    return [sentence.trim()];
  }

  const first = words
    .slice(0, splitIndex + 1)
    .join(" ")
    .replace(/[,;:]+$/, "")
    .trim();

  const second = capitalizeFirst(
    words.slice(splitIndex + 1).join(" "),
  );

  if (!first || !second) return [sentence.trim()];

  return [`${first}.`, second];
}

export function splitForSpeech(text, options = {}) {
  const maxWords = Number(options.maxWords) || 14;

  const sentences = String(text || "")
    .replace(/\s+/g, " ")
    .trim()
    .split(/(?<=[.!?…])\s+/)
    .filter(Boolean);

  const result = [];

  for (const sentence of sentences) {
    result.push(
      ...splitLongSentence(sentence, maxWords),
    );
  }

  return result
    .join(" ")
    .replace(/\s+([,.!?;:])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

const ACCENT_STOP_WORDS = new Set([
  "ты",
  "вы",
  "он",
  "она",
  "они",
  "мы",
  "я",
  "это",
  "тот",
  "эта",
  "эти",
  "что",
  "как",
  "когда",
  "если",
  "потом",
  "тогда",
  "уже",
  "ещё",
  "еще",
  "тут",
  "там",
  "был",
  "была",
  "были",
  "будет",
  "есть",
  "нет",
  "его",
  "её",
  "их",
  "для",
  "под",
  "над",
  "при",
  "про",
  "без",
  "между",
]);

export function pickAccentWords(sentence) {
  const words =
    String(sentence || "").match(/[А-Яа-яЁё-]+/g) || [];

  const candidates = words.filter((word) => {
    const lower = word.toLowerCase();

    return (
      word.length >= 5 &&
      !ACCENT_STOP_WORDS.has(lower)
    );
  });

  if (!candidates.length) return [];

  const finalWord = candidates.at(-1);

  const longestWord = [...candidates].sort(
    (left, right) => right.length - left.length,
  )[0];

  return [...new Set([finalWord, longestWord])]
    .filter(Boolean)
    .slice(0, 2);
}

function sentenceWordCount(sentence) {
  return (
    String(sentence || "").match(/[А-Яа-яЁё-]+/g) || []
  ).length;
}

export function analyzeRhythm(text) {
  const sentences = String(text || "")
    .split(/(?<=[.!?…])\s+/)
    .map((item) => item.trim())
    .filter(Boolean);

  const lengths = sentences.map(sentenceWordCount);

  const average =
    lengths.reduce((sum, value) => sum + value, 0) /
    Math.max(1, lengths.length);

  const variance =
    lengths.reduce(
      (sum, value) =>
        sum + Math.pow(value - average, 2),
      0,
    ) / Math.max(1, lengths.length);

  const shortCount = lengths.filter(
    (value) => value > 0 && value <= 4,
  ).length;

  const longCount = lengths.filter(
    (value) => value >= 12,
  ).length;

  const notes = [];

  if (sentences.length >= 3 && variance < 3) {
    notes.push(
      "Фразы почти одинаковой длины: речь может звучать ровно.",
    );
  }

  if (
    sentences.length >= 4 &&
    longCount > sentences.length * 0.5
  ) {
    notes.push(
      "Больше половины фраз длинные: возможна тараторка.",
    );
  }

  if (
    sentences.length >= 4 &&
    shortCount === 0
  ) {
    notes.push(
      "Нет коротких фраз для смены ритма.",
    );
  }

  return {
    sentences: sentences.length,
    average_words:
      Math.round(average * 10) / 10,
    variance:
      Math.round(variance * 10) / 10,
    short_phrases: shortCount,
    long_phrases: longCount,
    has_question: /\?/.test(text),
    has_direct_speech: /[«"].{2,}[»"]/.test(text),
    monotone:
      sentences.length >= 3 &&
      variance < 3 &&
      shortCount === 0,
    notes,
  };
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function cleanText(text) {
  return String(text || "")
    .replace(/[ \t]+/g, " ")
    .replace(/\s+([,.!?;:])/g, "$1")
    .replace(/([,.!?;:]){3,}/g, "$1")
    .replace(/\s*\n\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeForSpeech(
  rawText,
  options = {},
) {
  const {
    split = true,
    stress = true,
    maxWords = 14,
  } = options;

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

  const numberResult = numbersToWords(text);
  text = numberResult.text;
  warnings.push(...numberResult.warnings);

  text = restoreYo(text);

  if (stress) {
    text = applyStress(text);
  }

  if (split) {
    text = splitForSpeech(text, { maxWords });
  }

  text = cleanText(text);

  const homographs = findHomographs(text);

  for (const word of homographs) {
    warnings.push(
      `Неоднозначное ударение в слове "${word}": ` +
        "контекст нужно проверить перед озвучкой.",
    );
  }

  const rhythm = analyzeRhythm(text);
  warnings.push(...rhythm.notes);

  const sentences = text
    .split(/(?<=[.!?…])\s+/)
    .map((item) => item.trim())
    .filter(Boolean);

  const accentWords = unique(
    sentences.flatMap(pickAccentWords),
  ).slice(0, 16);

  return {
    text,
    warnings: unique(warnings),
    homographs,
    rhythm,
    accent_words: accentWords,
  };
}
