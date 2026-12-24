// Deterministic validation and normalization of one submit_analysis call: schema/types/required/length,
// Chinese/English language requirements, taxonomy enums and derived tags/subjects, number equivalence,
// tightened organisation/brand identity, verbatim quote grounding, explicit-date occurredAt, wording
// rules. Validation errors go back to the model for at most two repairs; on the final attempt English
// fields may be cleared (fallback A) while a failed Chinese key field still fails the article.
import {
  CATEGORIES, DEFAULT_SUBTYPE_BY_CATEGORY, ENTITIES, ENTITY_TAGS, ITEM_TYPES, PLATFORM_TAGS, STRONG_SUBTYPE_OVERRIDES,
  SUBTYPE_TAGS, SUBTYPE_TO_CATEGORY, TAG_SYNONYMS, TOPIC_TAGS,
} from "@gamesnews/industry/taxonomy";
import { beijingDate } from "@gamesnews/contracts/time";
import { resolveTaxonomy } from "../vocabulary.ts";
import { mendWordingLocally, wordingProblems } from "../wording.ts";
import { collapseWhitespace } from "../../lib/text.ts";
import { extractExplicitDates, numberCandidateHint, numberViolations } from "./numbers.ts";
import { unsupportedEntitiesIn } from "./identity.ts";
import { payloadMaterialText, payloadNumberSourceText, type HarnessArticlePayload } from "./input.ts";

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

export interface HarnessNormalizedAnalysis {
  articleId: string;
  revision: number;
  attentionScore: number;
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
  translationFallback?: TranslationFallback;
}

export interface ValidationOptions {
  /** Final attempt: clear failed English fields and optional reasons instead of returning their errors. */
  finalizeFallback?: boolean;
}

export interface ValidationResult {
  ok: boolean;
  errors: FieldError[];
  warnings: string[];
  normalized?: HarnessNormalizedAnalysis;
}

const CATEGORY_KEYS = CATEGORIES.map((c) => c.key);
const CATEGORY_SET = new Set<string>(CATEGORY_KEYS);
const SUBTYPE_SET = new Set<string>(SUBTYPE_TAGS);
const PLATFORM_SET = new Set<string>(PLATFORM_TAGS);
const TOPIC_SET = new Set<string>(TOPIC_TAGS);
const ITEM_TYPE_SET = new Set<string>(ITEM_TYPES);
const AUTHOR_ROLES = new Set(["principal", "observer", "relayer"]);
const TAG_VOCAB = new Set<string>([...SUBTYPE_TAGS, ...ENTITY_TAGS, ...TOPIC_TAGS, ...PLATFORM_TAGS]);
const HAN = /\p{Script=Han}/u;
const LATIN = /[A-Za-z]/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const REQUIRED_KEYS = [
  "articleId", "revision", "attentionScore", "itemType", "category", "subtype", "platforms", "topics", "tags",
  "subjects", "scope", "fact", "authorRole", "titleZh", "titleEn", "summaryZh", "summaryEn", "reasonZh", "reasonEn",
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

function groundingText(payload: HarnessArticlePayload): string {
  return payloadMaterialText(payload).replace(/\r\n?/g, "\n");
}

function quoteFound(material: string, quote: string): boolean {
  const needle = quote.replace(/\r\n?/g, "\n").trim();
  return needle.length > 0 && material.includes(needle);
}

function entityDisplayTag(raw: string): string | null {
  const normalized = raw.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, "");
  if (!normalized) return null;
  for (const [id, entity] of Object.entries(ENTITIES)) {
    const names = [id, entity.displayTag ?? "", entity.name, ...(entity.orgNames ?? [])].filter(Boolean);
    if (names.some((name) => name.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, "") === normalized)) return entity.displayTag ?? null;
  }
  return null;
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

