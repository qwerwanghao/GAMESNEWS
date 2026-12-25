import { describePublicationTime } from "../sources/dates.ts";
// analyzeArticle: the judging and writing steps, each with its own prompt from the industry pack
// (industry/prompts/):
// Without material (only a title) or a displayable original post, the item waits for a new material
// revision before any step.
//   1. prefilter: does the material belong to this industry at all (wide recall). Only BLOCK stops an
//      item; a BLOCK on an original post without text counts as UNKNOWN;
//   2. score: one score against the source's threshold (tier and class, industry/selection.ts) decides 精选;
//   3. structure: category, tags, subjects and the current news fact, beside scoring;
//   4. writing, once the structure is in: the Chinese title, summary and reason by the content
//      understanding for selected and near-selected items, by the cheaper title/summary prompts for the rest;
//      Chinese-language articles whose title and lead are already readable use a deterministic copy;
//      copy that uses a word the site keeps from readers (industry/wording.ts) goes back once to change only those.
// Material with only a title or a feed summary has its article page fetched before it is judged.
import { z } from "zod";
import { CATEGORY_KEYS } from "@gamesnews/contracts/taxonomy";
import { CATEGORIES } from "@gamesnews/industry/taxonomy";
import { SELECTION } from "@gamesnews/industry/selection";
import { ITEM_COPY } from "@gamesnews/site";
import { sql, type Tx } from "../db.ts";
import { config, isFrozenArticle } from "../config.ts";
import { republishTx } from "../publication/publish.ts";
import { chatJson, checkSavedAnalysis, MODELS, type ContentPart } from "../providers/llm.ts";
import { completeReceipt, failedReceiptId, failureKind, isContentFilter, rejectedImage } from "../providers/receipts.ts";
import { collapseWhitespace } from "../lib/text.ts";
import { modelFor, modelRoute, modelSupportsVision } from "./models.ts";
import { buildMaterial, firstImagePart, loadAnalyzeInput, type AnalyzeInputArticle } from "./input.ts";
import { pageFetchable } from "../content/extract.ts";
import { shutdownSignal } from "../jobs/queue.ts";
import {
  buildArticlePrompt, buildLongTweetPrompt, buildShortTweetPrompt, cleanArticleTextForLLM, compactAnswerFirstSummary, compactEnglishSummary, finalizeCopy, isShortTweetInput, looksZh, MAX_BODY_CHARS, missingEvidence,
  needsShortTweetTranslation, parseTranslateOutput, PREFILTER_SYSTEM, prefilterUser, translateInputOf, UNDERSTAND_SYSTEM, understandUser,
  type IdentityGuard, type TranslateInput,
} from "./writing.ts";
import {
  CATEGORY_GUIDE,
  ITEM_TYPES,
  PLATFORM_TAGS,
  resolveTaxonomy,
  SUBTYPE_GUIDE,
  TOPIC_TAGS,
  ENTITIES,
} from "./vocabulary.ts";
import { promptText, promptVersion } from "./prompts.ts";
import { originalPostCopy } from "../content/posts.ts";
import { extractLead, extractTail, type LeadResult } from "./lead.ts";
import { mendWordingLocally, wordingProblems } from "./wording.ts";
import { usesHarnessPipeline, usesHybridPipeline, usesModelPipeline } from "./engine.ts";
import { rulePrefilter, ruleStructure, ruleWriting } from "./rules.ts";

export { buildMaterial, loadAnalyzeInput, type AnalyzeInputArticle };

export const PROMPT_VERSIONS = {
  prefilter: promptVersion("prefilter"),
  score: promptVersion("selection-score"),
  understand: promptVersion("understand"),
  summarize: promptVersion("summarize-article", "summarize-article-empty", "summarize-short-post", "summarize-short-post-quoted", "summarize-long-post", "summarize-long-post-quoted", "identity-context"),
  structure: promptVersion("structure"),
  wording: promptVersion("mend-wording"),
} as const;
/** Every step's prompt, as stored on each judgement. */
export const SELECTION_PROMPT_VERSION = [PROMPT_VERSIONS.prefilter, PROMPT_VERSIONS.score].join("+");
export const ANALYZE_PROMPT_VERSION = Object.values(PROMPT_VERSIONS).join("+");
/** The single merged prompt of the hybrid engine (score + structure + copy). */
export const MERGED_PROMPT_VERSION = promptVersion("merged-analysis");

// Scoring

/** Score calls per article: one call keeps the selection decision deterministic and halves scoring cost. */
export const SCORE_CALLS = 1;

/**
 * The threshold on the mean score for a source (industry/selection.ts): its tier's, raised to its
 * class's floor; a class never lowers it. Selected when the score reaches the threshold. Tiers
 * without a threshold are not scored for 精选.
 */
export function selectionThreshold(source: { tier: string; selectionClass?: string | null }): number | null {
  const tier = SELECTION.thresholds[source.tier];
  if (tier === undefined) return null;
  return Math.max(tier, (source.selectionClass && SELECTION.classes[source.selectionClass]?.threshold) || 0);
}

/** Unselected items above this mean are written like selected ones. */
export const UNDERSTAND_FLOOR = SELECTION.understandFloor;

/** Call parameters of the score step, unless the model sets its own (the site's preset, `scoreCall`). */
const scoreCall = (model: string) => MODELS[model]?.scoreCall ?? { temperature: 0.2, maxTokens: 1024, timeoutMs: 120_000 };

/** The score prompt: the industry's taste (industry/prompts/selection-score.md). */
export const SCORE_SYSTEM = promptText("selection-score");

export const ScoreSchema = z.object({ attentionScore: z.coerce.number().int().min(0).max(100) });

const SCORE_TIME = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
});

/** The score input's time: Beijing time, ISO 8601 with +08:00 (the form the prompt was tuned on). */
export function scoreInputTime(at: Date): string {
  const ms = at.getTime() % 1000;
  return `${SCORE_TIME.format(at).replace(" ", "T")}${ms ? `.${String(ms).padStart(3, "0")}` : ""}+08:00`;
}

/**
 * The score input: no source facts (the prompt forbids guessing them), the publication time, the
 * original title (items are scored before any Chinese copy exists) and the whole body.
 */
export function buildScoreInput(a: AnalyzeInputArticle): string {
  let body: string;
  if (a.xPost) {
    const quoted = a.xPost.quoted?.text ? `\n\n[引用 ${a.xPost.quoted.handle ? `@${a.xPost.quoted.handle}` : "原推文"}]：${a.xPost.quoted.text}` : "";
    body = `${String(a.xPost.text ?? "").trim()}${quoted}`.trim();
  } else {
    body = (a.bodyText ?? a.excerpt ?? "").trim();
  }
  if (!body) body = a.title;
  const at = a.publishedAt;
  return [
    "请按系统规则评估以下单篇材料所代表的事件。只输出 attentionScore。",
    `【发布时间（北京时间）】\n${at ? a.publicationTime === undefined || a.publicationTime?.includes("T") ? scoreInputTime(at) : describePublicationTime(at, a.publicationTime) : "未知（收录时间不代表发布时间）"}`,
    `【标题】\n${a.title.trim()}`,
    `【完整正文】\n${body.length > MAX_BODY_CHARS ? body.slice(0, MAX_BODY_CHARS) : body}`,
  ].join("\n\n");
}

// Step outputs

const PrefilterSchema = z.object({
  label: z.preprocess((v) => String(v ?? "").trim().toUpperCase(), z.enum(["PASS", "BLOCK", "UNKNOWN"])),
  reason: z.string().max(200).catch(""),
});

const FactSchema = z
  .object({
    title: z.string().max(80),
    titleEn: z.string().trim().max(140).nullable().optional().catch(null),
    subject: z.string().max(80).nullable().optional(),
    action: z.string().max(80).nullable().optional(),
    object: z.string().max(160).nullable().optional(),
    occurredAt: z.string().nullable().optional(),
    evidence: z.string().trim().max(600).nullable().catch(null),
    conditions: z.array(z.object({
      // Older reusable receipts may also contain a paraphrase. New extraction only copies evidence.
      text: z.string().trim().min(1).max(200).optional().catch(undefined),
      quote: z.string().trim().min(1).max(400),
    }).nullable().catch(null)).catch([]),
  })
  .nullable()
  .catch(null);

