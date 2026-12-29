// Deterministic validation and normalization of one v2 submit_analysis call:
// 1. Single-source taxonomy derivation: category from SUBTYPE_TO_CATEGORY[subtype], tags from resolveTaxonomy()
// 2. Five-dimension scoring computed in code by itemType weights (no model-supplied attentionScore)
// 3. Tiered number verification (Tier-1 hard block, Tier-2 soft warning)
// 4. CJK visual-width gating (soft warn / hard reject with exact excess / sentence-boundary fallback truncation)
// 5. Plausible occurredAt validation using shared Beijing time helpers from @gamesnews/contracts/time
// 6. Tightened organisation/brand identity guard, verbatim quote grounding, and local wording repair.
import {
  ENTITIES, ITEM_TYPES, PLATFORM_TAGS, SUBTYPE_TAGS, SUBTYPE_TO_CATEGORY, TAG_SYNONYMS, TOPIC_TAGS,
} from "@gamesnews/industry/taxonomy";
import { addDays, beijingDate, isValidDate } from "@gamesnews/contracts/time";
import { resolveTaxonomy } from "../vocabulary.ts";
import { mendWordingLocally, wordingProblems } from "../wording.ts";
import { collapseWhitespace } from "../../lib/text.ts";
import { evaluateNumbers, extractExplicitDates, numberCandidateHint } from "./numbers.ts";
import { unsupportedEntitiesIn } from "./identity.ts";
import { payloadMaterialText, payloadNumberSourceText, type HarnessArticlePayload } from "./input.ts";
import {
  computeAttentionScore, HARNESS_WEIGHT_VERSION, validateDimensionsObject, weightsForItemType, type HarnessDimensions,
} from "./scoring.ts";

export interface FieldError {
  field: string;
  code: string;
  message: string;
  hint?: string;
}

export interface HarnessFact {
  title: string;
  titleEn: string | null;
  subject: string | null;
  action: string | null;
  object: string | null;
  occurredAt: string | null;
  evidence: string | null;
  conditions: Array<{ text: string; quote: string }>;
}

export interface TranslationFallback {
  fields: string[];
  reason: string;
}

export interface NumberWarning {
  field: string;
  token: string;
  candidates: string[];
}

export interface LengthTruncation {
  field: string;
  originalWidth: number;
  truncatedWidth: number;
  hardLimit: number;
}

export interface HarnessNormalizedAnalysis {
  articleId: string;
  revision: number;
  attentionScore: number;
  dimensions: HarnessDimensions;
  scoreWeights: { version: string; itemType: string; weights: Record<keyof HarnessDimensions, number> };
  itemType: string;
  category: string;
  subtype: string;
  platforms: string[];
  topics: string[];
  tags: string[];
  subjects: string[];
  scope: "single" | "composite" | "unknown";
  fact: HarnessFact | null;
  authorRole: string;
  titleZh: string;
  summaryZh: string;
  titleEn: string | null;
  summaryEn: string | null;
  reasonZh: string | null;
  reasonEn: string | null;
  identityGuard: {
    outcome: "pass" | "fallback";
    unsupportedTitleEntityIds: string[];
    unsupportedSummaryEntityIds: string[];
    unsupportedTitleEnEntityIds?: string[];
    unsupportedSummaryEnEntityIds?: string[];
  };
  warnings: string[];
  numberWarnings?: NumberWarning[];
  lengthTruncated?: LengthTruncation[];
  translationFallback?: TranslationFallback;
}

export interface ValidationOptions {
  /** Final attempt: clear failed English fields/reasons (fallback A) and safely truncate slightly-over summaryZh/fact.title. */
  finalizeFallback?: boolean;
}

export interface ValidationResult {
  ok: boolean;
  errors: FieldError[];
  warnings: string[];
  normalized?: HarnessNormalizedAnalysis;
}

const SUMMARY_SOFT_WIDTH = 190;
const SUMMARY_HARD_WIDTH = 250;
const SUMMARY_FALLBACK_WIDTH = 320;
const FACT_TITLE_SOFT_WIDTH = 30;
const FACT_TITLE_HARD_WIDTH = 42;
const FACT_TITLE_FALLBACK_WIDTH = 60;

const SUBTYPE_SET = new Set<string>(SUBTYPE_TAGS);
const PLATFORM_SET = new Set<string>(PLATFORM_TAGS);
const TOPIC_SET = new Set<string>(TOPIC_TAGS);
const ITEM_TYPE_SET = new Set<string>(ITEM_TYPES);
const AUTHOR_ROLES = new Set(["principal", "observer", "relayer"]);
const HAN = /\p{Script=Han}/u;
const LATIN = /[A-Za-z]/;

const ENTITY_ORDER = Object.keys(ENTITIES);
const ENTITY_INDEX = new Map(ENTITY_ORDER.map((id, i) => [id, i]));
const TOPIC_INDEX = new Map<string, number>(TOPIC_TAGS.map((t, i) => [t, i]));
const PLATFORM_INDEX = new Map<string, number>(PLATFORM_TAGS.map((p, i) => [p, i]));

const REQUIRED_KEYS = [
  "articleId", "revision", "scope", "fact", "itemType", "subtype", "dimensions",
  "platforms", "topics", "subjects", "authorRole",
  "titleZh", "summaryZh", "reasonZh", "titleEn", "summaryEn", "reasonEn",
] as const;
const REQUIRED_SET = new Set<string>(REQUIRED_KEYS);
const FACT_KEYS = ["title", "titleEn", "subject", "action", "object", "occurredAt", "evidence", "conditions"] as const;
const FACT_KEY_SET = new Set<string>(FACT_KEYS);

