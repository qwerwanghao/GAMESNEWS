// Deterministic number equivalence for harness copy validation: thousands separators, decimals,
// 万/亿/千/百/两/半 and thousand/million/billion, English month names ↔ numeric months, zero-padded
// dates, percentages/fractions/ordinals, ranges (endpoints) and standard rounding to 1–3 significant
// digits within ±5%. A number that is neither in the material nor an equivalent/standard rounded form
// is rejected with the material's nearby number candidates for the model to repair.

export type NumberKind = "number" | "month" | "ratio" | "ordinal";

export interface NumberToken {
  raw: string;
  value: number;
  kind: NumberKind;
  approx?: boolean;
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

const MONTH_NAME = "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";

const ORDINAL_WORDS: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
  eleventh: 11, twelfth: 12,
};

const CN_DIGITS: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};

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

/** Complete dates explicitly written (year + month + day) in the text, as YYYY-MM-DD. */
export function extractExplicitDates(text: string): string[] {
  const source = text.normalize("NFKC");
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
  const monthDayYearStrict = new RegExp(`(?<![A-Za-z])(${MONTH_NAME})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s*,?\\s*(\\d{4})(?![\\dA-Za-z])`, "gi");
  for (const m of source.matchAll(monthDayYearStrict)) {
    const month = monthValue(m[1]!);
    if (month !== null) add(Number(m[3]), month, Number(m[2]));
  }
  return [...new Set(out)];
}

function isApprox(source: string, start: number, end: number): boolean {
  const before = source.slice(Math.max(0, start - 12), start);
  const after = source.slice(end, Math.min(source.length, end + 8));
  return /(?:约|近|逾|超过|大约|将近|上下|左右|about|around|approx(?:imately)?|nearly|over|more than|~|≈)\s*$/i.test(before)
    || /^\s*(?:左右|上下|多|余|以上|以下|出头|plus|or so)/i.test(after);
}

const SCALE_MULTIPLIER: Record<string, number> = {
  trillion: 1e12, billion: 1e9, million: 1e6, thousand: 1e3,
  万亿: 1e12, 亿: 1e8, 万: 1e4, 千: 1e3, 百: 100,
};

/**
 * Every numeric concept in the text, classified. Spans are consumed in a priority order so a date
 * ("2026-03-05") or a scaled number ("30 million") is not also re-read as unrelated sub-parts;
 * date components still yield month/day/year tokens as needed for cross-format equality.
 */