export const StructureSchema = z.object({
  scope: z.enum(["single", "composite", "unknown"]).catch("unknown"),
  category: z.enum(CATEGORY_KEYS).nullable().catch(null),
  subtype: z.string().nullable().optional().catch(null),
  platforms: z.array(z.string()).max(6).optional().catch(undefined),
  topics: z.array(z.string()).max(6).optional().catch(undefined),
  tags: z.array(z.string()).max(12).optional().catch([]),
  subjects: z.array(z.string()).max(6).catch([]),
  fact: FactSchema,
});
/** What the structure step stores in `analysis.output`. */
export type StructureOutput = z.infer<typeof StructureSchema>;
export type FactFrame = z.infer<typeof FactSchema>;

const UnderstandSchema = z.object({
  itemType: z.enum(ITEM_TYPES),
  authorRole: z.enum(["principal", "observer", "relayer"]).catch("relayer"),
  editorialJudgment: z.string().max(400).catch(""),
  editorialJudgmentEn: z.string().max(500).optional().catch(""),
  titleZh: z.string().trim().min(1).max(200),
  titleEn: z.string().trim().max(260).optional().catch(""),
  summaryZh: z.string().trim().min(1).max(4000),
  summaryEn: z.string().trim().max(4000).optional().catch(""),
});

const SummarizeSchema = z.object({
  titleZh: z.string().trim(),
  summaryZh: z.string().trim(),
  bodyZh: z.string().trim(),
  reasonZh: z.string().optional().catch(""),
  titleEn: z.string().optional().catch(""),
  summaryEn: z.string().optional().catch(""),
  bodyEn: z.string().optional().catch(""),
  reasonEn: z.string().optional().catch(""),
}).superRefine((value, ctx) => {
  if (!value.titleZh || (!value.summaryZh && !value.bodyZh)) {
    ctx.addIssue({ code: "custom", message: "empty summarize output: title and summary/body are required" });
  }
});

/** Article copy always reads summaryZh; short posts and long tweets may fall back to bodyZh. */
const ArticleSummarizeSchema = SummarizeSchema.refine((value) => value.summaryZh.length > 0, {
  message: "empty summarize output: summaryZh is required for articles",
});

function hanRatio(text: string): number {
  const chars = Array.from(text.replace(/\s+/g, ""));
  if (!chars.length) return 0;
  const han = chars.filter((ch) => /\p{Script=Han}/u.test(ch)).length;
  return han / chars.length;
}

const ZH_COUNT = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二"];

/** The structure step owns the public category and tags, as well as grouping evidence (filled from the pack's vocabulary). */
export const STRUCTURE_SYSTEM = promptText("structure", {
  categoryCount: ZH_COUNT[CATEGORIES.length] ?? String(CATEGORIES.length),
  categoryGuide: CATEGORY_GUIDE,
  subtypeGuide: SUBTYPE_GUIDE,
  platformTags: PLATFORM_TAGS.join("、"),
  topicTags: TOPIC_TAGS.join("、"),
  entities: Object.entries(ENTITIES).map(([id, e]) => `${id}（${e.aliases.slice(0, 3).join("/")}）`).join("，"),
});

export const MERGED_SYSTEM = promptText("merged-analysis", {
  categoryCount: ZH_COUNT[CATEGORIES.length] ?? String(CATEGORIES.length),
  categoryGuide: CATEGORY_GUIDE,
  subtypeGuide: SUBTYPE_GUIDE,
  platformTags: PLATFORM_TAGS.join("、"),
  topicTags: TOPIC_TAGS.join("、"),
  entities: Object.entries(ENTITIES).map(([id, e]) => `${id}（${e.aliases.slice(0, 3).join("/")}）`).join("，"),
});

/** The compact score input: lead and metadata only; the score step keeps one model call. */
export const RULE_SCORE_BODY_CHARS = 1_200;

export function buildRuleScoreInput(a: AnalyzeInputArticle): string {
  let body: string;
  if (a.xPost) {
    const quoted = a.xPost.quoted?.text ? `\n\n[引用 ${a.xPost.quoted.handle ? `@${a.xPost.quoted.handle}` : "原推文"}]：${a.xPost.quoted.text}` : "";
    body = `${String(a.xPost.text ?? "").trim()}${quoted}`.trim();
  } else {
    body = (a.bodyText ?? a.excerpt ?? "").trim();
  }
  if (!body) body = a.title;
  const at = a.publishedAt;
  return [
    "请按系统规则评估以下单篇材料所代表的事件。只输出 attentionScore。",
    `【发布时间（北京时间）】\n${at ? a.publicationTime === undefined || a.publicationTime?.includes("T") ? scoreInputTime(at) : describePublicationTime(at, a.publicationTime) : "未知（收录时间不代表发布时间）"}`,
    `【标题】\n${a.title.trim()}`,
    `【正文节选】\n${body.length > RULE_SCORE_BODY_CHARS ? body.slice(0, RULE_SCORE_BODY_CHARS) : body}`,
  ].join("\n\n");
}

/** Keep only quotes present both in the original material and in the text the model saw. */
export function normalizeStructure(data: z.infer<typeof StructureSchema>, a: AnalyzeInputArticle, fragments?: { visible: string; originals: string[] }) {
  const visible = collapseWhitespace(fragments ? fragments.visible : buildMaterial(a));
  const originals = (fragments
    ? fragments.originals
    : a.xPost
      ? [String(a.xPost.text ?? a.title), String(a.xPost.quoted?.text ?? "")]
      : [a.bodyText ?? a.excerpt ?? ""]).map(collapseWhitespace);
  // A title is not the unseen contents of a video/article, regardless of the model's confidence.
  const scope = originals.some(Boolean) ? data.scope : "unknown";
  const grounded = (quote: string | null | undefined) => {
    const text = collapseWhitespace(quote ?? "");
    return text && visible.includes(text) && originals.some((original) => original.includes(text)) ? text : null;
  };
  const fact = !originals.some(Boolean) || scope === "composite" || !data.fact ? null : {
    ...data.fact,
    evidence: grounded(data.fact.evidence),
    conditions: data.fact.conditions.flatMap((c) => {
      if (!c) return [];
      const quote = grounded(c.quote);
      return quote ? [{ text: c.text ?? quote, quote }] : [];
    }).slice(0, 4),
  };
  const taxonomy = resolveTaxonomy({
    category: data.category,
    subtype: data.subtype,
    platforms: data.platforms,
    topics: data.topics,
    tags: data.tags,
    subjects: data.subjects,
    scope,
  });
  return {
    category: taxonomy.category,
    tags: taxonomy.tags,
    subjects: taxonomy.subjects,
    scope,
    fact,
  };
}

const MergedSchema = z.object({
  attentionScore: z.coerce.number().int().min(0).max(100),
  scope: z.enum(["single", "composite", "unknown"]).catch("unknown"),
  category: z.enum(CATEGORY_KEYS).nullable().catch(null),
  subtype: z.string().nullable().optional().catch(null),
  platforms: z.array(z.string()).max(6).optional().catch(undefined),
  topics: z.array(z.string()).max(6).optional().catch(undefined),
  tags: z.array(z.string()).max(12).optional().catch([]),
  subjects: z.array(z.string()).max(6).catch([]),
  fact: FactSchema,
  itemType: z.unknown().optional(),
  authorRole: z.unknown().optional(),
  titleZh: z.unknown().optional(),
  titleEn: z.unknown().optional(),
  summaryZh: z.unknown().optional(),
  summaryEn: z.unknown().optional(),
  reasonZh: z.unknown().optional(),
  reasonEn: z.unknown().optional(),
});
type MergedOutput = z.infer<typeof MergedSchema>;

