// Event grouping. A report attaches to a fact, the same real-world occurrence, and
// facts hang on a story, an occurrence with its direct developments. Recall (recall.ts): the same
// title-and-summary lexical bigram similarity on both sides over the reports of the last 14 days,
// plus the same URL and the X post a post replies to or quotes.
// Identity: one four-way relation judgement over the candidate
// facts with their representative reports fully described (relate.ts); a merge that is not obvious
// from similarity is confirmed by a second vendor before it is written; a development attaches only
// to the fact that started its story, so stories do not grow by chaining. Manual corrections
// (corrections.ts) are never overwritten; a revision keeps its membership unless an editor asks for a regroup or its
// structure identifies it as composite. Composite material only mentions facts, never starts or
// joins a fact/story and never supplies a root or bridge. When a
// report is firmly tied to two stories, their roots are compared directly and the stories merge
// when both models see one story (consolidate.ts); stories that stay apart though reports keep tying
// them list each other as related (linkRelatedStories). A story a regrouped report leaves without
// reports merges into where it went, so its address keeps working. A discussion post is recalled by
// reports and by the posts already attached to a fact; one that found no story gets another look,
// while it still counts for heat, whenever a fact close to it gains evidence (rematchSignals). History
// (isHistorical) founds no event. A report about to open a card is compared with the cards readers
// already see (cards.ts). Runs serially (queue concurrency 1).
import { modelFor, modelRoute } from "../editorial/models.ts";
import type { FactFrame, StructureOutput } from "../editorial/analyze.ts";
import { beijingDate, beijingMidnight } from "@gamesnews/contracts/time";
import { sql, type Db, type Tx } from "../db.ts";
import { newShortId, newUuid } from "../lib/ids.ts";
import { chatJson } from "../providers/llm.ts";
import { completeReceipt, failedReceiptId, failureKind } from "../providers/receipts.ts";
import { isHistorical, newsCondition } from "../content/materials.ts";
import { isFrozenArticle } from "../config.ts";
import { enqueue, QUEUES, shutdownSignal } from "../jobs/queue.ts";
import { groupingPriority } from "../jobs/content.ts";
import { publishArticle, publishArticleTx, republishTx } from "../publication/publish.ts";
import { isIndependentSelectedSource } from "../publication/rules.ts";
import { groupingEvidenceCondition, latestCompositeCondition, selectedCondition } from "../publication/scope.ts";
import { usesHarnessPipeline, usesHybridPipeline, usesModelPipeline } from "../editorial/engine.ts";
import { isDeferrableH2Reason } from "../editorial/harness/h2.ts";
import {
  disambiguateWithHarness,
  queuePendingHarnessRegroup,
  recallHarnessStoryCandidates,
  removePendingHarnessRegroup,
} from "./harness-group.ts";
import { alreadyOnCard, echoesOnCard, echoesOnCardRule, factHasCard, foldsUnder, ownArticleOnCard, ownArticleOnCardRule, readerOf, retireCardTx, seenOnCard, seenOnCardRule } from "./cards.ts";
import { consolidate, liveStory, type Consolidation } from "./consolidate.ts";
import { HEAT_WINDOW_HOURS } from "./hot.ts";
import { mergeFactInto, mergeStoryInto } from "./merge.ts";
import { bestPerFact, candidateViews, RECALL_DAYS, recallFacts, recallFactsByPosts, recallSelectedBackground, relatedPosts, type Recalled, type CardRow } from "./recall.ts";
import {
  BATCH_SYSTEM, BATCH_PROMPT_VERSION, BatchSchema, PAIR_SYSTEM, PairSchema, RELATE_PROMPT_VERSION, SIGNAL_SYSTEM, SignalSchema, STORY_REVIEW_MIN_CONFIDENCE, TIE_MIN_CONFIDENCE,
  batchUser, completeDecisions, firmlyTied, lexicalSimilarity, pairUser, reportText, ruleTextSimilarity, sameOccurrence, signalTarget, signalText, storyForDevelopment, verdictsByFact, CARD_RULE_MIN_SIM,
  type CandidateView, type ReadingContext, type Relation, type ReportView, type SelectionValue, type Verdict,
} from "./relate.ts";

const RECALL_MIN_COSINE = 0.6;
const RECALL_TOP_FACTS = 10;
/** Rule grouping threshold on symmetric full-text bigram Dice (no title shortcut, conservative). */
const SIGNAL_RULE_MIN_SIM = 0.80;
/** A merge with a candidate less similar than this is confirmed by the review model before it is written. */
const CONFIRM_BELOW_COSINE = 0.85;
/** Discussion posts are judged only against clear candidates, and attach without a call when nearly identical to a report. */
const SIGNAL_MIN_COSINE = 0.72;
const SIGNAL_AUTO_COSINE = 0.92;
/**
 * A post this close to a post already attached to a fact is judged against that fact (never attached
 * without the judge). Posts about one happening paraphrase each other more closely than its reports;
 * below this, the judge's yes was wrong or doubtful far more often.
 */
const SIGNAL_PEER_MIN_COSINE = 0.78;
const SIGNAL_TOP_FACTS = 4;

interface ArticleRow {
  id: string;
  revision: number;
  title: string;
  url: string;
  published_at: Date | null;
  publication_time: string | null;
  discovered_at: Date;
  grouped_at: Date | null;
  body_text: string | null;
  x_post: { tweetId?: string; replyTo?: string | null; quoted?: { url?: string } | null } | null;
  source_id: string;
  source_name: string;
  signal_group_id: string | null;
  first_party: boolean;
  participation_mode: string;
  backfill: boolean;
}

/**
 * The participant as recorded when the signal was written. Heat reads the participant from the current
 * source (events/hot.ts currentSignals), so a later change of group or owner reaches it at once.
 */
function participantKey(source: { id: string; signal_group_id: string | null }): string {
  return source.signal_group_id ? `group:${source.signal_group_id}` : `source:${source.id}`;
}

// Judgement

const NO_SELECTED_COVERAGE: SelectionValue = { addsValue: true, reason: "没有已公开精选的相关报道" };

async function judgeBatch(articleId: string, query: ReportView, cands: CandidateView[], reading: ReadingContext[]): Promise<{ verdicts: Map<number, Verdict>; selection: SelectionValue; receiptId: number }> {
  const res = await chatJson({
    ...await modelRoute("group"), purpose: "group_article", subject: `article:${articleId}`, promptVersion: BATCH_PROMPT_VERSION,
    system: BATCH_SYSTEM, user: batchUser(query, cands, "新报道", reading), schema: BatchSchema.refine(value => completeDecisions(value.decisions, cands.length), "Every candidate requires exactly one decision"), temperature: 0, maxTokens: 400 + 120 * cands.length,
  });
  return { verdicts: verdictsByFact(res.data.decisions, cands), selection: cands.some(c => c.selected) || reading.length ? res.data.selection : NO_SELECTED_COVERAGE, receiptId: res.receiptId };
}

/** The review model reads both reports on their own; a merge stands only when it agrees. */
async function confirmMerge(articleId: string, query: ReportView, cand: CandidateView): Promise<{ relation: Relation; receiptId: number }> {
  const res = await chatJson({
    model: await modelFor("groupReview"), purpose: "group_review", subject: `article:${articleId}:fact:${cand.factId}`, promptVersion: RELATE_PROMPT_VERSION,
    system: PAIR_SYSTEM, user: pairUser(query, cand.report), schema: PairSchema, temperature: 0, maxTokens: 400,
  });
  return { relation: res.data.relation, receiptId: res.receiptId };
}

async function judgeSignal(articleId: string, query: ReportView, cands: CandidateView[]): Promise<{ verdicts: Map<number, Verdict>; receiptId: number }> {
  const res = await chatJson({
    ...await modelRoute("group"), purpose: "group_signal", subject: `article:${articleId}`, promptVersion: RELATE_PROMPT_VERSION,
    system: SIGNAL_SYSTEM, user: batchUser(query, cands, "帖子"), schema: SignalSchema.refine(value => completeDecisions(value.decisions, cands.length), "Every candidate requires exactly one decision"), temperature: 0, maxTokens: 150 + 60 * cands.length,
  });
  return { verdicts: verdictsByFact(res.data.decisions, cands), receiptId: res.receiptId };
}

// Writes

async function createStory(db: Db, title: string, at: Date, titleEn: string | null = null): Promise<number> {
  const [row] = await db<{ id: number }[]>`
    INSERT INTO stories (public_id, title, title_en, first_report_at, latest_at, origin)
    VALUES (${newUuid()}, ${title}, ${titleEn}, ${at}, ${at}, 'model') RETURNING id`;
  return row!.id;
}