export function extractNumberTokens(input: string): NumberToken[] {
  const text = input.normalize("NFKC");
  const tokens: NumberToken[] = [];
  const spans: Span[] = [];
  const overlaps = (start: number, end: number) => spans.some((s) => start < s.end && end > s.start);
  const push = (raw: string, value: number, kind: NumberKind, start: number, end: number, approx = false) => {
    if (!Number.isFinite(value)) return;
    spans.push({ start, end });
    tokens.push({ raw: text.slice(start, end), value, kind, ...(approx ? { approx: true } : {}) });
  };
  const addDateParts = (year: number | null, month: number, day: number | null, start: number, end: number, approx = false) => {
    if (!Number.isFinite(month) || month < 1 || month > 12) return;
    spans.push({ start, end });
    tokens.push({ raw: text.slice(start, end), value: month, kind: "month", ...(approx ? { approx: true } : {}) });
    if (year !== null && Number.isFinite(year)) tokens.push({ raw: String(year), value: year, kind: "number", ...(approx ? { approx: true } : {}) });
    if (day !== null && Number.isFinite(day)) tokens.push({ raw: String(day), value: day, kind: "number", ...(approx ? { approx: true } : {}) });
  };

  // 1. Dates: ISO-like, Chinese, English month-day(-year), zero-padded month-day.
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

  // 2. Scaled numbers: English words and Chinese suffixes.
  for (const m of text.matchAll(/(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(trillion|billion|million|thousand)s?(?![A-Za-z])/gi)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const base = Number(m[1]!.replace(/,/g, ""));
    const multiplier = SCALE_MULTIPLIER[m[2]!.toLowerCase()]!;
    push(m[0], base * multiplier, "number", m.index!, m.index! + m[0].length, isApprox(text, m.index!, m.index! + m[0].length));
  }
  for (const m of text.matchAll(/(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(万亿|亿|万|千|百)/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const base = Number(m[1]!.replace(/,/g, ""));
    const multiplier = SCALE_MULTIPLIER[m[2]!]!;
    push(m[0], base * multiplier, "number", m.index!, m.index! + m[0].length, isApprox(text, m.index!, m.index! + m[0].length));
  }

  // 3. Percentages, fractions and Chinese "百分之…"/"…分之…".
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)\s*%/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const n = Number(m[1]);
    push(m[0], n / 100, "ratio", m.index!, m.index! + m[0].length, isApprox(text, m.index!, m.index! + m[0].length));
  }
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)\s*percent\b/gi)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const n = Number(m[1]);
    push(m[0], n / 100, "ratio", m.index!, m.index! + m[0].length);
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
    if (numerator !== null && denominator !== null && denominator !== 0) push(m[0], numerator / denominator, "ratio", m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(/(?<![\d.])(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)(?![\d.])/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const numerator = Number(m[1]);
    const denominator = Number(m[2]);
    if (denominator !== 0) push(m[0], numerator / denominator, "ratio", m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(/[½¼¾]/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const value = m[0] === "½" ? 0.5 : m[0] === "¼" ? 0.25 : 0.75;
    push(m[0], value, "ratio", m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(/一半/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    push(m[0], 0.5, "ratio", m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(/半价/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    push(m[0], 0.5, "ratio", m.index!, m.index! + m[0].length);
  }
  for (const m of text.matchAll(/半(?=\s*(?:个|款|名|家|次|周|天|年|月|日|小时|分钟|秒|元|折|程|场|部|张|条|位|站))/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    push(m[0], 0.5, "number", m.index!, m.index! + m[0].length);
  }

  // 4. Chinese numerals carrying a scale (三万, 两千, 三千万 …). Pure measure-word numerals follow.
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
  for (const m of text.matchAll(/[零〇一二两三四五六七八九十]+(?:[百千万亿][零〇一二两三四五六七八九十百千万亿]*)+/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    if (/^(?:千万|万一|万万)/.test(m[0])) continue;
    const value = parseChineseNumber(m[0]);
    if (value !== null) push(m[0], value, "number", m.index!, m.index! + m[0].length, isApprox(text, m.index!, m.index! + m[0].length));
  }
  for (const m of text.matchAll(/[零〇一二两三四五六七八九十]+(?=\s*(?:款|个|名|家|次|周|天|年|月|日|号|小时|分钟|秒|元|美元|折|成|倍|人|台|项|部|张|条|位|场|局|章|关|级|档))/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const value = parseChineseNumber(m[0]);
    if (value !== null) push(m[0], value, "number", m.index!, m.index! + m[0].length);
  }

  // 5. Ordinals.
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
  for (const m of text.matchAll(/第\s*([零〇一二两三四五六七八九十百\d]+)/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const value = parseNumericLiteral(m[1]!);
    if (value !== null) push(m[0], value, "ordinal", m.index!, m.index! + m[0].length);
  }

  // 6. Remaining plain Arabic numbers (thousands separators removed).
  for (const m of text.matchAll(/(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(?![\d])/g)) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    const value = Number(m[1]!.replace(/,/g, ""));
    push(m[0], value, "number", m.index!, m.index! + m[0].length, isApprox(text, m.index!, m.index! + m[0].length));
  }

  return tokens;
}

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
  // Plain numbers may equal a number, date component/month number, ratio's decimal or ordinal value.
  if (close(output.value, source.value)) return true;
  if (source.kind === "ratio" && Math.abs(output.value - source.value) <= 0.005) return true;
  if (source.kind !== "month" && roundedMatch(output.value, source.value)) return true;
  return false;
}

export interface NumberViolation {
  field: string;
  token: NumberToken;
  candidates: string[];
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

/** Every output token that has no equal/equivalent/compliant-rounded source token, with source candidates. */
export function numberViolations(fields: Array<{ field: string; text: string | null | undefined }>, sourceTexts: string[]): NumberViolation[] {
  const sourceTokens = sourceTexts.flatMap((text) => extractNumberTokens(text));
  const violations: NumberViolation[] = [];
  for (const { field, text } of fields) {
    if (!text) continue;
    for (const token of extractNumberTokens(text)) {
      if (sourceTokens.some((source) => tokenMatches(token, source))) continue;
      violations.push({ field, token, candidates: candidatesFor(sourceTokens, token.value) });
    }
  }
  return violations;
}

/** Raw source number strings near the output values, for repair hints. */
export function numberCandidateHint(sourceTexts: string[]): string {
  const tokens = sourceTexts.flatMap((text) => extractNumberTokens(text));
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
    .flatMap((text) => extractNumberTokens(text))
    .map((token) => `${token.kind}:${Number(token.value.toPrecision(9))}`)
    .sort()
    .join(" ");
}
