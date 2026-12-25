// Content processing: body extraction when the source needs it → analysis → publish → event grouping.
// Every article reaches the queues through queueProcessing, which records when it was queued. A failed
// step records when to try again, and the sweep (content.sweep) is the timer that queues it then; it
// also queues articles whose job was never created or has waited half an hour. A provider outage makes
// an article wait and retry with backoff; only a permanent refusal or exhausted retries end in
// "failed", which the admin re-queues in bulk.
import type { PgBoss } from "pg-boss";
import { config, isFrozenArticle } from "../config.ts";
import { sql, type Db } from "../db.ts";
import { extractArticleBody } from "../content/article-body.ts";
import { pageFetchable } from "../content/extract.ts";
import { analyzeArticle, HarnessPipelineGuardError } from "../editorial/analyze.ts";
import { usesHarnessPipeline } from "../editorial/engine.ts";
import { isHistorical } from "../content/materials.ts";
import { publishArticle } from "../publication/publish.ts";
import { BudgetExceededError, failedReceiptId, failureKind } from "../providers/receipts.ts";
import { readsWhole } from "../sources/uses.ts";
import { enqueue, QUEUES, shutdownSignal, work } from "./queue.ts";

/** Minutes to wait after the n-th failed attempt; one more failure after the last ends in "failed". */
const RETRY_MINUTES = [5, 10, 20, 40, 60, 120, 240, 360];
/** Unusable model output is retried less: each retry is a paid call. */
const MAX_OUTPUT_FAILURES = 3;
/** Extraction gives up after this many errors and the article is judged on what it has. */
const MAX_EXTRACT_FAILURES = 3;
/** An article queued this long ago is queued again, in case its job was lost. */
const QUEUED_STALE = "30 minutes";
/**
 * With MODEL_CALLS_ENABLED=false (or no model configured) analysis waits instead of failing: the article
 * keeps its place and the sweep looks again this much later, so a switch turned back on resumes the
 * backlog by itself. Stopping for a deploy or a cost pause is not the article's failure.
 */
const MODEL_OFF_RETRY_MINUTES = 10;

type Step = "extract" | "analyze";

interface Route {
  step: Step;
  /** Not an editorial source: no analysis; the post goes straight to event grouping as discussion evidence. */
  signal: boolean;
  historical: boolean;
}

/**
 * The article's next step: its body first while none is confirmed and the source asks for full text,
 * when there is only a title or a feed summary (the analysis judges the whole article), or when an X
 * post links an X Article (fetched before judging; a discussion post only while it is news, as
 * history adds no heat). A post of a source a module reads (sources.uses) is fetched like a report
 * while it is news: the module reads all of it.
 */
async function route(articleId: string, db: Db): Promise<Route | null> {
  const [row] = await db<{ body_status: string; participation_mode: string; kind: string; config: Record<string, unknown>; uses: string[]; url: string; bare: boolean; backfill: boolean; published_at: Date | null; discovered_at: Date; created_at: Date }[]>`
    SELECT a.body_status, s.participation_mode, s.kind, s.config, s.uses, a.url, (coalesce(a.body_text, '') = '' AND a.x_post IS NULL) AS bare,
           a.backfill, a.published_at, a.discovered_at, a.created_at
    FROM articles a JOIN sources s ON s.id = a.source_id WHERE a.id = ${articleId}`;
  if (!row || isFrozenArticle(row.created_at)) return null;
  const historical = isHistorical(row);
  const signal = row.participation_mode !== "editorial";
  const whole = readsWhole(row) && (!signal || !historical);
  const pending = row.body_status === "pending";
  const wantsBody = row.config.fetchPublicContent === true || !!row.config.detail || row.kind === "web_list";
  const needsPage = whole && pageFetchable(row.url, row.kind) && (wantsBody || row.bare);
  const needsXArticle = row.kind === "x_search" && (whole || (row.participation_mode === "hot_signal" && !historical));
  return { step: pending && (needsPage || needsXArticle) ? "extract" : "analyze", signal, historical };
}