async function createFact(db: Db, storyId: number, title: string, frame: FactFrame | null, at: Date): Promise<number> {
  let occurred = typeof frame?.occurredAt === "string" && /^\d{4}-\d{2}-\d{2}$/.test(frame.occurredAt) ? beijingMidnight(frame.occurredAt) : null;
  if (occurred && (!Number.isFinite(+occurred) || beijingDate(occurred) !== frame?.occurredAt)) occurred = null;
  const conditions = Array.isArray(frame?.conditions) ? frame.conditions.map((c) => c?.text).filter(Boolean).join("；") || null : null;
  const titleEn = frame?.titleEn?.trim() || null;
  const [row] = await db<{ id: number }[]>`
    INSERT INTO facts (public_id, story_id, title, title_en, subject, action, object, conditions, occurred_at, created_at)
    VALUES (${`f${newShortId(8)}`}, ${storyId}, ${title}, ${titleEn}, ${frame?.subject ?? null}, ${frame?.action ?? null}, ${frame?.object ?? null}, ${conditions}, ${occurred}, ${at})
    RETURNING id`;
  return row!.id;
}

export async function recordSignal(db: Tx, storyId: number, articleId: string, source: { id: string; signal_group_id: string | null }, kind: "editorial" | "signal", observedAt: Date) {
  // All callers write in a transaction: lock the story before inserting evidence, so a concurrent
  // merge either carries this row with it or makes this decision retry against the surviving story.
  const updated = await db`UPDATE stories SET latest_at = GREATEST(coalesce(latest_at, ${observedAt}), ${observedAt}),
              first_report_at = LEAST(coalesce(first_report_at, ${observedAt}), ${observedAt}), updated_at = now()
            WHERE id = ${storyId} AND merged_into IS NULL`;
  if (!updated.count) throw new Error("Grouping target changed; retry against the current story");
  await db`
    INSERT INTO story_signals (story_id, article_id, participant_key, source_id, kind, observed_at)
    VALUES (${storyId}, ${articleId}, ${participantKey(source)}, ${source.id}, ${kind}, ${observedAt})
    ON CONFLICT (story_id, article_id) DO NOTHING`;
}

type DecisionCandidate = { id: number; score: number; relation?: Relation; confidence?: number };

async function recordDecision(db: Db, articleId: string, factId: number | null, storyId: number | null, verdict: string, candidates: DecisionCandidate[], receiptId: number | null) {
  await db`INSERT INTO grouping_decisions (article_id, fact_id, story_id, verdict, candidates, receipt_id)
           VALUES (${articleId}, ${factId}, ${storyId}, ${verdict}, ${db.json(candidates as never)}, ${receiptId})`;
}

/** A manual membership, or "keep standalone": either wins over any model decision. */
async function manualDecision(db: Db, articleId: string): Promise<{ factId: number | undefined } | null> {
  const [manual] = await db<{ fact_id: number }[]>`SELECT fact_id FROM fact_articles WHERE article_id = ${articleId} AND manual LIMIT 1`;
  if (manual) return { factId: manual.fact_id };
  const [standalone] = await db`SELECT 1 FROM grouping_overrides WHERE article_id = ${articleId}`;
  return standalone ? { factId: undefined } : null;
}

/** The automatic membership a report already has (a revision keeps it). */
async function currentMembership(articleId: string): Promise<{ factId: number; storyId: number } | null> {
  const [row] = await sql<{ fact_id: number; story_id: number }[]>`
    SELECT fa.fact_id, f.story_id FROM fact_articles fa JOIN facts f ON f.id = fa.fact_id JOIN stories st ON st.id = f.story_id
    WHERE fa.article_id = ${articleId} AND fa.role IN ('primary', 'report') AND st.merged_into IS NULL
    ORDER BY (fa.role = 'primary') DESC, fa.created_at LIMIT 1`;
  return row ? { factId: Number(row.fact_id), storyId: Number(row.story_id) } : null;
}

/**
 * A clean slate (an editor's regroup, a composite, material too thin for an identity): automatic
 * memberships and heat evidence go, manual ones stay. Returns the stories the report was a report
 * of. The caller holds the article's row lock.
 */
export async function resetAutomatic(tx: Tx, articleId: string): Promise<number[]> {
  if (await manualDecision(tx, articleId)) return [];
  const left = await tx<{ story_id: number }[]>`
    SELECT DISTINCT f.story_id FROM fact_articles fa JOIN facts f ON f.id = fa.fact_id
    WHERE fa.article_id = ${articleId} AND NOT fa.manual AND fa.role IN ('primary', 'report') AND f.story_id IS NOT NULL`;
  await tx`DELETE FROM fact_articles WHERE article_id = ${articleId} AND NOT manual`;
  await tx`DELETE FROM story_signals WHERE article_id = ${articleId}`;
  return left.map((r) => Number(r.story_id));
}

/**
 * Stories the report sat in before (its earlier decisions) that hold no report now keep their
 * address: each merges into the report's story, so its public id redirects there.
 */
async function redirectEmptiedStories(articleId: string, storyId: number): Promise<number[]> {
  const emptied = await sql<{ id: number }[]>`
    SELECT st.id FROM stories st
    WHERE st.id IN (SELECT d.story_id FROM grouping_decisions d WHERE d.article_id = ${articleId})
      AND st.id <> ${storyId} AND st.merged_into IS NULL
      AND NOT EXISTS (SELECT 1 FROM facts f JOIN fact_articles fa ON fa.fact_id = f.id WHERE f.story_id = st.id AND fa.role IN ('primary', 'report'))`;
  const redirected: number[] = [];
  for (const { id } of emptied) {
    if (await mergeStoryInto(Number(id), storyId, `报道已全部移走，旧地址跳到报道所在事件（最后一篇 ${articleId}）`, "grouping")) redirected.push(Number(id));
  }
  return redirected;
}

class GroupingSupersededError extends Error {}

async function lockCurrentRevision(db: Db, articleId: string, revision: number) {
  const [current] = await db<{ revision: number }[]>`SELECT revision FROM articles WHERE id = ${articleId} FOR UPDATE`;
  if (current?.revision !== revision) throw new GroupingSupersededError("Grouping input changed; the replacement revision has its own analysis");
}

async function markGrouped(articleId: string, revision: number, selection?: SelectionValue, db: Db = sql) {
  const done = await db`UPDATE articles SET grouped_at = coalesce(grouped_at, now()), grouping_status = 'complete', grouping_receipt_id = NULL, grouping_error = NULL,
    selection_adds_value = CASE WHEN ${!!selection} THEN ${selection?.addsValue ?? null} ELSE selection_adds_value END,
    selection_value_reason = CASE WHEN ${!!selection} THEN ${selection?.reason ?? null} ELSE selection_value_reason END
    WHERE id = ${articleId} AND revision = ${revision}`;
  if (!done.count) throw new GroupingSupersededError("Grouping input changed; the replacement revision has its own analysis");
}

// Entry

export interface GroupResult {
  verdict:
    | "same-fact" | "same-card" | "same-url" | "new-fact-in-story" | "new-story" | "roundup" | "kept" | "standalone" | "manual" | "skipped"
    | "signal" | "signal-native" | "signal-unmatched" | "historical";
  factId?: number;
  storyId?: number;
  /** Stories compared because this report tied them together (see consolidate). */
  consolidated?: Consolidation[];
  consolidationError?: string;
  /** The fact this report had joined, merged into the fact of the card telling the same news (cards.ts). */
  absorbed?: { from: number; moved: number } | null;
  /** Cards of the author's other account that gave way to this article (cards.ts). */
  retired?: string[];
  /** Stories left without reports when this report moved: merged into its story, their public ids redirect. */
  redirected?: number[];
  /** Unattached discussion posts close to this new evidence of a fact, grouped again (rematchSignals). */
  rematched?: number;
  /** Earlier discussion posts replying to or quoting this post, grouped again (reclaimWaiting). */
  reclaimed?: number;
  reclaimError?: string;
  rematchError?: string;
}

export interface GroupOptions {
  /** Discussion evidence only (hot_signal sources): attach to a story, never create one. */
  signalOnly?: boolean;
  /** An editor asked for this decision again (requestRegroup): a discussion post's answered facts are offered again. */
  regroup?: boolean;
  /** Optional clock override for deterministic peak-window gating in tests. */
  now?: () => number;
  /** Optional env override for harness config/safety checks in tests. */
  env?: NodeJS.ProcessEnv;
}

