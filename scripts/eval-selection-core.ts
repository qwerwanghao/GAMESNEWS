// Selection evaluation cases (one human gold decision per line) and their metrics. Whether a case is
// selected is the site's own rule (editorial/analyze.ts), never a copy of it.
import { z } from "zod";
import { SUBTYPE_TO_CATEGORY } from "@gamesnews/industry/taxonomy";
import { awaitsMaterial, scoresSelect, selectionThreshold, type AnalysisRun, type AnalyzeInputArticle } from "@gamesnews/backend/editorial/analyze";
import { buildHarnessPayload, type HarnessArticlePayload } from "@gamesnews/backend/editorial/harness/input";
import {
  HARNESS_MAX_REPAIRS,
  HARNESS_MAX_TOKENS,
  HARNESS_REQUEST_EXTRA,
  HARNESS_RESCORE_MAX_TOKENS,
  parseToolArguments,
  parseTurnOutput,
} from "@gamesnews/backend/editorial/harness/runner";
import {
  aggregateBorderlineScores,
  computeAttentionScore,
  isBorderlineScore,
  validateDimensionsObject,
  weightsForItemType,
  type HarnessDimensions,
} from "@gamesnews/backend/editorial/harness/scoring";
import { HARNESS_PROMPT_VERSION, HARNESS_SYSTEM, HARNESS_TOOLS } from "@gamesnews/backend/editorial/harness/tools";
import { rulePrefilter } from "@gamesnews/backend/editorial/rules";
import type { ChatMessage, ChatTurnOptions, ChatTurnResult } from "@gamesnews/backend/providers/llm";
import { failedReceiptId } from "@gamesnews/backend/providers/receipts";
import { binaryMetrics, nonEmpty, nullableString, parseCasesJsonl, round, SamplingContext } from "./eval-tools.ts";

/** "either": both decisions are acceptable; such cases stay out of the decisive metrics. */
export const GOLD_DECISIONS = ["select", "reject", "either"] as const;
export type SelectionGoldDecision = (typeof GOLD_DECISIONS)[number];
export type SelectionDecision = Exclude<SelectionGoldDecision, "either">;

const GoldRow = z.object({
  caseId: nonEmpty,
  material: z.object({
    title: nonEmpty,
    sourceName: nonEmpty,
    originalTitle: nullableString,
    publishedAt: nullableString.refine((value) => value === null || !Number.isNaN(new Date(value).getTime()), "publishedAt is not a valid date"),
    bodyZh: nullableString,
    bodyOriginal: nullableString,
  }),
  sourceFacts: z.object({
    sourceKind: nonEmpty,
    sourceTier: nullableString.transform((value) => value ?? undefined),
    firstParty: z.boolean().optional(),
    language: nullableString,
  }),
  samplingContext: SamplingContext.optional(),
  gold: z.object({ decision: z.enum(GOLD_DECISIONS) }),
});
export type SelectionGoldRow = z.infer<typeof GoldRow>;

/** Validate the entire gold set before filtering or sending any model requests. */
export const parseSelectionGoldJsonl = (text: string): SelectionGoldRow[] => parseCasesJsonl(text, GoldRow);

export interface SelectionMetricCase {
  gold: SelectionGoldDecision;
  decision: SelectionDecision | null;
}

/**
 * Selection quality has two denominators:
 * - valid-output metrics describe decisions the pipeline actually returned;
 * - coverage / completeAccuracy charge failures against every decisive gold case.
 * Gold "either" cases are excluded from both denominators, but their failures remain observable.
 */
export function selectionMetrics(cases: SelectionMetricCase[]) {
  const decisive = cases.filter((row) => row.gold !== "either");
  const eitherErrors = cases.filter((row) => row.gold === "either" && row.decision === null).length;
  const m = binaryMetrics(decisive.flatMap((row) => (row.decision === null ? [] : [{ gold: row.gold === "select", predicted: row.decision === "select" }])), decisive.length);
  return {
    n: cases.length,
    decisiveGold: decisive.length,
    decisive: m.answered,
    either: cases.length - decisive.length,
    errors: m.errors + eitherErrors,
    decisiveErrors: m.errors,
    eitherErrors,
    tp: m.tp,
    fp: m.fp,
    fn: m.fn,
    tn: m.tn,
    coverage: m.coverage,
    accuracy: m.accuracy,
    completeAccuracy: m.completeAccuracy,
    precision: m.precision,
    recall: m.recall,
    f1: m.f1,
    selectedRate: round((m.tp + m.fp) / Math.max(1, m.answered)),
    // A property of the labelled decisive set, not of whichever cases a model happened to answer.
    goldSelectRate: round(decisive.filter((row) => row.gold === "select").length / Math.max(1, decisive.length)),
  };
}