/**
 * Queue order (pg-boss serves higher priority first): live work before history, so a new source's
 * first import or a backfill never holds up today's news; discussion evidence waits behind reports
 * in the serial grouping queue, history behind both.
 */
const PRIORITY = { live: 0, liveSignal: -1, history: -2 } as const;

/** A grouping job's place in that order, for repairs and regroups as for the first queueing. */
export function groupingPriority(a: { signal: boolean; historical: boolean }): number {
  return a.historical ? PRIORITY.history : a.signal ? PRIORITY.liveSignal : PRIORITY.live;
}

/**
 * The one way to hand an article to processing. `attemptTag` makes an explicit re-evaluation a new
 * (paid) request; the same tag reuses its receipt. With `db`, the job commits with the caller's write.
 * Posts of non-editorial sources skip the analysis queue: they only need recording and grouping.
 */
export async function queueProcessing(articleId: string, opts: { step?: Step; attemptTag?: string; db?: Db } = {}): Promise<string | null> {
  const db = opts.db ?? sql;
  const r = await route(articleId, db);
  if (!r) return null;
  const step = opts.step ?? r.step;
  // Harness runs editorial analysis through its own scheduled/CLI batch loop; never push editorial
  // items into content.analyze (avoids 10-minute guard loops and false errors). Keep attemptTag and
  // any real processing_retry_at untouched while clearing the queue stamp.
  if (step === "analyze" && !r.signal && usesHarnessPipeline()) {
    await db`
      UPDATE articles
      SET processing_queued_at = NULL,
          processing_attempt_tag = coalesce(${opts.attemptTag ?? null}, processing_attempt_tag)
      WHERE id = ${articleId}`;
    return null;
  }
  // Body extraction is not a model call and keeps running; an editorial analysis waits for the switch.
  // Writing nothing leaves the article as new, so the sweep queues it once model calls are back on.
  if (step === "analyze" && !r.signal && !config.modelCallsEnabled) return null;
  const [queued] = await db<{ processing_attempt_tag: string | null }[]>`
    UPDATE articles SET processing_queued_at = now(), processing_attempt_tag = coalesce(${opts.attemptTag ?? null}, processing_attempt_tag)
    WHERE id = ${articleId} RETURNING processing_attempt_tag`;
  if (!queued) return null;
  // Extraction and the sweep only carry articleId; retain the current evaluation's paid identity.
  const attemptTag = queued.processing_attempt_tag ?? undefined;
  if (step === "extract") return enqueue(QUEUES.extractBody, { articleId }, { singletonKey: articleId, priority: r.historical ? PRIORITY.history : PRIORITY.live }, opts.db);
  if (r.signal && !attemptTag) {
    return enqueue(QUEUES.group, { articleId, signalOnly: true }, { singletonKey: articleId, priority: groupingPriority(r) }, opts.db);
  }
  const tagged = !!attemptTag;
  return enqueue(QUEUES.analyze, tagged ? { articleId, attemptTag } : { articleId },
    { singletonKey: tagged ? `manual:analyze:${articleId}:${attemptTag}` : articleId, priority: r.historical ? PRIORITY.history : PRIORITY.live }, opts.db);
}

/**
 * Whether processed material goes on to event grouping: an editorial report its analysis passed
 * (history too, which groupArticle settles without founding events), or a discussion post while it is
 * news. Everything else is finished once processed, and its grouping stays pending.
 */
export function needsGrouping(m: { participationMode: string; historical: boolean; relevance?: string | null }): boolean {
  return m.participationMode === "editorial" ? m.relevance === "pass" : m.participationMode === "hot_signal" && !m.historical;
}

/**
 * A post of a non-editorial source: recorded (hot_signal material only feeds heat; isolated material
 * never reaches public surfaces). Returns whether it is discussion evidence to group.
 */