export async function groupArticle(articleId: string, opts: GroupOptions = {}): Promise<GroupResult> {
  const input = await sql.begin(async tx => {
    const [current] = await tx<{ revision: number; grouping_status: string; selection_adds_value: boolean | null; created_at: Date }[]>`
      SELECT revision, grouping_status, selection_adds_value, created_at FROM articles WHERE id = ${articleId} FOR UPDATE`;
    if (!current || isFrozenArticle(current.created_at)) return null;
    await tx`UPDATE articles SET grouping_status = 'pending', grouped_at = NULL, grouping_error = NULL, grouping_receipt_id = NULL WHERE id = ${articleId}`;
    // An unfinished decision (new material, a failure, an explicit regroup) must withdraw its old public
    // seat in this transaction. Ordinary repeats of a completed identity reuse it immediately without
    // a transient withdrawal.
    if (current.grouping_status !== 'complete') await publishArticleTx(tx, articleId);
    return current;
  });
  if (!input) return { verdict: "skipped" };
  const revision = input.revision;
  try {
    const { replaces, ...result } = await decide(articleId, opts, revision, input.grouping_status !== 'complete' && input.selection_adds_value === null, input.selection_adds_value);
    await markGrouped(articleId, revision);
    // An article replaces its author's posts only once it is really shown, in the commit that shows it.
    await sql.begin(async (tx) => {
      const shown = await republishTx(tx, articleId);
      if (!replaces || !shown?.selected || shown.visibility !== "public") return;
      for (const id of replaces.ids) await retireCardTx(tx, id, replaces.title);
      result.retired = replaces.ids;
    });
    return result;
  } catch (error) {
    // A late failed model call must not undo an editor's completed decision, or a fact already
    // committed before an optional downstream operation failed. Shutdown, budget waits and an unbilled
    // provider outage (every route rejected the request as retryable) leave work pending for the repair sweep.
    const kind = failureKind(error);
    const waiting = shutdownSignal.signal.aborted || kind === "budget" || kind === "outage";
    await sql`UPDATE articles SET grouping_status = ${waiting ? 'pending' : 'failed'},
      grouped_at = NULL, grouping_receipt_id = ${failedReceiptId(error)}, grouping_error = ${String(error).slice(0, 2000)}
      WHERE id = ${articleId} AND revision = ${revision} AND grouping_status <> 'complete' AND ${!(error instanceof GroupingSupersededError)}`;
    await publishArticle(articleId);
    throw error;
  }
}

/** An analysis that says the material cannot establish what the current news is: grouping confirms no fact for it. */
export const unsupportedMaterial = (output: StructureOutput | null | undefined): boolean => output?.scope === "unknown" && !output.fact;

