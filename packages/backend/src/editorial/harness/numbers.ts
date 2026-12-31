// Tiered number equivalence for v2 harness validation:
// - Source side (wide): strips ISO timestamp milliseconds, parses full Chinese numerals (11-9999 + scales),
//   English number words (zero-hundred, half/quarter/dozen, ordinals), shorthand abbreviations (6m/2k/1.5b),
//   and common time conversions (six months <-> 半年, first half <-> 上半年, Q1-Q4, etc.).
// - Output side (high precision): checks quantitative facts (Arabic numbers, decimals, currencies, percentages,
//   scaled amounts, years, explicit dates, Chinese numerals >= 11 with unit) as Tier-1 hard blocks.
//   Isolated English words (First/Second/May/March/Jun/One/Three...) and bare small Chinese numerals (一-十/半)
//   are never flagged. Small Chinese numerals with concrete units emit Tier-2 soft warnings only.

export type NumberKind = "number" | "month" | "ratio" | "ordinal";

export interface NumberToken {
  raw: string;
  value: number;
  kind: NumberKind;
  approx?: boolean;
}

export interface OutputNumberToken extends NumberToken {
  tier: 1 | 2;
}

interface Span {
  start: number;
  end: number;
}

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5,
  jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9,
  oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

// Unambiguous full English month names that rarely collide with verbs or personal names when standalone.
const UNAMBIGUOUS_FULL_MONTHS = new Set([
  "january", "february", "april", "july", "august", "september", "october", "november", "december",
]);

const MONTH_NAME = "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";
const UNAMBIGUOUS_MONTH_NAME = "(?:January|February|April|July|August|September|October|November|December)";

const EN_UNITS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19,
};

const EN_TENS: Record<string, number> = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

const ORDINAL_WORDS: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
  eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15, sixteenth: 16,
  seventeenth: 17, eighteenth: 18, nineteenth: 19, twentieth: 20, thirtieth: 30,
};

const CN_DIGITS: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};

const SCALE_MULTIPLIER: Record<string, number> = {
  trillion: 1e12, billion: 1e9, million: 1e6, thousand: 1e3,
  bn: 1e9, mn: 1e6, b: 1e9, m: 1e6, k: 1e3,
  万亿: 1e12, 亿: 1e8, 万: 1e4, 千: 1e3, 百: 100,
};

const CN_MEASURE_UNITS = "(?:款|个|名|家|次|周|天|年|月|日|号|小时|分钟|秒|元|美元|日元|欧元|英镑|港币|折|成|倍|人|台|项|部|张|条|位|场|局|章|关|级|档|份|套|篇|支|只|辆|艘|架|颗|枚|种|类|层|段|轮|期|届|季|集|话|页|倍|%)";

// Uppercase multi-character Roman numerals (2-19, excluding single-letter I/V/X, placeholders XX/XXX,
// and L/C/D/M combinations like CD/DLC/XL) used in game sequels like FINAL FANTASY XIV or GTA VI.
const ROMAN_NUMERALS: Record<string, number> = {
  II: 2, III: 3, IV: 4, VI: 6, VII: 7, VIII: 8, IX: 9,
  XI: 11, XII: 12, XIII: 13, XIV: 14, XV: 15, XVI: 16, XVII: 17, XVIII: 18, XIX: 19,
};
const ROMAN_NUMERAL_RE = /(?<![A-Za-z0-9])(XIX|XVIII|XVII|XVI|XV|XIV|XIII|XII|XI|IX|VIII|VII|VI|IV|III|II)(?![A-Za-z0-9])/g;

/** Strip fractional milliseconds from ISO timestamps so `.014Z` is never read as a source number. */
export function stripIsoMilliseconds(text: string): string {
  return text.replace(
    /(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2})\.\d+(?=(?:Z|[+-]\d{2}:?\d{2})?(?!\d))/g,
    "$1",
  );
}

function parseChineseInt(text: string): number | null {
  if (!text) return null;
  let total = 0;
  let section = 0;
  let number = 0;
  let saw = false;
  for (const ch of text) {
    if (ch in CN_DIGITS) {
      number = CN_DIGITS[ch]!;
      saw = true;
    } else if (ch === "十" || ch === "百" || ch === "千") {
      const unit = ch === "十" ? 10 : ch === "百" ? 100 : 1000;
      if (number === 0) number = 1;
      section += number * unit;
      number = 0;
      saw = true;
    } else if (ch === "万") {
      section += number;
      total += (section || 1) * 10_000;
      section = 0;
      number = 0;
      saw = true;
    } else if (ch === "亿") {
      section += number;
      total += (section || 1) * 100_000_000;
      section = 0;
      number = 0;
      saw = true;
    } else {
      return null;
    }
  }
  return saw ? total + section + number : null;
}

export function parseChineseNumber(text: string): number | null {
  const clean = text.trim();
  if (!clean) return null;
  const [integerPart, fractionPart] = clean.split("点");
  const integer = parseChineseInt(integerPart ?? "");
  if (integer === null) return null;
  if (fractionPart === undefined) return integer;
  let value = integer;
  let scale = 0.1;
  for (const ch of fractionPart) {
    if (!(ch in CN_DIGITS)) return null;
    value += CN_DIGITS[ch]! * scale;
    scale /= 10;
  }
  return value;
}