const canonicalTag = (raw: string): string => {
  const clean = raw.trim().replace(/^#/, "");
  return TAG_SYNONYMS[clean] ?? TAG_SYNONYMS[clean.toLowerCase()] ?? clean;
};

const len = (text: string) => Array.from(text).length;
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** CJK/full-width characters count as 1; ASCII and half-width katakana/punctuation count as 0.5. */
export function visualWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x7f || (code >= 0xff61 && code <= 0xff9f)) width += 0.5;
    else width += 1;
  }
  return width;
}

const fmtWidth = (w: number) => (Number.isInteger(w) ? String(w) : w.toFixed(1));

function isWordBoundarySafe(chars: string[], cutIndex: number): boolean {
  if (cutIndex <= 0 || cutIndex >= chars.length) return true;
  const prev = chars[cutIndex - 1]!;
  const next = chars[cutIndex]!;
  if (/[A-Za-z0-9._-]/.test(prev) && /[A-Za-z0-9._-]/.test(next)) return false;
  return true;
}

function balanceBookTitleMark(text: string): string {
  const opens = (text.match(/《/g) ?? []).length;
  const closes = (text.match(/》/g) ?? []).length;
  if (opens > closes) {
    const idx = text.lastIndexOf("《");
    if (idx > 0) return text.slice(0, idx).replace(/[，；、,:：\s]+$/u, "");
  }
  return text;
}

/**
 * Truncates text cleanly to at most `maxWidth` CJK visual width at a sentence/clause boundary.
 * Avoids splitting ASCII words/numbers or leaving an unclosed 《 title mark.
 */
export function safeTruncateByWidth(text: string, maxWidth: number, mode: "sentence" | "phrase"): string {
  const clean = text.trim().replace(/\s*\n+\s*/g, " ");
  if (visualWidth(clean) <= maxWidth) return clean;

  if (mode === "sentence") {
    const sentences = clean.match(/[^。！？!?]+[。！？!?]?/gu) ?? [clean];
    let acc = "";
    for (const sentence of sentences) {
      if (visualWidth(acc + sentence) > maxWidth) break;
      acc += sentence;
    }
    if (visualWidth(acc.trim()) >= Math.min(60, maxWidth * 0.4)) return acc.trim();

    const clauses = clean.match(/[^，；,;]+[，；,;]?/gu) ?? [clean];
    acc = "";
    for (const clause of clauses) {
      const candidate = (acc + clause).replace(/[，；,;]$/u, "") + "。";
      if (visualWidth(candidate) > maxWidth) break;
      acc += clause;
    }
    if (visualWidth(acc.trim()) >= Math.min(40, maxWidth * 0.3)) {
      return `${acc.replace(/[，；,;、\s]+$/u, "")}。`;
    }
  } else {
    const parts = clean.match(/[^。！？；，：—\-|｜]+[。！？；，：—\-|｜]?/gu) ?? [clean];
    let acc = "";
    for (const part of parts) {
      const stripped = (acc + part).replace(/[。！？；，：—\-|｜\s]+$/u, "");
      if (visualWidth(stripped) > maxWidth) break;
      acc += part;
    }
    const candidate = balanceBookTitleMark(acc.replace(/[。！？；，：—\-|｜\s]+$/u, ""));
    if (visualWidth(candidate) >= Math.min(14, maxWidth * 0.5)) return candidate;
  }

  // Fallback token-safe slice.
  const chars = Array.from(clean);
  const reserve = mode === "sentence" ? 1 : 0;
  let width = 0;
  let end = 0;
  for (let i = 0; i < chars.length; i += 1) {
    const w = visualWidth(chars[i]!);
    if (width + w > maxWidth - reserve) break;
    width += w;
    end = i + 1;
  }
  while (end > 1 && !isWordBoundarySafe(chars, end)) end -= 1;
  let out = chars.slice(0, end).join("").replace(/[，；、,:：\s]+$/u, "");
  out = balanceBookTitleMark(out);
  return mode === "sentence" ? `${out}。` : out;
}

/** Single authoritative taxonomy derivation for the v2 harness (no model-output category or tags). */
export function deriveHarnessTaxonomy(input: {
  subtype: string;
  platforms: readonly string[];
  topics: readonly string[];
  subjects: readonly string[];
  scope: "single" | "composite" | "unknown";
}): { category: string; subtype: string; platforms: string[]; topics: string[]; subjects: string[]; tags: string[] } {
  const category = SUBTYPE_TO_CATEGORY[input.subtype] ?? "";
  const sortedSubjects = [...new Set(input.subjects)].sort((a, b) => (ENTITY_INDEX.get(a) ?? 999) - (ENTITY_INDEX.get(b) ?? 999));
  const sortedTopics = [...new Set(input.topics)].sort((a, b) => (TOPIC_INDEX.get(a) ?? 999) - (TOPIC_INDEX.get(b) ?? 999));
  const sortedPlatforms = [...new Set(input.platforms)].sort((a, b) => (PLATFORM_INDEX.get(a) ?? 999) - (PLATFORM_INDEX.get(b) ?? 999));
  const resolved = resolveTaxonomy({
    category,
    subtype: input.subtype,
    platforms: sortedPlatforms,
    topics: sortedTopics,
    subjects: sortedSubjects,
    scope: input.scope,
  });
  const effectiveCategory = resolved.category ?? category;
  const filteredTopics = sortedTopics
    .filter((t) => !(t === "附带优惠" && effectiveCategory === "deals") && !(t === "硬件外设" && effectiveCategory === "hardware"))
    .slice(0, 2);
  return {
    category: effectiveCategory,
    subtype: input.subtype,
    platforms: sortedPlatforms.slice(0, 2),
    topics: filteredTopics,
    subjects: resolved.subjects,
    tags: resolved.tags,
  };
}