export async function settleNonEditorial(articleId: string): Promise<{ group: boolean }> {
  const cutoff = config.freezeArticlesBefore;
  const [row] = await sql<{ participation_mode: string; backfill: boolean; published_at: Date | null; discovered_at: Date }[]>`
    UPDATE articles a SET processing_state = 'skipped', processing_attempts = 0, processing_retry_at = NULL, processing_queued_at = NULL
    FROM sources s WHERE s.id = a.source_id AND a.id = ${articleId} AND s.participation_mode <> 'editorial'
      AND (${cutoff}::timestamptz IS NULL OR a.created_at >= ${cutoff}::timestamptz)
    RETURNING s.participation_mode, a.backfill, a.published_at, a.discovered_at`;
  if (!row) return { group: false };
  await publishArticle(articleId);
  return { group: needsGrouping({ participationMode: row.participation_mode, historical: isHistorical(row) }) };
}

async function processingInput(articleId: string) {
  const [row] = await sql<{ participation_mode: string; revision: number; backfill: boolean; published_at: Date | null; discovered_at: Date; created_at: Date; processing_state: string; processing_error: string | null }[]>`
    SELECT s.participation_mode, a.revision, a.backfill, a.published_at, a.discovered_at, a.created_at, a.processing_state, a.processing_error
    FROM articles a JOIN sources s ON s.id = a.source_id WHERE a.id = ${articleId}`;
  return row ? { ...row, historical: isHistorical(row) } : null;
}

/**
 * The analysis job: the article's current revision through analysis and publication; failures wait,
 * retry or end in "failed" (afterFailure). attemptTag makes an explicit re-evaluation a new (paid)
 * request; the same tag reuses its receipt.
 */
export async function processArticle(articleId: string, opts: { attemptTag?: string } = {}): Promise<{ state: string; retryAt?: Date }> {
  const row = await processingInput(articleId);
  if (!row) return { state: "missing" };
  if (isFrozenArticle(row.created_at)) return { state: "frozen" };
  try {
    return await processRevision(articleId, row, opts);
  } catch (error) {
    return afterFailure(articleId, row.revision, error);
  }
}

async function processRevision(articleId: string, row: NonNullable<Awaited<ReturnType<typeof processingInput>>>, opts: { attemptTag?: string }): Promise<{ state: string }> {
  if (row.participation_mode !== "editorial") {
    // Normally queued straight for grouping (queueProcessing); an explicit re-evaluation lands here.
    const { group } = await settleNonEditorial(articleId);
    if (group) await enqueue(QUEUES.group, { articleId, signalOnly: true }, { singletonKey: articleId, priority: groupingPriority({ signal: true, historical: row.historical }) });
    return { state: "skipped" };
  }
  // Drain residual content.analyze jobs safely under harness: never touch terminal states, never
  // consume processing_attempts, and clear legacy guard error/retry markers on waiting `new` rows.
  if (usesHarnessPipeline()) {
    if (row.processing_state !== "new") return { state: row.processing_state };
    const isLegacyGuard = (row.processing_error ?? "").startsWith("GAMESNEWS_PIPELINE_ENGINE=harness:");
    if (isLegacyGuard) {
      await sql`UPDATE articles SET processing_queued_at = NULL, processing_error = NULL, processing_retry_at = NULL
                WHERE id = ${articleId} AND revision = ${row.revision} AND processing_state = 'new'`;
    } else {
      await sql`UPDATE articles SET processing_queued_at = NULL
                WHERE id = ${articleId} AND revision = ${row.revision} AND processing_state = 'new'`;
    }
    return { state: "harness-deferred" };
  }
  // A job queued before the switch was turned off does not fail the article either.
  if (!config.modelCallsEnabled) return pauseForModels(articleId, row.revision, "模型调用已暂停（MODEL_CALLS_ENABLED=false）");
  try {
    const result = await analyzeArticle(articleId, { attemptTag: opts.attemptTag });
    if (!result) return { state: "missing" };
    // Only a title or a feed summary: the article page first; extraction queues the analysis again.
    if (result.needsBody || !result.output) {
      await queueProcessing(articleId, { step: "extract" });
      return { state: "fetching-body" };
    }
    if (result.stale) return { state: "stale" }; // the newer revision has its own job
    if (result.projectionCommitted) return { state: result.output.relevance };
    await publishArticle(articleId);
    if (needsGrouping({ participationMode: row.participation_mode, historical: row.historical, relevance: result.output.relevance })) await enqueue(QUEUES.group, { articleId }, { singletonKey: articleId, priority: groupingPriority({ signal: false, historical: row.historical }) });
    await sql`UPDATE articles SET processing_attempts = 0, processing_retry_at = NULL, processing_queued_at = NULL
              WHERE id = ${articleId} AND revision = ${row.revision}`;
    return { state: result.output.relevance };
  } catch (error) {
    if (shutdownSignal.signal.aborted) throw error;
    if (failureKind(error) === "unknown") {
      // The provider may have billed this request: stop; ops.recover releases it once and requeues the article.
      await sql`UPDATE articles SET processing_state = 'failed', processing_error = ${`receipt ${failedReceiptId(error)} outcome unknown`}
                WHERE id = ${articleId} AND revision = ${row.revision}`;
      return { state: "unknown-receipt" };
    }
    throw error;
  }
}