export interface HybridFragments {
  lead: LeadResult;
  tail: string | null;
  visible: string;
  originals: string[];
  groundingText: string;
  user: string;
}

/**
 * The material the merged call reads: title, lead (or excerpt for a bodyless/unconfirmed item),
 * quoted/original post text, and a bounded tail fragment explicitly marked as possibly holding
 * dates or conditions. Grounding checks use exactly the text sent here, never buildMaterial's full body.
 */
export function buildHybridFragments(a: AnalyzeInputArticle): HybridFragments {
  const title = collapseWhitespace(a.title);
  const postText = a.xPost?.text ? String(a.xPost.text) : null;
  const leadInput = postText !== null ? { ...a, bodyText: postText, bodyHtml: null, bodyStatus: "ok" } : a;
  const lead = extractLead(leadInput);
  const tailInput = postText !== null ? { ...a, bodyText: postText, bodyHtml: null, bodyStatus: "ok", xPost: null } : a;
  const tail = extractTail(tailInput, lead.text);
  const quoted = a.xPost?.quoted?.text ? Array.from(collapseWhitespace(String(a.xPost.quoted.text))).slice(0, 4000).join("") : "";
  const postShown = a.xPost ? (lead.source === "body" ? lead.text : collapseWhitespace(postText ?? "") || lead.text) : "";
  const lines = ["请按系统规则对以下单篇材料做合并分析，一次返回全部 JSON 字段。", `【标题】\n${title}`];
  if (a.xPost) {
    lines.push(`【原帖】\n${postShown || "（无）"}`);
    if (quoted) lines.push(`【引用的帖子（@${a.xPost.quoted?.handle ? String(a.xPost.quoted.handle) : "原推"}，他人内容，不是作者本人的产出）】\n${quoted}`);
  } else {
    lines.push(`【导语】\n${lead.text || "（无）"}`);
  }
  if (tail) lines.push(`【文末片段（可能含日期/条件）】\n${tail}`);
  const pieces = [title, ...(a.xPost ? [postShown, quoted] : [lead.text]), tail ?? ""].map((t) => collapseWhitespace(t)).filter(Boolean);
  const groundingText = pieces.join("\n");
  return { lead, tail, visible: groundingText, originals: pieces, groundingText, user: lines.join("\n\n") };
}

/**
 * Identity guard input for hybrid copy: only the title and fragments actually sent to the model
 * (lead/tail/quoted post), never the full body or source metadata. The model cannot name a company
 * that only appears in unsent text.
 */
function hybridIdentityInput(a: AnalyzeInputArticle, fragments: HybridFragments): TranslateInput {
  const base = translateInputOf(a);
  return {
    ...base,
    title: collapseWhitespace(a.title),
    text: fragments.visible,
    ...(a.xPost ? { mainText: fragments.lead.text } : {}),
    quotedText: undefined,
    sourceName: undefined,
    documentUrl: undefined,
    sourceOwnerEntityId: null,
  };
}

const HAN = /\p{Script=Han}/u;
const MAX_TITLE_ZH = 200;
const MAX_SUMMARY_ZH = 190;
const ITEM_TYPES_SET = new Set<string>(ITEM_TYPES);
const AUTHOR_ROLES = new Set(["principal", "observer", "relayer"]);
const ITEM_TYPE_BY_CATEGORY: Record<string, string> = {
  releases: "game_release", updates: "game_update", deals: "game_deal",
  hardware: "hardware_platform", industry: "industry_event", reviews: "review_analysis",
};

const numberTokens = (text: string) => (text.match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => n.replace(/,/g, ""));
const numberSignature = (parts: Array<string | null | undefined>) => numberTokens(parts.filter((p): p is string => typeof p === "string").join(" ")).sort().join(" ");

function asText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function fallbackCopy(a: AnalyzeInputArticle, t: TranslateInput, lead: string) {
  const originalTitle = collapseWhitespace(a.title) || collapseWhitespace(a.url);
  const summarySource = a.xPost
    ? collapseWhitespace(String(a.xPost.text ?? "")) || collapseWhitespace(a.excerpt ?? "") || originalTitle
    : collapseWhitespace(a.excerpt ?? "") || collapseWhitespace(lead) || collapseWhitespace(a.bodyText ?? "") || originalTitle;
  const titleZh = Array.from(originalTitle).slice(0, MAX_TITLE_ZH).join("");
  const summaryZh = Array.from(compactAnswerFirstSummary(summarySource || originalTitle, MAX_SUMMARY_ZH)).slice(0, MAX_SUMMARY_ZH).join("") || Array.from(originalTitle).slice(0, MAX_SUMMARY_ZH).join("");
  const titleEn = !looksZh(originalTitle) ? Array.from(originalTitle).slice(0, 260).join("") : "";
  const summaryEn = !looksZh(summarySource || originalTitle) ? compactEnglishSummary(summarySource || originalTitle, 420) : "";
  const copy = finalizeCopy(t, {
    titleZh,
    summaryZh,
    ...(titleEn ? { titleEn } : {}),
    ...(summaryEn ? { summaryEn } : {}),
  });
  return {
    titleZh: copy.titleZh || titleZh,
    summaryZh: copy.summaryZh || summaryZh,
    titleEn: copy.titleEn?.trim() || titleEn || null,
    summaryEn: copy.summaryEn?.trim() || summaryEn || null,
    identityGuard: copy.identityGuard,
  };
}

/**
 * Validates copy fields of the merged output (titleZh/summaryZh/titleEn/summaryEn lengths, Chinese
 * requirement, numbers from sent fragments). Any copy-field failure falls back (方案 A) to the
 * original title/summary with the stored marker `translationFallback` (the historical field name).
 */
interface HybridCopy {
  titleZh: string;
  summaryZh: string;
  titleEn: string | null;
  summaryEn: string | null;
  reasonZh: string | null;
  reasonEn: string | null;
  itemType: string;
  authorRole: string;
  identityGuard: IdentityGuard;
  /** Copy-field validation fell back to the original title/summary (marker name kept for storage). */
  translationFallback?: { reason: string };
}