function normalizeQuoteText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
    .replace(/[\u2010-\u2014\u2212]/g, "-")
    .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, " ")
    .replace(/[ \t]+/g, " ");
}

function groundingText(payload: HarnessArticlePayload): string {
  return normalizeQuoteText(payloadMaterialText(payload));
}

function quoteFound(material: string, quote: string): boolean {
  const needle = normalizeQuoteText(quote).trim();
  return needle.length > 0 && material.includes(needle);
}

function entitySubjectId(raw: string): string | null {
  const normalized = raw.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, "");
  if (!normalized) return null;
  for (const [id, entity] of Object.entries(ENTITIES)) {
    const names = [id, entity.name, ...(entity.orgNames ?? []), ...(entity.displayTag ? [entity.displayTag] : [])];
    if (names.some((name) => name.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, "") === normalized)) return id;
  }
  return null;
}

/** Validate + normalize a v2 submit_analysis payload against the active article payload. */
export function validateSubmission(payload: HarnessArticlePayload, rawArgs: unknown, options: ValidationOptions = {}): ValidationResult {
  const errors: FieldError[] = [];
  const warnings: string[] = [];
  const lengthTruncated: LengthTruncation[] = [];
  const addError = (field: string, code: string, message: string, hint?: string) => {
    errors.push({ field, code, message, hint: hint ?? "" });
  };
  if (!isObject(rawArgs)) {
    return { ok: false, errors: [{ field: "", code: "schema_invalid", message: "submit_analysis 参数必须是 JSON 对象", hint: "按 submit_analysis 参数 schema 传 JSON 对象。" }], warnings };
  }
  const args = rawArgs;

  // Active article identity first.
  const articleId = typeof args.articleId === "string" ? args.articleId : null;
  const revision = typeof args.revision === "number" && Number.isInteger(args.revision) ? args.revision : null;
  if (articleId !== payload.articleId || revision !== payload.revision) {
    addError(
      articleId !== payload.articleId ? "articleId" : "revision",
      "wrong_article",
      `提交的文章与当前活动文章不一致：期望 articleId=${payload.articleId} revision=${payload.revision}`,
      `请只提交当前活动文章（articleId=${payload.articleId}，revision=${payload.revision}）。`,
    );
  }

  for (const key of REQUIRED_KEYS) {
    if (!(key in args)) addError(key, "missing_field", `缺少必填字段 ${key}`, "按 submit_analysis 参数 schema 补全该字段。");
  }
  for (const key of Object.keys(args)) {
    if (!REQUIRED_SET.has(key)) addError(key, "schema_invalid", `不认识的字段 ${key}`, "只使用 submit_analysis schema 中列出的字段（请勿输出 category、tags、attentionScore）。");
  }

  // Basic enums.
  const itemType = typeof args.itemType === "string" && ITEM_TYPE_SET.has(args.itemType) ? args.itemType : null;
  if ("itemType" in args && !itemType) addError("itemType", "invalid_taxonomy", `itemType 不在允许值中：${String(args.itemType)}`, `允许值：${ITEM_TYPES.join("、")}`);

  const authorRole = typeof args.authorRole === "string" && AUTHOR_ROLES.has(args.authorRole) ? args.authorRole : null;
  if ("authorRole" in args && !authorRole) addError("authorRole", "invalid_taxonomy", `authorRole 不在允许值中：${String(args.authorRole)}`, "允许值：principal、observer、relayer");

  const scope = args.scope === "single" || args.scope === "composite" || args.scope === "unknown" ? args.scope : null;
  if ("scope" in args && !scope) addError("scope", "schema_invalid", `scope 不在允许值中：${String(args.scope)}`, "允许值：single、composite、unknown");

  // Dimensions -> deterministic score computation.
  let dimensions: HarnessDimensions | null = null;
  if ("dimensions" in args) {
    const dimCheck = validateDimensionsObject(args.dimensions, "dimensions");
    if (dimCheck.ok) dimensions = dimCheck.dimensions;
    else for (const err of dimCheck.errors) addError(err.field, err.code, err.message, err.hint);
  }
  const attentionScore = itemType && dimensions ? computeAttentionScore(itemType, dimensions) : null;
  const weights = itemType ? weightsForItemType(itemType) : null;

  // Subtype -> unique category derivation.
  let subtype: string | null = null;
  if (typeof args.subtype === "string" && args.subtype.trim()) {
    const rawSubtype = args.subtype.trim();
    const canonical = canonicalTag(rawSubtype);
    if (SUBTYPE_SET.has(canonical)) {
      subtype = canonical;
      if (canonical !== rawSubtype) warnings.push(`subtype 已按词表归一化：${rawSubtype} → ${canonical}`);
    } else {
      addError("subtype", "invalid_taxonomy", `subtype 不在允许值中：${rawSubtype}`, `允许值：${SUBTYPE_TAGS.join("、")}`);
    }
  } else if ("subtype" in args) {
    addError("subtype", "invalid_taxonomy", "subtype 必须是非空字符串", `允许值：${SUBTYPE_TAGS.join("、")}`);
  }
  const derivedCategory = subtype ? (SUBTYPE_TO_CATEGORY[subtype] ?? null) : null;

  // platforms / topics / subjects.
  const normalizeList = (field: "platforms" | "topics" | "subjects", max: number): string[] => {
    if (!(field in args)) return [];
    const raw = args[field];
    if (!Array.isArray(raw)) {
      addError(field, "schema_invalid", `${field} 必须是数组`);
      return [];
    }
    if (raw.length > max) addError(field, "length_exceeded", `${field} 最多 ${max} 项，收到 ${raw.length} 项`);
    const out: string[] = [];
    for (let i = 0; i < raw.length; i += 1) {
      const value = raw[i];
      const path = `${field}[${i}]`;
      if (typeof value !== "string") {
        addError(path, "schema_invalid", `${path} 必须是字符串`);
        continue;
      }
      if (field === "platforms") {
        const canonical = canonicalTag(value);
        if (!PLATFORM_SET.has(canonical)) {
          addError(path, "invalid_taxonomy", `平台不在允许值中：${value}`, `platforms 只填设备形态：${PLATFORM_TAGS.join("、")}；品牌填 subjects`);
          continue;
        }
        if (canonical !== value.trim()) warnings.push(`platforms 已归一化：${value.trim()} → ${canonical}`);
        if (out.includes(canonical)) warnings.push(`platforms 去重：${canonical}`);
        else out.push(canonical);
      } else if (field === "topics") {
        let canonical: string | null = canonicalTag(value);
        if (canonical === "折扣促销") canonical = derivedCategory === "deals" ? null : "附带优惠";
        else if (canonical === "硬件新品") canonical = derivedCategory === "hardware" ? null : "硬件外设";
        if (canonical === null) {
          warnings.push(`topics 中“${value.trim()}”与主分类重复，已省略`);
          continue;
        }
        if (!TOPIC_SET.has(canonical)) {
          addError(path, "invalid_taxonomy", `题材标签不在允许值中：${value}`, `topics 允许值：${TOPIC_TAGS.join("、")}`);
          continue;
        }
        if (canonical !== value.trim()) warnings.push(`topics 已归一化：${value.trim()} → ${canonical}`);
        if (out.includes(canonical)) warnings.push(`topics 去重：${canonical}`);
        else out.push(canonical);
      } else {
        if (value.trim().length > 20) addError(path, "length_exceeded", "主体最长 20 字符");
        const id = entitySubjectId(value);
        if (!id) {
          addError(path, "invalid_taxonomy", `subjects 不在允许值中：${value}`, `subjects 使用主体 id：${Object.keys(ENTITIES).join("、")}`);
          continue;
        }
        if (id !== value.trim()) warnings.push(`subjects 已归一化：${value.trim()} → ${id}`);
        if (out.includes(id)) warnings.push(`subjects 去重：${id}`);
        else out.push(id);
      }
    }
    return out;
  };
  const platforms = normalizeList("platforms", 2);
  const topics = normalizeList("topics", 2);
  const rawSubjects = normalizeList("subjects", 2);

  // Subject identity guard.
  const allowed = new Set(payload.hints.matchedEntityIds);
  for (let i = 0; i < rawSubjects.length; i += 1) {
    if (!allowed.has(rawSubjects[i]!)) {
      addError(`subjects[${i}]`, "entity_not_in_source", `主体 ${rawSubjects[i]} 未在输入材料中以机构/品牌名出现`, `输入材料匹配到的主体：${[...allowed].join("、") || "（无）"}`);
    }
  }

  const derived = subtype && scope
    ? deriveHarnessTaxonomy({ subtype, platforms, topics, subjects: rawSubjects, scope })
    : { category: derivedCategory ?? "", subtype: subtype ?? "", platforms, topics, subjects: rawSubjects, tags: [] };
  if (rawSubjects.length > derived.subjects.length) {
    warnings.push(`subjects 超出 scope 上限，已保留：${derived.subjects.join("、") || "（空）"}`);
  }

  // Fact frame.
  const material = groundingText(payload);
  const explicitDates = extractExplicitDates(material);
  let fact: HarnessFact | null = null;
  if (scope && scope !== "single") {
    if ("fact" in args && args.fact !== null) addError("fact", "scope_fact_conflict", `scope=${scope} 时 fact 必须为 null`);
  } else if (scope === "single" && "fact" in args && args.fact !== null) {
    const rawFact = args.fact;
    if (!isObject(rawFact)) {
      addError("fact", "schema_invalid", "fact 必须是对象或 null");
    } else {
      for (const key of Object.keys(rawFact)) if (!FACT_KEY_SET.has(key)) addError(`fact.${key}`, "schema_invalid", `fact 不认识的字段 ${key}`);
      for (const key of FACT_KEYS) if (!(key in rawFact)) addError(`fact.${key}`, "missing_field", `fact 缺少必填字段 ${key}`);
      const optString = (key: string, max: number): string | null => {
        if (!(key in rawFact)) return null;
        const value = rawFact[key];
        if (value === null) return null;
        if (typeof value !== "string") {
          addError(`fact.${key}`, "schema_invalid", `fact.${key} 必须是字符串或 null`);
          return null;
        }
        if (len(value) > max) addError(`fact.${key}`, "length_exceeded", `fact.${key} 最长 ${max} 字符，收到 ${len(value)} 字符`);
        return value.trim();
      };
      let title = "";
      if ("title" in rawFact) {
        if (typeof rawFact.title !== "string") {
          addError("fact.title", "schema_invalid", "fact.title 必须是字符串");
        } else {
          title = rawFact.title.trim();
          const w = visualWidth(title);
          if (w > FACT_TITLE_HARD_WIDTH) {
            if (options.finalizeFallback && w <= FACT_TITLE_FALLBACK_WIDTH) {
              const truncated = safeTruncateByWidth(title, FACT_TITLE_HARD_WIDTH, "phrase");
              const tw = visualWidth(truncated);
              if (truncated && tw <= FACT_TITLE_HARD_WIDTH) {
                lengthTruncated.push({ field: "fact.title", originalWidth: w, truncatedWidth: tw, hardLimit: FACT_TITLE_HARD_WIDTH });
                warnings.push(`fact.title 超出硬顶 ${FACT_TITLE_HARD_WIDTH} 视觉宽（原 ${fmtWidth(w)}），已安全裁剪至 ${fmtWidth(tw)}`);
                title = truncated;
              } else {
                const excess = w - FACT_TITLE_HARD_WIDTH;
                addError(
                  "fact.title",
                  "length_exceeded",
                  `fact.title 视觉宽度 ${fmtWidth(w)}，超出硬限 ${FACT_TITLE_HARD_WIDTH}（超出 ${fmtWidth(excess)}）`,
                  `请删减约 ${Math.ceil(excess)} 个汉字（或 ${Math.ceil(excess * 2)} 个英文字符），目标 ≤${FACT_TITLE_HARD_WIDTH} 视觉宽（建议 ≤${FACT_TITLE_SOFT_WIDTH}）。`,
                );
              }
            } else {
              const excess = w - FACT_TITLE_HARD_WIDTH;
              addError(
                "fact.title",
                "length_exceeded",
                `fact.title 视觉宽度 ${fmtWidth(w)}，超出硬限 ${FACT_TITLE_HARD_WIDTH}（超出 ${fmtWidth(excess)}）`,
                `请删减约 ${Math.ceil(excess)} 个汉字（或 ${Math.ceil(excess * 2)} 个英文字符），目标 ≤${FACT_TITLE_HARD_WIDTH} 视觉宽（建议 ≤${FACT_TITLE_SOFT_WIDTH}）。`,
              );
            }
          } else if (w > FACT_TITLE_SOFT_WIDTH) {
            warnings.push(`fact.title 视觉宽度 ${fmtWidth(w)}，略超建议值 ${FACT_TITLE_SOFT_WIDTH}（未超硬限 ${FACT_TITLE_HARD_WIDTH}，已放行）`);
          }
        }
      }
      const titleEn = optString("titleEn", 140);
      const subject = optString("subject", 80);
      const action = optString("action", 80);
      const object = optString("object", 160);
      const evidence = optString("evidence", 600);
      if (evidence !== null) {
        if (!evidence) addError("fact.evidence", "schema_invalid", "fact.evidence 不能为空字符串；找不到逐字原文请给 null");
        else if (!quoteFound(material, evidence)) {
          addError("fact.evidence", "quote_not_found", "fact.evidence 必须逐字出现在所给材料（标题/正文/原帖/引用）中", "请直接复制材料原文原句（可去首尾空白），不得改写、翻译或拼接。");
        }
      }
      let occurredAt: string | null = null;
      if ("occurredAt" in rawFact && rawFact.occurredAt !== null) {
        if (typeof rawFact.occurredAt !== "string") {
          addError("fact.occurredAt", "invalid_date", "fact.occurredAt 必须是 YYYY-MM-DD 字符串或 null");
        } else {
          const value = rawFact.occurredAt.trim();
          if (!isValidDate(value)) {
            addError("fact.occurredAt", "invalid_date", `fact.occurredAt 必须是有效日期 YYYY-MM-DD，收到 ${value}`, "无明确时间点就给 null。");
          } else {
            const valueYear = Number(value.slice(0, 4));
            if (valueYear < 1970 && !explicitDates.includes(value)) {
              addError("fact.occurredAt", "invalid_date", `fact.occurredAt ${value} 年份过早且无材料依据`, "请核对年份或给 null。");
            } else if (payload.publishedAt) {
              const publishedDay = beijingDate(payload.publishedAt);
              const maxAllowed = addDays(publishedDay, 1);
              const publishedYear = Number(publishedDay.slice(0, 4));
              const recentCrossYearFloor = addDays(publishedDay, -14);
              const yearMentioned = new RegExp(`(?<!\\d)${valueYear}(?!\\d)`).test(material);
              if (value > maxAllowed) {
                addError(
                  "fact.occurredAt",
                  "invalid_date",
                  `fact.occurredAt ${value} 晚于来源发布日 ${publishedDay}（容错至 ${maxAllowed}），纯未来预定日不算已发生日`,
                  "可按发布日或相对时间推算已发生日；无时间点请给 null。",
                );
              } else if (valueYear < publishedYear && value < recentCrossYearFloor && !explicitDates.includes(value) && !yearMentioned) {
                addError(
                  "fact.occurredAt",
                  "invalid_date",
                  `fact.occurredAt ${value} 早于发布年份 ${publishedYear} 且材料中无该年份依据`,
                  explicitDates.length ? `材料显式完整日期：${explicitDates.join("、")}` : "请核对年份，或给 null。",
                );
              } else {
                occurredAt = value;
              }
            } else {
              occurredAt = value;
            }
          }
        }
      }
      const conditions: Array<{ text: string; quote: string }> = [];
      if ("conditions" in rawFact) {
        if (!Array.isArray(rawFact.conditions)) addError("fact.conditions", "schema_invalid", "fact.conditions 必须是数组");
        else {
          if (rawFact.conditions.length > 4) addError("fact.conditions", "length_exceeded", `fact.conditions 最多 4 条，收到 ${rawFact.conditions.length} 条`);
          for (let i = 0; i < rawFact.conditions.length && i < 4; i += 1) {
            const item = rawFact.conditions[i];
            const path = `fact.conditions[${i}]`;
            if (!isObject(item)) {
              addError(path, "schema_invalid", `${path} 必须是对象 {quote}`);
              continue;
            }
            for (const key of Object.keys(item)) if (key !== "quote") addError(`${path}.${key}`, "schema_invalid", `${path} 只允许 quote 字段`);
            if (!("quote" in item)) {
              addError(`${path}.quote`, "missing_field", `${path} 缺少必填字段 quote`);
              continue;
            }
            if (typeof item.quote !== "string") {
              addError(`${path}.quote`, "schema_invalid", `${path}.quote 必须是字符串`);
              continue;
            }
            if (len(item.quote) > 400) addError(`${path}.quote`, "length_exceeded", `${path}.quote 最长 400 字符，收到 ${len(item.quote)} 字符`);
            const quote = item.quote.trim();
            if (!quote) {
              addError(`${path}.quote`, "quote_not_found", `${path}.quote 不能为空`);
              continue;
            }
            if (!quoteFound(material, quote)) {
              addError(`${path}.quote`, "quote_not_found", `${path}.quote 必须逐字出现在所给材料（标题/正文/原帖/引用）中`, "请直接复制材料原文原句（可去首尾空白），不得改写、翻译或拼接。");
              continue;
            }
            conditions.push({ text: quote, quote });
          }
        }
      }
      fact = { title, titleEn, subject, action, object, occurredAt, evidence: evidence ? evidence : null, conditions };
    }
  }

  // Copy fields: read, trim, then deterministic local wording repair on Chinese copy.
  const readCopy = (field: string, kind: "titleZh" | "summaryZh" | "titleEn" | "summaryEn" | "reasonZh" | "reasonEn"): string | null => {
    if (!(field in args)) return null;
    const value = args[field];
    if (typeof value !== "string") {
      addError(field, "schema_invalid", `${field} 必须是字符串`);
      return null;
    }
    if (kind === "titleZh" || kind === "titleEn") return collapseWhitespace(value);
    return value.trim();
  };
  let titleZh = readCopy("titleZh", "titleZh");
  let summaryZh = readCopy("summaryZh", "summaryZh");
  let titleEn = readCopy("titleEn", "titleEn");
  let summaryEn = readCopy("summaryEn", "summaryEn");
  let reasonZh = readCopy("reasonZh", "reasonZh");
  let reasonEn = readCopy("reasonEn", "reasonEn");

  const copyProblems = {
    titleZh: wordingProblems({ titleZh: titleZh ?? "", summaryZh: "", reasonZh: null }),
    summaryZh: wordingProblems({ titleZh: "", summaryZh: summaryZh ?? "", reasonZh: null }),
    reasonZh: wordingProblems({ titleZh: "", summaryZh: "", reasonZh: reasonZh || null }),
  };
  if (copyProblems.titleZh.length || copyProblems.summaryZh.length || copyProblems.reasonZh.length) {
    const mended = mendWordingLocally({ titleZh: titleZh ?? "", summaryZh: summaryZh ?? "", reasonZh: reasonZh || null });
    const changedTitle = titleZh !== null && mended.titleZh !== titleZh;
    const changedSummary = summaryZh !== null && mended.summaryZh !== summaryZh;
    const changedReason = reasonZh !== null && mended.reasonZh !== (reasonZh || null);
    if (changedTitle) titleZh = mended.titleZh;
    if (changedSummary) summaryZh = mended.summaryZh;
    if (changedReason) reasonZh = mended.reasonZh ?? "";
    if (changedTitle || changedSummary || changedReason) {
      warnings.push(`wording 已按本站用词规则本地替换：${[changedTitle && "titleZh", changedSummary && "summaryZh", changedReason && "reasonZh"].filter(Boolean).join("、")}`);
    }
  }

  // Language and length checks.
  if ("titleZh" in args && titleZh !== null) {
    if (!titleZh) addError("titleZh", "missing_field", "titleZh 不能为空，且必须含中文");
    else if (!HAN.test(titleZh)) addError("titleZh", "non_chinese", "titleZh 必须包含中文，不能原样回填外文", "请按编辑规范翻译成中文标题。");
    if (len(titleZh) > 200) addError("titleZh", "length_exceeded", `titleZh 最长 200 字，收到 ${len(titleZh)} 字`);
  }
  if ("summaryZh" in args && summaryZh !== null) {
    if (!summaryZh) addError("summaryZh", "missing_field", "summaryZh 不能为空，且必须含中文");
    else if (!HAN.test(summaryZh)) addError("summaryZh", "non_chinese", "summaryZh 必须包含中文，不能原样回填外文", "请按编辑规范翻译成中文摘要。");
    else {
      const w = visualWidth(summaryZh);
      if (w > SUMMARY_HARD_WIDTH) {
        if (options.finalizeFallback && w <= SUMMARY_FALLBACK_WIDTH) {
          const truncated = safeTruncateByWidth(summaryZh, SUMMARY_HARD_WIDTH, "sentence");
          const tw = visualWidth(truncated);
          if (truncated && HAN.test(truncated) && tw <= SUMMARY_HARD_WIDTH) {
            lengthTruncated.push({ field: "summaryZh", originalWidth: w, truncatedWidth: tw, hardLimit: SUMMARY_HARD_WIDTH });
            warnings.push(`summaryZh 超出硬顶 ${SUMMARY_HARD_WIDTH} 视觉宽（原 ${fmtWidth(w)}），已在句界安全裁剪至 ${fmtWidth(tw)}`);
            summaryZh = truncated;
          } else {
            const excess = w - SUMMARY_HARD_WIDTH;
            addError(
              "summaryZh",
              "length_exceeded",
              `summaryZh 视觉宽度 ${fmtWidth(w)}，超出硬限 ${SUMMARY_HARD_WIDTH}（超出 ${fmtWidth(excess)}）`,
              `请删减约 ${Math.ceil(excess)} 个汉字（或 ${Math.ceil(excess * 2)} 个英文字符），目标 ≤${SUMMARY_HARD_WIDTH} 视觉宽（建议 ≤${SUMMARY_SOFT_WIDTH}）。`,
            );
          }
        } else {
          const excess = w - SUMMARY_HARD_WIDTH;
          addError(
            "summaryZh",
            "length_exceeded",
            `summaryZh 视觉宽度 ${fmtWidth(w)}，超出硬限 ${SUMMARY_HARD_WIDTH}（超出 ${fmtWidth(excess)}）`,
            `请删减约 ${Math.ceil(excess)} 个汉字（或 ${Math.ceil(excess * 2)} 个英文字符），目标 ≤${SUMMARY_HARD_WIDTH} 视觉宽（建议 ≤${SUMMARY_SOFT_WIDTH}）。`,
          );
        }
      } else if (w > SUMMARY_SOFT_WIDTH) {
        warnings.push(`summaryZh 视觉宽度 ${fmtWidth(w)}，略超建议值 ${SUMMARY_SOFT_WIDTH}（未超硬限 ${SUMMARY_HARD_WIDTH}，已放行）`);
      }
    }
  }

  const checkEn = (field: "titleEn" | "summaryEn", value: string | null, max: number) => {
    if (!(field in args) || value === null) return;
    if (!value) addError(field, "missing_field", `${field} 不能为空`);
    else if (!LATIN.test(value) || HAN.test(value)) addError(field, "unsupported_language", `${field} 必须是英文（含拉丁字母且不要中文）`, "请用英文写标题/摘要，保留官方英文名与关键数字。");
    if (len(value) > max) addError(field, "length_exceeded", `${field} 最长 ${max} 字符，收到 ${len(value)} 字符`);
  };
  checkEn("titleEn", titleEn, 260);
  checkEn("summaryEn", summaryEn, 4000);
  if ("reasonZh" in args && reasonZh !== null && reasonZh.length) {
    if (!HAN.test(reasonZh)) addError("reasonZh", "non_chinese", "reasonZh 必须含中文", "没有可说的阅读价值就给空字符串。");
    if (len(reasonZh) > 400) addError("reasonZh", "length_exceeded", `reasonZh 最长 400 字，收到 ${len(reasonZh)} 字`);
  }
  if ("reasonEn" in args && reasonEn !== null && reasonEn.length) {
    if (!LATIN.test(reasonEn) || HAN.test(reasonEn)) addError("reasonEn", "unsupported_language", "reasonEn 必须是英文（含拉丁字母且不要中文）");
    if (len(reasonEn) > 500) addError("reasonEn", "length_exceeded", `reasonEn 最长 500 字符，收到 ${len(reasonEn)} 字符`);
  }

  // Wording list check.
  const remainingWording: Array<[string, string]> = [
    ["titleZh", titleZh ?? ""],
    ["summaryZh", summaryZh ?? ""],
    ["reasonZh", reasonZh ?? ""],
  ];
  for (const [field, text] of remainingWording) {
    if (!text) continue;
    const problems = wordingProblems({ titleZh: field === "titleZh" ? text : "", summaryZh: field === "summaryZh" ? text : "", reasonZh: field === "reasonZh" ? text : null });
    if (problems.length) {
      addError(field, "banned_wording", `${field} 含本站不用的措辞：${problems.slice(0, 3).join("；")}`, "按问题提示改写；仍无法安全替换的禁用词请删去或换成具体事实。");
    }
  }

  // Tiered number verification.
  const numberSource = [payloadNumberSourceText(payload)];
  const copyFields: Array<{ field: string; text: string | null | undefined }> = [
    { field: "titleZh", text: titleZh }, { field: "summaryZh", text: summaryZh },
    { field: "titleEn", text: titleEn }, { field: "summaryEn", text: summaryEn },
    { field: "reasonZh", text: reasonZh }, { field: "reasonEn", text: reasonEn },
  ];
  const numberFields: Array<{ field: string; text: string | null | undefined }> = [
    ...copyFields,
    ...(fact ? [
      { field: "fact.title", text: fact.title }, { field: "fact.titleEn", text: fact.titleEn },
      { field: "fact.subject", text: fact.subject }, { field: "fact.action", text: fact.action },
      { field: "fact.object", text: fact.object },
    ] : []),
  ];
  const numberEval = evaluateNumbers(numberFields, numberSource);
  for (const violation of numberEval.hard) {
    const candidates = violation.candidates.length ? violation.candidates.join("、") : numberCandidateHint(numberSource);
    const fieldLabel = violation.field.startsWith("fact.")
      ? "fact 字段"
      : violation.field === "titleZh" || violation.field === "summaryZh" || violation.field === "reasonZh" ? "中文字段" : "英文字段";
    addError(
      violation.field,
      "number_not_in_source",
      `${fieldLabel} ${violation.field} 中的数字“${violation.token.raw}”在输入材料中找不到等价数字；材料数字候选：${candidates}`,
      "只使用材料中的数字（支持千分位、万/亿/千/百/两/半、k/m/b、英文数词与时间换算），或删去该编造数字。",
    );
  }
  const numberWarnings: NumberWarning[] = [];
  for (const violation of numberEval.soft) {
    const candidates = violation.candidates.length ? violation.candidates : [];
    numberWarnings.push({ field: violation.field, token: violation.token.raw, candidates });
    warnings.push(`number_tier2_soft：${violation.field} 中的量词数词“${violation.token.raw}”未在源文直接命中（已放行，仅供监测）`);
  }

  // Identity guard.
  const identityUnsupported: Record<string, string[]> = {};
  const identityFields: Array<[string, string | null]> = [
    ["titleZh", titleZh], ["summaryZh", summaryZh], ["titleEn", titleEn], ["summaryEn", summaryEn],
    ["reasonZh", reasonZh], ["reasonEn", reasonEn],
    ...(fact ? [
      ["fact.title", fact.title], ["fact.titleEn", fact.titleEn], ["fact.subject", fact.subject],
      ["fact.action", fact.action], ["fact.object", fact.object],
    ] as Array<[string, string | null]> : []),
  ];
  for (const [field, text] of identityFields) {
    if (!text) continue;
    const unsupported = unsupportedEntitiesIn(text, [...allowed]);
    if (unsupported.length) {
      identityUnsupported[field] = unsupported;
      for (const id of unsupported) {
        const name = ENTITIES[id]?.name ?? id;
        addError(field, "entity_not_in_source", `${field} 提到的主体「${name}」未在输入材料中以机构/品牌名出现`, `输入材料匹配到的主体：${[...allowed].join("、") || "（无）"}；不得把游戏名当作公司主体。`);
      }
    }
  }

  // Finalize: fallback A clears failed English fields and optional reasons.
  let translationFallback: TranslationFallback | undefined;
  let remainingErrors = errors;
  let finalTitleEn: string | null = titleEn && titleEn.length ? titleEn : null;
  let finalSummaryEn: string | null = summaryEn && summaryEn.length ? summaryEn : null;
  let finalReasonZh: string | null = reasonZh && reasonZh.length ? reasonZh : null;
  let finalReasonEn: string | null = reasonEn && reasonEn.length ? reasonEn : null;
  if (options.finalizeFallback && errors.length) {
    const enFields = new Set(["titleEn", "summaryEn"]);
    const reasonFields = new Set(["reasonZh", "reasonEn"]);
    const clearedEn = [...new Set(errors.filter((e) => enFields.has(e.field)).map((e) => e.field))];
    const droppedReason = [...new Set(errors.filter((e) => reasonFields.has(e.field)).map((e) => e.field))];
    remainingErrors = errors.filter((e) => !enFields.has(e.field) && !reasonFields.has(e.field));
    if (!remainingErrors.length) {
      if (clearedEn.includes("titleEn")) finalTitleEn = null;
      if (clearedEn.includes("summaryEn")) finalSummaryEn = null;
      if (droppedReason.includes("reasonZh")) finalReasonZh = null;
      if (droppedReason.includes("reasonEn")) finalReasonEn = null;
      if (clearedEn.length) {
        const reason = errors
          .filter((e) => enFields.has(e.field))
          .slice(0, 4)
          .map((e) => `${e.field}: ${e.code}`)
          .join("; ");
        translationFallback = { fields: clearedEn, reason: `英文字段校验失败，已留空保留中文：${reason}` };
        warnings.push(`translationFallback：已清空 ${clearedEn.join("、")}，保留中文字段`);
      }
      if (droppedReason.length) warnings.push(`${droppedReason.join("、")} 校验未通过，已留空`);
    }
  }
  if (remainingErrors.length) return { ok: false, errors: remainingErrors, warnings };

  const normalized: HarnessNormalizedAnalysis = {
    articleId: payload.articleId,
    revision: payload.revision,
    attentionScore: attentionScore!,
    dimensions: dimensions!,
    scoreWeights: { version: HARNESS_WEIGHT_VERSION, itemType: itemType!, weights: weights! },
    itemType: itemType!,
    category: derived.category,
    subtype: derived.subtype,
    platforms: derived.platforms,
    topics: derived.topics,
    tags: derived.tags,
    subjects: derived.subjects,
    scope: scope!,
    fact,
    authorRole: authorRole!,
    titleZh: titleZh ?? "",
    summaryZh: summaryZh ?? "",
    titleEn: finalTitleEn,
    summaryEn: finalSummaryEn,
    reasonZh: finalReasonZh,
    reasonEn: finalReasonEn,
    identityGuard: {
      outcome: Object.keys(identityUnsupported).length ? "fallback" : "pass",
      unsupportedTitleEntityIds: identityUnsupported.titleZh ?? [],
      unsupportedSummaryEntityIds: identityUnsupported.summaryZh ?? [],
      ...(identityUnsupported.titleEn?.length ? { unsupportedTitleEnEntityIds: identityUnsupported.titleEn } : {}),
      ...(identityUnsupported.summaryEn?.length ? { unsupportedSummaryEnEntityIds: identityUnsupported.summaryEn } : {}),
    },
    warnings: [...warnings],
    ...(numberWarnings.length ? { numberWarnings } : {}),
    ...(lengthTruncated.length ? { lengthTruncated } : {}),
    ...(translationFallback ? { translationFallback } : {}),
  };
  return { ok: true, errors: [], warnings, normalized };
}
