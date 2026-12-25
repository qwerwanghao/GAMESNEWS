// Persistence for the v2 analysis harness: preserves the analyses contract and publication/grouping
// path without modifying analyze.ts (SCORE_CALLS=1). For borderline two-score evaluations, passes the
// floored mean to normalizeAnalysis() while storing both raw scores, five-dimension audit data,
// borderline rescore metadata, Tier-2 number warnings, and fallback truncation markers in analyses.output.
import { sql } from "../../db.ts";
import { publishArticle } from "../../publication/publish.ts";
import { enqueue, QUEUES } from "../../jobs/queue.ts";
import { groupingPriority, needsGrouping } from "../../jobs/content.ts";
import { ANALYZE_PROMPT_VERSION, commitAnalysisRecord, normalizeAnalysis, type AnalysisRun } from "../analyze.ts";
import { HARNESS_PROMPT_VERSION } from "./tools.ts";
import { aggregateBorderlineScores, type HarnessDimensions } from "./scoring.ts";
import type { HarnessNormalizedAnalysis } from "./validate.ts";

export interface BorderlineRescoreRecord {
  firstScore: number;
  secondScore: number;
  finalScore: number;
  threshold: number;
  secondDimensions: HarnessDimensions;
  receiptId: number;
  reused: boolean;
}

export interface CommitHarnessInput {
  articleId: string;
  revision: number;
  normalized: HarnessNormalizedAnalysis;
  prefilter: { label: "PASS" | "BLOCK" | "UNKNOWN"; reason: string };
  threshold: number | null;
  model: string;
  receiptIds: number[];
  reused: boolean;
  protocol: "native" | "json";
  repairsUsed: number;
  /** Actual article source/backfill state, used by needsGrouping and grouping priority. */
  participationMode: string;
  historical: boolean;
  scoreValues?: number[];
  borderlineRescore?: BorderlineRescoreRecord;
}

function harnessRun(input: CommitHarnessInput, receiptIds: number[], finalScore: number): AnalysisRun {
  const n = input.normalized;
  const writing: NonNullable<AnalysisRun["writing"]> = {
    kind: "understand",
    model: input.model,
    titleZh: n.titleZh,
    summaryZh: n.summaryZh,
    reasonZh: n.reasonZh,
    titleEn: n.titleEn,
    summaryEn: n.summaryEn,
    reasonEn: n.reasonEn,
    itemType: n.itemType,
    authorRole: n.authorRole,
    identityGuard: n.identityGuard,
    ...(n.translationFallback ? { translationFallback: n.translationFallback } : {}),
    receiptIds,
    reused: input.reused,
  };
  return {
    prefilter: { label: input.prefilter.label, reason: input.prefilter.reason, model: null, receiptId: null, reused: true },
    scores: input.threshold === null ? null : {
      model: input.model, threshold: input.threshold, values: [finalScore], receiptIds, reused: input.reused,
    },
    writing,
    structure: {
      category: n.category as ReturnType<typeof normalizeAnalysis>["category"],
      tags: n.tags,
      subjects: n.subjects,
      scope: n.scope,
      fact: n.fact,
      model: input.model,
      receiptId: receiptIds[receiptIds.length - 1] ?? null,
      reused: input.reused,
    },
  };
}

