// Harness Module A: rule-first short-circuit + ±7-day Top-K candidate pre-screen + tool-calling
// semantic disambiguation (`harness_group`). Reuses the shared H2 safety guardrails (peak gate,
// shared Beijing daily budget, single-path circuit, fail-closed usage, strict ID/enum validation).
import { createHash } from "node:crypto";
import { beijingDate } from "@gamesnews/contracts/time";
import { DEFAULT_HARNESS_GROUP_RECALL_MIN, parseHarnessGroupRecallMin } from "../config.ts";
import { sql } from "../db.ts";
import { isHistorical } from "../content/materials.ts";
import {
  isDeferrableH2Reason,
  readHarnessPendingQueue,
  removeHarnessPendingItem,
  runHarnessH2Session,
  upsertHarnessPendingItem,
  checkHarnessH2Gate,
  type HarnessH2CallOptions,
  type HarnessH2DeferReason,
} from "../editorial/harness/h2.ts";
import { promptText, promptVersion } from "../editorial/prompts.ts";
import { enqueue, QUEUES } from "../jobs/queue.ts";
import { stableJson } from "../lib/ids.ts";
import { groupingEvidenceCondition, selectedCondition } from "../publication/scope.ts";
import type { ChatTool } from "../providers/llm.ts";
import { mergeFactInto, mergeStoryInto } from "./merge.ts";
import { CARD_RULE_MIN_SIM, cardSimilarity, lexicalSimilarity, reportText } from "./relate.ts";

export const HARNESS_GROUP_WINDOW_DAYS = 7;
export const HARNESS_GROUP_TOP_K = 6;
export const HARNESS_GROUP_RECALL_MIN = DEFAULT_HARNESS_GROUP_RECALL_MIN;
export const HARNESS_PENDING_REGROUP_SETTING = "harness.h2.pending_regroup";

export type HarnessGroupShortCircuitReason = "high_confidence_card" | "below_recall_min" | null;

export interface HarnessGroupRecallStats {
  scannedStories: number;
  top1Score: number;
  top1CardScore: number;
  recallMin: number;
  shortCircuitedReason: HarnessGroupShortCircuitReason;
}

export function summarizeGroupRecall(
  scannedStories: number,
  top1Score: number,
  top1CardScore: number,
  recallMin: number,
  hasHighConfidenceMatch: boolean,
  candidateCount: number,
): HarnessGroupRecallStats {
  return {
    scannedStories,
    top1Score: Math.round(top1Score * 1000) / 1000,
    top1CardScore: Math.round(top1CardScore * 1000) / 1000,
    recallMin,
    shortCircuitedReason: hasHighConfidenceMatch ? "high_confidence_card" : candidateCount === 0 ? "below_recall_min" : null,
  };
}

export const HARNESS_GROUP_TOOL: ChatTool = {
  type: "function",
  function: {
    name: "submit_grouping",
    description: "提交新报道与候选故事的归组判定。",
    parameters: {
      type: "object",
      properties: {
        decision: { type: "string", enum: ["same_fact", "same_story", "new_story"] },
        storyId: { type: ["integer", "null"], description: "same_fact/same_story 必须为候选列表中存在的整数 storyId；new_story 必须为 null" },
        reason: { type: "string", minLength: 1, maxLength: 120, description: "一句话说明判断依据（中文）" },
        storyTitle: { type: ["string", "null"], maxLength: 60, description: "可选的事件标题锚点" },
      },
      required: ["decision", "storyId", "reason", "storyTitle"],
      additionalProperties: false,
    },
  },
};

export const HARNESS_GROUP_SYSTEM = promptText("harness-group");
export const HARNESS_GROUP_PROMPT_VERSION = `${promptVersion("harness-group")}+tool@${createHash("sha256").update(stableJson(HARNESS_GROUP_TOOL)).digest("hex").slice(0, 10)}`;

export type HarnessGroupDecisionKind = "same_fact" | "same_story" | "new_story";

export interface HarnessStoryCandidate {
  storyId: number;
  factId: number;
  title: string;
  titleEn: string | null;
  summary: string;
  summaryEn: string | null;
  sourceName: string;
  date: string;
  reportCount: number;
  selected: boolean;
  score: number;
  cardScore: number;
}