function validateMergedCopy(a: AnalyzeInputArticle, data: MergedOutput, fragments: HybridFragments, t: TranslateInput, structure: ReturnType<typeof normalizeStructure>): HybridCopy {
  const rawItemType = asText(data.itemType);
  const itemType = ITEM_TYPES_SET.has(rawItemType)
    ? rawItemType
    : String(data.subtype ?? "") === "实用攻略" ? "guide_tutorial" : ITEM_TYPE_BY_CATEGORY[structure.category ?? ""] ?? "industry_event";
  const rawRole = asText(data.authorRole);
  const authorRole = AUTHOR_ROLES.has(rawRole) ? rawRole : a.source.firstParty ? "principal" : "observer";
  const fallback = (reason: string): HybridCopy => {
    const copy = fallbackCopy(a, t, fragments.lead.text);
    return { ...copy, reasonZh: null, reasonEn: null, itemType, authorRole, translationFallback: { reason } };
  };
  const titleZh = typeof data.titleZh === "string" ? collapseWhitespace(data.titleZh) : "";
  const summaryZh = typeof data.summaryZh === "string" ? data.summaryZh.trim() : "";
  const titleEn = typeof data.titleEn === "string" ? collapseWhitespace(data.titleEn) : "";
  const summaryEn = typeof data.summaryEn === "string" ? data.summaryEn.trim() : "";
  if (!titleZh) return fallback("标题缺失");
  if (!HAN.test(titleZh)) return fallback("标题不含中文");
  if (Array.from(titleZh).length > MAX_TITLE_ZH) return fallback("标题超过 200 字");
  if (!summaryZh) return fallback("摘要缺失");
  if (!HAN.test(summaryZh)) return fallback("摘要不含中文");
  if (Array.from(summaryZh).length > 4000) return fallback("摘要超长");
  if (!titleEn) return fallback("英文标题缺失");
  if (Array.from(titleEn).length > 260) return fallback("英文标题超过 260 字符");
  if (!summaryEn) return fallback("英文摘要缺失");
  if (Array.from(summaryEn).length > 4000) return fallback("英文摘要超长");
  const allowed = new Set(numberTokens(fragments.groundingText));
  const invented = [...new Set([titleZh, summaryZh, titleEn, summaryEn].flatMap((text) => numberTokens(text)).filter((n) => !allowed.has(n)))];
  if (invented.length) return fallback(`文案含输入中没有的数字：${invented.slice(0, 3).join("、")}`);
  const copy = finalizeCopy(t, { titleZh, summaryZh, titleEn, summaryEn });
  let finalSummary = copy.summaryZh;
  if (finalSummary && Array.from(finalSummary).length > MAX_SUMMARY_ZH) {
    finalSummary = Array.from(compactAnswerFirstSummary(finalSummary, MAX_SUMMARY_ZH)).slice(0, MAX_SUMMARY_ZH).join("");
  }
  if (finalSummary && Array.from(finalSummary).length > MAX_SUMMARY_ZH) return fallback("摘要超过 190 字");
  if (copy.titleZh && Array.from(copy.titleZh).length > MAX_TITLE_ZH) return fallback("标题超过 200 字");
  let reasonZh = asText(data.reasonZh) || null;
  if (reasonZh && (!HAN.test(reasonZh) || Array.from(reasonZh).length > 400 || numberTokens(reasonZh).some((n) => !allowed.has(n)))) reasonZh = null;
  let reasonEn = asText(data.reasonEn) || null;
  if (reasonEn && (Array.from(reasonEn).length > 500 || numberTokens(reasonEn).some((n) => !allowed.has(n)))) reasonEn = null;
  return {
    titleZh: copy.titleZh,
    summaryZh: finalSummary,
    titleEn: copy.titleEn?.trim() || null,
    summaryEn: copy.summaryEn?.trim() || null,
    reasonZh,
    reasonEn,
    itemType,
    authorRole,
    identityGuard: copy.identityGuard,
  };
}

/** Local wording repair for hybrid copy: keeps the result only when the guard and numbers stand. */
function applyLocalWording(t: TranslateInput, copy: HybridCopy): HybridCopy {
  if (!copy.titleZh || !copy.summaryZh) return copy;
  const mended = mendWordingLocally({ titleZh: copy.titleZh, summaryZh: copy.summaryZh, reasonZh: copy.reasonZh });
  if (mended.titleZh === copy.titleZh && mended.summaryZh === copy.summaryZh && mended.reasonZh === copy.reasonZh) return copy;
  const guarded = finalizeCopy(t, {
    titleZh: mended.titleZh,
    summaryZh: mended.summaryZh,
    ...(copy.titleEn ? { titleEn: copy.titleEn } : {}),
    ...(copy.summaryEn ? { summaryEn: copy.summaryEn } : {}),
  });
  if (!guarded.titleZh || !guarded.summaryZh) return copy;
  if (guarded.identityGuard?.outcome !== "pass") return copy;
  if (Array.from(guarded.titleZh).length > MAX_TITLE_ZH || Array.from(guarded.summaryZh).length > MAX_SUMMARY_ZH) return copy;
  const before = numberSignature([copy.titleZh, copy.summaryZh, copy.reasonZh, copy.titleEn, copy.summaryEn, copy.reasonEn]);
  const after = numberSignature([guarded.titleZh, guarded.summaryZh, mended.reasonZh, copy.titleEn, copy.summaryEn, copy.reasonEn]);
  if (before !== after) return copy;
  return {
    ...copy,
    titleZh: guarded.titleZh,
    summaryZh: guarded.summaryZh,
    reasonZh: mended.reasonZh,
    identityGuard: guarded.identityGuard ?? copy.identityGuard,
  };
}

export interface AnalysisRun {
  contentBlocked?: boolean;
  /** Absent when there is nothing to judge yet: only a title, and no displayable original post. */
  prefilter: { label: "PASS" | "BLOCK" | "UNKNOWN"; reason: string; model: string | null; receiptId: number | null; reused: boolean } | null;
  /**
   * The score and the source's threshold it is held against; absent when the material is not scored.
   * `refused`: the model's content filter declined it, so it is not selected.
   */
  scores: { model: string; threshold: number; values: number[]; receiptIds: number[]; reused: boolean; refused?: boolean } | null;
  /** The reader-facing copy: `understand` (selected, near-selected), `summarize`, `verbatim` (a Chinese short post), `none`. */
  writing: {
    kind: "understand" | "summarize" | "verbatim" | "none";
    model: string | null;
    titleZh: string;
    summaryZh: string;
    reasonZh: string | null;
    titleEn?: string | null;
    summaryEn?: string | null;
    reasonEn?: string | null;
    itemType?: string;
    authorRole?: string;
    identityGuard?: IdentityGuard;
    /** Copy validation fell back to the original title/summary in the hybrid engine. */
    translationFallback?: { reason: string };
    receiptIds: number[];
    reused: boolean;
  } | null;
  structure: (ReturnType<typeof normalizeStructure> & { model: string | null; receiptId: number | null; reused: boolean }) | null;
}

/** Only a title or a feed summary, and a page to fetch: the article is judged on the page. */
export function waitsForPage(a: AnalyzeInputArticle): boolean {
  return a.bodyStatus === "pending" && !a.bodyText && !a.xPost && pageFetchable(a.url, a.source.kind);
}

type StepOpts = { attemptTag?: string; scoreModel?: string; onAnswer?: ReceiptObserver };
type ReceiptObserver = (receiptId: number) => void;

/** A stopping worker finishes the stage it is in, never starts the next. */
const checkAnalysisRunning = () => shutdownSignal.signal.throwIfAborted();

const subjectOf = (a: AnalyzeInputArticle) => `article:${a.id}@${a.revision}`;
const tagged = (attemptTag: string | undefined, step: string) => [attemptTag, step].filter(Boolean).join(":") || undefined;

async function prefilterRequest(a: AnalyzeInputArticle, opts: StepOpts) {
  const model = await modelFor("prefilter");
  return {
    model,
    purpose: "prefilter_article",
    subject: subjectOf(a),
    promptVersion: PROMPT_VERSIONS.prefilter,
    system: PREFILTER_SYSTEM,
    user: prefilterUser(a),
    schema: PrefilterSchema,
    temperature: 0,
    maxTokens: 512,
    attemptTag: opts.attemptTag,
  };
}

async function runPrefilter(a: AnalyzeInputArticle, request: Awaited<ReturnType<typeof prefilterRequest>>): Promise<NonNullable<AnalysisRun["prefilter"]>> {
  checkAnalysisRunning();
  const res = await chatJson(request);
  // A BLOCK without text to back it (an original post that is only media or a link) counts as UNKNOWN (which goes on).
  const label = res.data.label === "BLOCK" && missingEvidence(a) ? "UNKNOWN" : res.data.label;
  return { label, reason: res.data.reason, model: res.model, receiptId: res.receiptId, reused: res.reused };
}

/** The production prefilter step, exposed separately so SelectBench can preserve partial receipt evidence. */
export async function runSelectionPrefilter(
  a: AnalyzeInputArticle,
  opts: StepOpts = {},
  onReceipt?: ReceiptObserver,
): Promise<NonNullable<AnalysisRun["prefilter"]>> {
  try {
    const result = await runPrefilter(a, await prefilterRequest(a, opts));
    if (result.receiptId !== null) onReceipt?.(result.receiptId);
    return result;
  } catch (error) {
    const receiptId = failedReceiptId(error);
    if (receiptId !== null) onReceipt?.(receiptId);
    throw error;
  }
}