/** Order-preserving deduplication keeping only positive safe integer receipt IDs. */
export function normalizeReceiptIds(ids: readonly unknown[] | null | undefined): number[] {
  if (!ids?.length) return [];
  const seen = new Set<number>();
  const out: number[] = [];
  for (const id of ids) {
    if (typeof id === "number" && Number.isSafeInteger(id) && id > 0 && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/** Commits a validated harness analysis, then publishes and queues grouping like content.analyze. */
export async function commitHarnessAnalysis(input: CommitHarnessInput): Promise<{ analysisId: number; stale: boolean; output: ReturnType<typeof normalizeAnalysis> }> {
  const receiptIds = normalizeReceiptIds(input.receiptIds);
  const n = input.normalized;
  const scoreValues = input.scoreValues?.length ? input.scoreValues : [n.attentionScore];
  const finalScore = scoreValues.length >= 2 ? aggregateBorderlineScores(scoreValues[0]!, scoreValues[1]!) : scoreValues[0]!;
  const run = harnessRun(input, receiptIds, finalScore);
  const out = normalizeAnalysis(run);
  const w = run.writing!;
  const storedScores = input.threshold === null ? null : scoreValues;
  const detail: Record<string, unknown> = {
    prefilter: run.prefilter && { label: run.prefilter.label, reason: run.prefilter.reason },
    scores: storedScores,
    scoreModel: out.scoreModel,
    threshold: out.threshold,
    writer: w.kind,
    writerModel: w.model,
    itemType: w.itemType ?? null,
    authorRole: w.authorRole ?? null,
    ...(w.identityGuard?.outcome === "fallback" ? { identityGuard: w.identityGuard } : {}),
    ...(n.translationFallback ? { translationFallback: n.translationFallback } : {}),
    scope: out.scope,
    fact: out.fact,
    harness: {
      promptVersion: HARNESS_PROMPT_VERSION,
      protocol: input.protocol,
      repairsUsed: input.repairsUsed,
      warnings: n.warnings,
      dimensions: n.dimensions,
      scoreWeights: n.scoreWeights,
      ...(input.borderlineRescore ? { borderlineRescore: input.borderlineRescore } : {}),
      ...(n.numberWarnings?.length ? { numberWarnings: n.numberWarnings } : {}),
      ...(n.lengthTruncated?.length ? { lengthTruncated: n.lengthTruncated } : {}),
    },
  };
  const committed = await commitAnalysisRecord({
    articleId: input.articleId,
    inputRevision: input.revision,
    out,
    detail,
    receiptIds,
    origin: "model",
    model: input.model,
    promptVersionUsed: HARNESS_PROMPT_VERSION,
  });
  if (n.translationFallback) {
    console.error(JSON.stringify({
      level: "warn", msg: "harness analysis translation fallback", articleId: input.articleId, revision: input.revision,
      fields: n.translationFallback.fields, reason: n.translationFallback.reason,
    }));
  }
  if (n.numberWarnings?.length) {
    console.warn(JSON.stringify({
      level: "warn", msg: "harness number tier2 soft warning", articleId: input.articleId, revision: input.revision,
      warnings: n.numberWarnings,
    }));
  }
  if (n.lengthTruncated?.length) {
    console.warn(JSON.stringify({
      level: "warn", msg: "harness length safe truncation fallback", articleId: input.articleId, revision: input.revision,
      truncated: n.lengthTruncated,
    }));
  }
  if (!committed.stale) {
    await publishArticle(input.articleId);
    if (needsGrouping({ participationMode: input.participationMode, historical: input.historical, relevance: out.relevance })) {
      await enqueue(QUEUES.group, { articleId: input.articleId }, { singletonKey: input.articleId, priority: groupingPriority({ signal: false, historical: input.historical }) });
    }
    await sql`UPDATE articles SET processing_attempts = 0, processing_retry_at = NULL, processing_queued_at = NULL
              WHERE id = ${input.articleId} AND revision = ${input.revision}`;
  }
  return { analysisId: committed.analysisId, stale: committed.stale, output: { ...out, scores: storedScores } };
}

/** Records a provider content-filter block: no reader copy, article blocked and withdrawn like contentBlocked. */
export async function commitHarnessContentBlocked(input: {
  articleId: string;
  revision: number;
  prefilter: { label: "PASS" | "UNKNOWN"; reason: string };
  model: string;
  receiptIds: number[];
}): Promise<{ analysisId: number; stale: boolean }> {
  const run: AnalysisRun = {
    contentBlocked: true,
    prefilter: { label: input.prefilter.label, reason: "content filter", model: null, receiptId: null, reused: true },
    scores: null, writing: null, structure: null,
  };
  const out = normalizeAnalysis(run);
  const detail = {
    contentBlocked: true,
    prefilter: { label: input.prefilter.label, reason: "content filter" },
    scores: out.scores, scoreModel: out.scoreModel, threshold: out.threshold,
    scope: out.scope, fact: out.fact,
    harness: { promptVersion: HARNESS_PROMPT_VERSION, contentBlocked: true },
  };
  const receiptIds = normalizeReceiptIds(input.receiptIds);
  const committed = await commitAnalysisRecord({
    articleId: input.articleId,
    inputRevision: input.revision,
    out,
    detail,
    receiptIds,
    origin: "model",
    model: input.model,
    promptVersionUsed: HARNESS_PROMPT_VERSION,
    contentBlocked: true,
  });
  if (!committed.stale) {
    await sql`UPDATE articles SET processing_attempts = 0, processing_retry_at = NULL, processing_queued_at = NULL
              WHERE id = ${input.articleId} AND revision = ${input.revision}`;
  }
  return { analysisId: committed.analysisId, stale: committed.stale };
}

/** Records a rule-prefilter BLOCK without any model call, matching the existing rule pipeline row. */
export async function commitHarnessBlock(input: {
  articleId: string;
  revision: number;
  prefilter: { label: "BLOCK"; reason: string };
}): Promise<{ analysisId: number; stale: boolean }> {
  const run: AnalysisRun = { prefilter: { ...input.prefilter, model: null, receiptId: null, reused: true }, scores: null, writing: null, structure: null };
  const out = normalizeAnalysis(run);
  const detail = {
    prefilter: { label: input.prefilter.label, reason: input.prefilter.reason },
    scores: out.scores, scoreModel: out.scoreModel, threshold: out.threshold, scope: out.scope, fact: out.fact,
  };
  const committed = await commitAnalysisRecord({
    articleId: input.articleId,
    inputRevision: input.revision,
    out,
    detail,
    receiptIds: [],
    origin: "rule",
    model: null,
    promptVersionUsed: ANALYZE_PROMPT_VERSION,
  });
  if (!committed.stale) {
    await publishArticle(input.articleId);
    await sql`UPDATE articles SET processing_attempts = 0, processing_retry_at = NULL, processing_queued_at = NULL
              WHERE id = ${input.articleId} AND revision = ${input.revision}`;
  }
  return { analysisId: committed.analysisId, stale: committed.stale };
}

/** Marks a failed harness article without writing any analysis row (no half-finished content). */
export async function markHarnessArticleFailed(articleId: string, revision: number, reason: string): Promise<{ stale: boolean }> {
  const message = `harness: ${reason}`.slice(0, 500);
  const [updated] = await sql<{ id: string }[]>`UPDATE articles SET processing_state = 'failed', processing_error = ${message},
              processing_attempts = processing_attempts + 1, processing_retry_at = NULL, processing_queued_at = NULL
            WHERE id = ${articleId} AND revision = ${revision} RETURNING id`;
  const stale = !updated;
  console.error(JSON.stringify({ level: "warn", msg: "harness article failed", articleId, revision, stale, reason: message }));
  return { stale };
}

/** Records a model skip: no reader copy, no analysis row, the article is not selected again unless requeued. */
export async function markHarnessArticleSkipped(articleId: string, revision: number, reason: string, note?: string): Promise<{ stale: boolean }> {
  const message = `harness skipped: ${reason}${note ? ` — ${note}` : ""}`.slice(0, 500);
  const [updated] = await sql<{ id: string }[]>`UPDATE articles SET processing_state = 'skipped', processing_error = ${message},
              processing_attempts = 0, processing_retry_at = NULL, processing_queued_at = NULL
            WHERE id = ${articleId} AND revision = ${revision} RETURNING id`;
  return { stale: !updated };
}