export interface HarnessGroupDecision {
  decision: HarnessGroupDecisionKind;
  storyId: number | null;
  reason: string;
  storyTitle: string | null;
}

export interface HarnessGroupQuery {
  title: string;
  titleEn?: string | null;
  summary?: string | null;
  summaryEn?: string | null;
  sourceName: string;
  firstParty: boolean;
  date: string;
}

export interface PendingHarnessRegroupItem {
  articleId: string;
  revision: number;
  reason: HarnessH2DeferReason;
  queuedAt: string;
}

const VALID_DECISIONS = new Set<string>(["same_fact", "same_story", "new_story"]);

/** Pure validator for `submit_grouping` tool arguments against the supplied candidate story IDs. */
export function validateHarnessGroupingArgs(
  args: Record<string, unknown>,
  allowedStoryIds: ReadonlySet<number>,
): { ok: true; value: HarnessGroupDecision } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const allowedKeys = new Set(["decision", "storyId", "reason", "storyTitle"]);
  for (const key of Object.keys(args)) {
    if (!allowedKeys.has(key)) errors.push(`未知字段 ${key}`);
  }
  const decision = typeof args.decision === "string" ? args.decision : "";
  if (!VALID_DECISIONS.has(decision)) {
    errors.push(`decision 必须是 same_fact / same_story / new_story（收到 ${String(args.decision)}）`);
  }
  const rawStoryId = args.storyId;
  let storyId: number | null = null;
  if (decision === "new_story") {
    if (rawStoryId !== null && rawStoryId !== undefined) {
      errors.push("decision=new_story 时 storyId 必须为 null");
    }
  } else if (VALID_DECISIONS.has(decision)) {
    if (typeof rawStoryId !== "number" || !Number.isSafeInteger(rawStoryId) || !allowedStoryIds.has(rawStoryId)) {
      errors.push(`storyId 必须是候选列表中的整数 ID（允许：${[...allowedStoryIds].join(", ")}；收到 ${String(rawStoryId)}）`);
    } else {
      storyId = rawStoryId;
    }
  }
  const reason = typeof args.reason === "string" ? args.reason.trim() : "";
  if (!reason) errors.push("reason 必须是非空字符串");
  else if (Array.from(reason).length > 120) errors.push("reason 不能超过 120 字符");

  let storyTitle: string | null = null;
  if (args.storyTitle !== null && args.storyTitle !== undefined) {
    if (typeof args.storyTitle !== "string") errors.push("storyTitle 必须是字符串或 null");
    else {
      const trimmed = args.storyTitle.trim();
      if (Array.from(trimmed).length > 60) errors.push("storyTitle 不能超过 60 字符");
      else storyTitle = trimmed || null;
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { decision: decision as HarnessGroupDecisionKind, storyId, reason, storyTitle } };
}

/**
 * Pre-screens live stories in a ±7-day window around `observedAt`.
 * Returns a high-confidence deterministic match (0 model calls) when `cardSimilarity >= CARD_RULE_MIN_SIM`,
 * plus the compact Top-K candidate story cards for semantic disambiguation.
 */