/** Validate + normalize a submit_analysis payload against the active article payload. */
export function validateSubmission(payload: HarnessArticlePayload, rawArgs: unknown, options: ValidationOptions = {}): ValidationResult {
  const errors: FieldError[] = [];
  const warnings: string[] = [];
  const addError = (field: string, code: string, message: string, hint?: string) => {
    errors.push({ field, code, message, hint: hint ?? "" });
  };
  if (!isObject(rawArgs)) {
    return { ok: false, errors: [{ field: "", code: "schema_invalid", message: "submit_analysis 参数必须是 JSON 对象", hint: "按 submit_analysis 参数 schema 传 JSON 对象。" }], warnings };
  }
  const args = rawArgs;

  // Active article identity first: a model replying for another article must re-read the active one.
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
    if (!REQUIRED_SET.has(key)) addError(key, "schema_invalid", `不认识的字段 ${key}`, "只使用 submit_analysis schema 中列出的字段。");
  }

  // Basic enums / scalars.
  const attentionScore = typeof args.attentionScore === "number" && Number.isInteger(args.attentionScore) && args.attentionScore >= 0 && args.attentionScore <= 100
    ? args.attentionScore
    : null;
  if ("attentionScore" in args && attentionScore === null) addError("attentionScore", "schema_invalid", "attentionScore 必须是 0–100 的整数");

  const itemType = typeof args.itemType === "string" && ITEM_TYPE_SET.has(args.itemType) ? args.itemType : null;
  if ("itemType" in args && !itemType) addError("itemType", "invalid_taxonomy", `itemType 不在允许值中：${String(args.itemType)}`, `允许值：${ITEM_TYPES.join("、")}`);

  const authorRole = typeof args.authorRole === "string" && AUTHOR_ROLES.has(args.authorRole) ? args.authorRole : null;
  if ("authorRole" in args && !authorRole) addError("authorRole", "invalid_taxonomy", `authorRole 不在允许值中：${String(args.authorRole)}`, "允许值：principal、observer、relayer");

  const scope = args.scope === "single" || args.scope === "composite" || args.scope === "unknown" ? args.scope : null;
  if ("scope" in args && !scope) addError("scope", "schema_invalid", `scope 不在允许值中：${String(args.scope)}`, "允许值：single、composite、unknown");

  // Category / subtype + taxonomy resolution.
  let category = typeof args.category === "string" && CATEGORY_SET.has(args.category) ? args.category : null;
  if ("category" in args && !category) addError("category", "invalid_taxonomy", `category 不在允许值中：${String(args.category)}`, `允许值：${CATEGORY_KEYS.join("、")}`);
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
  if (category && subtype) {
    const owner = SUBTYPE_TO_CATEGORY[subtype];
    if (owner && owner !== category) {
      if (STRONG_SUBTYPE_OVERRIDES.has(subtype)) {
        const previous = category;
        category = owner;
        warnings.push(`category 已按强细分标签归一化：${previous} + ${subtype} → ${owner}`);
      } else {
        const previous = subtype;
        subtype = DEFAULT_SUBTYPE_BY_CATEGORY[category as keyof typeof DEFAULT_SUBTYPE_BY_CATEGORY] ?? subtype;
        warnings.push(`subtype 与 category 不匹配，已按分类默认值归一化：${previous} → ${subtype}`);
      }
    }
  } else if (category && !subtype) {
    subtype = DEFAULT_SUBTYPE_BY_CATEGORY[category as keyof typeof DEFAULT_SUBTYPE_BY_CATEGORY] ?? null;
  }

  // platforms / topics / tags / subjects.
  const normalizeList = (field: "platforms" | "topics" | "tags" | "subjects", max: number): string[] => {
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
      if (field === "tags" && len(value.trim()) > 20) addError(path, "length_exceeded", `标签最长 20 字符，收到 ${len(value.trim())} 字符`);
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
        if (canonical === "折扣促销") canonical = category === "deals" ? null : "附带优惠";
        else if (canonical === "硬件新品") canonical = category === "hardware" ? null : "硬件外设";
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
      } else if (field === "tags") {
        const clean = value.trim().replace(/^#/, "");
        let canonical = canonicalTag(clean);
        if (!TAG_VOCAB.has(canonical)) {
          const display = entityDisplayTag(clean);
          if (display) canonical = display;
        }
        if (!TAG_VOCAB.has(canonical)) {
          addError(path, "invalid_taxonomy", `标签不在本站词表中：${clean}`, `tags 从动作细分/主体显示/平台/题材标签中选择；也可留空由 taxonomy 派生。`);
          continue;
        }
        if (canonical !== clean) warnings.push(`tags 已按词表归一化：${clean} → ${canonical}`);
        if (out.includes(canonical)) warnings.push(`tags 去重：${canonical}`);
        else out.push(canonical);
      } else {
        if (value.trim().length > 20) addError(path, "length_exceeded", `主体最长 20 字符`);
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
  const rawTags = normalizeList("tags", 5);
  const rawSubjects = normalizeList("subjects", 2);

  // Subject identity guard: only organisations/brands named by the input are allowed.
  const allowed = new Set(payload.hints.matchedEntityIds);
  for (let i = 0; i < rawSubjects.length; i += 1) {
    if (!allowed.has(rawSubjects[i]!)) {
      addError(`subjects[${i}]`, "entity_not_in_source", `主体 ${rawSubjects[i]} 未在输入材料中以机构/品牌名出现`, `输入材料匹配到的主体：${[...allowed].join("、") || "（无）"}`);
    }
  }

  let resolvedTaxonomy: ReturnType<typeof resolveTaxonomy> = { category: category as never, tags: [], subjects: [] };
  if (category && subtype) {
    resolvedTaxonomy = resolveTaxonomy({
      category, subtype, platforms: platforms.length ? platforms : undefined, topics: topics.length ? topics : undefined,
      tags: rawTags, subjects: rawSubjects, scope,
    });
    if (resolvedTaxonomy.category && resolvedTaxonomy.category !== category) {
      warnings.push(`category 已按 taxonomy 归一化：${category} → ${resolvedTaxonomy.category}`);
    }
  }
  const finalCategory = resolvedTaxonomy.category ?? category;
  const finalTags = resolvedTaxonomy.tags;
  const finalSubjects = resolvedTaxonomy.subjects;
  if (rawTags.length && JSON.stringify(rawTags) !== JSON.stringify(finalTags)) {
    warnings.push(`tags 已按 taxonomy 派生归一化：${finalTags.join("、") || "（空）"}`);
  }
  if (rawSubjects.length > finalSubjects.length) {
    warnings.push(`subjects 超出 scope 上限，已保留：${finalSubjects.join("、") || "（空）"}`);
  }
  if (rawSubjects.length && JSON.stringify(rawSubjects) !== JSON.stringify(finalSubjects)) {
    warnings.push(`subjects 已按 taxonomy 归一化：${finalSubjects.join("、") || "（空）"}`);
  }

  const subjectHint = payload.hints.matchedEntityIds.filter((id) => !finalSubjects.includes(id));
  if (subjectHint.length && payload.title && rawSubjects.length === 0) {
    // Only a warning: the prompt allows [] when the material does not clearly name a subject.
    warnings.push(`hints.matchedEntityIds 含 ${subjectHint.join("、")}，subjects 未选；请确认是否应选入。`);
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
      const title = "title" in rawFact
        ? typeof rawFact.title === "string"
          ? (len(rawFact.title) > 30 && addError("fact.title", "length_exceeded", `fact.title 最长 30 字符，收到 ${len(rawFact.title)} 字符`), rawFact.title.trim())
          : (addError("fact.title", "schema_invalid", "fact.title 必须是字符串"), "")
        : "";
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
        if (typeof rawFact.occurredAt !== "string") addError("fact.occurredAt", "invalid_date", "fact.occurredAt 必须是 YYYY-MM-DD 字符串或 null");
        else {
          const value = rawFact.occurredAt.trim();
          if (!DATE_RE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`)) || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) {
            addError("fact.occurredAt", "invalid_date", `fact.occurredAt 必须是有效日期 YYYY-MM-DD，收到 ${value}`, "材料没有明确发生日就给 null。");
          } else if (!explicitDates.includes(value)) {
            addError("fact.occurredAt", "invalid_date", `fact.occurredAt ${value} 未在材料正文中明确写出`, explicitDates.length ? `材料明确写出的完整日期：${explicitDates.join("、")}` : "材料没有明确写出的完整日期；来源发布时间不能当作事件发生日，请给 null。");
          } else if (payload.publishedAt) {
            const publishedDay = beijingDate(payload.publishedAt);
            if (value > publishedDay) {
              addError("fact.occurredAt", "invalid_date", `fact.occurredAt ${value} 晚于来源发布时间 ${publishedDay}，未来预定日期不算发生日`, "请给材料写出的当前动作发生日，或给 null。");
            } else occurredAt = value;
          } else occurredAt = value;
        }
      }
      let conditions: Array<{ text: string; quote: string }> = [];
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

  const copyProblems = { titleZh: wordingProblems({ titleZh: titleZh ?? "", summaryZh: "", reasonZh: null }), summaryZh: wordingProblems({ titleZh: "", summaryZh: summaryZh ?? "", reasonZh: null }), reasonZh: wordingProblems({ titleZh: "", summaryZh: "", reasonZh: reasonZh || null }) };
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

  // Language, length and required checks for copy.
  const checkZh = (field: "titleZh" | "summaryZh", value: string | null, max: number) => {
    if (!(field in args) || value === null) return;
    if (!value) addError(field, "missing_field", `${field} 不能为空，且必须含中文`);
    else if (!HAN.test(value)) addError(field, "non_chinese", `${field} 必须包含中文，不能原样回填外文`, "请按编辑规范翻译成中文标题/摘要。");
    if (len(value) > max) addError(field, "length_exceeded", `${field} 最长 ${max} 字，收到 ${len(value)} 字`);
  };
  checkZh("titleZh", titleZh, 200);
  checkZh("summaryZh", summaryZh, 190);
  const checkEn = (field: "titleEn" | "summaryEn", value: string | null, max: number) => {
    if (!(field in args) || value === null) return;
    if (!value) addError(field, "missing_field", `${field} 不能为空`);
    else if (!LATIN.test(value) || HAN.test(value)) addError(field, "unsupported_language", `${field} 必须是英文（含拉丁字母且不要中文）`, "请用英文写标题/摘要，保留官方英文名与关键数字。");
    if (len(value) > max) addError(field, "length_exceeded", `${field} 最长 ${max} 字符，收到 ${len(value)} 字符`);
  };
  checkEn("titleEn", titleEn, 260);
  checkEn("summaryEn", summaryEn, 4000);
  if ("reasonZh" in args && reasonZh !== null) {
    if (reasonZh.length) {
      if (!HAN.test(reasonZh)) addError("reasonZh", "non_chinese", "reasonZh 必须含中文", "没有可说的阅读价值就给空字符串。");
      if (len(reasonZh) > 400) addError("reasonZh", "length_exceeded", `reasonZh 最长 400 字，收到 ${len(reasonZh)} 字`);
    }
  }
  if ("reasonEn" in args && reasonEn !== null) {
    if (reasonEn.length) {
      if (!LATIN.test(reasonEn) || HAN.test(reasonEn)) addError("reasonEn", "unsupported_language", "reasonEn 必须是英文（含拉丁字母且不要中文）");
      if (len(reasonEn) > 500) addError("reasonEn", "length_exceeded", `reasonEn 最长 500 字符，收到 ${len(reasonEn)} 字符`);
    }
  }

  // Wording list: whatever remains after the local deterministic replacements needs the model to rewrite.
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

  // Number equivalence, using title + sent full text + publication time + posts/quotes as the source.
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
  for (const violation of numberViolations(numberFields, numberSource)) {
    const candidates = violation.candidates.length ? violation.candidates.join("、") : numberCandidateHint(numberSource);
    const fieldLabel = violation.field.startsWith("fact.")
      ? "fact 字段"
      : violation.field === "titleZh" || violation.field === "summaryZh" || violation.field === "reasonZh" ? "中文字段" : "英文字段";
    addError(
      violation.field,
      "number_not_in_source",
      `${fieldLabel} ${violation.field} 中的数字“${violation.token.raw}”在输入材料中找不到等价数字；材料数字候选：${candidates}`,
      `只使用材料中的数字（支持千分位、万/亿/千/百/两/半、thousand/million/billion、英文月份↔数字月、零填充日期、百分比/分数/序数、区间与标准四舍五入），或删去该数字。`,
    );
  }

  // Identity guard: only organisation/brand names that appear in the input are allowed.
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

  // Finalize: on the final attempt clear failed English fields and optional reasons (fallback A).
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

  // At this point every blocking field is valid. Build the normalized analysis.
  const normalized: HarnessNormalizedAnalysis = {
    articleId: payload.articleId,
    revision: payload.revision,
    attentionScore: attentionScore!,
    itemType: itemType!,
    category: finalCategory ?? category!,
    subtype: subtype ?? "",
    platforms,
    topics,
    tags: finalTags,
    subjects: finalSubjects,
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
    ...(translationFallback ? { translationFallback } : {}),
  };
  return { ok: true, errors: [], warnings, normalized };
}
