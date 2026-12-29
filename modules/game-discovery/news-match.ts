// 精准游戏资讯匹配器（纯函数，无数据库与网络副作用；仅依赖 zh-simplified 与 games.ts，供后端与独立测试使用，严禁从 web 导入）。
import { toSimplifiedZh } from "@gamesnews/backend/lib/zh-simplified";
import { EDITION_SUFFIX_RE, extractBilingualTitles } from "./games.ts";

export interface GameNewsSqlPattern {
  positiveRegex: string;
  negativeRegex: string | null;
}

export interface GameNewsMatchers {
  patterns: GameNewsSqlPattern[];
  matchesText: (text: string) => boolean;
}

const HAN_RE = /\p{Script=Han}/u;
const ASCII_TITLE_RE = /^[a-z0-9][a-z0-9\s:'’&+.,!/?—–-]*$/i;
const PURE_DIGIT_RE = /^\d+$/;

const AMBIGUOUS_EN_WORDS = new Set([
  "project", "control", "rust", "exodus", "portal", "horizon", "od", "impact",
  "destiny", "division", "origins", "odyssey", "legacy", "infinite", "witness",
  "journey", "inside", "stray", "doom", "prey", "frost", "civic", "tiara",
  "judas", "hades", "halo", "fate", "metro", "scorn", "alien", "firework",
  "celeste",
]);

const AMBIGUOUS_ZH_TERMS = new Set([
  "控制", "犹大", "缺氧", "蜃海", "孤城", "战意", "剑星", "地平线", "奥德赛",
  "漫威", "星际", "命运", "起源", "遗产", "无限", "见证", "旅程", "辐射",
  "迷失", "烟火", "三伏", "暖雪", "蔚蓝", "战神", "黎明", "余烬", "战争",
]);

const CONTROL_NEGATIVE_RE =
  "export\\s+control|出口管制|控制权|质量控制|成本控制|control(?:\\s*[:：—–-]\\s*|\\s+)resonant|控制\\s*[:：—–·\\s]*\\s*共鸣";

const RUST_NEGATIVE_RE =
  "用\\s*rust|rust\\s*重写|rust\\s*重构|written\\s+in\\s+rust|rust\\s*language|rust\\s*编程|rust\\s*语言|rust\\s*编译器|rust\\s*crate|rust\\s*cargo";

function escapeRegex(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function cleanTitle(raw: string): string {
  let clean = raw
    .replace(/[™®©℠]/g, "")
    .normalize("NFKC")
    .replace(/[《》〈〉「」『』【】]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  for (let i = 0; i < 3; i++) {
    const stripped = clean.replace(EDITION_SUFFIX_RE, "").trim();
    if (!stripped || stripped === clean) break;
    clean = stripped;
  }
  return clean.replace(/\s+/g, " ").trim();
}

function countHan(text: string): number {
  let count = 0;
  for (const ch of text) {
    if (HAN_RE.test(ch)) count++;
  }
  return count;
}

/** 构造与 PostgreSQL ARE（~* / !~*）及 JS RegExp("i") 完全兼容的字面量安全模式（无 lookbehind）。 */
function buildTermBody(term: string): string {
  // Collapse whitespace around separators while avoiding splitting into standalone sub-tokens.
  const chars = [...term];
  let out = "";
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i]!;
    if (ch === ":" || ch === "：" || ch === "—" || ch === "–") {
      // Absorb surrounding spaces so "A: B", "A：B", "A - B", "A B" all match the full title only.
      out = out.replace(/(?:\\s\+|\s+)$/, "");
      while (i + 1 < chars.length && /\s/.test(chars[i + 1]!)) i++;
      out += "(?:\\s*[:：—–·-]\\s*|\\s+)";
      i++;
      continue;
    }
    if (ch === "/") {
      out = out.replace(/(?:\\s\+|\s+)$/, "");
      while (i + 1 < chars.length && /\s/.test(chars[i + 1]!)) i++;
      out += "\\s*/\\s*";
      i++;
      continue;
    }
    if (ch === "'" || ch === "’") {
      out += "['’]?";
      i++;
      continue;
    }
    if (/\s/.test(ch)) {
      const prev = i > 0 ? chars[i - 1]! : "";
      let nextIdx = i;
      while (nextIdx < chars.length && /\s/.test(chars[nextIdx]!)) nextIdx++;
      const next = nextIdx < chars.length ? chars[nextIdx]! : "";
      if (next === ":" || next === "：" || next === "—" || next === "–" || next === "/") {
        i = nextIdx;
        continue;
      }
      if ((HAN_RE.test(prev) && /[0-9]/.test(next)) || (/[0-9]/.test(prev) && HAN_RE.test(next))) {
        out += "\\s*";
      } else if (HAN_RE.test(prev) && HAN_RE.test(next)) {
        out += "\\s*";
      } else {
        out += "\\s+";
      }
      i = nextIdx;
      continue;
    }
    if (HAN_RE.test(ch) && i + 1 < chars.length && /[0-9]/.test(chars[i + 1]!)) {
      out += `${escapeRegex(ch)}\\s*`;
      i++;
      continue;
    }
    if (/[0-9]/.test(ch) && i + 1 < chars.length && HAN_RE.test(chars[i + 1]!)) {
      out += `${escapeRegex(ch)}\\s*`;
      i++;
      continue;
    }
    out += escapeRegex(ch);
    i++;
  }
  return out;
}

function negativeRegexFor(lowerTerm: string): string | null {
  if (lowerTerm === "control" || lowerTerm === "控制") return CONTROL_NEGATIVE_RE;
  if (lowerTerm === "rust") return RUST_NEGATIVE_RE;
  return null;
}

function patternForSingleTerm(rawTerm: string): GameNewsSqlPattern | null {
  const term = cleanTitle(rawTerm);
  if (!term) return null;
  const lower = term.toLowerCase();
  const body = buildTermBody(term);
  if (!body) return null;
  const negativeRegex = negativeRegexFor(lower);

  const hanCount = countHan(term);
  const hasLatinOrDigit = /[a-z0-9]/i.test(term);

  // Pure numeric titles (e.g. "2", "4", "2048"): never match unquoted numbers.
  if (PURE_DIGIT_RE.test(term)) {
    if (term.length < 3) return null;
    return {
      positiveRegex: `[《〈「『]${body}[》〉」』]`,
      negativeRegex,
    };
  }

  // Pure Han or Han without alphanumeric disambiguation.
  if (hanCount > 0 && !hasLatinOrDigit) {
    if (hanCount < 2) return null;
    if (hanCount <= 2 || AMBIGUOUS_ZH_TERMS.has(term) || AMBIGUOUS_ZH_TERMS.has(toSimplifiedZh(term))) {
      return {
        positiveRegex: `[《〈「『]${body}[》〉」』]`,
        negativeRegex,
      };
    }
    return { positiveRegex: body, negativeRegex };
  }

  // Mixed Han + Latin/Digit (e.g. "死亡搁浅2", "漫威：刀锋战士", "光与影：33号远征队").
  if (hanCount > 0 && hasLatinOrDigit) {
    const endsAlnum = /[a-z0-9]$/i.test(term);
    const startsAlnum = /^[a-z0-9]/i.test(term);
    const prefix = startsAlnum ? "(^|[^a-z0-9])" : "";
    const suffix = endsAlnum ? "($|[^a-z0-9])" : "";
    return { positiveRegex: `${prefix}${body}${suffix}`, negativeRegex };
  }

  // Pure ASCII / Latin title.
  if (!ASCII_TITLE_RE.test(term)) {
    const compactLen = term.replace(/\s+/g, "").length;
    if (compactLen < 3) return null;
    const prefix = /^[a-z0-9]/i.test(term) ? "(^|[^a-z0-9])" : "";
    const suffix = /[a-z0-9]$/i.test(term) ? "($|[^a-z0-9])" : "";
    return { positiveRegex: `${prefix}${body}${suffix}`, negativeRegex };
  }

  const isSingleWord = !/\s/.test(term) && !/[:：/—–]/.test(term);
  if (isSingleWord) {
    if (term.length < 2) return null;
    if (lower === "od") {
      return {
        positiveRegex: "(?:[《〈「『]od[》〉」』]|(?:kojima|小岛)(?:'s|’s|的)?[^.。\\n]{0,24}(?:^|[^a-z0-9])od(?:$|[^a-z0-9]))",
        negativeRegex: null,
      };
    }
    if (term.length <= 5 || AMBIGUOUS_EN_WORDS.has(lower)) {
      return {
        positiveRegex: `[《〈「『]${body}[》〉」』]`,
        negativeRegex,
      };
    }
  }

  const prefix = /^[a-z0-9]/i.test(term) ? "(^|[^a-z0-9])" : "";
  const suffix = /[a-z0-9]$/i.test(term) ? "($|[^a-z0-9])" : "";
  return { positiveRegex: `${prefix}${body}${suffix}`, negativeRegex };
}

function collectCandidateTitles(game: { title: string; titleEn?: string | null }): string[] {
  const out = new Set<string>();
  const add = (raw: string) => {
    const cleaned = cleanTitle(raw);
    if (!cleaned) return;
    const simplified = toSimplifiedZh(cleaned);
    if (simplified) out.add(simplified);
    if (cleaned !== simplified) out.add(cleaned);
  };

  for (const raw of [game.title, game.titleEn ?? ""]) {
    if (!raw || !raw.trim()) continue;
    const bilingual = extractBilingualTitles(raw);
    if (bilingual.length > 0) {
      for (const part of bilingual) add(part);
    } else {
      add(raw);
    }
  }
  return [...out];
}

/**
 * 为游戏生成兼容 PostgreSQL ARE（~* / !~*）与 JS RegExp("i") 的精确匹配规则列表。
 * 绝不按冒号/斜杠/破折号拆分前缀或副标题；双语 Steam 商店标题会提取完整的中英文标题。
 */
export function buildGameNewsSqlPatterns(game: { title: string; titleEn?: string | null }): GameNewsSqlPattern[] {
  const candidates = collectCandidateTitles(game);
  const seen = new Set<string>();
  const patterns: GameNewsSqlPattern[] = [];
  for (const candidate of candidates) {
    const pat = patternForSingleTerm(candidate);
    if (!pat || !pat.positiveRegex) continue;
    const key = `${pat.positiveRegex}\0${pat.negativeRegex ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    patterns.push(pat);
  }
  return patterns;
}

/** 编译精确游戏资讯匹配器，供内存校验与单元测试使用（与 SQL ~* / !~* 语义一致）。 */
export function buildGameNewsMatchers(game: { title: string; titleEn?: string | null }): GameNewsMatchers {
  const patterns = buildGameNewsSqlPatterns(game);
  const compiled = patterns.map((p) => ({
    pos: new RegExp(p.positiveRegex, "i"),
    neg: p.negativeRegex ? new RegExp(p.negativeRegex, "i") : null,
  }));
  return {
    patterns,
    matchesText(text: string): boolean {
      if (!text || compiled.length === 0) return false;
      for (const rule of compiled) {
        if (rule.neg && rule.neg.test(text)) continue;
        if (rule.pos.test(text)) return true;
      }
      return false;
    },
  };
}