async function decide(articleId: string, opts: GroupOptions, revision: number, recheckSelection: boolean, addedValue: boolean | null): Promise<GroupResult & { replaces?: { ids: string[]; title: string } }> {
  const [a] = await sql<ArticleRow[]>`
    SELECT a.id, a.revision, a.title, a.url, a.published_at, a.publication_time, a.discovered_at, a.grouped_at, a.body_text, a.x_post, a.backfill,
           s.id AS source_id, s.name AS source_name, s.signal_group_id, (s.tier = 'T1') AS first_party, s.participation_mode
    FROM articles a JOIN sources s ON s.id = a.source_id WHERE a.id = ${articleId}`;
  if (a && a.revision !== revision) throw new GroupingSupersededError("Grouping input changed before it was read");
  if (!a) return { verdict: "skipped" };
  const observedAt = a.published_at ?? a.discovered_at;
  const source = { id: a.source_id, signal_group_id: a.signal_group_id };

  // Manual decisions win over any model decision: a manual membership, or "keep standalone".
  const manual = await manualDecision(sql, articleId);
  if (manual) {
    await markGrouped(articleId, a.revision, { addsValue: true, reason: "人工确认的归属" });
    return { verdict: "manual", factId: manual.factId };
  }
  const [an] = await sql<{ input_revision: number; relevance: string | null; title_zh: string | null; title_en: string | null; summary_zh: string | null; summary_en: string | null; output: StructureOutput | null; composite: boolean }[]>`
    SELECT input_revision, relevance, title_zh, title_en, summary_zh, summary_en, output, ${latestCompositeCondition(sql`${articleId}`)} AS composite
    FROM analyses WHERE article_id = ${articleId} ORDER BY input_revision DESC, id DESC LIMIT 1`;
  if (an && an.input_revision !== a.revision && a.participation_mode === "editorial") {
    throw new GroupingSupersededError("Current material revision is still waiting for analysis");
  }
  const composite = an?.composite === true;
  const unsupported = unsupportedMaterial(an?.output);
  const historical = isHistorical(a);
  const left = composite || unsupported || historical
    ? await sql.begin(async (tx) => { await lockCurrentRevision(tx, articleId, a.revision); return resetAutomatic(tx, articleId); })
    : [];

  if (usesHarnessPipeline()) {
    return decideHarness(articleId, opts, revision, recheckSelection, addedValue, a, an, composite, unsupported, historical, left);
  }
  if (!usesModelPipeline() && !usesHybridPipeline()) {
    return decideRules(articleId, opts, revision, recheckSelection, addedValue, a, an, composite, unsupported, historical, left);
  }
  const hybrid = usesHybridPipeline();
  const reader = a.participation_mode === "editorial" ? await readerOf(articleId) : null;
  const independent = isIndependentSelectedSource(a.source_id);
  let replaces: { ids: string[]; title: string } | undefined;
  /**
   * A report about to be shown faces the cards readers already see, before anything is written: a
   * failed call leaves it waiting, not a duplicate out. An article finds the posts it replaces; a post
   * gives way to its author's article; any other report stays out, or folds when it can (`into`).
   */
  const faceCards = async (selection: SelectionValue, ownFact: number | null = null): Promise<{ selection: SelectionValue; into?: CardRow }> => {
    if (!reader || !selection.addsValue) return { selection };
    if (independent) {
      const echoes = hybrid ? await echoesOnCardRule(reader) : await echoesOnCard(reader);
      if (echoes.length) replaces = { ids: echoes.map((echo) => echo.article_id), title: reader.view.title };
      return { selection };
    }
    const article = hybrid ? await ownArticleOnCardRule(reader) : await ownArticleOnCard(reader);
    if (article) return { selection: { addsValue: false, reason: alreadyOnCard(article.title) } };
    if (ownFact && await factHasCard(ownFact)) return { selection };
    const card = hybrid ? await seenOnCardRule(reader, ownFact) : await seenOnCard(reader, ownFact);
    return card ? { selection: { addsValue: false, reason: alreadyOnCard(card.title) }, into: card } : { selection };
  };

  // History founds no event and adds no heat (isHistorical); a regroup takes it out of any it joined.
  // It comes back at its own date, next to the card that told it when it was news.
  if (historical) {
    const faced = await faceCards({ addsValue: true, reason: "历史资料按原文时间归档" });
    await markGrouped(articleId, a.revision, faced.selection);
    return { verdict: "historical", replaces };
  }

  if (opts.signalOnly || a.participation_mode !== "editorial") return groupSignal(a, source, observedAt, opts.regroup === true);

  // Explicitly insufficient material supplies no event identity. A missing (older) scope is separate.
  if (unsupported) {
    await markGrouped(articleId, a.revision, { addsValue: false, reason: "材料不足以确认当前消息" });
    return { verdict: "standalone" };
  }

  const kept = await currentMembership(articleId);
  // A material revision clears its value decision, but keeps its established membership. Reuse
  // that identity after judging the replacement material below; ordinary repeats and confirmed
  // nulls from before the value check keep their existing value without buying another judgement.
  if (kept && !recheckSelection) {
    // A retry after the commit below failed still owes the article's replacement; the answers are saved.
    if (independent) await faceCards({ addsValue: addedValue !== false, reason: "" });
    await markGrouped(articleId, a.revision);
    return { verdict: "kept", factId: kept.factId, storyId: kept.storyId, replaces };
  }

  const frame = an?.output?.fact ?? null;
  if (!an || an.relevance !== "pass") {
    await markGrouped(articleId, a.revision, { addsValue: false, reason: "未通过内容分析" });
    return { verdict: "standalone" };
  }
  const title = an.title_zh || a.title;
  const query: ReportView = {
    title, source: a.source_name, firstParty: a.first_party, at: a.published_at, publicationTime: a.publication_time, summary: an.summary_zh,
    scope: composite ? "composite" : an.output?.scope === "single" ? "single" : "unknown",
    frame: frame ? { subject: frame.subject, action: frame.action, object: frame.object, occurredAt: frame.occurredAt } : null,
  };
  const newTitle = String(frame?.title || title).slice(0, 60);

  const { sameUrl, referenced } = await relatedPosts(a);
  // The URL settles identity, but an unseen fact still needs its first reading-value decision.
  const selectedSameUrl = sameUrl && !composite && !kept && (await candidateViews([{
    factId: sameUrl.fact_id, storyId: sameUrl.story_id, factTitle: sameUrl.fact_title, score: 1,
  }]))[0]?.selected === true;
  const cands = selectedSameUrl ? [] : await candidateViews(await recallFacts(articleId,
    reportText(title, an.summary_zh), RECALL_MIN_COSINE, RECALL_TOP_FACTS, [...referenced, ...(sameUrl ? [sameUrl] : [])]));
  const reading = selectedSameUrl ? [] : await recallSelectedBackground(articleId, reportText(title, an.summary_zh), RECALL_MIN_COSINE, cands.map(c => c.factId));
  let verdicts = new Map<number, Verdict>();
  let selection = NO_SELECTED_COVERAGE;
  const receipts: number[] = [];
  if (cands.length || reading.length) {
    const judged = await judgeBatch(articleId, { ...query, sourceText: a.body_text }, cands, reading);
    verdicts = judged.verdicts;
    selection = judged.selection;
    receipts.push(judged.receiptId);
  }
  if (composite) {
    selection = (await faceCards(selection)).selection;
    // Use the existing batch judgement only to find mentions. Even a mistaken SAME_OCCURRENCE
    // answer cannot give a composite a primary/report membership or trigger consolidation.
    const receiptId = receipts[0] ?? null;
    const late = await sql.begin(async (tx) => {
      await lockCurrentRevision(tx, articleId, a.revision);
      const manual = await manualDecision(tx, articleId);
      if (manual) {
        if (receiptId !== null) await completeReceipt(tx, receiptId);
        return manual;
      }
      for (const c of cands) {
        const v = verdicts.get(c.factId);
        if (v && v.relation !== "UNRELATED" && v.confidence >= TIE_MIN_CONFIDENCE) {
          await tx`INSERT INTO fact_articles (fact_id, article_id, role, created_at) VALUES (${c.factId}, ${articleId}, 'mention', ${observedAt})
                   ON CONFLICT (fact_id, article_id) DO NOTHING`;
        }
      }
      await recordDecision(tx, articleId, null, null, "roundup", cands.map((c) => ({ id: c.factId, score: c.score, ...verdicts.get(c.factId) })), receiptId);
      await markGrouped(articleId, a.revision, selection, tx);
      if (receiptId !== null) await completeReceipt(tx, receiptId);
      return null;
    });
    // A newly identified composite may have supplied an older digest. Rebuild its former stories
    // from their remaining reports, without redirecting an emptied story into an unrelated one.
    for (const id of left) await enqueue(QUEUES.digest, { storyId: id }, { singletonKey: `story:${id}` });
    return late ? { verdict: "manual", factId: late.factId } : { verdict: "roundup", replaces };
  }
  if (kept) {
    // A sibling already selected for this same fact still permits representative replacement.
    if (cands.some(c => c.factId === kept.factId && c.selected)) selection = { addsValue: true, reason: "同一新闻的代表报道候选" };
    // A revision keeps its fact, so it does not fold: it faces the cards again and can only stay out.
    selection = (await faceCards(selection, kept.factId)).selection;
    const late = await sql.begin(async tx => {
      await lockCurrentRevision(tx, articleId, a.revision);
      const manual = await manualDecision(tx, articleId);
      await markGrouped(articleId, a.revision, manual ? { addsValue: true, reason: "人工确认的归属" } : selection, tx);
      if (!manual) await recordDecision(tx, articleId, kept.factId, kept.storyId, "kept",
        cands.map(c => ({ id: c.factId, score: c.score, ...verdicts.get(c.factId) })), receipts[0] ?? null);
      for (const receiptId of receipts) await completeReceipt(tx, receiptId);
      return manual;
    });
    return late ? { verdict: "manual", factId: late.factId } : { verdict: "kept", factId: kept.factId, storyId: kept.storyId, replaces };
  }
  let verdict: GroupResult["verdict"] = "new-story";
  let factId: number | null = null;
  let storyId: number | null = null;

  if (sameUrl) {
    verdict = "same-url";
    factId = sameUrl.fact_id;
    storyId = sameUrl.story_id;
  } else {
    if (cands.length) {
      for (const pick of sameOccurrence(cands, verdicts)) {
        if (pick.score >= CONFIRM_BELOW_COSINE) {
          factId = pick.factId;
          break;
        }
        // Hybrid has no review model: a low-similarity merge is left unconfirmed (no false merge).
        if (hybrid) continue;
        const review = await confirmMerge(articleId, query, pick);
        receipts.push(review.receiptId);
        if (review.relation === "SAME_OCCURRENCE") {
          factId = pick.factId;
          break;
        }
        if (review.relation === "SAME_STORY" && pick.storyRoot) {
          storyId = pick.storyId;
          break;
        }
      }
      if (factId) {
        verdict = "same-fact";
        storyId = cands.find((c) => c.factId === factId)!.storyId;
      } else if (storyId) {
        verdict = "new-fact-in-story";
      } else {
        const dev = storyForDevelopment(cands, verdicts);
        if (dev) {
          verdict = "new-fact-in-story";
          storyId = dev.storyId;
        }
      }
    }
  }

  const decisionCandidates: DecisionCandidate[] = cands.map((c) => ({
    id: c.factId, score: Math.round(c.score * 1000) / 1000, relation: verdicts.get(c.factId)?.relation, confidence: verdicts.get(c.factId)?.confidence,
  }));
  if (sameUrl) decisionCandidates.push({ id: sameUrl.fact_id, score: 1, relation: "SAME_OCCURRENCE", confidence: 1 });
  // Only a fact already shown in selected has a representative slot to replace. A duplicate of
  // an unselected fact must retain the value judgement, including a prior low-increment rejection.
  if ((verdict === "same-fact" || verdict === "same-url") && (selectedSameUrl || cands.some(c => c.factId === factId && c.selected))) {
    selection = { addsValue: true, reason: "同一新闻的代表报道候选" };
  }

  // About to open a card: the news may already be on one, whatever the candidates above were called.
  // The fact it joined then holds that same news: one happening that grew two facts. Merged before
  // this report's own decision, so a failed merge leaves the report waiting and its retry finds it.
  let absorbed: GroupResult["absorbed"];
  const faced = await faceCards(selection, factId);
  if (faced.into && foldsUnder(faced.into)) {
    const card = faced.into;
    if (factId) {
      const from: number = factId;
      const merged = await mergeFactInto(from, card.fact_id, `同一条新闻，并入读者已看到的卡片（报道 ${articleId}）`, "grouping");
      absorbed = merged && { from, moved: merged.moved };
    }
    factId = card.fact_id;
    storyId = card.story_id;
    verdict = "same-card";
    selection = { addsValue: true, reason: "同一新闻的代表报道候选" };
    decisionCandidates.push({ id: card.fact_id, score: Math.round(card.score * 1000) / 1000, relation: "SAME_OCCURRENCE", confidence: 1 });
  } else selection = faced.selection;

  // Written under the article's row lock after reading the manual state again: a detach or other
  // manual decision made while the model was answering wins (detachFromFact takes the same lock).
  const written = await sql.begin(async (tx) => {
    await lockCurrentRevision(tx, articleId, a.revision);
    const late = await manualDecision(tx, articleId);
    if (late) {
      await markGrouped(articleId, a.revision, { addsValue: true, reason: "人工确认的归属" }, tx);
      for (const id of receipts) await completeReceipt(tx, id);
      return { manual: late, factId: null, storyId: null };
    }
    if (storyId !== null) {
      const [current] = await tx`SELECT id FROM stories WHERE id = ${storyId} AND merged_into IS NULL FOR UPDATE`;
      if (!current) throw new Error("Grouping target changed; retry against the current story");
    }
    const newTitleEn = frame?.titleEn?.trim() || an?.title_en?.trim() || null;
    const story = storyId ?? (await createStory(tx, newTitle, observedAt, newTitleEn));
    const fact = factId ?? (await createFact(tx, story, newTitle, frame, observedAt));
    const [hasPrimary] = await tx<{ n: number }[]>`SELECT count(*) AS n FROM fact_articles WHERE fact_id = ${fact} AND role = 'primary'`;
    const role = a.first_party && Number(hasPrimary?.n ?? 0) === 0 ? "primary" : "report";
    const evidence = [frame?.evidence, ...(Array.isArray(frame?.conditions) ? frame.conditions.map((c) => c?.quote) : [])].filter((x): x is string => typeof x === "string" && !!x).join("\n") || null;
    await tx`INSERT INTO fact_articles (fact_id, article_id, role, evidence, created_at) VALUES (${fact}, ${articleId}, ${role}, ${evidence}, ${observedAt}) ON CONFLICT (fact_id, article_id) DO NOTHING`;
    await recordSignal(tx, story, articleId, source, "editorial", observedAt);
    await recordDecision(tx, articleId, fact, story, verdict, decisionCandidates, receipts[0] ?? null);
    await markGrouped(articleId, a.revision, selection, tx);
    for (const id of receipts) await completeReceipt(tx, id);
    return { manual: null, factId: fact, storyId: story };
  });
  if (written.manual) return { verdict: "manual", factId: written.manual.factId };
  const result: GroupResult & { replaces?: { ids: string[]; title: string } } = { verdict, factId: written.factId!, storyId: written.storyId!, replaces, ...(absorbed === undefined ? {} : { absorbed }) };

  // When one report identifies multiple candidate facts as SAME_OCCURRENCE, confirm with the review
  // model and merge duplicate facts into the older one so they fold onto one card.
  if (!hybrid && (verdict === "same-fact" || verdict === "same-card" || verdict === "same-url")) {
    let survivingFactId = written.factId!;
    let survivingReport = cands.find((c) => c.factId === survivingFactId)?.report ?? query;
    const duplicateCands = cands.filter(
      (c) => c.factId !== survivingFactId && verdicts.get(c.factId)?.relation === "SAME_OCCURRENCE" && (verdicts.get(c.factId)?.confidence ?? 0) >= TIE_MIN_CONFIDENCE,
    );
    for (const other of duplicateCands) {
      if (other.factId === survivingFactId) continue;
      const olderIsSurviving = survivingFactId < other.factId;
      const olderId = olderIsSurviving ? survivingFactId : other.factId;
      const newerId = olderIsSurviving ? other.factId : survivingFactId;
      const olderReport = olderIsSurviving ? survivingReport : other.report;
      const newerReport = olderIsSurviving ? other.report : survivingReport;
      try {
        const review = await chatJson({
          ...await modelRoute("groupReview"),
          purpose: "group_fact_review",
          subject: `fact:${olderId}:${newerId}`,
          promptVersion: RELATE_PROMPT_VERSION,
          system: PAIR_SYSTEM,
          user: pairUser(olderReport, newerReport),
          schema: PairSchema,
          temperature: 0,
          maxTokens: 400,
        });
        await completeReceipt(sql, review.receiptId);
        if (review.data.relation === "SAME_OCCURRENCE" && review.data.confidence >= STORY_REVIEW_MIN_CONFIDENCE) {
          const merged = await mergeFactInto(newerId, olderId, `同一报道同时命中两个重复事实（报道 ${articleId}）`, "grouping");
          if (merged) {
            survivingFactId = olderId;
            survivingReport = olderReport;
            result.factId = olderId;
            result.storyId = (await liveStory(result.storyId!)) ?? result.storyId!;
          }
        }
      } catch {
        // Best-effort fact deduplication; the report's committed decision remains intact.
      }
    }
  }

  // Other stories this report is firmly tied to: one story may have grown two roots. Best effort:
  // the report's own decision is written; a failed comparison is reported in the job's result.
  // consolidate() refuses to run (and merge) outside the model engine, so hybrid makes no story calls.
  const tied = new Set<number>([written.storyId!]);
  for (const c of cands) if (firmlyTied(verdicts.get(c.factId)?.relation, verdicts.get(c.factId)?.confidence)) tied.add(c.storyId);
  if (tied.size > 1) {
    try {
      result.consolidated = await consolidate([...tied]);
      result.storyId = (await liveStory(written.storyId!)) ?? written.storyId!;
    } catch (error) {
      result.consolidationError = String(error).slice(0, 300);
    }
  }
  const redirected = await redirectEmptiedStories(articleId, result.storyId!);
  if (redirected.length) result.redirected = redirected;
  // Discussion posts that reply to or quote this post and came first now have its story, whichever
  // fact it joined (the posts waiting on an original wake when the original arrives).
  if (a.x_post?.tweetId) {
    try {
      result.reclaimed = await reclaimWaiting(a.x_post.tweetId);
    } catch (error) {
      result.reclaimError = String(error).slice(0, 300);
    }
  }
  // The fact, new or not, may now be what earlier discussion posts were about in other words.
  await rematch(result, articleId, reportText(title, an.summary_zh), result.factId!, SIGNAL_MIN_COSINE);
  return result;
}