/** A case's outcome: past the prefilter or not, and its score; `available` false when it failed. */
export interface SelectionThresholdCase {
  gold: SelectionGoldDecision;
  available: boolean;
  passed: boolean;
  scores: AnalysisRun["scores"];
}

/** The decisions had every case been held against `threshold` instead of its source tier's. */
export function selectionThresholdMetrics(cases: SelectionThresholdCase[], threshold: number) {
  const metrics = selectionMetrics(cases.map((row) => ({
    gold: row.gold,
    decision: row.available ? (row.passed && scoresSelect(row.scores, threshold) ? "select" : "reject") : null,
  })));
  return {
    t: threshold,
    acc: metrics.accuracy,
    completeAcc: metrics.completeAccuracy,
    coverage: metrics.coverage,
    P: metrics.precision,
    R: metrics.recall,
    F1: metrics.f1,
    sel: metrics.selectedRate,
    decisive: metrics.decisive,
    decisiveGold: metrics.decisiveGold,
    decisiveErrors: metrics.decisiveErrors,
  };
}

export type SelectionEvalEngine = "score" | "harness";
export const HARNESS_EVAL_PURPOSE = "eval_harness_selection";

export function parseEvalEngine(value: string): SelectionEvalEngine {
  if (value === "score" || value === "harness") return value;
  throw new Error(`--engine must be "score" or "harness" (got ${value})`);
}

export function nonNegativeInt(value: string, name: string): number {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) throw new Error(`--${name} must be a non-negative integer`);
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error(`--${name} must be a non-negative integer`);
  return parsed;
}

export function selectionGoldToInput(r: SelectionGoldRow): AnalyzeInputArticle {
  const m = r.material;
  const isX = r.sourceFacts.sourceKind === "x_search";
  const body = m.bodyOriginal || m.bodyZh || null;
  return {
    id: `gold-${r.caseId}`,
    revision: 1,
    bodyStatus: "ok",
    title: m.originalTitle || m.title,
    url: "https://example.invalid/" + r.caseId,
    author: null,
    publishedAt: m.publishedAt ? new Date(m.publishedAt) : null,
    bodyText: isX ? null : body,
    excerpt: null,
    xPost: isX ? { authorName: m.sourceName, handle: "", text: body ?? m.title } : null,
    media: [],
    source: { name: m.sourceName, kind: r.sourceFacts.sourceKind, tier: r.sourceFacts.sourceTier ?? "T2", firstParty: r.sourceFacts.firstParty ?? false },
  };
}

const HARNESS_EVAL_INITIAL_USER = "请处理待分析文章队列：需要文章时调用 next_articles；分析完成后调用 submit_analysis；全部完成时调用 finish。";

/** Matches production runner.ts fixed prefix (system prompt + tool schemas + initial user prompt). */
export function buildHarnessEvalMessages(payload: HarnessArticlePayload): ChatMessage[] {
  return [
    { role: "system", content: HARNESS_SYSTEM },
    { role: "user", content: HARNESS_EVAL_INITIAL_USER },
    {
      role: "user",
      content: [
        `当前活动文章如下（articleId=${payload.articleId}，revision=${payload.revision}）。请分析后直接调用 submit_analysis 提交；不要调用 next_articles。`,
        JSON.stringify(payload),
        "进度：已处理 0 篇，跳过 0 篇，失败 0 篇，剩余 0 篇。",
      ].join("\n"),
    },
  ];
}

export function buildHarnessRescoreMessages(
  baseMessages: ChatMessage[],
  firstResult: ChatTurnResult,
  submitCallId: string,
  payload: HarnessArticlePayload,
): ChatMessage[] {
  return [
    ...baseMessages,
    { role: "assistant", content: firstResult.message.content ?? null, tool_calls: firstResult.toolCalls },
    {
      role: "tool",
      tool_call_id: submitCallId,
      name: "submit_analysis",
      content: JSON.stringify({ ok: true, pendingRescore: true, articleId: payload.articleId, revision: payload.revision }),
    },
    {
      role: "user",
      content: [
        `请对当前文章（articleId=${payload.articleId}，revision=${payload.revision}）做一次独立的轻量五维复评。`,
        "不要重写标题、摘要或事实；只调用 submit_rescore，严格依据材料证据独立给出 sig、nov、cred、reson、act 五个 0–10 整数分。",
      ].join("\n"),
    },
  ];
}