/** Model calls are off: the article waits (state new) without spending an attempt, and the sweep returns. */
async function pauseForModels(articleId: string, revision: number, message: string): Promise<{ state: string; retryAt: Date }> {
  const retryAt = new Date(Date.now() + MODEL_OFF_RETRY_MINUTES * 60_000);
  await sql`UPDATE articles SET processing_state = 'new', processing_error = ${message.slice(0, 500)}, processing_retry_at = ${retryAt}, processing_queued_at = NULL
            WHERE id = ${articleId} AND revision = ${revision}`;
  return { state: "paused", retryAt };
}

/** Waits and retries for passing trouble; marks "failed" for refusals and exhausted retries. */
async function afterFailure(articleId: string, revision: number, error: unknown): Promise<{ state: string; retryAt?: Date }> {
  // Let pg-boss retry this job after restart, reusing settled receipts. A deploy is not an article
  // failure and must neither consume processing_attempts nor turn an incomplete chain terminal.
  if (shutdownSignal.signal.aborted) throw error;
  const message = String(error instanceof Error ? error.message : error).slice(0, 500);
  if (error instanceof HarnessPipelineGuardError) {
    await sql`UPDATE articles SET processing_queued_at = NULL
              WHERE id = ${articleId} AND revision = ${revision} AND processing_state = 'new'`;
    return { state: "harness-deferred" };
  }
  const kind = failureKind(error);
  // The switch, a model that is not configured or a service without a budget: nothing was sent and no
  // retry budget is spent. Only an operator action makes these pass, so the article keeps waiting.
  if (kind === "off") return pauseForModels(articleId, revision, message);
  if (kind === "busy" || kind === "budget") {
    // Not the article's fault: the same request is in flight, or the budget window is full.
    const seconds = error instanceof BudgetExceededError ? error.retryAfterSeconds : 60;
    const retryAt = new Date(Date.now() + seconds * 1000);
    await sql`UPDATE articles SET processing_state = 'new', processing_error = ${message}, processing_retry_at = ${retryAt}, processing_queued_at = NULL
              WHERE id = ${articleId} AND revision = ${revision}`;
    return { state: "waiting", retryAt };
  }
  const [a] = await sql<{ processing_attempts: number }[]>`SELECT processing_attempts FROM articles WHERE id = ${articleId} AND revision = ${revision}`;
  if (!a) return { state: "stale" };
  const attempts = a.processing_attempts + 1;
  const refused = kind === "refused";
  const exhausted = attempts > RETRY_MINUTES.length || (kind === "unusable" && attempts >= MAX_OUTPUT_FAILURES);
  if (refused || exhausted) {
    await sql`UPDATE articles SET processing_state = 'failed', processing_error = ${message}, processing_attempts = ${attempts},
                processing_retry_at = NULL, processing_queued_at = NULL WHERE id = ${articleId} AND revision = ${revision}`;
    return { state: "failed" };
  }
  const retryAt = new Date(Date.now() + RETRY_MINUTES[attempts - 1]! * 60_000);
  await sql`UPDATE articles SET processing_state = 'new', processing_error = ${message}, processing_attempts = ${attempts},
              processing_retry_at = ${retryAt}, processing_queued_at = NULL WHERE id = ${articleId} AND revision = ${revision}`;
  return { state: "retrying", retryAt };
}