/**
 * Harness Module A: rule-first short-circuit (historical, unsupported, kept, composite, signal,
 * same-URL, high-confidence card/lexical match = 0 calls) + semantic disambiguation via a bounded
 * `harness_group` tool session over ±7-day Top-K candidate stories. On peak window / budget /
 * stop-loss / circuit / validation failure, degrades safely to standalone `new-story` so articles
 * are never dropped or blocked, and queues deferrable cases for off-peak regroup catch-up.
 */
async function decideHarness(
  articleId: string,
  opts: GroupOptions,
  revision: number,
  recheckSelection: boolean,
  addedValue: boolean | null,
  a: ArticleRow,
  an: { input_revision: number; relevance: string | null; title_zh: string | null; title_en: string | null; summary_zh: string | null; summary_en: string | null; output: StructureOutput | null } | undefined,
  composite: boolean,
  unsupported: boolean,
  historical: boolean,
  left: number[],
): Promise<GroupResult & { replaces?: { ids: string[]; title: string } }> {
  void revision;
  void recheckSelection;
  void addedValue;
  const observedAt = a.published_at ?? a.discovered_at;
  const source = { id: a.source_id, signal_group_id: a.signal_group_id };
  if (historical) {
    await markGrouped(articleId, a.revision, { addsValue: true, reason: "历史资料按原文时间归档" });
    return { verdict: "historical" };
  }
  if (opts.signalOnly || a.participation_mode !== "editorial") return groupSignalRules(a, source, observedAt);
  if (unsupported) {
    await markGrouped(articleId, a.revision, { addsValue: false, reason: "材料不足以确认当前消息" });
    return { verdict: "standalone" };
  }
  const kept = await currentMembership(articleId);
  if (kept) {
    await markGrouped(articleId, a.revision);
    return { verdict: "kept", factId: kept.factId, storyId: kept.storyId };
  }
  const frame = an?.output?.fact ?? null;
  if (!an || an.relevance !== "pass") {
    await markGrouped(articleId, a.revision, { addsValue: false, reason: "未通过内容分析" });
    return { verdict: "standalone" };
  }
  const title = an.title_zh || a.title;
  let newTitle = String(frame?.title || title).slice(0, 60);
  if (composite) {
    const late = await sql.begin(async (tx) => {
      await lockCurrentRevision(tx, articleId, a.revision);
      const manual = await manualDecision(tx, articleId);
      if (manual) return manual;
      await recordDecision(tx, articleId, null, null, "roundup", [], null);
      await markGrouped(articleId, a.revision, NO_SELECTED_COVERAGE, tx);
      return null;
    });
    for (const id of left) await enqueue(QUEUES.digest, { storyId: id }, { singletonKey: `story:${id}` });
    return late ? { verdict: "manual", factId: late.factId } : { verdict: "roundup" };
  }

  const { sameUrl } = await relatedPosts(a);
  const reader = a.participation_mode === "editorial" ? await readerOf(articleId) : null;
  const card = reader && !sameUrl ? await ruleCardMatch(reader, null) : null;

  let verdict: GroupResult["verdict"] = "new-story";
  let factId: number | null = sameUrl ? sameUrl.fact_id : null;
  let storyId: number | null = sameUrl ? sameUrl.story_id : null;
  let selection: SelectionValue = NO_SELECTED_COVERAGE;
  const decisionCandidates: DecisionCandidate[] = [];
  let receiptIds: number[] = [];
  let deferredReason: Parameters<typeof queuePendingHarnessRegroup>[2] | null = null;

  if (sameUrl) {
    verdict = "same-url";
    selection = { addsValue: true, reason: "同一链接的已有事件" };
    decisionCandidates.push({ id: sameUrl.fact_id, score: 1, relation: "SAME_OCCURRENCE", confidence: 1 });
  } else if (card?.factId !== undefined && card.storyId !== undefined) {
    verdict = "same-card";
    factId = card.factId;
    storyId = card.storyId;
    selection = { addsValue: true, reason: "同一新闻的代表报道候选" };
    decisionCandidates.push({ id: card.factId, score: roundScore(card.score), relation: "SAME_OCCURRENCE", confidence: 1 });
  } else if (card) {
    selection = { addsValue: false, reason: alreadyOnCard(card.title) };
  } else {
    const query = {
      title,
      titleEn: an.title_en,
      summary: an.summary_zh,
      summaryEn: an.summary_en,
      sourceName: a.source_name,
      firstParty: a.first_party,
      date: beijingDate(observedAt),
    };
    const { highConfidenceMatch, candidates } = await recallHarnessStoryCandidates(articleId, query, observedAt);
    if (highConfidenceMatch) {
      verdict = "same-fact";
      factId = highConfidenceMatch.factId;
      storyId = highConfidenceMatch.storyId;
      if (highConfidenceMatch.selected) selection = { addsValue: true, reason: "同一新闻的代表报道候选" };
      decisionCandidates.push({ id: highConfidenceMatch.factId, score: roundScore(highConfidenceMatch.cardScore), relation: "SAME_OCCURRENCE", confidence: 1 });
    } else if (candidates.length > 0) {
      const judged = await disambiguateWithHarness(articleId, a.revision, query, candidates, { now: opts.now, env: opts.env });
      receiptIds = judged.receiptIds;
      if (judged.ok) {
        if (judged.value.decision === "new_story" || judged.value.storyId === null) {
          verdict = "new-story";
          if (judged.value.storyTitle) newTitle = judged.value.storyTitle.slice(0, 60);
        } else {
          const target = candidates.find((c) => c.storyId === judged.value.storyId);
          if (target) {
            if (judged.value.decision === "same_fact") {
              verdict = "same-fact";
              factId = target.factId;
              storyId = target.storyId;
              if (target.selected) selection = { addsValue: true, reason: "同一新闻的代表报道候选" };
              decisionCandidates.push({ id: target.factId, score: roundScore(target.score), relation: "SAME_OCCURRENCE", confidence: 0.9 });
            } else {
              verdict = "new-fact-in-story";
              storyId = target.storyId;
              decisionCandidates.push({ id: target.factId, score: roundScore(target.score), relation: "SAME_STORY", confidence: 0.85 });
            }
          }
        }
        for (const c of candidates) {
          if (!decisionCandidates.some((d) => d.id === c.factId)) {
            decisionCandidates.push({ id: c.factId, score: roundScore(c.score), relation: "UNRELATED", confidence: 0.5 });
          }
        }
      } else {
        verdict = "new-story";
        if (isDeferrableH2Reason(judged.reason)) deferredReason = judged.reason;
      }
    }
  }

  const written = await sql.begin(async (tx) => {
    await lockCurrentRevision(tx, articleId, a.revision);
    const late = await manualDecision(tx, articleId);
    if (late) {
      await markGrouped(articleId, a.revision, { addsValue: true, reason: "人工确认的归属" }, tx);
      for (const id of receiptIds) await completeReceipt(tx, id);
      return { manual: late, factId: null, storyId: null };
    }
    if (storyId !== null) {
      const [current] = await tx`SELECT id FROM stories WHERE id = ${storyId} AND merged_into IS NULL FOR UPDATE`;
      if (!current) throw new Error("Grouping target changed; retry against the current story");
    }
    const newTitleEn = frame?.titleEn?.trim() || an.title_en?.trim() || null;
    const story = storyId ?? (await createStory(tx, newTitle, observedAt, newTitleEn));
    const fact = factId ?? (await createFact(tx, story, newTitle, frame, observedAt));
    const [hasPrimary] = await tx<{ n: number }[]>`SELECT count(*) AS n FROM fact_articles WHERE fact_id = ${fact} AND role = 'primary'`;
    const role = a.first_party && Number(hasPrimary?.n ?? 0) === 0 ? "primary" : "report";
    const evidence = [frame?.evidence, ...(Array.isArray(frame?.conditions) ? frame.conditions.map((c) => c?.quote) : [])].filter((x): x is string => typeof x === "string" && !!x).join("\n") || null;
    await tx`INSERT INTO fact_articles (fact_id, article_id, role, evidence, created_at) VALUES (${fact}, ${articleId}, ${role}, ${evidence}, ${observedAt}) ON CONFLICT (fact_id, article_id) DO NOTHING`;
    await recordSignal(tx, story, articleId, source, "editorial", observedAt);
    await recordDecision(tx, articleId, fact, story, verdict, decisionCandidates, receiptIds[0] ?? null);
    await markGrouped(articleId, a.revision, selection, tx);
    for (const id of receiptIds) await completeReceipt(tx, id);
    return { manual: null, factId: fact, storyId: story };
  });

  if (written.manual) {
    await removePendingHarnessRegroup(articleId);
    return { verdict: "manual", factId: written.manual.factId };
  }
  if (deferredReason) {
    await queuePendingHarnessRegroup(articleId, a.revision, deferredReason);
  } else {
    await removePendingHarnessRegroup(articleId);
  }
  const result: GroupResult & { replaces?: { ids: string[]; title: string } } = { verdict, factId: written.factId!, storyId: written.storyId! };
  const redirected = await redirectEmptiedStories(articleId, result.storyId!);
  if (redirected.length) result.redirected = redirected;
  if (a.x_post?.tweetId) {
    try {
      result.reclaimed = await reclaimWaiting(a.x_post.tweetId);
    } catch (error) {
      result.reclaimError = String(error).slice(0, 300);
    }
  }
  return result;
}