async function scoreRequests(a: AnalyzeInputArticle, opts: StepOpts) {
  const model = opts.scoreModel ?? (await modelFor("score"));
  const call = scoreCall(model);
  const input = usesModelPipeline() ? buildScoreInput(a) : buildRuleScoreInput(a);
  return Array.from({ length: SCORE_CALLS }, (_, i) => ({
    model, purpose: "score_article", subject: subjectOf(a), promptVersion: PROMPT_VERSIONS.score, system: SCORE_SYSTEM, user: input,
    schema: ScoreSchema, temperature: call.temperature, maxTokens: call.maxTokens, timeoutMs: call.timeoutMs,
    attemptTag: tagged(opts.attemptTag, `score-${i + 1}`),
  }));
}

async function runScores(
  requests: Awaited<ReturnType<typeof scoreRequests>>,
  threshold: number,
  opts: StepOpts,
  onReceipt?: ReceiptObserver,
  beforeNext?: () => Promise<void>,
): Promise<NonNullable<AnalysisRun["scores"]>> {
  const model = requests[0]!.model;
  const values: number[] = [];
  const receiptIds: number[] = [];
  let reused = true;
  for (let i = 0; i < requests.length; i++) {
    if (i > 0) await beforeNext?.();
    checkAnalysisRunning();
    try {
      const res = await chatJson(requests[i]!);
      onReceipt?.(res.receiptId);
      opts.onAnswer?.(res.receiptId);
      values.push(res.data.attentionScore);
      receiptIds.push(res.receiptId);
      reused &&= res.reused;
    } catch (error) {
      const receiptId = failedReceiptId(error);
      if (receiptId !== null) onReceipt?.(receiptId);
      // Keep partial scores for SelectBench. A production refusal blocks the revision.
      if (isContentFilter(error)) return { model, threshold, values, receiptIds, reused: false, refused: true };
      throw error;
    }
  }
  return { model, threshold, values, receiptIds, reused };
}

/** The production score step; its threshold stays case-specific even when an evaluator shares model output. */
export async function runSelectionScores(
  a: AnalyzeInputArticle,
  opts: StepOpts = {},
  onReceipt?: ReceiptObserver,
): Promise<AnalysisRun["scores"]> {
  const threshold = selectionThreshold(a.source);
  return threshold === null ? null : runScores(await scoreRequests(a, opts), threshold, opts, onReceipt);
}

async function structureRequest(a: AnalyzeInputArticle, opts: StepOpts) {
  const model = await modelFor("structure");
  return {
    model,
    purpose: "structure_article",
    subject: subjectOf(a),
    promptVersion: PROMPT_VERSIONS.structure,
    system: STRUCTURE_SYSTEM,
    user: buildMaterial(a),
    schema: StructureSchema,
    temperature: 0.2,
    maxTokens: 1200,
    attemptTag: tagged(opts.attemptTag, "structure"),
  };
}

async function runStructure(a: AnalyzeInputArticle, request: Awaited<ReturnType<typeof structureRequest>>): Promise<NonNullable<AnalysisRun["structure"]>> {
  checkAnalysisRunning();
  const res = await chatJson(request);
  return { ...normalizeStructure(res.data, a), model: res.model, receiptId: res.receiptId, reused: res.reused };
}

/** Content understanding grounded in the original. */
export async function runUnderstand(a: AnalyzeInputArticle, opts: StepOpts = {}): Promise<AnalysisRun["writing"]> {
  const model = await modelFor("understand");
  const text = understandUser(a);
  const request = (image: ContentPart | null) => ({
    model, purpose: "understand_article", subject: subjectOf(a), promptVersion: PROMPT_VERSIONS.understand, system: UNDERSTAND_SYSTEM,
    user: image ? [{ type: "text" as const, text }, image] : text, schema: UnderstandSchema, temperature: 0.2, maxTokens: 16_384,
    timeoutMs: 180_000, attemptTag: tagged(opts.attemptTag, "understand"),
  });
  const call = (image: ContentPart | null) => {
    checkAnalysisRunning();
    return chatJson(request(image));
  };
  // Image input is opt-in: an unspecified capability must not become a paid provider probe.
  const image = modelSupportsVision(model) ? await firstImagePart(a) : null;
  if (image) await checkSavedAnalysis(subjectOf(a), [request(null)], opts.onAnswer);
  let res: Awaited<ReturnType<typeof call>>;
  try {
    res = await call(image);
  } catch (error) {
    // Only a confirmed image input error permits a text-only retry.
    if (!image || !rejectedImage(error)) throw error;
    res = await call(null);
  }
  const d = res.data;
  const rawTitleEn = collapseWhitespace(d.titleEn ?? "");
  const rawSummaryEn = (d.summaryEn ?? "").trim();
  const copy = finalizeCopy(translateInputOf(a), {
    titleZh: d.titleZh,
    summaryZh: d.summaryZh,
    ...(rawTitleEn ? { titleEn: rawTitleEn } : {}),
    ...(rawSummaryEn ? { summaryEn: rawSummaryEn } : {}),
  });
  return {
    kind: "understand", model: res.model, titleZh: copy.titleZh, summaryZh: copy.summaryZh, reasonZh: d.editorialJudgment.trim() || null,
    titleEn: copy.titleEn?.trim() || null,
    summaryEn: copy.summaryEn?.trim() || null,
    reasonEn: d.editorialJudgmentEn?.trim() || null,
    itemType: d.itemType, authorRole: d.authorRole, identityGuard: copy.identityGuard, receiptIds: [res.receiptId], reused: res.reused,
  };
}

export const MEND_SYSTEM = promptText("mend-wording", { reasonLabel: ITEM_COPY.reasonLabel });
const MendSchema = z.object({ titleZh: z.string().trim().min(1), summaryZh: z.string().trim().min(1), reasonZh: z.string().trim().nullable().catch(null) });

/**
 * Written copy that uses a word the site keeps from its readers (industry/wording.ts) goes back once, those words
 * named, to change only them: a site's writing prompts can ask the same, but a model keeps drifting back to the
 * words it uses most. The mended copy keeps the
 * identity guard and is used only when it leaves fewer such words and the same numbers.
 */
async function mendWording(a: AnalyzeInputArticle, w: NonNullable<AnalysisRun["writing"]>, opts: StepOpts): Promise<NonNullable<AnalysisRun["writing"]>> {
  // A copy missing its title or summary waits for a whole one (normalizeAnalysis): nothing to mend, and no text to
  // let a model without the material fill in.
  if ((w.kind !== "understand" && w.kind !== "summarize") || !w.titleZh || !w.summaryZh) return w;
  const problems = wordingProblems(w);
  if (!problems.length) return w;
  const t = translateInputOf(a);
  checkAnalysisRunning();
  let res;
  try {
    res = await chatJson({
      model: await modelFor("wording"), purpose: "mend_wording", subject: subjectOf(a), promptVersion: PROMPT_VERSIONS.wording, system: MEND_SYSTEM,
      user: [
        `来源：${t.sourceName ?? "（未注明）"}`, `原题：${t.title}`,
        `中文稿：\n${JSON.stringify({ titleZh: w.titleZh, summaryZh: w.summaryZh, reasonZh: w.reasonZh })}`,
        `问题：\n${problems.map((p) => `- ${p}`).join("\n")}`,
      ].join("\n\n"),
      schema: MendSchema, temperature: 0.1, maxTokens: 2048, attemptTag: tagged(opts.attemptTag, "wording"),
    });
  } catch (error) {
    // An answer that is not the copy asked for, or a refusal the same request would meet again (each provider words
    // its own), leaves the first copy: a mend that cannot be had must not hold the item back. Its receipt stays failed
    // (seen on the runs page, and asked again the next time the item is analysed); a busy provider is tried again later.
    const kind = failureKind(error);
    if (isContentFilter(error)) throw error;
    if (kind === "unusable" || kind === "refused") return w;
    throw error;
  }
  const copy = finalizeCopy(t, { titleZh: res.data.titleZh, summaryZh: res.data.summaryZh });
  const mended = { titleZh: copy.titleZh, summaryZh: copy.summaryZh, reasonZh: w.reasonZh === null ? null : res.data.reasonZh || w.reasonZh };
  const paid = { receiptIds: [...w.receiptIds, res.receiptId], reused: w.reused && res.reused };
  // A guard that emptied the title or summary (a company the input does not name), a number changed or dropped, or
  // no fewer such words: the first copy stands.
  const numbers = (c: { titleZh: string; summaryZh: string; reasonZh: string | null }) => (`${c.titleZh} ${c.summaryZh} ${c.reasonZh ?? ""}`.match(/\d+(?:[.,]\d+)*/g) ?? []).sort().join(" ");
  if (!mended.titleZh || !mended.summaryZh || numbers(mended) !== numbers(w) || wordingProblems(mended).length >= problems.length) return { ...w, ...paid };
  return { ...w, ...mended, identityGuard: copy.identityGuard ?? w.identityGuard, ...paid };
}