function parseEnglishWordNumber(raw: string): number | null {
  const clean = raw.toLowerCase().replace(/-/g, " ").replace(/\s+/g, " ").trim();
  if (!clean) return null;
  if (clean in EN_UNITS) return EN_UNITS[clean]!;
  if (clean in EN_TENS) return EN_TENS[clean]!;
  if (clean === "hundred") return 100;
  if (clean === "dozen") return 12;
  if (clean === "half") return 0.5;
  if (clean === "quarter") return 0.25;
  const parts = clean.split(" ");
  if (parts.length === 2) {
    const [a, b] = parts;
    if (a! in EN_TENS && b! in EN_UNITS && EN_UNITS[b!]! >= 1 && EN_UNITS[b!]! <= 9) {
      return EN_TENS[a!]! + EN_UNITS[b!]!;
    }
    if (a! in EN_UNITS && b === "hundred" && EN_UNITS[a!]! >= 1 && EN_UNITS[a!]! <= 9) {
      return EN_UNITS[a!]! * 100;
    }
  }
  return null;
}

function parseNumericLiteral(text: string): number | null {
  const trimmed = text.trim();
  if (/^[零〇一二两三四五六七八九十百千万亿点]+$/.test(trimmed)) return parseChineseNumber(trimmed);
  const clean = trimmed.replace(/,/g, "");
  if (!/^\d+(?:\.\d+)?$/.test(clean)) return null;
  const value = Number(clean);
  return Number.isFinite(value) ? value : null;
}

function validDate(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const at = new Date(Date.UTC(year, month - 1, day));
  if (at.getUTCFullYear() !== year || at.getUTCMonth() !== month - 1 || at.getUTCDate() !== day) return null;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

const monthValue = (name: string) => MONTHS[name.replace(/\.$/, "").toLowerCase()] ?? null;

/** Normalize NFKC, optional ISO ms stripping, and Traditional Chinese number/unit characters to Simplified equivalents. */
function normalizeTraditionalNumberChars(text: string): string {
  return text
    .replace(/小時/g, "小时")
    .replace(/分鐘/g, "分钟")
    .replace(/歐元/g, "欧元")
    .replace(/英鎊/g, "英镑")
    .replace(/港幣/g, "港币")
    .replace(/超過/g, "超过")
    .replace(/將近/g, "将近")
    .replace(/大約/g, "大约")
    .replace(/萬/g, "万")
    .replace(/億/g, "亿")
    .replace(/兩/g, "两")
    .replace(/點/g, "点")
    .replace(/個/g, "个")
    .replace(/號/g, "号")
    .replace(/週/g, "周")
    .replace(/約/g, "约")
    .replace(/餘/g, "余");
}

function normalizeNumberText(input: string, stripIsoMs: boolean): string {
  const nfkc = input.normalize("NFKC");
  const clean = stripIsoMs ? stripIsoMilliseconds(nfkc) : nfkc;
  return normalizeTraditionalNumberChars(clean);
}

/** Complete dates explicitly written (year + month + day) in the text, as YYYY-MM-DD. */
export function extractExplicitDates(text: string): string[] {
  const source = normalizeNumberText(text, true);
  const out: string[] = [];
  const add = (year: number, month: number, day: number) => {
    const iso = validDate(year, month, day);
    if (iso) out.push(iso);
  };
  for (const m of source.matchAll(/(?<!\d)(\d{4})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})(?!\d)/g)) {
    add(Number(m[1]), Number(m[2]), Number(m[3]));
  }
  for (const m of source.matchAll(/(?<!\d)(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/g)) {
    add(Number(m[1]), Number(m[2]), Number(m[3]));
  }
  const monthDayYear = new RegExp(`(?<![A-Za-z])(${MONTH_NAME})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*,?\\s*(\\d{4}))?(?![A-Za-z])`, "gi");
  for (const m of source.matchAll(monthDayYear)) {
    const month = monthValue(m[1]!);
    const day = Number(m[2]);
    const year = m[3] ? Number(m[3]) : null;
    if (month !== null && year !== null) add(year, month, day);
  }
  const dayMonthYear = new RegExp(`(?<![\\dA-Za-z])(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_NAME})\\.?(?:\\s*,?\\s*(\\d{4}))?(?![A-Za-z])`, "gi");
  for (const m of source.matchAll(dayMonthYear)) {
    const month = monthValue(m[2]!);
    const day = Number(m[1]);
    const year = m[3] ? Number(m[3]) : null;
    if (month !== null && year !== null) add(year, month, day);
  }
  return [...new Set(out)];
}

function isApprox(source: string, start: number, end: number): boolean {
  const before = source.slice(Math.max(0, start - 12), start);
  const after = source.slice(end, Math.min(source.length, end + 8));
  return /(?:约|近|逾|超过|大约|将近|上下|左右|about|around|approx(?:imately)?|nearly|over|more than|~|≈)\s*$/i.test(before)
    || /^\s*(?:左右|上下|多|余|以上|以下|出头|plus|or so)/i.test(after);
}