/**
 * Deterministic editorial/group decision for the rule pipeline: no identity, card or review model calls.
 * Disclosed simplifications versus the model pipeline: a composite skips fine card comparison and
 * mention extraction; same-URL always admits the report as a representative candidate; a material
 * revision keeps its established membership without recomputing added value (recheckSelection).
 */
async function decideRules(
  articleId: string,
  opts: GroupOptions,
  revision: number,
  recheckSelection: boolean,
  addedValue: boolean | null,
  a: ArticleRow,
  an: { input_revision: number; relevance: string | null; title_zh: string | null; title_en: string | null; summary_zh: string | null; output: StructureOutput | null } | undefined,
  composite: boolean,
  unsupported: boolean,
  historical: boolean,
  left: number[],
): Promise<GroupResult & { replaces?: { ids: string[]; title: string } }> {
  void recheckSelection;
  void addedValue;
  const observedAt = a.published_at ?? a.discovered_at;
  const source = { id: a.source_id, signal_group_id: a.signal_group_id };
  if (historical) {
    await markGrouped(articleId, a.revision, { addsValue: true, reason: "历史资料按原文时间归档" });
    return { verdict: "historical" };
  }
  if (opts.signalOnly || a.participation_mode !== "editorial") return groupSignalRules(a, source, observedAt);
  if (unsupported) {
    await markGrouped(articleId, a.revision, { addsValue: false, reason: "材料不足以确认当前消息" });
    return { verdict: "standalone" };
  }
  const kept = await currentMembership(articleId);
  if (kept) {
    await markGrouped(articleId, a.revision);
    return { verdict: "kept", factId: kept.factId, storyId: kept.storyId };
  }
  const frame = an?.output?.fact ?? null;
  if (!an || an.relevance !== "pass") {
    await markGrouped(articleId, a.revision, { addsValue: false, reason: "未通过内容分析" });
    return { verdict: "standalone" };
  }
  const title = an.title_zh || a.title;
  const newTitle = String(frame?.title || title).slice(0, 60);
  if (composite) {
    const late = await sql.begin(async (tx) => {
      await lockCurrentRevision(tx, articleId, a.revision);
      const manual = await manualDecision(tx, articleId);
      if (manual) return manual;
      await recordDecision(tx, articleId, null, null, "roundup", [], null);
      await markGrouped(articleId, a.revision, NO_SELECTED_COVERAGE, tx);
      return null;
    });
    for (const id of left) await enqueue(QUEUES.digest, { storyId: id }, { singletonKey: `story:${id}` });
    return late ? { verdict: "manual", factId: late.factId } : { verdict: "roundup" };
  }

  const { sameUrl } = await relatedPosts(a);
  const reader = a.participation_mode === "editorial" ? await readerOf(articleId) : null;
  const card = reader && !sameUrl ? await ruleCardMatch(reader, null) : null;
  let verdict: GroupResult["verdict"] = "new-story";
  let factId: number | null = sameUrl ? sameUrl.fact_id : null;
  let storyId: number | null = sameUrl ? sameUrl.story_id : null;
  let selection: SelectionValue = NO_SELECTED_COVERAGE;
  const decisionCandidates: DecisionCandidate[] = [];
  if (sameUrl) {
    verdict = "same-url";
    selection = { addsValue: true, reason: "同一链接的已有事件" };
    decisionCandidates.push({ id: sameUrl.fact_id, score: 1, relation: "SAME_OCCURRENCE", confidence: 1 });
  } else if (card?.factId !== undefined && card.storyId !== undefined) {
    verdict = "same-card";
    factId = card.factId;
    storyId = card.storyId;
    selection = { addsValue: true, reason: "同一新闻的代表报道候选" };
    decisionCandidates.push({ id: card.factId, score: roundScore(card.score), relation: "SAME_OCCURRENCE", confidence: 1 });
  } else if (card) {
    selection = { addsValue: false, reason: alreadyOnCard(card.title) };
  }

  const written = await sql.begin(async (tx) => {
    await lockCurrentRevision(tx, articleId, a.revision);
    const late = await manualDecision(tx, articleId);
    if (late) {
      await markGrouped(articleId, a.revision, { addsValue: true, reason: "人工确认的归属" }, tx);
      return { manual: late, factId: null, storyId: null };
    }
    if (storyId !== null) {
      const [current] = await tx`SELECT id FROM stories WHERE id = ${storyId} AND merged_into IS NULL FOR UPDATE`;
      if (!current) throw new Error("Grouping target changed; retry against the current story");
    }
    const newTitleEn = frame?.titleEn?.trim() || an.title_en?.trim() || null;
    const story = storyId ?? (await createStory(tx, newTitle, observedAt, newTitleEn));
    const fact = factId ?? (await createFact(tx, story, newTitle, frame, observedAt));
    const [hasPrimary] = await tx<{ n: number }[]>`SELECT count(*) AS n FROM fact_articles WHERE fact_id = ${fact} AND role = 'primary'`;
    const role = a.first_party && Number(hasPrimary?.n ?? 0) === 0 ? "primary" : "report";
    const evidence = [frame?.evidence, ...(Array.isArray(frame?.conditions) ? frame.conditions.map((c) => c?.quote) : [])].filter((x): x is string => typeof x === "string" && !!x).join("\n") || null;
    await tx`INSERT INTO fact_articles (fact_id, article_id, role, evidence, created_at) VALUES (${fact}, ${articleId}, ${role}, ${evidence}, ${observedAt}) ON CONFLICT (fact_id, article_id) DO NOTHING`;
    await recordSignal(tx, story, articleId, source, "editorial", observedAt);
    await recordDecision(tx, articleId, fact, story, verdict, decisionCandidates, null);
    await markGrouped(articleId, a.revision, selection, tx);
    return { manual: null, factId: fact, storyId: story };
  });
  if (written.manual) return { verdict: "manual", factId: written.manual.factId };
  const result: GroupResult & { replaces?: { ids: string[]; title: string } } = { verdict, factId: written.factId!, storyId: written.storyId! };
  const redirected = await redirectEmptiedStories(articleId, result.storyId!);
  if (redirected.length) result.redirected = redirected;
  if (a.x_post?.tweetId) {
    try {
      result.reclaimed = await reclaimWaiting(a.x_post.tweetId);
    } catch (error) {
      result.reclaimError = String(error).slice(0, 300);
    }
  }
  return result;
}

