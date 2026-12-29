// The relation between a report and candidate facts: prompts, schemas, candidate
// descriptions and the pure decision rules. group.ts does the reading and writing around them.
//
// A judgement is one of four relations. SAME_OCCURRENCE: the same real-world happening (one launch
// with its models, prices and details; the same ruling, report, incident or interview from any outlet).
// SAME_STORY: a direct development of that happening (teaser and launch, launch and a review or a
// third-party listing, an incident and the response). UNRELATED: a different happening, even for the
// same product or company. ROUNDUP: one side is a multi-topic digest. Asking for one of these relations
// with both reports fully described is what makes the judge usable: a yes/no question with
// "prefer no" refused half of the true merges (measured on labelled pairs).
import { z } from "zod";
import { describePublicationTime } from "../sources/dates.ts";
import { promptText, promptVersion } from "../editorial/prompts.ts";
import { toSimplifiedZh } from "../lib/zh-simplified.ts";

export const RELATE_PROMPT_VERSION = promptVersion("group-pair", "group-signal");
export const BATCH_PROMPT_VERSION = promptVersion("group-batch");

/**
 * Saved original evidence per report, shared by rendering and selected-background retrieval. Long analyses
 * put their conclusions last; 8k retains late evidence while avoiding paying for the full tail of long articles.
 */
export const GROUP_BODY_CHARS = 8_000;

export const RELATIONS = ["SAME_OCCURRENCE", "SAME_STORY", "UNRELATED", "ROUNDUP"] as const;
export type Relation = (typeof RELATIONS)[number];

export interface ReportView {
  title: string;
  source: string;
  firstParty: boolean;
  at: Date | null;
  publicationTime?: string | null;
  summary: string | null;
  /** Saved source evidence for the current value judgement; identity candidates stay concise. */
  sourceText?: string | null;
  scope?: "single" | "composite" | "unknown";
  frame?: { subject?: string | null; action?: string | null; object?: string | null; occurredAt?: string | null } | null;
}

/** A previously selected report, with its stored source evidence; it has no candidate fact id. */
export interface ReadingContext { report: ReportView; sourceText: string | null }

export interface CandidateView {
  factId: number;
  storyId: number;
  factTitle: string;
  /** Reports already attached to the fact. */
  members: number;
  /** The fact that started its story: developments attach only here (no chaining through developments). */
  storyRoot: boolean;
  /** Recall similarity with the query (cosine of the two embeddings, or the lexical fallback's overlap). */
  score: number;
  report: ReportView;
  /** Only a report already visible in 精选 counts as coverage the reader has seen. */
  selected?: boolean;
  selectedReport?: ReportView | null;
}

export interface SelectionValue { addsValue: boolean; reason: string }

export interface Verdict {
  relation: Relation;
  confidence: number;
  note: string;
}

/**
 * The relation prompts (industry/prompts/group-*.md): a new report against candidate facts with its
 * reading value, a pair, a signal post.
 */
export const BATCH_SYSTEM = promptText("group-batch");
export const PAIR_SYSTEM = promptText("group-pair");
export const SIGNAL_SYSTEM = promptText("group-signal");

const RelationSchema = z.enum(RELATIONS);

export const BatchSchema = z.object({
  query: z.string().max(400).catch(""),
  decisions: z
    .array(z.object({ id: z.string().regex(/^C[1-9]\d*$/), relation: RelationSchema, confidence: z.number().min(0).max(1), note: z.string().max(400).catch("") })),
  selection: z.object({ addsValue: z.boolean(), reason: z.string().trim().min(1).max(400) }),
});

export const PairSchema = z.object({
  a: z.string().max(400).catch(""),
  b: z.string().max(400).catch(""),
  relation: RelationSchema,
  difference: z.string().max(400).catch(""),
  confidence: z.number().min(0).max(1),
});

export const SignalSchema = z.object({
  decisions: z.array(z.object({ id: z.string().regex(/^C[1-9]\d*$/), relation: RelationSchema, confidence: z.number().min(0).max(1) })),
});