const EN_WORD_NUM_CORE = "(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[- ](?:one|two|three|four|five|six|seven|eight|nine))?|(?:one|two|three|four|five|six|seven|eight|nine)\\s+hundred|nineteen|eighteen|seventeen|sixteen|fifteen|fourteen|thirteen|twelve|eleven|ten|zero|one|two|three|four|five|six|seven|eight|nine|hundred|dozen|half|quarter";

/** Wide source-side extraction used as the grounding pool. */
export function extractSourceNumberTokens(input: string): NumberToken[] {
  const text = normalizeNumberText(input, true);
  const tokens: NumberToken[] = [];
  const spans: Span[] = [];
  const overlaps = (start: number, end: number) => spans.some((s) => start < s.end && end > s.start);
  const push = (raw: string, value: number, kind: NumberKind, start: number, end: number, approx = false) => {
    if (!Number.isFinite(value)) return;
    spans.push({ start, end });
    tokens.push({ raw: text.slice(start, end), value, kind, ...(approx ? { approx: true } : {}) });
  };
  const pushAux = (raw: string, value: number, kind: NumberKind) => {
    if (!Number.isFinite(value)) return;
    tokens.push({ raw, value, kind });
  };
  const addDateParts = (year: number | null, month: number, day: number | null, start: number, end: number, approx = false) => {
    if (!Number.isFinite(month) || month < 1 || month > 12) return;
    spans.push({ start, end });
    tokens.push({ raw: text.slice(start, end), value: month, kind: "month", ...(approx ? { approx: true } : {}) });
    if (year !== null && Number.isFinite(year)) tokens.push({ raw: String(year), value: year, kind: "number", ...(approx ? { approx: true } : {}) });
    if (day !== null && Number.isFinite(day)) tokens.push({ raw: String(day), value: day, kind: "number", ...(approx ? { approx: true } : {}) });
  };

  // 0. Semantic time conversions (non-consuming so inner digits remain visible when helpful).
  for (const m of text.matchAll(/(?:(?<![A-Za-z\d])(?:6|six)\s*months?(?![A-Za-z])|(?:6|六)\s*个月|半年)/gi)) {
    pushAux(m[0], 6, "number");
    pushAux(m[0], 0.5, "number");
    pushAux(m[0], 0.5, "ratio");
  }
  for (const m of text.matchAll(/(?:(?<![A-Za-z])(?:first\s+half|1H|H1)(?![A-Za-z])|上半年)/gi)) {
    pushAux(m[0], 0.5, "number");
    pushAux(m[0], 0.5, "ratio");
    pushAux(m[0], 1, "number");
    pushAux(m[0], 1, "ordinal");
    pushAux(m[0], 6, "number");
  }
  for (const m of text.matchAll(/(?:(?<![A-Za-z])(?:second\s+half|2H|H2)(?![A-Za-z])|下半年)/gi)) {
    pushAux(m[0], 0.5, "number");
    pushAux(m[0], 0.5, "ratio");
    pushAux(m[0], 2, "number");
    pushAux(m[0], 2, "ordinal");
    pushAux(m[0], 6, "number");
  }
  for (const m of text.matchAll(/(?:(?<![A-Za-z\d])(?:12|twelve)\s*months?(?![A-Za-z])|(?:12|十二)\s*个月|(?<![A-Za-z\d])(?:1|one)\s*year(?![A-Za-z])|(?:1|一)\s*年(?!半))/gi)) {
    pushAux(m[0], 12, "number");
    pushAux(m[0], 1, "number");
  }
  for (const m of text.matchAll(/(?:(?<![A-Za-z\d])(?:18|eighteen)\s*months?(?![A-Za-z])|(?:18|十八)\s*个月|1\.5\s*年|一年半)/gi)) {
    pushAux(m[0], 18, "number");
    pushAux(m[0], 1.5, "number");
  }
  for (const m of text.matchAll(/(?:(?<![A-Za-z\d])(?:24|twenty[- ]four)\s*hours?(?![A-Za-z])|24\s*小时)/gi)) {
    pushAux(m[0], 24, "number");
    pushAux(m[0], 1, "number");
  }
  for (const m of text.matchAll(/(?:(?<![A-Za-z\d])(?:7|seven)\s*days?(?![A-Za-z])|(?:7|七)\s*天)/gi)) {
    pushAux(m[0], 7, "number");
    pushAux(m[0], 1, "number");
  }
  for (const m of text.matchAll(/(?:(?<![A-Za-z\d])(?:14|fourteen)\s*days?(?![A-Za-z])|(?:14|十四)\s*天|(?<![A-Za-z\d])(?:2|two)\s*weeks?(?![A-Za-z])|(?:2|两)\s*周|半个月)/gi)) {
    pushAux(m[0], 14, "number");
    pushAux(m[0], 2, "number");
    pushAux(m[0], 0.5, "number");
  }
  for (const m of text.matchAll(/(?<![A-Za-z\d])Q([1-4])(?![A-Za-z\d])/g)) {
    const q = Number(m[1]);
    pushAux(m[0], q, "number");
    pushAux(m[0], q, "ordinal");
  }
  for (const m of text.matchAll(ROMAN_NUMERAL_RE)) {
    pushAux(m[1]!, ROMAN_NUMERALS[m[1]!]!, "number");
  }
  // 12-hour AM/PM <-> 24-hour clock equivalence (non-consuming).
  for (const m of text.matchAll(/(?<![\dA-Za-z])(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*(a\.?m\.?|p\.?m\.?)(?![A-Za-z])/gi)) {
    const h = Number(m[1]);
    const min = m[2] !== undefined ? Number(m[2]) : null;
    const isPm = m[3]!.toLowerCase().startsWith("p");
    const hour24 = isPm ? (h === 12 ? 12 : h + 12) : (h === 12 ? 0 : h);
    pushAux(m[0], hour24, "number");
    pushAux(m[0], min !== null ? min : 0, "number");
    if (hour24 === 0 && (min === null || min === 0)) pushAux(m[0], 24, "number");
  }
  for (const m of text.matchAll(/(?<![\d:])(1[3-9]|2[0-3]):([0-5]\d)(?::[0-5]\d)?(?![\d:])/g)) {
    pushAux(m[0], Number(m[1]) - 12, "number");
  }
  for (const m of text.matchAll(/(?<![\d:])00:([0-5]\d)(?::[0-5]\d)?(?![\d:])/g)) {
    pushAux(m[0], 12, "number");
  }

  // 1. Dates.
  for (const m of text.matchAll(/(?<!\d)(\d{4})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})(?!\d)/g)) {
    const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (validDate(year, month, day)) addDateParts(year, month, day, m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(/(?<!\d)(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/g)) {
    const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (validDate(year, month, day)) addDateParts(year, month, day, m.index!, m.index! + m[0].length);
  }
  const englishMd = new RegExp(`(?<![A-Za-z])(${MONTH_NAME})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*,?\\s*(\\d{4}))?(?![\\dA-Za-z])`, "gi");
  for (const m of text.matchAll(englishMd)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const month = monthValue(m[1]!);
    const day = Number(m[2]);
    if (month !== null && day >= 1 && day <= 31) {
      addDateParts(m[3] ? Number(m[3]) : null, month, day, m.index!, m.index! + m[0].length);
    }
  }
  const englishDm = new RegExp(`(?<![\\dA-Za-z])(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_NAME})\\.?(?:\\s*,?\\s*(\\d{4}))?(?![A-Za-z])`, "gi");
  for (const m of text.matchAll(englishDm)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const month = monthValue(m[2]!);
    const day = Number(m[1]);
    if (month !== null && day >= 1 && day <= 31) {
      addDateParts(m[3] ? Number(m[3]) : null, month, day, m.index!, m.index! + m[0].length);
    }
  }
  for (const m of text.matchAll(/(?<!\d)(0[1-9]|1[0-2])[-/](0[1-9]|[12]\d|3[01])(?!\d)/g)) {
    const month = Number(m[1]);
    const day = Number(m[2]);
    if (validDate(2000, month, day)) addDateParts(null, month, day, m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const month = Number(m[1]);
    const day = Number(m[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) addDateParts(null, month, day, m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(/(\d{1,2})\s*月/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const month = Number(m[1]);
    if (month >= 1 && month <= 12) {
      spans.push({ start: m.index!, end: m.index! + m[0].length });
      tokens.push({ raw: m[0], value: month, kind: "month" });
    }
  }
  const monthAlone = new RegExp(`(?<![A-Za-z])(${MONTH_NAME})\\.?(?![A-Za-z])`, "gi");
  for (const m of text.matchAll(monthAlone)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const month = monthValue(m[1]!);
    if (month !== null) {
      spans.push({ start: m.index!, end: m.index! + m[0].length });
      tokens.push({ raw: m[0], value: month, kind: "month" });
    }
  }

  // 2. Scaled numbers: English words, shorthand (6m/2k/1.5b/mn/bn), Chinese suffixes, English-word scales.
  for (const m of text.matchAll(/(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(trillion|billion|million|thousand)s?(?![A-Za-z])/gi)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const base = Number(m[1]!.replace(/,/g, ""));
    const multiplier = SCALE_MULTIPLIER[m[2]!.toLowerCase()]!;
    push(m[0], base * multiplier, "number", m.index!, m.index! + m[0].length, isApprox(text, m.index!, m.index! + m[0].length));
  }
  for (const m of text.matchAll(/(?<![\d.,A-Za-z])(\d+(?:\.\d+)?)\s*(bn|mn|b|m|k)(?![A-Za-z])/gi)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const base = Number(m[1]!);
    const multiplier = SCALE_MULTIPLIER[m[2]!.toLowerCase()]!;
    push(m[0], base * multiplier, "number", m.index!, m.index! + m[0].length, isApprox(text, m.index!, m.index! + m[0].length));
    // Also expose base value so expressions like "4K" remain compatible with bare "4".
    pushAux(m[1]!, base, "number");
  }
  for (const m of text.matchAll(/(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(万亿|亿|万|千|百)/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const base = Number(m[1]!.replace(/,/g, ""));
    const multiplier = SCALE_MULTIPLIER[m[2]!]!;
    push(m[0], base * multiplier, "number", m.index!, m.index! + m[0].length, isApprox(text, m.index!, m.index! + m[0].length));
  }
  for (const m of text.matchAll(new RegExp(`(?<![A-Za-z])(${EN_WORD_NUM_CORE})\\s+(?:a\\s+)?(trillion|billion|million|thousand)s?(?![A-Za-z])`, "gi"))) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const base = parseEnglishWordNumber(m[1]!);
    const multiplier = SCALE_MULTIPLIER[m[2]!.toLowerCase()]!;
    if (base !== null) {
      push(m[0], base * multiplier, "number", m.index!, m.index! + m[0].length, isApprox(text, m.index!, m.index! + m[0].length));
    }
  }
  for (const m of text.matchAll(/(?<![A-Za-z])\b(?:a|an)\s+(trillion|billion|million|thousand)(?![A-Za-z])/gi)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    push(m[0], SCALE_MULTIPLIER[m[1]!.toLowerCase()]!, "number", m.index!, m.index! + m[0].length);
  }

  // 3. Percentages, fractions and Chinese "百分之…" / "…分之…".
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)\s*%/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    push(m[0], Number(m[1]) / 100, "ratio", m.index!, m.index! + m[0].length, isApprox(text, m.index!, m.index! + m[0].length));
  }
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)\s*percent\b/gi)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    push(m[0], Number(m[1]) / 100, "ratio", m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(/百分之([零〇一二两三四五六七八九十百千万亿点]+|\d+(?:\.\d+)?)/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const n = parseNumericLiteral(m[1]!);
    if (n !== null) push(m[0], n / 100, "ratio", m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(/([零〇一二两三四五六七八九十]+)分之([零〇一二两三四五六七八九十百千万亿]+)/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const numerator = parseChineseNumber(m[1]!);
    const denominator = parseChineseNumber(m[2]!);
    if (numerator !== null && denominator !== null && denominator !== 0) {
      push(m[0], numerator / denominator, "ratio", m.index!, m.index! + m[0].length);
    }
  }
  for (const m of text.matchAll(/(?<![\d.])(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)(?![\d.])/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const denominator = Number(m[2]);
    if (denominator !== 0) push(m[0], Number(m[1]) / denominator, "ratio", m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(/[½¼¾]/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    push(m[0], m[0] === "½" ? 0.5 : m[0] === "¼" ? 0.25 : 0.75, "ratio", m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(/(?:一半|半价)/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    push(m[0], 0.5, "ratio", m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(/半(?=\s*(?:个|款|名|家|次|周|天|年|月|日|小时|分钟|秒|元|折|程|场|部|张|条|位|站))/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    push(m[0], 0.5, "number", m.index!, m.index! + m[0].length);
  }

  // 4. Chinese month-day and full Chinese numerals (no measure-word restriction on source side so 十五区 -> 15).
  for (const m of text.matchAll(/([零〇一二两三四五六七八九十]{1,3})\s*月(?:\s*([零〇一二三四五六七八九十]{1,3})\s*[日号])?/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const month = parseChineseNumber(m[1]!);
    if (month === null || month < 1 || month > 12) continue;
    spans.push({ start: m.index!, end: m.index! + m[0].length });
    tokens.push({ raw: m[0], value: month, kind: "month" });
    if (m[2]) {
      const day = parseChineseNumber(m[2]);
      if (day !== null && day >= 1 && day <= 31) tokens.push({ raw: m[2], value: day, kind: "number" });
    }
  }
  for (const m of text.matchAll(/[零〇一二两三四五六七八九十百千万亿]+(?:点[零〇一二三四五六七八九]+)?/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    if (/^(?:千万|万一|万万)/.test(m[0])) continue;
    if (m[0] === "十" || m[0] === "百" || m[0] === "千" || m[0] === "万" || m[0] === "亿") {
      const v = parseChineseNumber(m[0]);
      if (v !== null) push(m[0], v, "number", m.index!, m.index! + m[0].length);
      continue;
    }
    const value = parseChineseNumber(m[0]);
    if (value !== null) push(m[0], value, "number", m.index!, m.index! + m[0].length, isApprox(text, m.index!, m.index! + m[0].length));
  }

  // 5. Ordinals & English number words.
  for (const m of text.matchAll(/(?<![\d.])(\d+)(?:st|nd|rd|th)\b/gi)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    push(m[0], Number(m[1]), "ordinal", m.index!, m.index! + m[0].length);
  }
  for (const [word, value] of Object.entries(ORDINAL_WORDS)) {
    for (const m of text.matchAll(new RegExp(`(?<![A-Za-z])${word}(?![A-Za-z])`, "gi"))) {
      if (overlaps(m.index!, m.index! + m[0].length)) continue;
      push(m[0], value, "ordinal", m.index!, m.index! + m[0].length);
    }
  }
  for (const m of text.matchAll(new RegExp(`(?<![A-Za-z])(${EN_WORD_NUM_CORE})(?![A-Za-z])`, "gi"))) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const value = parseEnglishWordNumber(m[1]!);
    if (value !== null) push(m[0], value, "number", m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(/第\s*([零〇一二两三四五六七八九十百\d]+)/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const value = parseNumericLiteral(m[1]!);
    if (value !== null) push(m[0], value, "ordinal", m.index!, m.index! + m[0].length);
  }

  // 6. Remaining plain Arabic numbers.
  for (const m of text.matchAll(/(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(?![\d])/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const value = Number(m[1]!.replace(/,/g, ""));
    push(m[0], value, "number", m.index!, m.index! + m[0].length, isApprox(text, m.index!, m.index! + m[0].length));
  }

  return tokens;
}

/**
 * High-precision output-side extraction.
 * Tier-1 (hard): Arabic numbers, decimals, currencies, percentages, scaled amounts (incl. English-word scales),
 * explicit dates, unambiguous standalone full months, Arabic ordinals, scaled Chinese numerals, Chinese numerals >= 11 with unit.
 * Tier-2 (soft warning): small Chinese numerals (一–十/两/半) directly attached to a concrete unit.
 * Never extracts isolated English words like First/Second/One/Three/May/March/Jun or bare small Chinese chars.
 */
export function extractOutputNumberTokens(input: string): OutputNumberToken[] {
  const text = normalizeNumberText(input, false);
  const tokens: OutputNumberToken[] = [];
  const spans: Span[] = [];
  const overlaps = (start: number, end: number) => spans.some((s) => start < s.end && end > s.start);
  const push = (raw: string, value: number, kind: NumberKind, tier: 1 | 2, start: number, end: number, approx = false) => {
    if (!Number.isFinite(value)) return;
    spans.push({ start, end });
    tokens.push({ raw: text.slice(start, end), value, kind, tier, ...(approx ? { approx: true } : {}) });
  };
  const addDateParts = (year: number | null, month: number, day: number | null, start: number, end: number) => {
    if (!Number.isFinite(month) || month < 1 || month > 12) return;
    spans.push({ start, end });
    tokens.push({ raw: text.slice(start, end), value: month, kind: "month", tier: 1 });
    if (year !== null && Number.isFinite(year)) tokens.push({ raw: String(year), value: year, kind: "number", tier: 1 });
    if (day !== null && Number.isFinite(day)) tokens.push({ raw: String(day), value: day, kind: "number", tier: 1 });
  };

  // 1. Explicit dates (always Tier-1).
  for (const m of text.matchAll(/(?<!\d)(\d{4})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})(?!\d)/g)) {
    const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (validDate(year, month, day)) addDateParts(year, month, day, m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(/(?<!\d)(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/g)) {
    const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (validDate(year, month, day)) addDateParts(year, month, day, m.index!, m.index! + m[0].length);
  }
  const englishMd = new RegExp(`(?<![A-Za-z])(${MONTH_NAME})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*,?\\s*(\\d{4}))?(?![\\dA-Za-z])`, "gi");
  for (const m of text.matchAll(englishMd)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const month = monthValue(m[1]!);
    const day = Number(m[2]);
    if (month !== null && day >= 1 && day <= 31) addDateParts(m[3] ? Number(m[3]) : null, month, day, m.index!, m.index! + m[0].length);
  }
  const englishDm = new RegExp(`(?<![\\dA-Za-z])(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_NAME})\\.?(?:\\s*,?\\s*(\\d{4}))?(?![A-Za-z])`, "gi");
  for (const m of text.matchAll(englishDm)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const month = monthValue(m[2]!);
    const day = Number(m[1]);
    if (month !== null && day >= 1 && day <= 31) addDateParts(m[3] ? Number(m[3]) : null, month, day, m.index!, m.index! + m[0].length);
  }
  const englishMonthYear = new RegExp(`(?<![A-Za-z])(${MONTH_NAME})\\.?\\s+(\\d{4})(?![\\dA-Za-z])`, "gi");
  for (const m of text.matchAll(englishMonthYear)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const month = monthValue(m[1]!);
    if (month !== null) addDateParts(Number(m[2]), month, null, m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(/(?<!\d)(0[1-9]|1[0-2])[-/](0[1-9]|[12]\d|3[01])(?!\d)/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const month = Number(m[1]);
    const day = Number(m[2]);
    if (validDate(2000, month, day)) addDateParts(null, month, day, m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const month = Number(m[1]);
    const day = Number(m[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) addDateParts(null, month, day, m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(/(\d{1,2})\s*月/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const month = Number(m[1]);
    if (month >= 1 && month <= 12) {
      spans.push({ start: m.index!, end: m.index! + m[0].length });
      tokens.push({ raw: m[0], value: month, kind: "month", tier: 1 });
    }
  }
  for (const m of text.matchAll(/([零〇一二两三四五六七八九十]{1,3})\s*月(?:\s*([零〇一二三四五六七八九十]{1,3})\s*[日号])?/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const month = parseChineseNumber(m[1]!);
    if (month === null || month < 1 || month > 12) continue;
    spans.push({ start: m.index!, end: m.index! + m[0].length });
    tokens.push({ raw: m[0], value: month, kind: "month", tier: 1 });
    if (m[2]) {
      const day = parseChineseNumber(m[2]);
      if (day !== null && day >= 1 && day <= 31) tokens.push({ raw: m[2], value: day, kind: "number", tier: 1 });
    }
  }
  // Standalone unambiguous full month names only (never May/March/Jun/June/Jan/Feb/etc.).
  const safeMonthAlone = new RegExp(`(?<![A-Za-z])(${UNAMBIGUOUS_MONTH_NAME})(?![A-Za-z])`, "gi");
  for (const m of text.matchAll(safeMonthAlone)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const lower = m[1]!.toLowerCase();
    if (!UNAMBIGUOUS_FULL_MONTHS.has(lower)) continue;
    const month = monthValue(lower);
    if (month !== null) {
      spans.push({ start: m.index!, end: m.index! + m[0].length });
      tokens.push({ raw: m[0], value: month, kind: "month", tier: 1 });
    }
  }

  // 2. Scaled amounts (Arabic + English word/shorthand, Arabic + CN scale, English word + scale, CN scaled numerals).
  for (const m of text.matchAll(/(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(trillion|billion|million|thousand)s?(?![A-Za-z])/gi)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const base = Number(m[1]!.replace(/,/g, ""));
    push(m[0], base * SCALE_MULTIPLIER[m[2]!.toLowerCase()]!, "number", 1, m.index!, m.index! + m[0].length, isApprox(text, m.index!, m.index! + m[0].length));
  }
  for (const m of text.matchAll(/(?<![\d.,A-Za-z])(\d+(?:\.\d+)?)\s*(bn|mn|b|m|k)(?![A-Za-z])/gi)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const base = Number(m[1]!);
    push(m[0], base * SCALE_MULTIPLIER[m[2]!.toLowerCase()]!, "number", 1, m.index!, m.index! + m[0].length, isApprox(text, m.index!, m.index! + m[0].length));
  }
  for (const m of text.matchAll(/(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(万亿|亿|万|千|百)/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const base = Number(m[1]!.replace(/,/g, ""));
    push(m[0], base * SCALE_MULTIPLIER[m[2]!]!, "number", 1, m.index!, m.index! + m[0].length, isApprox(text, m.index!, m.index! + m[0].length));
  }
  for (const m of text.matchAll(new RegExp(`(?<![A-Za-z])(${EN_WORD_NUM_CORE})\\s+(trillion|billion|million|thousand)s?(?![A-Za-z])`, "gi"))) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const base = parseEnglishWordNumber(m[1]!);
    if (base !== null) {
      push(m[0], base * SCALE_MULTIPLIER[m[2]!.toLowerCase()]!, "number", 1, m.index!, m.index! + m[0].length, isApprox(text, m.index!, m.index! + m[0].length));
    }
  }
  for (const m of text.matchAll(/[零〇一二两三四五六七八九十]+(?:[百千万亿][零〇一二两三四五六七八九十百千万亿]*)+/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    if (/^(?:千万|万一|万万)/.test(m[0])) continue;
    const value = parseChineseNumber(m[0]);
    if (value !== null) push(m[0], value, "number", 1, m.index!, m.index! + m[0].length, isApprox(text, m.index!, m.index! + m[0].length));
  }

  // 3. Percentages & explicit ratios (Tier-1).
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)\s*%/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    push(m[0], Number(m[1]) / 100, "ratio", 1, m.index!, m.index! + m[0].length, isApprox(text, m.index!, m.index! + m[0].length));
  }
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)\s*percent\b/gi)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    push(m[0], Number(m[1]) / 100, "ratio", 1, m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(/百分之([零〇一二两三四五六七八九十百千万亿点]+|\d+(?:\.\d+)?)/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const n = parseNumericLiteral(m[1]!);
    if (n !== null) push(m[0], n / 100, "ratio", 1, m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(/([零〇一二两三四五六七八九十]+)分之([零〇一二两三四五六七八九十百千万亿]+)/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const numerator = parseChineseNumber(m[1]!);
    const denominator = parseChineseNumber(m[2]!);
    if (numerator !== null && denominator !== null && denominator !== 0) {
      push(m[0], numerator / denominator, "ratio", 1, m.index!, m.index! + m[0].length);
    }
  }
  for (const m of text.matchAll(/(?<![\d.])(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)(?![\d.])/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const denominator = Number(m[2]);
    if (denominator !== 0) push(m[0], Number(m[1]) / denominator, "ratio", 1, m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(/[½¼¾]/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    push(m[0], m[0] === "½" ? 0.5 : m[0] === "¼" ? 0.25 : 0.75, "ratio", 1, m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(/半价/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    push(m[0], 0.5, "ratio", 1, m.index!, m.index! + m[0].length);
  }

  // 4. Arabic ordinals (Tier-1).
  for (const m of text.matchAll(/(?<![\d.])(\d+)(?:st|nd|rd|th)\b/gi)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    push(m[0], Number(m[1]), "ordinal", 1, m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(/第\s*(\d+)/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    push(m[0], Number(m[1]), "ordinal", 1, m.index!, m.index! + m[0].length);
  }

  // 5. Remaining plain Arabic numbers (Tier-1: prices, decimals, counts, years, versions).
  for (const m of text.matchAll(/(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(?![\d])/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    push(m[0], Number(m[1]!.replace(/,/g, "")), "number", 1, m.index!, m.index! + m[0].length, isApprox(text, m.index!, m.index! + m[0].length));
  }

  // 6. Chinese numerals with concrete unit: >= 11 is Tier-1, small (1–10 / 两 / 半) is Tier-2 soft warning only.
  for (const m of text.matchAll(new RegExp(`([零〇一二两三四五六七八九十]+)(?=\\s*${CN_MEASURE_UNITS})`, "g"))) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    // Skip colloquial/idiomatic single-character prefixes like 上半年/下半年/一般/一定/一次? (leave 半年 to Tier-2).
    const before = text.slice(Math.max(0, m.index! - 1), m.index!);
    if (before === "上" || before === "下" || before === "前" || before === "后") continue;
    const value = parseChineseNumber(m[1]!);
    if (value === null) continue;
    const tier: 1 | 2 = value >= 11 ? 1 : 2;
    push(m[0], value, "number", tier, m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(/半(?=\s*(?:个|款|名|家|次|周|天|年|月|日|小时|分钟|秒|元|折|程|场|部|张|条|位|站))/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const before = text.slice(Math.max(0, m.index! - 1), m.index!);
    if (before === "上" || before === "下") continue;
    push(m[0], 0.5, "number", 2, m.index!, m.index! + m[0].length);
  }

  return tokens;
}

/** Alias kept for callers and tests inspecting source token extraction. */
export const extractNumberTokens = extractSourceNumberTokens;

const EPS = 1e-9;
const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(EPS, Math.abs(b) * 1e-9);

/** Standard rounding approximations allowed: 1–3 significant digits, within ±5% of the source value. */
function roundedMatch(output: number, source: number): boolean {
  if (!Number.isFinite(output) || !Number.isFinite(source) || source === 0) return false;
  if (Math.abs(output - source) / Math.abs(source) > 0.0500000001) return false;
  for (const digits of [1, 2, 3]) {
    const rounded = Number(source.toPrecision(digits));
    if (close(output, rounded)) return true;
  }
  return false;
}

function tokenMatches(output: NumberToken, source: NumberToken): boolean {
  if (output.kind === "month") return source.kind === "month" && close(output.value, source.value);
  if (output.kind === "ratio") {
    if (source.kind === "ratio" || source.kind === "number") return Math.abs(output.value - source.value) <= 0.005 || close(output.value, source.value);
    return false;
  }
  if (output.kind === "ordinal") return (source.kind === "ordinal" || source.kind === "number") && close(output.value, source.value);
  if (close(output.value, source.value)) return true;
  if (source.kind === "ratio" && Math.abs(output.value - source.value) <= 0.005) return true;
  if (source.kind !== "month" && roundedMatch(output.value, source.value)) return true;
  return false;
}

export interface NumberViolation {
  field: string;
  token: NumberToken;
  candidates: string[];
  tier?: 1 | 2;
}

function candidatesFor(sourceTokens: NumberToken[], value: number): string[] {
  const unique = new Map<string, NumberToken>();
  for (const token of sourceTokens) if (!unique.has(token.raw)) unique.set(token.raw, token);
  const list = [...unique.values()];
  const numeric = list.filter((t) => t.kind !== "month");
  const rank = (t: NumberToken) => {
    const diff = Math.abs(t.value - value);
    const rel = value === 0 ? diff : diff / Math.max(Math.abs(value), Math.abs(t.value) || 1);
    return rel * 1000 + diff / 1e6;
  };
  return [...numeric, ...list.filter((t) => t.kind === "month")]
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, 8)
    .map((t) => t.raw.trim());
}

/** Evaluates output fields against source texts, separating Tier-1 hard errors from Tier-2 soft warnings. */
export function evaluateNumbers(
  fields: Array<{ field: string; text: string | null | undefined }>,
  sourceTexts: string[],
): { hard: NumberViolation[]; soft: NumberViolation[] } {
  const sourceTokens = sourceTexts.flatMap((text) => extractSourceNumberTokens(text));
  const hard: NumberViolation[] = [];
  const soft: NumberViolation[] = [];
  for (const { field, text } of fields) {
    if (!text) continue;
    for (const token of extractOutputNumberTokens(text)) {
      if (sourceTokens.some((source) => tokenMatches(token, source))) continue;
      const violation: NumberViolation = {
        field,
        token: { raw: token.raw, value: token.value, kind: token.kind, ...(token.approx ? { approx: true } : {}) },
        candidates: candidatesFor(sourceTokens, token.value),
        tier: token.tier,
      };
      if (token.tier === 1) hard.push(violation);
      else soft.push(violation);
    }
  }
  return { hard, soft };
}

/** Tier-1 hard violations only (backward-compatible helper). */
export function numberViolations(
  fields: Array<{ field: string; text: string | null | undefined }>,
  sourceTexts: string[],
): NumberViolation[] {
  return evaluateNumbers(fields, sourceTexts).hard;
}

/** Raw source number strings near the output values, for repair hints. */
export function numberCandidateHint(sourceTexts: string[]): string {
  const tokens = sourceTexts.flatMap((text) => extractSourceNumberTokens(text));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const token of tokens) {
    const raw = token.raw.trim();
    if (!raw || seen.has(raw)) continue;
    seen.add(raw);
    out.push(raw);
    if (out.length >= 12) break;
  }
  return out.join("、");
}

/** Sorted signature used to verify local wording edits did not alter numbers. */
export function numberSignature(texts: string[]): string {
  return texts
    .flatMap((text) => extractOutputNumberTokens(text))
    .filter((token) => token.tier === 1)
    .map((token) => `${token.kind}:${Number(token.value.toPrecision(9))}`)
    .sort()
    .join(" ");
}