const roundScore = (n: number) => Math.round(n * 1000) / 1000;

/** Local full-text card dedupe: no embeddings or model call. */
async function ruleCardMatch(reader: NonNullable<Awaited<ReturnType<typeof readerOf>>>, ownFact: number | null): Promise<{ factId?: number; storyId?: number; title: string; score: number } | null> {
  const rows = await sql<{ article_id: string; title: string; summary: string | null; fact_id: number | null; story_id: number | null }[]>`
    SELECT p.article_id, p.title, p.summary, p.fact_id, p.story_id
    FROM publications p JOIN articles a ON a.id = p.article_id
    WHERE ${selectedCondition(new Date())} AND p.article_id <> ${reader.articleId}
      AND a.timeline_at BETWEEN ${new Date(reader.at.getTime() - 7 * 86_400_000)} AND ${new Date(reader.at.getTime() + 7 * 86_400_000)}
      AND (${ownFact}::bigint IS NULL OR p.fact_id IS DISTINCT FROM ${ownFact}::bigint)
    ORDER BY a.timeline_at DESC, p.article_id LIMIT 300`;
  let best: { row: (typeof rows)[number]; score: number } | null = null;
  for (const row of rows) {
    const score = ruleTextSimilarity({ title: reader.view.title, summary: reader.view.summary }, { title: row.title, summary: row.summary });
    if (score < CARD_RULE_MIN_SIM) continue;
    if (!best || score > best.score) best = { row, score };
  }
  if (!best) return null;
  return {
    ...(best.row.fact_id !== null ? { factId: Number(best.row.fact_id) } : {}),
    ...(best.row.story_id !== null ? { storyId: Number(best.row.story_id) } : {}),
    title: best.row.title,
    score: best.score,
  };
}

/** Deterministic discussion-post grouping: quoted/replied posts attach natively, otherwise by full-text similarity. */
async function groupSignalRules(a: ArticleRow, source: { id: string; signal_group_id: string | null }, observedAt: Date): Promise<GroupResult> {
  const write = async (target: { factId: number; storyId: number } | null, verdict: "signal" | "signal-native" | "signal-unmatched", candidates: DecisionCandidate[]): Promise<GroupResult> => {
    return sql.begin(async (tx) => {
      await lockCurrentRevision(tx, a.id, a.revision);
      const manual = await manualDecision(tx, a.id);
      if (!manual) {
        await tx`DELETE FROM story_signals ss WHERE ss.article_id = ${a.id} AND (${target !== null} OR EXISTS (
          SELECT 1 FROM facts f JOIN fact_articles fa ON fa.fact_id = f.id JOIN articles r ON r.id = fa.article_id
          WHERE f.story_id = ss.story_id AND fa.role IN ('primary', 'report') AND ${groupingEvidenceCondition(sql`r.id`)}
            AND r.discovered_at > now() - make_interval(days => ${RECALL_DAYS})))`;
        if (target) await recordSignal(tx, target.storyId, a.id, source, "signal", observedAt);
        await recordDecision(tx, a.id, target?.factId ?? null, target?.storyId ?? null, verdict, candidates, null);
      }
      return manual ? { verdict: "manual" as const, factId: manual.factId } : { verdict, ...(target ? { storyId: target.storyId } : {}) };
    });
  };
  const { referenced } = await relatedPosts(a);
  if (referenced.length) {
    const target = referenced[0]!;
    return write({ factId: target.fact_id, storyId: target.story_id }, "signal-native", [{ id: target.fact_id, score: 1, relation: "SAME_STORY", confidence: 1 }]);
  }
  const rows = await sql<{ fact_id: number; story_id: number; title: string; summary: string | null; title_en: string | null; summary_en: string | null; orig_title: string }[]>`
    SELECT DISTINCT ON (fa.fact_id) fa.fact_id, f.story_id,
           coalesce(p.title, an.title_zh, b.title) AS title,
           coalesce(p.summary, an.summary_zh, '') AS summary,
           coalesce(p.title_en, an.title_en) AS title_en,
           coalesce(p.summary_en, an.summary_en, '') AS summary_en,
           b.title AS orig_title
    FROM fact_articles fa JOIN facts f ON f.id = fa.fact_id JOIN stories st ON st.id = f.story_id AND st.merged_into IS NULL
    JOIN articles b ON b.id = fa.article_id
    LEFT JOIN publications p ON p.article_id = b.id
    LEFT JOIN LATERAL (SELECT title_zh, summary_zh, title_en, summary_en FROM analyses x WHERE x.article_id = b.id ORDER BY input_revision DESC, id DESC LIMIT 1) an ON true
    WHERE fa.role IN ('primary', 'report') AND ${groupingEvidenceCondition(sql`b.id`)} AND b.discovered_at > now() - make_interval(days => ${RECALL_DAYS}) AND b.id <> ${a.id}
    ORDER BY fa.fact_id, (fa.role = 'primary') DESC, coalesce(p.timeline_at, b.discovered_at) DESC`;
  const harnessMode = usesHarnessPipeline();
  const postText = signalText(a);
  let best: { row: (typeof rows)[number]; score: number } | null = null;
  for (const row of rows) {
    const ruleScore = Math.max(
      ruleTextSimilarity({ title: a.title, summary: a.body_text?.slice(0, 300) ?? null }, { title: row.title, summary: row.summary }),
      row.title_en ? ruleTextSimilarity({ title: a.title, summary: a.body_text?.slice(0, 300) ?? null }, { title: row.title_en, summary: row.summary_en }) : 0,
    );
    let score = ruleScore >= SIGNAL_RULE_MIN_SIM ? ruleScore : 0;
    if (harnessMode && score === 0) {
      const lexScore = Math.max(
        lexicalSimilarity(postText, reportText(row.title, row.summary)),
        row.title_en ? lexicalSimilarity(postText, reportText(row.title_en, row.summary_en)) : 0,
        row.orig_title ? lexicalSimilarity(postText, reportText(row.orig_title, null)) : 0,
      );
      if (lexScore >= SIGNAL_MIN_COSINE) score = lexScore;
    }
    if (score > 0 && (!best || score > best.score)) best = { row, score };
  }
  if (!best) return write(null, "signal-unmatched", []);
  const target = { factId: Number(best.row.fact_id), storyId: Number(best.row.story_id) };
  return write(target, "signal", [{ id: target.factId, score: roundScore(best.score), relation: "SAME_OCCURRENCE", confidence: 1 }]);
}

/** How long a discussion post waits for the post it replies to or quotes. */
const WAIT_HOURS = 48;

/** Discussion posts attached to no story now: no heat evidence, latest decision found nothing (a post a person placed or detached is left alone). */
const unattachedSignal = sql`
  s.participation_mode = 'hot_signal' AND a.processing_state = 'skipped' AND ${newsCondition}
  AND NOT EXISTS (SELECT 1 FROM story_signals ss WHERE ss.article_id = a.id)
  AND coalesce((SELECT d.verdict FROM grouping_decisions d WHERE d.article_id = a.id ORDER BY d.id DESC LIMIT 1), 'signal-unmatched') = 'signal-unmatched'
  AND NOT EXISTS (SELECT 1 FROM grouping_overrides o WHERE o.article_id = a.id)`;