export async function recallHarnessStoryCandidates(
  articleId: string,
  query: HarnessGroupQuery,
  observedAt: Date,
  excludeStoryId?: number | null,
  opts: { env?: NodeJS.ProcessEnv } = {},
): Promise<{ highConfidenceMatch: HarnessStoryCandidate | null; candidates: HarnessStoryCandidate[]; stats: HarnessGroupRecallStats }> {
  const recallMin = parseHarnessGroupRecallMin(opts.env ?? process.env);
  const from = new Date(observedAt.getTime() - HARNESS_GROUP_WINDOW_DAYS * 86_400_000);
  const to = new Date(observedAt.getTime() + HARNESS_GROUP_WINDOW_DAYS * 86_400_000);
  const rows = await sql<{
    story_id: number;
    fact_id: number;
    title: string;
    title_en: string | null;
    summary: string | null;
    summary_en: string | null;
    source_name: string;
    at: Date;
    report_count: number;
    selected: boolean;
  }[]>`
    SELECT DISTINCT ON (st.id)
      st.id AS story_id,
      fa.fact_id,
      coalesce(p.title, an.title_zh, b.title) AS title,
      coalesce(p.title_en, an.title_en) AS title_en,
      coalesce(p.summary, an.summary_zh, '') AS summary,
      coalesce(p.summary_en, an.summary_en) AS summary_en,
      s.name AS source_name,
      coalesce(p.published_at, b.published_at, b.discovered_at) AS at,
      (SELECT count(*)::int FROM facts fx JOIN fact_articles fax ON fax.fact_id = fx.id
       WHERE fx.story_id = st.id AND fax.role IN ('primary', 'report') AND ${groupingEvidenceCondition(sql`fax.article_id`)}) AS report_count,
      EXISTS (SELECT 1 FROM publications px WHERE px.story_id = st.id AND ${selectedCondition(new Date())}) AS selected
    FROM stories st
    JOIN facts f ON f.story_id = st.id
    JOIN fact_articles fa ON fa.fact_id = f.id AND fa.role IN ('primary', 'report')
    JOIN articles b ON b.id = fa.article_id
    JOIN sources s ON s.id = b.source_id
    LEFT JOIN publications p ON p.article_id = b.id
    LEFT JOIN LATERAL (
      SELECT title_zh, title_en, summary_zh, summary_en FROM analyses x
      WHERE x.article_id = b.id ORDER BY input_revision DESC, id DESC LIMIT 1
    ) an ON true
    WHERE st.merged_into IS NULL
      AND b.id <> ${articleId}
      AND (${excludeStoryId ?? null}::bigint IS NULL OR st.id <> ${excludeStoryId ?? null}::bigint)
      AND ${groupingEvidenceCondition(sql`b.id`)}
      AND coalesce(p.timeline_at, b.timeline_at, b.published_at, b.discovered_at) BETWEEN ${from} AND ${to}
    ORDER BY st.id, (fa.role = 'primary') DESC, coalesce(p.timeline_at, b.timeline_at, b.discovered_at) ASC`;

  const queryZh = reportText(query.title, query.summary ?? null);
  const queryEn = query.titleEn?.trim() ? reportText(query.titleEn.trim(), query.summaryEn ?? null) : null;

  const scored: HarnessStoryCandidate[] = [];
  let top1Score = 0;
  let top1CardScore = 0;
  for (const row of rows) {
    const summary = (row.summary ?? "").trim();
    const candZh = reportText(row.title, summary);
    const zhLex = lexicalSimilarity(queryZh, candZh);
    const enLex = queryEn && row.title_en?.trim()
      ? lexicalSimilarity(queryEn, reportText(row.title_en.trim(), row.summary_en ?? null))
      : 0;
    const score = Math.max(zhLex, enLex);
    const cardScore = cardSimilarity(
      { title: query.title, summary: query.summary, titleEn: query.titleEn, summaryEn: query.summaryEn },
      { title: row.title, summary, titleEn: row.title_en, summaryEn: row.summary_en },
    );
    if (score > top1Score) top1Score = score;
    if (cardScore > top1CardScore) top1CardScore = cardScore;
    if (cardScore < CARD_RULE_MIN_SIM && score < recallMin) continue;
    scored.push({
      storyId: Number(row.story_id),
      factId: Number(row.fact_id),
      title: row.title,
      titleEn: row.title_en?.trim() || null,
      summary: summary.slice(0, 140),
      summaryEn: row.summary_en?.trim()?.slice(0, 180) || null,
      sourceName: row.source_name,
      date: beijingDate(row.at),
      reportCount: Number(row.report_count),
      selected: row.selected,
      score: Math.round(score * 1000) / 1000,
      cardScore: Math.round(cardScore * 1000) / 1000,
    });
  }

  scored.sort((a, b) => b.cardScore - a.cardScore || b.score - a.score || b.reportCount - a.reportCount);
  const high = scored.find((c) => c.cardScore >= CARD_RULE_MIN_SIM) ?? null;
  const candidates = scored.slice(0, HARNESS_GROUP_TOP_K);
  const stats = summarizeGroupRecall(rows.length, top1Score, top1CardScore, recallMin, high !== null, candidates.length);
  console.info(JSON.stringify({
    level: "info",
    msg: "harness group recall",
    articleId,
    candidateCount: candidates.length,
    ...stats,
  }));
  return {
    highConfidenceMatch: high,
    candidates,
    stats,
  };
}