export type ParsedHarnessEvalAnalysis =
  | {
    ok: true;
    submitCallId: string;
    itemType: string;
    dimensions: HarnessDimensions;
    firstScore: number;
    category: string | null;
    reasonZh: string | null;
  }
  | { ok: false; error: string };

export function parseHarnessEvalAnalysis(result: ChatTurnResult): ParsedHarnessEvalAnalysis {
  const parsed = parseTurnOutput(result, "native", 1);
  if (parsed.error) return { ok: false, error: parsed.error };
  const call = parsed.toolCalls.find((c) => c.name === "submit_analysis");
  if (!call) {
    return { ok: false, error: `expected submit_analysis tool call, got: ${parsed.toolCalls.map((c) => c.name).join(", ") || "none"}` };
  }
  const argsRes = parseToolArguments(call.argumentsRaw);
  if (!argsRes.ok) return { ok: false, error: argsRes.message };
  const args = argsRes.args;
  const itemType = typeof args.itemType === "string" ? args.itemType.trim() : "";
  if (!itemType || !weightsForItemType(itemType)) {
    return { ok: false, error: `invalid itemType: ${String(args.itemType)}` };
  }
  const dimsCheck = validateDimensionsObject(args.dimensions, "dimensions");
  if (!dimsCheck.ok) {
    return { ok: false, error: dimsCheck.errors.map((e) => `${e.field}:${e.message}`).join("; ") };
  }
  const subtype = typeof args.subtype === "string" ? args.subtype.trim() : "";
  const category = subtype && Object.hasOwn(SUBTYPE_TO_CATEGORY, subtype) ? SUBTYPE_TO_CATEGORY[subtype]! : null;
  const reasonZh = typeof args.reasonZh === "string" && args.reasonZh.trim() ? args.reasonZh.trim() : null;
  return {
    ok: true,
    submitCallId: call.id,
    itemType,
    dimensions: dimsCheck.dimensions,
    firstScore: computeAttentionScore(itemType, dimsCheck.dimensions),
    category,
    reasonZh,
  };
}

export type ParsedHarnessEvalRescore =
  | { ok: true; dimensions: HarnessDimensions }
  | { ok: false; error: string };

export function parseHarnessEvalRescore(result: ChatTurnResult): ParsedHarnessEvalRescore {
  const parsed = parseTurnOutput(result, "native", 2);
  if (parsed.error) return { ok: false, error: parsed.error };
  const call = parsed.toolCalls.find((c) => c.name === "submit_rescore");
  if (!call) {
    return { ok: false, error: `expected submit_rescore tool call, got: ${parsed.toolCalls.map((c) => c.name).join(", ") || "none"}` };
  }
  const argsRes = parseToolArguments(call.argumentsRaw);
  if (!argsRes.ok) return { ok: false, error: argsRes.message };
  const dimsCheck = validateDimensionsObject(argsRes.args.dimensions, "dimensions");
  if (!dimsCheck.ok) {
    return { ok: false, error: dimsCheck.errors.map((e) => `${e.field}:${e.message}`).join("; ") };
  }
  return { ok: true, dimensions: dimsCheck.dimensions };
}

export interface HarnessFirstEvalEntry {
  ok: boolean;
  result?: ChatTurnResult;
  baseMessages?: ChatMessage[];
  submitCallId?: string;
  itemType?: string;
  dimensions?: HarnessDimensions;
  firstScore?: number;
  category?: string | null;
  reasonZh?: string | null;
  receiptId: number | null;
  receiptIds?: number[];
  reused: boolean;
  error: string | null;
}

export interface HarnessRescoreEvalEntry {
  ok: boolean;
  dimensions?: HarnessDimensions;
  receiptId: number | null;
  reused: boolean;
  error: string | null;
}

export interface HarnessSelectionCaseOutcome {
  relevance: "pass" | "block" | "unknown" | null;
  scores: AnalysisRun["scores"];
  receiptIds: number[];
  error: string | null;
  itemType: string | null;
  category: string | null;
  reason: string | null;
  dimensions: HarnessDimensions | null;
  firstScore: number | null;
  secondScore: number | null;
  secondDimensions: HarnessDimensions | null;
  borderlineRescored: boolean;
  rescoreFallback: boolean;
  rescoreReceiptId: number | null;
  rescoreError: string | null;
  reused: boolean;
}