export async function registerContentJobs(boss: PgBoss) {
  await work(boss, QUEUES.analyze, { localConcurrency: config.articleAnalysisConcurrency, pollingIntervalSeconds: 2 }, ({ articleId, attemptTag }) => processArticle(articleId, { attemptTag }));
}

/**
 * Body extraction before analysis. Failures are retried a few times; after that the article is judged
 * on the excerpt it has ("unconfirmed" body, never a wrong one).
 */
export async function registerExtractionJobs(boss: PgBoss) {
  await work(boss, QUEUES.extractBody, { localConcurrency: 4, pollingIntervalSeconds: 2 }, async ({ articleId }) => {
    const [input] = await sql<{ revision: number; created_at: Date }[]>`SELECT revision, created_at FROM articles WHERE id = ${articleId}`;
    if (!input) return { state: "missing" };
    if (isFrozenArticle(input.created_at)) return { state: "frozen" };
    try {
      const state = await extractArticleBody(articleId);
      // Extraction's failures do not count against the analysis that follows (a new revision starts over anyway).
      if (state !== "skipped") await sql`UPDATE articles SET processing_attempts = 0, processing_retry_at = NULL WHERE id = ${articleId} AND revision = ${input.revision}`;
      // A newer revision may still need a body after this task's result was discarded.
      await queueProcessing(articleId);
      return { state };
    } catch (error) {
      // A deploy is not the article's failure: pg-boss retries this job after the restart, as for analysis.
      if (shutdownSignal.signal.aborted) throw error;
      const message = String(error instanceof Error ? error.message : error).slice(0, 500);
      const [a] = await sql<{ processing_attempts: number }[]>`
        UPDATE articles SET processing_attempts = processing_attempts + 1, processing_error = ${`extract: ${message}`},
          processing_queued_at = NULL, processing_retry_at = now() + interval '10 minutes'
        WHERE id = ${articleId} AND revision = ${input.revision} AND body_status <> 'ok' RETURNING processing_attempts`;
      if (!a) {
        await queueProcessing(articleId);
        return { state: "skipped" };
      }
      if (a.processing_attempts < MAX_EXTRACT_FAILURES) return { state: "retrying" };
      await sql`UPDATE articles SET body_status = 'unconfirmed', processing_attempts = 0, processing_retry_at = NULL
        WHERE id = ${articleId} AND revision = ${input.revision} AND body_status = 'pending'`;
      await queueProcessing(articleId);
      return { state: "unconfirmed" };
    }
  });
}

/**
 * The retry timer (content.sweep): articles waiting for processing whose retry time has come, whose
 * job was never created (a crash between write and enqueue), or whose job has waited half an hour
 * (pg-boss refuses the duplicate while it still exists). Returns the jobs actually created.
 */