export async function disambiguateWithHarness(
  articleId: string,
  revision: number,
  query: HarnessGroupQuery,
  candidates: HarnessStoryCandidate[],
  opts: HarnessH2CallOptions = {},
) {
  const allowedStoryIds = new Set(candidates.map((c) => c.storyId));
  const payload = {
    article: {
      title: query.title,
      ...(query.titleEn ? { titleEn: query.titleEn } : {}),
      summary: (query.summary ?? "").slice(0, 220),
      source: query.sourceName,
      firstParty: query.firstParty,
      date: query.date,
    },
    candidates: candidates.map((c) => ({
      storyId: c.storyId,
      title: c.title,
      ...(c.titleEn ? { titleEn: c.titleEn } : {}),
      summary: c.summary.slice(0, 140),
      source: c.sourceName,
      date: c.date,
      reportCount: c.reportCount,
    })),
  };
  return runHarnessH2Session<HarnessGroupDecision>({
    ...opts,
    purpose: "harness_group",
    subjectBase: `article:${articleId}@${revision}:h2group`,
    promptVersion: HARNESS_GROUP_PROMPT_VERSION,
    system: HARNESS_GROUP_SYSTEM,
    user: JSON.stringify(payload),
    tool: HARNESS_GROUP_TOOL,
    validate: (args) => validateHarnessGroupingArgs(args, allowedStoryIds),
    temperature: 0,
    maxTokens: 600,
    maxRepairs: 1,
  });
}

export async function queuePendingHarnessRegroup(articleId: string, revision: number, reason: HarnessH2DeferReason): Promise<void> {
  if (!isDeferrableH2Reason(reason)) return;
  await upsertHarnessPendingItem<PendingHarnessRegroupItem>(
    HARNESS_PENDING_REGROUP_SETTING,
    { articleId, revision, reason, queuedAt: new Date().toISOString() },
    (item) => item.articleId === articleId,
    HARNESS_GROUP_WINDOW_DAYS * 86_400_000,
  );
}

export async function removePendingHarnessRegroup(articleId: string): Promise<void> {
  await removeHarnessPendingItem<PendingHarnessRegroupItem>(
    HARNESS_PENDING_REGROUP_SETTING,
    (item) => item.articleId === articleId,
  );
}

/**
 * Re-evaluates standalone articles deferred during peak hours / budget limits / circuit opens.
 * Only touches articles that are still un-merged single-report stories without manual overrides.
 */