/** The title/summary prompts (articles, long and short posts). */
async function runSummarize(a: AnalyzeInputArticle, opts: StepOpts): Promise<NonNullable<AnalysisRun["writing"]>> {
  const t = translateInputOf(a);
  const isX = t.sourceKind === "x_search";
  const short = isShortTweetInput(t);
  const main = collapseWhitespace(t.mainText || t.title);
  const plain = { reasonZh: null, receiptIds: [] as number[], reused: true };
  // A short post already in Chinese is its own copy, and too little text is not written up from a title.
  if (short && !needsShortTweetTranslation(main)) return { kind: "verbatim", model: null, titleZh: main, summaryZh: main, ...plain };
  if (!short && t.text.trim().length < 20) return { kind: "none", model: null, titleZh: looksZh(t.title) ? t.title : "", summaryZh: "", ...plain };
  // Already-Chinese article copy can be assembled from the source title and lead without a model call.
  // Foreign-language items (and X long posts, which have their own prompt) still use the model.
  // Require substantial Han density in both title and combined text so an English article quoting one
  // Chinese word is not misclassified as Chinese.
  const chineseTitle = collapseWhitespace(t.title).slice(0, 200);
  const chineseText = collapseWhitespace(cleanArticleTextForLLM(t.text));
  const titleHan = hanRatio(chineseTitle);
  const combinedHan = hanRatio(`${chineseTitle}\n${chineseText}`);
  if (!short && !isX && titleHan >= 0.25 && combinedHan >= 0.5) {
    const rawSummary = Array.from(chineseText || collapseWhitespace(t.title)).slice(0, 600).join("");
    const compacted = compactAnswerFirstSummary(rawSummary, 190);
    const summaryZh = Array.from(compacted).slice(0, 190).join("");
    if (summaryZh) {
      const copy = finalizeCopy(t, { titleZh: chineseTitle, summaryZh });
      return {
        kind: "summarize", model: null, titleZh: copy.titleZh, summaryZh: copy.summaryZh,
        titleEn: copy.titleEn?.trim() || null, summaryEn: copy.summaryEn?.trim() || null, reasonEn: null,
        identityGuard: copy.identityGuard, ...plain,
      };
    }
  }
  const route = await modelRoute("summarize");
  checkAnalysisRunning();
  const res = await chatJson({
    ...route,
    purpose: "summarize_article",
    subject: subjectOf(a),
    promptVersion: PROMPT_VERSIONS.summarize,
    system: "",
    user: short ? buildShortTweetPrompt(t) : isX ? buildLongTweetPrompt(t) : buildArticlePrompt(t),
    schema: short || isX ? SummarizeSchema : ArticleSummarizeSchema,
    json: false,
    parse: parseTranslateOutput,
    temperature: 0.2,
    maxTokens: 2048,
    minReasoningTokens: 6000,
    attemptTag: tagged(opts.attemptTag, "summarize"),
  });
  const p = res.data;
  const draft = short
    ? { titleZh: p.titleZh || (looksZh(main) ? main : ""), summaryZh: p.bodyZh || p.summaryZh }
    : isX
      ? { titleZh: p.titleZh, summaryZh: p.summaryZh || p.bodyZh }
      : { titleZh: p.titleZh || (looksZh(t.title) ? t.title : ""), summaryZh: p.summaryZh };
  const rawTitleEn = collapseWhitespace(p.titleEn || (!looksZh(t.title) ? t.title : ""));
  const rawSummaryEn = (short ? (p.bodyEn || p.summaryEn) : (p.summaryEn || p.bodyEn))?.trim() ?? "";
  const copy = finalizeCopy(t, {
    ...draft,
    ...(rawTitleEn ? { titleEn: rawTitleEn } : {}),
    ...(rawSummaryEn ? { summaryEn: rawSummaryEn } : {}),
  });
  return {
    kind: "summarize",
    model: res.model,
    titleZh: copy.titleZh,
    summaryZh: copy.summaryZh,
    reasonZh: p.reasonZh?.trim() || null,
    titleEn: copy.titleEn?.trim() || null,
    summaryEn: copy.summaryEn?.trim() || null,
    reasonEn: p.reasonEn?.trim() || null,
    identityGuard: copy.identityGuard,
    receiptIds: [res.receiptId],
    reused: res.reused,
  };
}

/** Only a title, and no displayable original post: nothing to judge until a material revision arrives. */
export function awaitsMaterial(a: AnalyzeInputArticle): boolean {
  return missingEvidence(a) && !originalPostCopy(a.xPost, a.url);
}

/** The score total; null when scoring was refused or incomplete. */
function scoreSum(scores: AnalysisRun["scores"]): number | null {
  return scores && !scores.refused && scores.values.length === SCORE_CALLS ? scores.values.reduce((total, v) => total + v, 0) : null;
}

/** The score shown (floored mean; with one call it is the score itself). */
export function shownScore(scores: AnalysisRun["scores"]): number | null {
  const sum = scoreSum(scores);
  return sum === null ? null : Math.floor(sum / SCORE_CALLS);
}

/**
 * The selection rule: the score meets the source's threshold (or `threshold` when an evaluation
 * sweeps it). The item must also pass relevance (normalizeAnalysis).
 */
export function scoresSelect(scores: AnalysisRun["scores"], threshold = scores?.threshold ?? null): boolean {
  const sum = scoreSum(scores);
  return sum !== null && threshold !== null && sum >= threshold * SCORE_CALLS;
}

/** The rule-based analysis: deterministic prefilter/structure/writing and one compact score call. */
async function runRuleAnalysis(a: AnalyzeInputArticle, opts: StepOpts = {}): Promise<AnalysisRun> {
  checkAnalysisRunning();
  if (awaitsMaterial(a)) return { prefilter: null, scores: null, writing: null, structure: null };
  const rule = rulePrefilter(a);
  const prefilter = { label: rule.label, reason: rule.reason, model: null, receiptId: null, reused: true };
  if (rule.label === "BLOCK") return { prefilter, scores: null, writing: null, structure: null };
  const threshold = selectionThreshold(a.source);
  let scores: AnalysisRun["scores"] = null;
  if (threshold !== null) {
    const requests = await scoreRequests(a, opts);
    await checkSavedAnalysis(subjectOf(a), requests, opts.onAnswer);
    scores = await runScores(requests, threshold, opts);
    if (scores?.refused) return { contentBlocked: true, prefilter: null, scores, structure: null, writing: null };
  }
  const structureRule = ruleStructure(a);
  const structure = { ...normalizeStructure(StructureSchema.parse(structureRule), a), model: null, receiptId: null, reused: true };
  const original = originalPostCopy(a.xPost, a.url);
  const sum = scoreSum(scores);
  const near = scoresSelect(scores) || (sum !== null && sum > UNDERSTAND_FLOOR * SCORE_CALLS);
  const writing: NonNullable<AnalysisRun["writing"]> = original
    ? { kind: "verbatim", model: null, titleZh: original.title, summaryZh: original.summary ?? "", reasonZh: null, receiptIds: [], reused: true }
    : ruleWriting(a, { near, category: structure.category, subtype: structureRule.subtype });
  opts.onAnswer && writing.receiptIds.forEach(opts.onAnswer);
  return { prefilter, scores, writing, structure };
}