export interface EvaluateHarnessSelectionOptions {
  input: AnalyzeInputArticle;
  model: string;
  rescoreBand: number;
  maxRepairs?: number;
  callTurn: (opts: ChatTurnOptions) => Promise<ChatTurnResult>;
  onCompleteReceipt?: (receiptId: number) => Promise<void>;
  onRejectReceipt?: (receiptId: number, reason: string) => Promise<void>;
  sharedFirst?: Map<string, Promise<HarnessFirstEvalEntry>>;
  sharedRescore?: Map<string, Promise<HarnessRescoreEvalEntry>>;
}

function emptyHarnessOutcome(relevance: HarnessSelectionCaseOutcome["relevance"], error: string | null = null, receiptIds: number[] = []): HarnessSelectionCaseOutcome {
  return {
    relevance,
    scores: null,
    receiptIds,
    error,
    itemType: null,
    category: null,
    reason: null,
    dimensions: null,
    firstScore: null,
    secondScore: null,
    secondDimensions: null,
    borderlineRescored: false,
    rescoreFallback: false,
    rescoreReceiptId: null,
    rescoreError: null,
    reused: false,
  };
}

/**
 * Evaluates a single gold article using production Harness payload/prompts/tools/5D scoring and
 * optional borderline rescore. `callTurn` is injectable for standalone tests; the CLI passes `chatTurn`.
 */