/**
 * The facts the judge already answered for while leaving discussion post `article` unattached: it is
 * not asked about them again (an attachment it made stays open to an editor's regroup).
 */
const answeredFacts = (article: ReturnType<typeof sql>) => sql`ARRAY(
  SELECT (c->>'id')::bigint FROM grouping_decisions j CROSS JOIN LATERAL jsonb_array_elements(j.candidates) c
  WHERE j.article_id = ${article} AND j.verdict = 'signal-unmatched')`;

/**
 * A reaction often comes before the post it quotes is collected (Dan Shipper's "SONNET 5.5 IS OUT!"
 * a minute before Anthropic's post). When the original joins a fact, the recent unattached posts that
 * reply to or quote it are grouped again; groupSignal then attaches them through the reference.
 */
async function reclaimWaiting(tweetId: string): Promise<number> {
  const posts = await sql<{ id: string }[]>`
    SELECT a.id FROM articles a JOIN sources s ON s.id = a.source_id
    WHERE a.discovered_at > now() - make_interval(hours => ${WAIT_HOURS}) AND ${unattachedSignal}
      AND (a.x_post->>'replyTo' = ${tweetId} OR substring(a.x_post->'quoted'->>'url' from '/status/([0-9]+)') = ${tweetId})`;
  for (const p of posts) await enqueue(QUEUES.group, { articleId: p.id, signalOnly: true }, { singletonKey: p.id, priority: groupingPriority({ signal: true, historical: false }) });
  return posts.length;
}

/**
 * Discussion posts often come before what ties them to a fact: the first report (Techmeme, reactions),
 * or a report or post that puts the news in their words. Whenever a fact gains evidence (a report
 * founds or joins it, a post attaches to it), the unattached posts close to that evidence that still
 * count for heat are grouped again, each judged the usual way against all candidates. A post the judge
 * already answered for this fact is left as it is.
 */
async function rematchSignals(articleId: string, queryText: string, factId: number, minScore: number): Promise<number> {
  // The model engine's old no-embedding behavior: without vectors nothing is compared and no posts
  // are woken. Hybrid recalls discussion posts by lexical similarity.
  if (!usesHybridPipeline()) return 0;
  const posts = await sql<{ id: string; title: string; body_text: string | null }[]>`
    SELECT a.id, a.title, left(a.body_text, 300) AS body_text FROM articles a JOIN sources s ON s.id = a.source_id
    WHERE a.discovered_at > now() - make_interval(hours => ${HEAT_WINDOW_HOURS})
      AND coalesce(a.published_at, a.discovered_at) > now() - make_interval(hours => ${HEAT_WINDOW_HOURS}) AND ${unattachedSignal}
      AND NOT ${factId}::bigint = ANY(${answeredFacts(sql`a.id`)})`;
  let close = 0;
  for (const p of posts) {
    if (p.id === articleId || lexicalSimilarity(queryText, signalText(p)) < minScore) continue;
    // A post still waiting in the queue keeps that job (same key): it will meet the new evidence anyway.
    await enqueue(QUEUES.group, { articleId: p.id, signalOnly: true }, { singletonKey: p.id, priority: groupingPriority({ signal: true, historical: false }) });
    close += 1;
  }
  return close;
}

/** Best effort: the decision that brought the evidence is written; a failed look is reported in the job's result. */
async function rematch(result: GroupResult, articleId: string, text: string, factId: number, minScore: number): Promise<void> {
  try {
    result.rematched = await rematchSignals(articleId, text, factId, minScore);
  } catch (error) {
    result.rematchError = String(error).slice(0, 300);
  }
}

/**
 * Discussion evidence (hot_signal sources): the post the item replies to or quotes decides first;
 * otherwise clear candidates, recalled by reports and by the posts already attached, are judged, and a
 * nearly identical report attaches without a call.
 */
async function groupSignal(a: ArticleRow, source: { id: string; signal_group_id: string | null }, observedAt: Date, regroup: boolean): Promise<GroupResult> {
  const text = signalText(a);
  // Discussion evidence obeys the same article lock and last-minute manual check as reports. The
  // evidence and decision commit together, and the decision replaces the post's earlier evidence.
  // Finding nothing only withdraws evidence from a story recall can still reach: once a story's
  // reports have left the recall window, a late re-evaluation cannot meet it again.
  const write = async (target: { factId: number; storyId: number } | null, verdict: "signal" | "signal-native" | "signal-unmatched", candidates: DecisionCandidate[], receiptId: number | null = null): Promise<GroupResult> => {
    const result: GroupResult = await sql.begin(async (tx) => {
      await lockCurrentRevision(tx, a.id, a.revision);
      const manual = await manualDecision(tx, a.id);
      if (!manual) {
        await tx`DELETE FROM story_signals ss WHERE ss.article_id = ${a.id} AND (${target !== null} OR EXISTS (
                   SELECT 1 FROM facts f JOIN fact_articles fa ON fa.fact_id = f.id JOIN articles r ON r.id = fa.article_id
                   WHERE f.story_id = ss.story_id AND fa.role IN ('primary', 'report') AND ${groupingEvidenceCondition(sql`r.id`)}
                     AND r.discovered_at > now() - make_interval(days => ${RECALL_DAYS})))`;
        if (target) await recordSignal(tx, target.storyId, a.id, source, "signal", observedAt);
        await recordDecision(tx, a.id, target?.factId ?? null, target?.storyId ?? null, verdict, candidates, receiptId);
      }
      if (receiptId !== null) await completeReceipt(tx, receiptId);
      return manual ? { verdict: "manual", factId: manual.factId } : { verdict, ...(target ? { storyId: target.storyId } : {}) };
    });
    // The posts that came first and say what this one says may now be about its fact too.
    if (target && result.verdict !== "manual") await rematch(result, a.id, text, target.factId, SIGNAL_PEER_MIN_COSINE);
    return result;
  };
  const { referenced } = await relatedPosts(a);
  if (referenced.length) {
    const target = referenced[0]!;
    return write({ factId: target.fact_id, storyId: target.story_id }, "signal-native", [{ id: target.fact_id, score: 1, relation: "SAME_STORY", confidence: 1 }]);
  }
  // The model engine's old no-embedding behavior: without vectors nothing was compared and the
  // earlier evidence stands. Hybrid uses lexical recall and the signal judge.
  if (!usesHybridPipeline()) return { verdict: "signal-unmatched" };
  const asCandidates = (recalled: Recalled[], verdicts?: Map<number, Verdict>): DecisionCandidate[] =>
    recalled.map((r) => ({ id: r.factId, score: Math.round(r.score * 1000) / 1000, relation: verdicts?.get(r.factId)?.relation, confidence: verdicts?.get(r.factId)?.confidence }));
  // The facts of the story the post counts for are judged again: an earlier "no" to one of them must
  // not withdraw an attachment made since.
  const answered = new Set(regroup ? [] : (await sql<{ id: number }[]>`
    SELECT unnest(${answeredFacts(sql`${a.id}`)}) AS id
    EXCEPT SELECT f.id FROM facts f JOIN story_signals ss ON ss.story_id = f.story_id WHERE ss.article_id = ${a.id}`).map((r) => r.id));
  const open = (recalled: Recalled[]) => recalled.filter((r) => !answered.has(r.factId));
  const byReports = open(await recallFacts(a.id, text, SIGNAL_MIN_COSINE, Infinity));
  if (byReports[0] && byReports[0].score >= SIGNAL_AUTO_COSINE) {
    return write(byReports[0], "signal", asCandidates(byReports.slice(0, SIGNAL_TOP_FACTS)));
  }
  const byPosts = open(await recallFactsByPosts(a.id, text, SIGNAL_PEER_MIN_COSINE, HEAT_WINDOW_HOURS));
  const recalled = bestPerFact([...byReports, ...byPosts], SIGNAL_TOP_FACTS);
  if (recalled.length === 0) {
    // Recorded, so a post that found nothing is told apart from one never decided.
    return write(null, "signal-unmatched", []);
  }
  const cands = await candidateViews(recalled);
  if (cands.length === 0) return write(null, "signal-unmatched", []);
  const query: ReportView = { title: a.title, source: a.source_name, firstParty: false, at: a.published_at, publicationTime: a.publication_time, summary: a.body_text?.slice(0, 300) ?? null };
  const { verdicts, receiptId } = await judgeSignal(a.id, query, cands);
  const target = signalTarget(cands, verdicts);
  return write(target, target ? "signal" : "signal-unmatched", asCandidates(recalled, verdicts), receiptId);
}