/** The hybrid analysis: rule prefilter, then one merged model call for score, structure and copy. */
async function runHybridAnalysis(a: AnalyzeInputArticle, opts: StepOpts = {}): Promise<AnalysisRun> {
  checkAnalysisRunning();
  if (awaitsMaterial(a)) return { prefilter: null, scores: null, writing: null, structure: null };
  const rule = rulePrefilter(a);
  const prefilter = { label: rule.label, reason: rule.reason, model: null, receiptId: null, reused: true };
  if (rule.label === "BLOCK") return { prefilter, scores: null, writing: null, structure: null };
  const threshold = selectionThreshold(a.source);
  const fragments = buildHybridFragments(a);
  const route = await modelRoute("merged");
  const request = {
    ...route,
    purpose: "merged_article",
    subject: subjectOf(a),
    promptVersion: MERGED_PROMPT_VERSION,
    system: MERGED_SYSTEM,
    user: fragments.user,
    schema: MergedSchema,
    temperature: 0.2,
    maxTokens: 8192,
    timeoutMs: 180_000,
    attemptTag: tagged(opts.attemptTag, "merged"),
  };
  await checkSavedAnalysis(subjectOf(a), [request], opts.onAnswer);
  checkAnalysisRunning();
  const res = await chatJson(request);
  opts.onAnswer?.(res.receiptId);
  const data = res.data;
  const structureRaw = StructureSchema.parse({
    scope: data.scope, category: data.category, subtype: data.subtype, platforms: data.platforms, topics: data.topics,
    tags: data.tags, subjects: data.subjects, fact: data.fact,
  });
  const structure = {
    ...normalizeStructure(structureRaw, a, { visible: fragments.visible, originals: fragments.originals }),
    model: res.model, receiptId: res.receiptId, reused: res.reused,
  };
  const scores: AnalysisRun["scores"] = threshold === null ? null : {
    model: res.model, threshold, values: [data.attentionScore], receiptIds: [res.receiptId], reused: res.reused,
  };
  const original = originalPostCopy(a.xPost, a.url);
  const t = translateInputOf(a);
  const identityInput = hybridIdentityInput(a, fragments);
  const short = isShortTweetInput(t);
  const main = collapseWhitespace(t.mainText || t.title);
  const rawItemType = asText(data.itemType);
  const derivedItemType = ITEM_TYPES_SET.has(rawItemType)
    ? rawItemType
    : String(data.subtype ?? "") === "实用攻略" ? "guide_tutorial" : ITEM_TYPE_BY_CATEGORY[structure.category ?? ""] ?? "industry_event";
  const rawRole = asText(data.authorRole);
  const derivedRole = AUTHOR_ROLES.has(rawRole) ? rawRole : a.source.firstParty ? "principal" : "observer";
  let writing: NonNullable<AnalysisRun["writing"]>;
  if (original) {
    writing = { kind: "verbatim", model: null, titleZh: original.title, summaryZh: original.summary ?? "", reasonZh: null, receiptIds: [], reused: res.reused };
  } else if (short && !needsShortTweetTranslation(main)) {
    writing = {
      kind: "verbatim", model: null, titleZh: main, summaryZh: main, reasonZh: null,
      titleEn: null, summaryEn: null, reasonEn: null, itemType: derivedItemType, authorRole: derivedRole, receiptIds: [], reused: res.reused,
    };
  } else {
    const validated = validateMergedCopy(a, data, fragments, identityInput, structure);
    if (validated.translationFallback) {
      console.error(JSON.stringify({
        level: "warn", msg: "hybrid analysis copy validation fallback", articleId: a.id, revision: a.revision, reason: validated.translationFallback.reason,
      }));
    }
    const copy = validated.translationFallback ? validated : applyLocalWording(identityInput, validated);
    writing = {
      kind: "understand", model: res.model, titleZh: copy.titleZh, summaryZh: copy.summaryZh, reasonZh: copy.reasonZh,
      titleEn: copy.titleEn, summaryEn: copy.summaryEn, reasonEn: copy.reasonEn,
      itemType: copy.itemType, authorRole: copy.authorRole, identityGuard: copy.identityGuard,
      ...(copy.translationFallback ? { translationFallback: copy.translationFallback } : {}),
      receiptIds: [], reused: res.reused,
    };
  }
  return { prefilter, scores, writing, structure };
}

/** Runs the steps on the material as it is (or reuses their receipts) without writing business results. */
export async function runAnalysis(a: AnalyzeInputArticle, opts: StepOpts = {}): Promise<AnalysisRun> {
  if (usesHarnessPipeline()) throw harnessPipelineGuard();
  if (usesHybridPipeline()) return runHybridAnalysis(a, opts);
  if (!usesModelPipeline()) return runRuleAnalysis(a, opts);
  checkAnalysisRunning();
  // Missing article text waits for a later revision, before any paid step; displayable original posts keep their judgement.
  if (awaitsMaterial(a)) return { prefilter: null, scores: null, writing: null, structure: null };
  const threshold = selectionThreshold(a.source);
  const [filter, structureInput, scoresInput] = await Promise.all([
    prefilterRequest(a, opts), structureRequest(a, opts), threshold === null ? [] : scoreRequests(a, opts),
  ]);
  await checkSavedAnalysis(subjectOf(a), [filter, structureInput, ...scoresInput], opts.onAnswer);
  const prefilter = await runPrefilter(a, filter);
  if (prefilter.receiptId !== null) opts.onAnswer?.(prefilter.receiptId);
  if (prefilter.label === "BLOCK") return { prefilter, scores: null, writing: null, structure: null };
  const original = originalPostCopy(a.xPost, a.url);
  // The structure step needs nothing from the scores: it runs beside them.
  const structure = runStructure(a, structureInput).then((value) => {
    if (value.receiptId !== null) opts.onAnswer?.(value.receiptId);
    return { value };
  }, (error: unknown) => ({ error }));
  try {
    // The score overlaps structure; structure settles before any writing starts.
    const scores = threshold === null ? null : await runScores(scoresInput, threshold, opts).catch(async (error: unknown) => {
      const parallel = await structure;
      if ("error" in parallel && isContentFilter(parallel.error)) throw parallel.error;
      throw error;
    });
    if (scores?.refused) return { contentBlocked: true, prefilter: null, scores, structure: null, writing: null };
    const sum = scoreSum(scores);
    const near = scoresSelect(scores) || (sum !== null && sum > UNDERSTAND_FLOOR * SCORE_CALLS);
    const s = await structure;
    if ("error" in s) throw s.error;
    // Writing checks the material itself and is never handed the structure's fact: given those
    // extracted conclusions, it rewrote copy that had been right.
    const draft: NonNullable<AnalysisRun["writing"]> = original
      ? { kind: "verbatim", model: null, titleZh: original.title, summaryZh: original.summary ?? "", reasonZh: null, receiptIds: [], reused: true }
      : (near ? await runUnderstand(a, opts) : null) ?? (await runSummarize(a, opts));
    if (opts.onAnswer) draft.receiptIds.forEach(opts.onAnswer);
    const writing = original ? draft : await mendWording(a, draft, opts);
    return { prefilter, scores, writing, structure: s.value };
  } finally {
    // A score/writing error or deploy must not let the job finish while a paid structure request
    // still owns a response. It settles and stores its receipt before shutdown can close the DB.
    await structure;
  }
}