export async function processPendingHarnessRegroups(
  opts: HarnessH2CallOptions & { limit?: number } = {},
): Promise<{ checked: number; merged: number; settled: number; deferred: number }> {
  const pending = await readHarnessPendingQueue<PendingHarnessRegroupItem>(HARNESS_PENDING_REGROUP_SETTING);
  if (pending.length === 0) return { checked: 0, merged: 0, settled: 0, deferred: 0 };
  const gate = await checkHarnessH2Gate(opts);
  if (!gate.ok) return { checked: 0, merged: 0, settled: 0, deferred: pending.length };

  const limit = Math.max(1, opts.limit ?? 10);
  let checked = 0;
  let merged = 0;
  let settled = 0;
  let deferred = 0;

  for (const item of pending.slice(0, limit)) {
    checked += 1;
    const [row] = await sql<{
      id: string;
      revision: number;
      title: string;
      title_zh: string | null;
      title_en: string | null;
      summary_zh: string | null;
      summary_en: string | null;
      source_name: string;
      first_party: boolean;
      published_at: Date | null;
      discovered_at: Date;
      backfill: boolean;
      fact_id: number | null;
      story_id: number | null;
      story_reports: number;
      has_manual: boolean;
    }[]>`
      SELECT a.id, a.revision, a.title, an.title_zh, an.title_en, an.summary_zh, an.summary_en,
             s.name AS source_name, (s.tier = 'T1') AS first_party,
             a.published_at, a.discovered_at, a.backfill,
             fa.fact_id, f.story_id,
             coalesce((SELECT count(*)::int FROM facts fx JOIN fact_articles fax ON fax.fact_id = fx.id
                       WHERE fx.story_id = f.story_id AND fax.role IN ('primary', 'report')), 0) AS story_reports,
             (EXISTS (SELECT 1 FROM fact_articles m WHERE m.article_id = a.id AND m.manual)
              OR EXISTS (SELECT 1 FROM grouping_overrides o WHERE o.article_id = a.id)) AS has_manual
      FROM articles a
      JOIN sources s ON s.id = a.source_id
      LEFT JOIN LATERAL (
        SELECT title_zh, title_en, summary_zh, summary_en FROM analyses x
        WHERE x.article_id = a.id AND x.input_revision = a.revision AND x.relevance = 'pass'
        ORDER BY id DESC LIMIT 1
      ) an ON true
      LEFT JOIN fact_articles fa ON fa.article_id = a.id AND fa.role IN ('primary', 'report')
      LEFT JOIN facts f ON f.id = fa.fact_id
      LEFT JOIN stories st ON st.id = f.story_id AND st.merged_into IS NULL
      WHERE a.id = ${item.articleId}`;

    if (
      !row
      || row.revision !== item.revision
      || row.has_manual
      || !row.fact_id
      || !row.story_id
      || row.story_reports !== 1
      || isHistorical(row)
    ) {
      await removePendingHarnessRegroup(item.articleId);
      settled += 1;
      continue;
    }

    const observedAt = row.published_at ?? row.discovered_at;
    const query: HarnessGroupQuery = {
      title: row.title_zh || row.title,
      titleEn: row.title_en,
      summary: row.summary_zh,
      summaryEn: row.summary_en,
      sourceName: row.source_name,
      firstParty: row.first_party,
      date: beijingDate(observedAt),
    };
    const { highConfidenceMatch, candidates } = await recallHarnessStoryCandidates(
      row.id, query, observedAt, Number(row.story_id), { env: opts.env },
    );

    let decision: HarnessGroupDecision | null = null;
    if (highConfidenceMatch) {
      decision = {
        decision: "same_fact",
        storyId: highConfidenceMatch.storyId,
        reason: "规则高置信命中",
        storyTitle: null,
      };
    } else if (candidates.length === 0) {
      await removePendingHarnessRegroup(item.articleId);
      settled += 1;
      continue;
    } else {
      const res = await disambiguateWithHarness(row.id, row.revision, query, candidates, opts);
      if (!res.ok) {
        if (isDeferrableH2Reason(res.reason)) {
          deferred += Math.max(1, pending.length - checked + 1);
          break;
        }
        await removePendingHarnessRegroup(item.articleId);
        settled += 1;
        continue;
      }
      decision = res.value;
    }

    if (decision.decision === "new_story" || decision.storyId === null) {
      await removePendingHarnessRegroup(item.articleId);
      settled += 1;
      continue;
    }

    const target = candidates.find((c) => c.storyId === decision!.storyId)
      ?? (highConfidenceMatch?.storyId === decision.storyId ? highConfidenceMatch : null);
    if (!target) {
      await removePendingHarnessRegroup(item.articleId);
      settled += 1;
      continue;
    }

    if (decision.decision === "same_fact") {
      await mergeFactInto(Number(row.fact_id), target.factId, `Harness 补归组（${decision.reason}）`, "grouping");
      await mergeStoryInto(Number(row.story_id), target.storyId, `Harness 补归组同事实合并（${row.id}）`, "grouping");
    } else {
      await mergeStoryInto(Number(row.story_id), target.storyId, `Harness 补归组同事件进展（${decision.reason}）`, "grouping");
    }
    await enqueue(QUEUES.digest, { storyId: target.storyId }, { singletonKey: `story:${target.storyId}`, startAfter: 10 });
    await removePendingHarnessRegroup(item.articleId);
    merged += 1;
    settled += 1;
  }

  return { checked, merged, settled, deferred };
}