export async function evaluateHarnessSelectionCase(opts: EvaluateHarnessSelectionOptions): Promise<HarnessSelectionCaseOutcome> {
  const { input, model, rescoreBand, maxRepairs = HARNESS_MAX_REPAIRS, callTurn, onCompleteReceipt, onRejectReceipt } = opts;
  if (awaitsMaterial(input)) return emptyHarnessOutcome("unknown");
  const prefilter = rulePrefilter(input);
  if (prefilter.label === "BLOCK") return emptyHarnessOutcome("block");
  const threshold = selectionThreshold(input.source);
  if (threshold === null) return emptyHarnessOutcome("pass");

  const payload = buildHarnessPayload(input);
  const key = JSON.stringify(payload);
  let sharedFirstHit = false;
  let firstPromise = opts.sharedFirst?.get(key);
  if (firstPromise) {
    sharedFirstHit = true;
  } else {
    firstPromise = (async (): Promise<HarnessFirstEvalEntry> => {
      let messages = buildHarnessEvalMessages(payload);
      const firstReceiptIds: number[] = [];
      let reusedAny = false;
      for (let attempt = 0; attempt <= maxRepairs; attempt += 1) {
        const subject = attempt === 0 ? input.id : `${input.id}:repair:${attempt}`;
        let result: ChatTurnResult;
        try {
          result = await callTurn({
            model,
            purpose: HARNESS_EVAL_PURPOSE,
            subject,
            promptVersion: HARNESS_PROMPT_VERSION,
            messages,
            tools: HARNESS_TOOLS,
            temperature: 0.2,
            maxTokens: HARNESS_MAX_TOKENS,
            omitReasoningHeadroom: true,
            extra: { ...HARNESS_REQUEST_EXTRA },
            timeoutMs: 120_000,
            json: false,
          });
        } catch (error) {
          const errId = failedReceiptId(error);
          if (errId !== null) firstReceiptIds.push(errId);
          return {
            ok: false,
            receiptId: errId,
            receiptIds: firstReceiptIds,
            reused: reusedAny,
            error: String(error).slice(0, 200),
          };
        }
        firstReceiptIds.push(result.receiptId);
        reusedAny = reusedAny || result.reused;
        const parsed = parseHarnessEvalAnalysis(result);
        if (parsed.ok) {
          await onCompleteReceipt?.(result.receiptId);
          return {
            ok: true,
            result,
            baseMessages: messages,
            submitCallId: parsed.submitCallId,
            itemType: parsed.itemType,
            dimensions: parsed.dimensions,
            firstScore: parsed.firstScore,
            category: parsed.category,
            reasonZh: parsed.reasonZh,
            receiptId: result.receiptId,
            receiptIds: firstReceiptIds,
            reused: result.reused,
            error: null,
          };
        }
        await onRejectReceipt?.(result.receiptId, `unusable harness eval output: ${parsed.error.slice(0, 500)}`);
        if (attempt >= maxRepairs) {
          return {
            ok: false,
            receiptId: result.receiptId,
            receiptIds: firstReceiptIds,
            reused: reusedAny,
            error: parsed.error.slice(0, 200),
          };
        }
        messages = [
          ...messages,
          {
            role: "assistant",
            content: result.message.content ?? null,
            ...(result.toolCalls.length ? { tool_calls: result.toolCalls } : {}),
          },
          ...result.toolCalls.map((tc) => ({
            role: "tool" as const,
            tool_call_id: tc.id,
            name: tc.function.name,
            content: JSON.stringify({ ok: false, error: parsed.error.slice(0, 300) }),
          })),
          {
            role: "user",
            content: `上一次提交解析失败（${parsed.error.slice(0, 240)}）。请重新调用 submit_analysis，确保工具参数是严格合法 JSON 对象，不要包含多余文本或尾随字符。`,
          },
        ];
      }
      return { ok: false, receiptId: null, receiptIds: firstReceiptIds, reused: reusedAny, error: "exhausted repairs" };
    })();
    opts.sharedFirst?.set(key, firstPromise);
  }

  const first = await firstPromise;
  const receiptIds: number[] = first.receiptIds ? [...first.receiptIds] : first.receiptId !== null ? [first.receiptId] : [];
  if (!first.ok || first.firstScore === undefined || !first.itemType || !first.dimensions || !first.result || !first.baseMessages || !first.submitCallId) {
    return { ...emptyHarnessOutcome(null, first.error ?? "harness analysis failed", receiptIds), reused: sharedFirstHit || first.reused };
  }

  let finalScore = first.firstScore;
  let secondScore: number | null = null;
  let secondDimensions: HarnessDimensions | null = null;
  let borderlineRescored = false;
  let rescoreFallback = false;
  let rescoreReceiptId: number | null = null;
  let rescoreError: string | null = null;
  let rescoreReused = false;

  if (rescoreBand > 0 && isBorderlineScore(first.firstScore, threshold, rescoreBand)) {
    let sharedRescoreHit = false;
    let rescorePromise = opts.sharedRescore?.get(key);
    if (rescorePromise) {
      sharedRescoreHit = true;
    } else {
      rescorePromise = (async (): Promise<HarnessRescoreEvalEntry> => {
        const rescoreMessages = buildHarnessRescoreMessages(first.baseMessages!, first.result!, first.submitCallId!, payload);
        let result: ChatTurnResult;
        try {
          result = await callTurn({
            model,
            purpose: HARNESS_EVAL_PURPOSE,
            subject: `${input.id}:rescore`,
            promptVersion: HARNESS_PROMPT_VERSION,
            messages: rescoreMessages,
            tools: HARNESS_TOOLS,
            temperature: 0.2,
            maxTokens: HARNESS_RESCORE_MAX_TOKENS,
            omitReasoningHeadroom: true,
            extra: { ...HARNESS_REQUEST_EXTRA },
            timeoutMs: 120_000,
            json: false,
          });
        } catch (error) {
          return { ok: false, receiptId: failedReceiptId(error), reused: false, error: String(error).slice(0, 200) };
        }
        const parsed = parseHarnessEvalRescore(result);
        if (!parsed.ok) {
          await onRejectReceipt?.(result.receiptId, `unusable harness eval rescore: ${parsed.error.slice(0, 500)}`);
          return { ok: false, receiptId: result.receiptId, reused: result.reused, error: parsed.error.slice(0, 200) };
        }
        await onCompleteReceipt?.(result.receiptId);
        return { ok: true, dimensions: parsed.dimensions, receiptId: result.receiptId, reused: result.reused, error: null };
      })();
      opts.sharedRescore?.set(key, rescorePromise);
    }

    const rescore = await rescorePromise;
    rescoreReceiptId = rescore.receiptId;
    if (rescore.receiptId !== null) receiptIds.push(rescore.receiptId);
    rescoreReused = sharedRescoreHit || rescore.reused;
    if (rescore.ok && rescore.dimensions) {
      secondDimensions = rescore.dimensions;
      secondScore = computeAttentionScore(first.itemType, rescore.dimensions);
      finalScore = aggregateBorderlineScores(first.firstScore, secondScore);
      borderlineRescored = true;
    } else {
      // Matches runner.ts: a failed borderline rescore falls back to the single first score.
      rescoreFallback = true;
      rescoreError = rescore.error ?? "rescore failed";
    }
  }

  return {
    relevance: "pass",
    scores: {
      model,
      threshold,
      values: [finalScore],
      receiptIds,
      reused: (sharedFirstHit || first.reused) && (!borderlineRescored && !rescoreFallback || rescoreReused),
    },
    receiptIds,
    error: null,
    itemType: first.itemType,
    category: first.category ?? null,
    reason: first.reasonZh ?? null,
    dimensions: first.dimensions,
    firstScore: first.firstScore,
    secondScore,
    secondDimensions,
    borderlineRescored,
    rescoreFallback,
    rescoreReceiptId,
    rescoreError,
    reused: sharedFirstHit || first.reused || rescoreReused,
  };
}