/** One judgement from the steps: the selection rule, the reader-facing copy and the structure. */
export function normalizeAnalysis(run: AnalysisRun) {
  const label = run.prefilter?.label;
  const titleZh = collapseWhitespace(run.writing?.titleZh ?? "");
  const summaryZh = (run.writing?.summaryZh ?? "").trim();
  // Original posts can consist entirely of media. Model-written copy still needs a title and summary.
  const relevance = run.contentBlocked || label === "BLOCK" ? "block" : !run.writing || !titleZh || (!summaryZh && run.writing.kind !== "verbatim") ? "unknown" : "pass";
  const values = run.scores && !run.scores.refused ? run.scores.values : null;
  const score = shownScore(run.scores);
  const threshold = run.scores?.threshold ?? null;
  const selected = relevance === "pass" && scoresSelect(run.scores);
  const subjects = run.structure?.subjects ?? [];
  const tags = [...(run.structure?.tags ?? [])];
  return {
    relevance,
    selected,
    score,
    scores: values,
    scoreModel: run.scores?.model ?? null,
    scoreRefused: run.scores?.refused ?? false,
    threshold,
    category: run.structure?.category ?? null,
    tags,
    subjects,
    titleZh,
    summaryZh,
    reasonZh: run.writing?.reasonZh ?? null,
    titleEn: collapseWhitespace(run.writing?.titleEn ?? "") || null,
    summaryEn: (run.writing?.summaryEn ?? "").trim() || null,
    reasonEn: run.writing?.reasonEn?.trim() || null,
    scope: run.structure?.scope ?? "unknown",
    fact: run.structure?.fact ?? null,
  };
}

export interface AnalyzeResult {
  analysisId: number | null;
  stale: boolean;
  /** The article page is to be fetched first; nothing was committed. */
  needsBody?: boolean;
  projectionCommitted?: boolean;
  output: ReturnType<typeof normalizeAnalysis> | null;
  receiptIds: number[];
  reused: boolean;
}

/** The analysis-stage harness runs from scripts/harness-editor.ts; the per-article job must not silently use rules/model. */
export class HarnessPipelineGuardError extends Error {
  constructor() {
    super("GAMESNEWS_PIPELINE_ENGINE=harness: analysis runs through the editor harness (node --env-file=.env scripts/harness-editor.ts); content.analyze does not fall back to rules/model in this mode");
  }
}
export function harnessPipelineGuard(): HarnessPipelineGuardError {
  return new HarnessPipelineGuardError();
}

/**
 * Writes one analysis row, completes its receipts, updates processing_state and handles the blocked
 * republish in one transaction. Shared by analyzeArticle and the harness so the stored contract is
 * identical.
 */
export async function commitAnalysisRecord(input: {
  articleId: string;
  inputRevision: number;
  out: ReturnType<typeof normalizeAnalysis>;
  detail: Record<string, unknown>;
  receiptIds: number[];
  origin: "model" | "rule";
  model: string | null;
  promptVersionUsed: string;
  contentBlocked?: boolean;
  /** Runs inside the same transaction when `!stale && !contentBlocked` (atomic projection/enqueue). */
  afterCommitTx?: (tx: Tx) => Promise<void>;
}): Promise<{ analysisId: number; stale: boolean; projectionCommitted: boolean }> {
  return sql.begin(async (tx) => {
    const [current] = await tx<{ revision: number }[]>`SELECT revision FROM articles WHERE id = ${input.articleId} FOR UPDATE`;
    const stale = !current || current.revision !== input.inputRevision;
    const evidence = stale && input.contentBlocked ? { ...input.detail, stale: true } : input.detail;
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO analyses (article_id, input_revision, origin, model, prompt_version, receipt_ids, relevance, category, tags,
        subjects, title_zh, summary_zh, reason_zh, title_en, summary_en, reason_en, score, selected, output)
      VALUES (${input.articleId}, ${input.inputRevision}, ${input.origin}, ${input.model}, ${input.promptVersionUsed}, ${input.receiptIds},
        ${input.out.relevance}, ${input.out.category}, ${input.out.tags}, ${input.out.subjects}, ${input.out.titleZh}, ${input.out.summaryZh}, ${input.out.reasonZh},
        ${input.out.titleEn}, ${input.out.summaryEn}, ${input.out.reasonEn}, ${input.out.score}, ${input.out.selected}, ${tx.json(evidence as never)})
      RETURNING id`;
    for (const id of input.receiptIds) await completeReceipt(tx, id);
    if (!stale) {
      await tx`UPDATE articles SET processing_state = ${input.out.relevance === "block" ? "blocked" : "analyzed"}, processing_error = NULL WHERE id = ${input.articleId}`;
    }
    if (!stale && input.contentBlocked) {
      await republishTx(tx, input.articleId);
      await tx`UPDATE articles SET processing_attempts = 0, processing_retry_at = NULL, processing_queued_at = NULL WHERE id = ${input.articleId}`;
    } else if (!stale && input.afterCommitTx) {
      await input.afterCommitTx(tx);
    }
    return { analysisId: row!.id, stale, projectionCommitted: !stale && (!!input.contentBlocked || !!input.afterCommitTx) };
  });
}

/**
 * Analyses the current revision and commits the judgement. A result computed for an older revision
 * is kept for traceability but never overwrites a newer input (stale = true).
 */
export async function analyzeArticle(articleId: string, opts: StepOpts = {}): Promise<AnalyzeResult | null> {
  if (usesHarnessPipeline()) throw harnessPipelineGuard();
  if (config.freezeArticlesBefore) {
    const [article] = await sql<{ created_at: Date }[]>`SELECT created_at FROM articles WHERE id = ${articleId}`;
    if (!article || isFrozenArticle(article.created_at)) return null;
  }
  const input = await loadAnalyzeInput(articleId);
  if (!input) return null;
  // Its page first; extraction queues the analysis again (normally the queue already routed it there).
  if (waitsForPage(input)) return { analysisId: null, stale: false, needsBody: true, output: null, receiptIds: [], reused: true };
  // Only close successful steps from this attempt, never another evaluation of the same revision.
  const partial: number[] = [];
  const run: AnalysisRun = await runAnalysis(input, { ...opts, onAnswer: id => partial.push(id) }).catch((error: unknown) => {
    if (!isContentFilter(error)) throw error;
    return { contentBlocked: true, prefilter: null, scores: null, writing: null, structure: null };
  });
  const out = normalizeAnalysis(run);
  const receiptIds = run.contentBlocked ? partial : [...new Set([
    ...(run.prefilter?.receiptId != null ? [run.prefilter.receiptId] : []), ...(run.scores?.receiptIds ?? []), ...(run.writing?.receiptIds ?? []),
    ...(run.structure?.receiptId != null ? [run.structure.receiptId] : []),
  ])];
  const w = run.writing;
  const detail = {
    ...(run.contentBlocked ? { contentBlocked: true } : {}),
    prefilter: run.prefilter && { label: run.prefilter.label, reason: run.prefilter.reason },
    scores: out.scores, scoreModel: out.scoreModel, threshold: out.threshold, ...(out.scoreRefused ? { scoreRefused: true } : {}),
    ...(w ? { writer: w.kind, writerModel: w.model, itemType: w.itemType ?? null, authorRole: w.authorRole ?? null } : {}),
    ...(w?.identityGuard?.outcome === "fallback" ? { identityGuard: w.identityGuard } : {}),
    ...(w?.translationFallback ? { translationFallback: w.translationFallback } : {}),
    scope: out.scope, fact: out.fact,
  };
  const committed = await commitAnalysisRecord({
    articleId,
    inputRevision: input.revision,
    out,
    detail,
    receiptIds,
    origin: (usesModelPipeline() || usesHybridPipeline()) ? "model" : "rule",
    model: usesModelPipeline() || usesHybridPipeline()
      ? (w?.model ?? run.prefilter?.model ?? run.structure?.model ?? out.scoreModel ?? null)
      : (out.scoreModel ?? null),
    promptVersionUsed: usesHybridPipeline() ? MERGED_PROMPT_VERSION : ANALYZE_PROMPT_VERSION,
    contentBlocked: run.contentBlocked,
  });
  const reused = (run.prefilter?.reused ?? true) && (run.scores?.reused ?? true) && (w?.reused ?? true) && (run.structure?.reused ?? true);
  return { ...committed, output: out, receiptIds, reused };
}