export function describeReport(r: ReportView, label: string, extra = "", summaryLimit = 360): string {
  const f = r.frame;
  return [
    `【${label}】${extra}`,
    `标题：${r.title}`,
    `来源：${r.source}${r.firstParty ? "（当事方/官方）" : ""}｜发布时间：${describePublicationTime(r.at, r.publicationTime)}`,
    `摘要：${(r.summary ?? "").slice(0, summaryLimit) || "（无）"}`,
    r.scope && r.scope !== "unknown" ? `资料范围：${r.scope === "composite" ? "多个独立发生的综合稿" : "单一具体发生或议题"}` : null,
    f && (f.subject || f.action || f.object)
      ? `事实要素：主体=${f.subject || "?"}；动作=${f.action || "?"}；对象=${f.object || "?"}；日期=${f.occurredAt || "未知"}`
      : null,
    r.sourceText ? `【原文证据】\n${r.sourceText.slice(0, GROUP_BODY_CHARS)}\n【原文证据结束】` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

export const candidateKey = (index: number) => `C${index + 1}`;

export function batchUser(query: ReportView, cands: CandidateView[], queryLabel = "新报道", reading: ReadingContext[] = []): string {
  const list = cands
    .map((c, i) => [
      describeReport(c.report, `候选 ${candidateKey(i)}`, `（该事实已有 ${c.members} 篇报道；事实标题：${c.factTitle}）`),
      queryLabel === "新报道" ? c.selected && c.selectedReport
        ? describeReport(c.selectedReport, "已公开精选", "（增量只与这篇已展示的内容比较）")
        : "【尚无公开精选】该候选只用于身份判断。" : null,
    ].filter(Boolean).join("\n"))
    .join("\n\n");
  const background = reading.map(({ report, sourceText }, i) => [
    describeReport(report, `已公开精选阅读背景 R${i + 1}`, "（只比较信息覆盖，不是事实候选）", 2000),
    sourceText ? `【该已选报道的原文证据】\n${sourceText.slice(0, GROUP_BODY_CHARS)}\n【原文证据结束】` : null,
  ].filter(Boolean).join("\n")).join("\n\n");
  return `${describeReport(query, queryLabel)}\n\n${list}${background ? `\n\n${background}` : ""}\n\n${queryLabel}与每个候选的关系是什么？${background ? "同时比较所有已公开精选内容，判断新增价值；无事实候选时 decisions=[]。" : ""}`;
}

export function pairUser(a: ReportView, b: ReportView): string {
  return `${describeReport(a, "报道 A")}\n\n${describeReport(b, "报道 B")}\n\n这两篇报道是什么关系？`;
}

/** An identity answer must address every supplied candidate exactly once. */
export function completeDecisions(decisions: Array<{ id: string }>, count: number): boolean {
  const ids = new Set(decisions.map(d => d.id));
  return decisions.length === count && ids.size === count && Array.from({ length: count }, (_, i) => candidateKey(i)).every(id => ids.has(id));
}

/** Verdicts by fact id; missing answers are failures, never assertions of unrelatedness. */
export function verdictsByFact(decisions: Array<{ id: string; relation: Relation; confidence: number; note?: string }>, cands: CandidateView[]): Map<number, Verdict> {
  if (!completeDecisions(decisions, cands.length)) throw new Error("Identity answer must cover every candidate exactly once");
  const out = new Map<number, Verdict>();
  for (const d of decisions) {
    const n = Number(String(d.id).trim().replace(/^C/i, ""));
    const c = Number.isInteger(n) ? cands[n - 1] : undefined;
    if (c && !out.has(c.factId)) out.set(c.factId, { relation: d.relation, confidence: d.confidence, note: d.note ?? "" });
  }
  return out;
}

/** Candidates the model calls the same occurrence, most confident first (recall similarity breaks ties). */
export function sameOccurrence(cands: CandidateView[], verdicts: Map<number, Verdict>): CandidateView[] {
  return cands
    .filter((c) => verdicts.get(c.factId)?.relation === "SAME_OCCURRENCE")
    .sort((a, b) => (verdicts.get(b.factId)!.confidence - verdicts.get(a.factId)!.confidence) || (b.score - a.score));
}

/** The story a development joins: the most similar candidate that is its story's root occurrence. */
export function storyForDevelopment(cands: CandidateView[], verdicts: Map<number, Verdict>): CandidateView | null {
  return cands.filter((c) => c.storyRoot && verdicts.get(c.factId)?.relation === "SAME_STORY").sort((a, b) => b.score - a.score)[0] ?? null;
}

/** A discussion post counts for a fact it reports, or one it clearly reacts to. */
export function signalTarget(cands: CandidateView[], verdicts: Map<number, Verdict>, minReactionConfidence = 0.8): CandidateView | null {
  return (
    sameOccurrence(cands, verdicts)[0] ??
    cands
      .filter((c) => verdicts.get(c.factId)?.relation === "SAME_STORY" && verdicts.get(c.factId)!.confidence >= minReactionConfidence)
      .sort((a, b) => b.score - a.score)[0] ??
    null
  );
}

/** How sure a relation must be before a report counts as evidence that two stories are one. */
export const TIE_MIN_CONFIDENCE = 0.8;

/** The relations that tie a report to a candidate: the same occurrence, or a direct development of it. */
export const TIE_RELATIONS: Relation[] = ["SAME_OCCURRENCE", "SAME_STORY"];

/** A report is firmly tied to a candidate it calls the same occurrence or a direct development of (in SQL: related.ts firmTie). */
export function firmlyTied(relation: string | undefined, confidence: number | undefined, minConfidence = TIE_MIN_CONFIDENCE): boolean {
  return TIE_RELATIONS.includes(relation as Relation) && (confidence ?? 0) >= minConfidence;
}

/**
 * The review model's bar for merging two stories. It reports 0.75 for most developments it agrees
 * with: on the reference pairs story-level precision is 0.944 and recall 0.962 at
 * 0.75, against 0.964 and 0.896 at 0.8, and on 170 real root pairs the extra merges read as right.
 */
export const STORY_REVIEW_MIN_CONFIDENCE = 0.75;

/** The text a report is embedded with: title and the start of the summary, the same on both sides of a comparison. */
export function reportText(title: string, summary: string | null | undefined): string {
  return `${title}。${(summary ?? "").slice(0, 300)}`;
}

/** The text a discussion post is embedded with: its title and the start of its body. */
export const signalText = (a: { title: string; body_text: string | null }) => reportText(a.title, a.body_text?.slice(0, 300) ?? null);

const GENERIC_LATIN = new Set([
  "steam", "playstation", "nintendo", "switch", "xbox", "android", "iphone", "apple", "google", "microsoft", "sony", "valve", "nvidia", "intel",
  "games", "gaming", "game", "studio", "studios", "series", "update", "updates", "trailer", "review", "reviews", "release", "releases", "edition",
  "official", "online", "mobile", "version", "launch", "launches", "digital", "action", "world", "first", "video", "guide", "store", "multiplayer",
  "download", "preview", "platform", "platforms", "console", "support", "global", "player", "players", "developer", "publisher", "franchise",
  "announced", "available", "exclusive", "content", "feature", "features", "gameplay", "character", "characters", "season", "chapter", "episode",
  "expansion", "remake", "remaster", "sequel", "bundle", "discount", "percent", "million", "billion", "second", "third", "early", "access",
  "april", "march", "august", "october", "november", "december", "january", "february", "summer", "winter", "spring", "autumn", "today", "tomorrow",
  "steamvr", "quest", "direct", "showcase", "awards", "next", "fest", "demo", "beta", "alpha", "patch", "hotfix", "driver", "drivers", "linux", "windows", "macos",
]);

function normalizeSimplified(simplified: string): string {
  return simplified.toLowerCase().replace(/['’`]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function normalizeLexical(s: string): string {
  return normalizeSimplified(toSimplifiedZh(s));
}

function normalizedBigrams(normalized: string): Set<string> {
  const chars = [...normalized.replace(/\s+/g, "")];
  return new Set(chars.map((_c, i) => chars.slice(i, i + 2).join("")).filter((g) => g.length === 2));
}

function diceOfNormalized(nx: string, ny: string): number {
  const x = normalizedBigrams(nx), y = normalizedBigrams(ny);
  if (!x.size || !y.size) return 0;
  let inter = 0;
  for (const item of x) if (y.has(item)) inter++;
  return (2 * inter) / (x.size + y.size);
}

function quotedTitles(s: string): Set<string> {
  const out = new Set<string>();
  for (const m of s.matchAll(/《([^《》]{2,40})》/g)) {
    const t = normalizeLexical(m[1]!).replace(/\s+/g, "");
    if (t.length >= 2) out.add(t);
  }
  return out;
}

function distinctiveLatinTokens(s: string): Set<string> {
  const out = new Set<string>();
  const cleaned = s.toLowerCase().replace(/['’`]/g, "");
  for (const m of cleaned.matchAll(/[a-z][a-z0-9]{4,}/g)) {
    if (!GENERIC_LATIN.has(m[0])) out.add(m[0]);
  }
  return out;
}

/** Lexical stand-in for cosine when embeddings are off (no embedding key): normalized bigrams plus shared work titles/tokens. */
export function lexicalSimilarity(a: string, b: string): number {
  const grams = (s: string) => {
    const chars = [...normalizeLexical(s).replace(/\s+/g, "")];
    return new Set(chars.map((_c, i) => chars.slice(i, i + 2).join("")).filter((g) => g.length === 2));
  };
  const overlap = (x: Set<string>, y: Set<string>) => {
    if (!x.size || !y.size) return 0;
    let inter = 0;
    for (const item of x) if (y.has(item)) inter++;
    return inter / Math.min(x.size, y.size);
  };
  const fullScore = overlap(grams(a), grams(b));
  const titleScore = overlap(grams(a.split("。")[0] ?? a), grams(b.split("。")[0] ?? b));
  let score = Math.max(fullScore, titleScore * 0.9);
  const qa = quotedTitles(a), qb = quotedTitles(b);
  for (const t of qa) if (qb.has(t)) score = Math.max(score, 0.35);
  const la = distinctiveLatinTokens(a), lb = distinctiveLatinTokens(b);
  let sharedLatin = 0;
  for (const t of la) if (lb.has(t)) sharedLatin++;
  if (sharedLatin >= 1 && score >= 0.12) score = Math.max(score, 0.30);
  if (sharedLatin >= 2) score = Math.max(score, 0.35);
  return Math.min(1, score);
}

/** Symmetric bigram Dice similarity over normalized text: no title shortcut and no min-size bias. */
export function symmetricBigramSimilarity(a: string, b: string): number {
  return diceOfNormalized(normalizeLexical(a), normalizeLexical(b));
}

/** Recurring columns / notices are expected to reuse the same generic headline week after week. */
const RECURRING_TITLE = /(?:周销量榜|销量榜|周报|月报|每周|本周|发售表|排行榜|榜单|更新公告|更新日志|版本更新|维护公告|patch notes|weekly|roundup|top \d+)/iu;

/**
 * Final rule-grouping similarity: symmetric full-text (title + summary) bigram Dice, never the
 * recall shortcut's titleScore*0.9. A shared title alone cannot merge different summaries, and a
 * short title contained in a longer headline needs the summaries to agree too.
 */
export function ruleTextSimilarity(
  a: { title: string; summary?: string | null },
  b: { title: string; summary?: string | null },
): number {
  const sta = toSimplifiedZh(a.title), stb = toSimplifiedZh(b.title);
  const ta = normalizeSimplified(sta), tb = normalizeSimplified(stb);
  if (!ta || !tb) return 0;
  const sa = normalizeLexical(a.summary ?? ""), sb = normalizeLexical(b.summary ?? "");
  const full = diceOfNormalized(`${ta} ${sa}`, `${tb} ${sb}`);
  const titleSim = diceOfNormalized(ta, tb);
  const titlesEqual = ta === tb;
  const recurring = RECURRING_TITLE.test(sta) || RECURRING_TITLE.test(stb);
  if (titlesEqual) {
    if (sa && sb) {
      const bodySim = diceOfNormalized(sa, sb);
      if (bodySim < 0.65) return Math.min(full, bodySim);
      if (recurring && bodySim < 0.85) return Math.min(full, bodySim * 0.8);
      return full;
    }
    if (sa || sb) return Math.min(full, 0.5);
    return recurring ? 0 : full;
  }
  if (sa && sb) {
    const bodySim = diceOfNormalized(sa, sb);
    const contained = (ta.includes(tb) || tb.includes(ta)) && Math.min(ta.length, tb.length) / Math.max(ta.length, tb.length) < 0.85;
    if (contained && bodySim < 0.72) return Math.min(full, bodySim * 0.8);
    if (recurring && bodySim < 0.85) return Math.min(full, bodySim * 0.8);
    if (titleSim >= 0.75 && bodySim < 0.5) return Math.min(full, bodySim);
    return full;
  }
  // One or both summaries are missing: a title alone is not enough to merge different headlines.
  return Math.min(full, 0.5);
}

/** Card dedupe threshold on ruleTextSimilarity (zh or en text). */
export const CARD_RULE_MIN_SIM = 0.84;

/**
 * Bilingual card similarity: the higher of the Chinese-title/summary and English-title/summary
 * ruleTextSimilarity scores. Either language being missing fails that side's comparison (0).
 */
export function cardSimilarity(
  a: { title: string; summary?: string | null; titleEn?: string | null; summaryEn?: string | null },
  b: { title: string; summary?: string | null; titleEn?: string | null; summaryEn?: string | null },
): number {
  const zh = ruleTextSimilarity({ title: a.title, summary: a.summary }, { title: b.title, summary: b.summary });
  const enA = a.titleEn?.trim(), enB = b.titleEn?.trim();
  const en = enA && enB ? ruleTextSimilarity({ title: enA, summary: a.summaryEn }, { title: enB, summary: b.summaryEn }) : 0;
  return Math.max(zh, en);
}