export async function sweepUnprocessed(): Promise<{ enqueued: number }> {
  const cutoff = config.freezeArticlesBefore;
  const rows = usesHarnessPipeline()
    ? await sql<{ id: string }[]>`
        SELECT a.id FROM articles a JOIN sources s ON s.id = a.source_id
        WHERE a.processing_state = 'new' AND a.created_at < now() - interval '3 minutes'
          AND (a.processing_retry_at IS NULL OR a.processing_retry_at <= now())
          AND (a.processing_queued_at IS NULL OR a.processing_queued_at < now() - ${QUEUED_STALE}::interval)
          AND (${cutoff}::timestamptz IS NULL OR a.created_at >= ${cutoff}::timestamptz)
          AND (s.participation_mode <> 'editorial'
               OR (a.body_status = 'pending'
                   AND (s.kind IN ('x_search', 'web_list')
                        OR (s.config->>'fetchPublicContent') = 'true'
                        OR s.config ? 'detail'
                        OR (coalesce(a.body_text, '') = '' AND a.x_post IS NULL))))
        ORDER BY a.discovered_at DESC LIMIT 500`
    : await sql<{ id: string }[]>`
        SELECT id FROM articles
        WHERE processing_state = 'new' AND created_at < now() - interval '3 minutes'
          AND (processing_retry_at IS NULL OR processing_retry_at <= now())
          AND (processing_queued_at IS NULL OR processing_queued_at < now() - ${QUEUED_STALE}::interval)
          AND (${cutoff}::timestamptz IS NULL OR created_at >= ${cutoff}::timestamptz)
        ORDER BY discovered_at DESC LIMIT 500`;
  let enqueued = 0;
  for (const r of rows) if (await queueProcessing(r.id)) enqueued += 1;
  return { enqueued };
}

/**
 * The receipts of an article's analysis: an unknown outcome on any of them stops the article
 * ("failed"). Extraction never does: it retries, then judges the article on what it has.
 */
const ARTICLE_STEPS = new Set(["prefilter_article", "score_article", "structure_article", "understand_article", "summarize_article", "mend_wording"]);

/**
 * After a receipt is released (operations/recover.ts), the article that stopped on it goes straight
 * back to processing: one action, not two. Returns whether it was queued.
 */
export async function resumeAfterRelease(receipt: { purpose: string; subject: string | null }, db: Db): Promise<boolean> {
  const article = ARTICLE_STEPS.has(receipt.purpose) ? /^article:([^@:#]+)/.exec(receipt.subject ?? "")?.[1] : undefined;
  if (!article) return false;
  const cutoff = config.freezeArticlesBefore;
  const [a] = await db`UPDATE articles SET processing_state = 'new', processing_attempts = 0, processing_retry_at = NULL, processing_error = NULL
                        WHERE id = ${article} AND processing_state = 'failed'
                          AND (${cutoff}::timestamptz IS NULL OR created_at >= ${cutoff}::timestamptz) RETURNING id`;
  return !!a && !!(await queueProcessing(article, { step: "analyze", db }));
}

/** How the runs page groups failures: the message with ids and numbers masked. */
export const failureGroupSql = () =>
  sql`regexp_replace(left(coalesce(processing_error, '(no message)'), 120), '[0-9a-f]{8,}|[0-9]{4,}', '…', 'g')`;

/**
 * Admin: failed articles of the last 30 days back into processing, all or one failure group. The
 * first ones are queued now; the sweep picks up the rest within minutes.
 */
export async function requeueFailed(group: string | null): Promise<{ requeued: number }> {
  const cutoff = config.freezeArticlesBefore;
  const rows = await sql<{ id: string }[]>`
    UPDATE articles SET processing_state = 'new', processing_attempts = 0, processing_retry_at = NULL, processing_error = NULL
    WHERE processing_state = 'failed' AND discovered_at > now() - interval '30 days'
      AND (${cutoff}::timestamptz IS NULL OR created_at >= ${cutoff}::timestamptz)
      AND (${group}::text IS NULL OR ${failureGroupSql()} = ${group})
    RETURNING id`;
  for (const r of rows.slice(0, 500)) await queueProcessing(r.id);
  return { requeued: rows.length };
}
