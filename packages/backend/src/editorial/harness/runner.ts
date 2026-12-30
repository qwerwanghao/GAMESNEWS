// Analysis-stage editor harness: a persistent tool-calling session over a queue of articles.
// Fixed prefix (system prompt + tool definitions, never dynamic), tool calls validated/committed by
// deterministic code, at most 2 repairs per article, context pruned to prefix + next article/short
// status, raw and billed budgets, off-peak gate, checkpoint/resume, run lock and report.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { config } from "../../config.ts";
import { sql } from "../../db.ts";
import { isHistorical } from "../../content/materials.ts";
import { awaitsMaterial, selectionThreshold, waitsForPage } from "../analyze.ts";
import type { AnalyzeInputArticle } from "../input.ts";
import { loadAnalyzeInput } from "../input.ts";
import { modelFor } from "../models.ts";
import { rulePrefilter } from "../rules.ts";
import { chatTurn, extractJson, type ChatMessage, type ChatTurnOptions, type ChatTurnResult } from "../../providers/llm.ts";
import { CircuitOpenError } from "../../providers/circuit.ts";
import { completeReceipt, failureKind, isContentFilter, ProviderRejectedError } from "../../providers/receipts.ts";
import {
  DEFAULT_PEAK_SAFETY_MARGIN_MS,
  evaluateOffPeakGate,
  evaluatePeakWindow,
  isPeakBeijing,
  type PeakWindowStatus,
} from "./calendar.ts";
import {
  buildHarnessPayload, payloadMaterialText, type HarnessArticlePayload,
} from "./input.ts";
import { HARNESS_PROMPT_VERSION, HARNESS_SYSTEM, HARNESS_TOOLS, jsonProtocolSystem } from "./tools.ts";
import { validateSubmission, type FieldError, type HarnessNormalizedAnalysis, type LengthTruncation, type NumberWarning } from "./validate.ts";
import { aggregateBorderlineScores, BORDERLINE_DELTA, computeAttentionScore, isBorderlineScore, validateDimensionsObject } from "./scoring.ts";
import {
  commitHarnessAnalysis,
  commitHarnessBlock,
  commitHarnessContentBlocked,
  markHarnessArticleFailed,
  markHarnessArticleSkipped,
  normalizeReceiptIds,
  type BorderlineRescoreRecord,
} from "./commit.ts";

export { isPeakBeijing, normalizeReceiptIds };

export type HarnessProtocol = "native" | "json";

export const HARNESS_REQUEST_EXTRA = { thinking: { type: "disabled" }, reasoning_effort: "none" } as const;
export const HARNESS_MAX_TOKENS = 4096;
// chatTurn enforces a 512 minimum floor; submit_rescore only emits { articleId, revision, dimensions } (<100 tokens, thinking disabled).
export const HARNESS_RESCORE_MAX_TOKENS = 512;
export const HARNESS_MAX_REPAIRS = 2;
export const HARNESS_PROTOCOL_JSON_SYSTEM = jsonProtocolSystem();
export const MAX_EXPLICIT_ARTICLES = 500;
const CANDIDATE_PAGE_SIZE = 200;
const MAX_CANDIDATE_SCAN = 5000;
const DEFAULT_RETRY_BACKOFF_MS = 5_000;

export const OFFLINE_PRICES = { input: 1, output: 4, cached: 0.02 } as const;
export const PEAK_PRICES = { input: 2, output: 8, cached: 0.04 } as const;

export const NORMAL_STOP_REASONS: ReadonlySet<string> = new Set([
  "queue_empty",
  "completed",
  "limit_reached",
  "budget_soft_limit",
  "budget_limit",
  "peak_hours",
  "shutdown",
  "batch_deadline",
  "user_stop",
  "other",
]);

/** Maps a harness run report stopReason to CLI exit code (0 normal, 1 abnormal stop-loss). */
export function exitCodeForReport(report: Pick<HarnessRunReport, "stopReason">): number {
  return NORMAL_STOP_REASONS.has(report.stopReason) ? 0 : 1;
}

export interface ParsedUsage {
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  reasoningTokens: number;
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Validates provider-reported usage for a charged turn. Missing, negative, non-integer,
 * or cached > prompt values are rejected so the caller applies fail-closed upper-bound billing.
 */
export function validateUsage(usage: Record<string, unknown> | null | undefined): { ok: true; usage: ParsedUsage } | { ok: false; reason: string } {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) {
    return { ok: false, reason: "usage_missing" };
  }
  const promptTokens = usage.prompt_tokens;
  const completionTokens = usage.completion_tokens;
  if (!isNonNegativeSafeInt(promptTokens)) {
    return { ok: false, reason: "invalid_prompt_tokens" };
  }
  if (!isNonNegativeSafeInt(completionTokens)) {
    return { ok: false, reason: "invalid_completion_tokens" };
  }
  const details = (usage.prompt_tokens_details && typeof usage.prompt_tokens_details === "object" && !Array.isArray(usage.prompt_tokens_details))
    ? (usage.prompt_tokens_details as Record<string, unknown>)
    : undefined;
  const rawCached = details?.cached_tokens !== undefined ? details.cached_tokens : usage.prompt_cache_hit_tokens;
  let cachedTokens = 0;
  if (rawCached !== undefined && rawCached !== null) {
    if (!isNonNegativeSafeInt(rawCached)) {
      return { ok: false, reason: "invalid_cached_tokens" };
    }
    if (rawCached > promptTokens) {
      return { ok: false, reason: "cached_gt_prompt" };
    }
    cachedTokens = rawCached;
  }
  const completionDetails = (usage.completion_tokens_details && typeof usage.completion_tokens_details === "object" && !Array.isArray(usage.completion_tokens_details))
    ? (usage.completion_tokens_details as Record<string, unknown>)
    : undefined;
  const rawReasoning = completionDetails?.reasoning_tokens !== undefined ? completionDetails.reasoning_tokens : usage.reasoning_tokens;
  let reasoningTokens = 0;
  if (rawReasoning !== undefined && rawReasoning !== null) {
    if (!isNonNegativeSafeInt(rawReasoning)) {
      return { ok: false, reason: "invalid_reasoning_tokens" };
    }
    reasoningTokens = rawReasoning;
  }
  return { ok: true, usage: { promptTokens, completionTokens, cachedTokens, reasoningTokens } };
}

/**
 * Conservative upper-bound token estimate when a charged call omits or corrupts usage:
 * UTF-8 byte length of serialized messages/tools + framing overhead as prompt upper bound,
 * actual max_tokens as completion upper bound, zero cache credit.
 */
export function estimateConservativeUsage(turnOpts: ChatTurnOptions): ParsedUsage {
  const payload = JSON.stringify({
    messages: turnOpts.messages,
    ...(turnOpts.tools?.length ? { tools: turnOpts.tools } : {}),
  });
  const promptTokens = Buffer.byteLength(payload, "utf8") + turnOpts.messages.length * 8;
  const completionTokens = Math.max(512, turnOpts.maxTokens ?? HARNESS_MAX_TOKENS);
  return { promptTokens, completionTokens, cachedTokens: 0, reasoningTokens: 0 };
}

export function usageNumbers(usage: Record<string, unknown> | null | undefined): ParsedUsage {
  const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : Number.isFinite(Number(value)) ? Number(value) : 0);
  const details = (usage?.prompt_tokens_details ?? {}) as Record<string, unknown>;
  const completionDetails = (usage?.completion_tokens_details ?? {}) as Record<string, unknown>;
  return {
    promptTokens: num(usage?.prompt_tokens),
    completionTokens: num(usage?.completion_tokens),
    cachedTokens: Math.max(0, num(details.cached_tokens ?? usage?.prompt_cache_hit_tokens)),
    reasoningTokens: Math.max(0, num(completionDetails.reasoning_tokens ?? usage?.reasoning_tokens)),
  };
}

/**
 * Measures fixed-prefix cache stability over charged turns with turn >= 2.
 * - fixedPrefixTokens: the first valid cachedTokens > 0 observed in turn >= 2 (null if none).
 * - fixedPrefixCacheHitRate: mean of min(cachedTokens, fixedPrefixTokens) / fixedPrefixTokens
 *   across all charged turn >= 2 calls (0 when fixedPrefixTokens is null).
 * Unlike overallCacheHitRate (cachedTokens / promptTokens across all turns), this is unaffected
 * by large article bodies inflating the prompt token denominator.
 */
export function computeFixedPrefixCacheStats(postFirstCachedTokens: number[]): {
  fixedPrefixTokens: number | null;
  fixedPrefixCacheHitRate: number;
} {
  if (!postFirstCachedTokens.length) {
    return { fixedPrefixTokens: null, fixedPrefixCacheHitRate: 0 };
  }
  const fixedPrefixTokens = postFirstCachedTokens.find((tokens) => tokens > 0) ?? null;
  if (fixedPrefixTokens === null) {
    return { fixedPrefixTokens: null, fixedPrefixCacheHitRate: 0 };
  }
  const sum = postFirstCachedTokens.reduce(
    (acc, tokens) => acc + Math.min(Math.max(0, tokens), fixedPrefixTokens) / fixedPrefixTokens,
    0,
  );
  return { fixedPrefixTokens, fixedPrefixCacheHitRate: sum / postFirstCachedTokens.length };
}

export function estimateCostCny(usage: ParsedUsage, peak: boolean): number {
  const prices = peak ? PEAK_PRICES : OFFLINE_PRICES;
  const uncached = Math.max(0, usage.promptTokens - usage.cachedTokens);
  return (uncached * prices.input + usage.cachedTokens * prices.cached + usage.completionTokens * prices.output) / 1_000_000;
}

export interface HarnessRunOptions {
  /** Maximum handled articles (processed + skipped + failed + blocked), default 1. */
  limit?: number;
  budgetRaw?: number | null;
  budgetCny?: number | null;
  /** Cumulative raw tokens already consumed in the shared daily ledger before this run. */
  priorBudgetRaw?: number;
  /** Cumulative billed CNY already consumed in the shared daily ledger before this run. */
  priorBudgetCny?: number;
  /** Refuse calls during Beijing peak windows (and safety margin) and stop when a window starts. */
  offPeak?: boolean;
  /** Minimum remaining off-peak milliseconds required before sending a request (default 30,000). */
  peakSafetyMarginMs?: number;
  /** Graceful shutdown signal: stop dispatching new turns while letting in-flight requests persist receipts. */
  signal?: AbortSignal;
  /** Soft wall-clock deadline (epoch ms) to exit cleanly before queue expiry. */
  deadlineMs?: number;
  dryRun?: boolean;
  checkpoint?: string;
  reportPath?: string | null;
  protocol?: HarnessProtocol;
  maxRepairs?: number;
  maxTokens?: number;
  /** Half-width of the borderline rescore band around threshold (default BORDERLINE_DELTA=4; 0 disables rescore). */
  rescoreBand?: number;
  model?: string;
  retryFailed?: boolean;
  /** Explicit article specs (`id` or `id@revision`). Must be non-empty, unique, and <= 500 entries. */
  articleIds?: string[];
  timeoutMs?: number;
  maxTurns?: number;
}

export interface HarnessDeps {
  callTurn?: (opts: ChatTurnOptions) => Promise<ChatTurnResult>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  modelFor?: () => Promise<string>;
  /** When an outer caller already holds `withHarnessLock`, pass its lock assertion here to skip re-acquiring. */
  lockHeld?: () => Promise<void>;
}

/** Acquires the session-level advisory lock for the editor harness and holds it until `fn` settles. */
export async function withHarnessLock<T>(fn: (assertLockHeld: () => Promise<void>) => Promise<T>): Promise<T> {
  const session = await sql.reserve();
  let lockHeld = false;
  try {
    const [lockRow] = await session<{ locked: boolean }[]>`SELECT pg_try_advisory_lock(hashtext('gamesnews.harness.editor')) AS locked`;
    if (!lockRow?.locked) {
      throw new HarnessRunLockedError();
    }
    lockHeld = true;
  } catch (error) {
    session.release();
    throw error;
  }
  const assertLockHeld = async (): Promise<void> => {
    if (!lockHeld) throw new HarnessLockLostError();
    const [heldRow] = await session<{ held: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM pg_locks
        WHERE pid = pg_backend_pid()
          AND locktype = 'advisory'
          AND granted
          AND objsubid = 1
          AND classid = ((hashtext('gamesnews.harness.editor')::bigint >> 32) & x'ffffffff'::bigint)::oid
          AND objid = (hashtext('gamesnews.harness.editor')::bigint & x'ffffffff'::bigint)::oid
      ) AS held`;
    if (!heldRow?.held) {
      lockHeld = false;
      throw new HarnessLockLostError();
    }
  };
  try {
    return await fn(assertLockHeld);
  } finally {
    try {
      if (lockHeld) {
        lockHeld = false;
        await session`SELECT pg_advisory_unlock(hashtext('gamesnews.harness.editor'))`;
      }
    } catch {
      // Session release below returns/closes the reserved connection.
    } finally {
      session.release();
    }
  }
}

export class HarnessInvalidInputError extends Error {
  constructor(message: string) {
    super(message);
  }
}

export class HarnessRunLockedError extends Error {
  constructor() {
    super("another harness-editor run holds the lock (gamesnews.harness.editor)");
  }
}

export class HarnessLockLostError extends Error {
  constructor() {
    super("lost advisory lock (gamesnews.harness.editor) during harness-editor run");
  }
}

export interface ParsedArticleSpec {
  id: string;
  expectedRevision?: number;
}

/** Validates an explicit list of `id` or `id@revision` specs: non-empty, no blanks, no duplicates, <= 500. */
export function normalizeArticleSpecs(specs: readonly string[]): ParsedArticleSpec[] {
  if (!specs.length) {
    throw new HarnessInvalidInputError("--article 不能为空；请提供 1–500 个文章 ID");
  }
  if (specs.length > MAX_EXPLICIT_ARTICLES) {
    throw new HarnessInvalidInputError(`--article 最多支持 ${MAX_EXPLICIT_ARTICLES} 条（当前 ${specs.length} 条），拒绝静默截断`);
  }
  const seen = new Set<string>();
  const out: ParsedArticleSpec[] = [];
  for (let i = 0; i < specs.length; i += 1) {
    const token = String(specs[i] ?? "").trim();
    if (!token) {
      throw new HarnessInvalidInputError(`--article 第 ${i + 1} 项为空`);
    }
    const atIndex = token.indexOf("@");
    let id = token;
    let expectedRevision: number | undefined;
    if (atIndex !== -1) {
      if (token.indexOf("@", atIndex + 1) !== -1) {
        throw new HarnessInvalidInputError(`--article 格式非法：${token}`);
      }
      id = token.slice(0, atIndex).trim();
      const revRaw = token.slice(atIndex + 1).trim();
      if (!/^\d+$/.test(revRaw)) {
        throw new HarnessInvalidInputError(`--article 版本号必须是正整数：${token}`);
      }
      expectedRevision = Number(revRaw);
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
        throw new HarnessInvalidInputError(`--article 版本号必须是正整数：${token}`);
      }
    }
    if (!id) {
      throw new HarnessInvalidInputError(`--article ID 不能为空：${token}`);
    }
    if (seen.has(id)) {
      throw new HarnessInvalidInputError(`--article 包含重复 ID：${id}`);
    }
    seen.add(id);
    out.push(expectedRevision !== undefined ? { id, expectedRevision } : { id });
  }
  return out;
}

/** Parses raw comma-separated `--article` CLI input strictly (never silently degrades to the full queue). */
export function parseArticleSpecList(raw: string): ParsedArticleSpec[] {
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new HarnessInvalidInputError("--article 不能为空；请提供 1–500 个文章 ID");
  }
  return normalizeArticleSpecs(raw.split(","));
}

class StopLossError extends Error {
  readonly reason: string;
  constructor(reason: string, message: string) {
    super(message);
    this.reason = reason;
  }
}

class ContentFilterError extends Error {
  constructor(message: string) {
    super(message);
  }
}

function protocolSignature(error: string): string {
  if (error.startsWith("模型没有返回")) return "no_tool_calls";
  if (error.startsWith("JSON 协议回复为空")) return "empty_content";
  if (error.startsWith("JSON 协议解析失败")) return "json_parse";
  if (error.startsWith("JSON 协议回复必须")) return "json_shape";
  if (error.startsWith("JSON 协议缺少")) return "missing_tool";
  return error.slice(0, 24);
}

export interface HarnessArticleRecord {
  articleId: string;
  revision: number;
  outcome: "processed" | "skipped" | "failed" | "blocked" | "filtered";
  reason?: string;
  repairsUsed?: number;
  receiptIds?: number[];
  warnings?: string[];
  translationFallback?: { fields: string[]; reason: string };
  numberWarnings?: NumberWarning[];
  lengthTruncated?: LengthTruncation[];
  scores?: number[];
  finalScore?: number | null;
  borderlineRescored?: boolean;
  errors?: FieldError[];
  stale?: boolean;
}

export interface HarnessTurnRecord {
  turn: number;
  articleId: string | null;
  revision: number | null;
  subject: string;
  protocol: HarnessProtocol;
  model: string;
  receiptId: number;
  reused: boolean;
  finishReason: string | null;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  reasoningTokens: number;
  rawTokens: number;
  uncachedPromptTokens: number;
  estimatedCostCny: number;
  peak: boolean;
  latencyMs: number;
  usageEstimated?: boolean;
  toolCalls: string[];
  validation: Array<{ tool: string; ok: boolean; error?: string; errorCodes?: string[]; repairsLeft?: number }>;
  error?: string;
}

export interface HarnessUsageSummary {
  calls: number;
  reusedCalls: number;
  missingUsageCalls: number;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  reasoningTokens: number;
  uncachedPromptTokens: number;
  rawTokens: number;
  estimatedCostCny: number;
  peakCalls: number;
  offPeakCalls: number;
  /** Overall cachedTokens / promptTokens across all charged turns (kept for backward compatibility). */
  cacheHitRate: number;
  /** Alias of cacheHitRate: cachedTokens / promptTokens across the full prompts of all charged turns. */
  overallCacheHitRate: number;
  /** First valid cachedTokens > 0 observed in charged turn >= 2 calls (null if no cache hit occurred). */
  fixedPrefixTokens: number | null;
  /** Mean min(cachedTokens, fixedPrefixTokens) / fixedPrefixTokens over charged turn >= 2 calls. */
  fixedPrefixCacheHitRate: number;
  firstPassAccepted: number;
  firstPassRate: number;
  borderlineRescores: number;
  jsonRepairedArguments: number;
  rawTokensPerArticle: number | null;
  rawTokensPerProcessed: number | null;
  latencyMs: { p50: number | null; p95: number | null };
}

export interface HarnessCounts {
  processed: number;
  skipped: number;
  failed: number;
  blocked: number;
  filtered: number;
  repairs: number;
  borderlineRescores: number;
  jsonRepairedArguments: number;
}

export interface HarnessRunReport {
  runId: string;
  dryRun: boolean;
  startedAt: string;
  finishedAt: string;
  stopReason: string;
  stopMessage?: string;
  model: string;
  promptVersion: string;
  protocol: HarnessProtocol;
  counts: HarnessCounts;
  usage: HarnessUsageSummary;
  articles: HarnessArticleRecord[];
  turns: HarnessTurnRecord[];
  errors: Array<{ kind: string; signature?: string; message: string }>;
  warnings: string[];
  planned?: Array<{
    articleId: string; revision: number; title: string; bodyChars: number; bodyTruncated: boolean;
    matchedEntityIds: string[]; outcome: "ready" | "blocked" | "filtered"; reason?: string;
  }>;
}

interface CheckpointArticle {
  state: "processed" | "skipped" | "failed" | "blocked";
  articleId: string;
  revision: number;
  at: string;
  receiptIds: number[];
  reason?: string;
}

interface HarnessCheckpoint {
  version: 1;
  updatedAt: string;
  articles: Record<string, CheckpointArticle>;
  runs: Array<{ runId: string; startedAt: string; finishedAt: string; stopReason: string; counts: HarnessCounts; estimatedCostCny: number }>;
}

function freshCheckpoint(): HarnessCheckpoint {
  return { version: 1, updatedAt: new Date(0).toISOString(), articles: {}, runs: [] };
}

function readCheckpoint(file: string): HarnessCheckpoint {
  if (!existsSync(file)) return freshCheckpoint();
  const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<HarnessCheckpoint>;
  if (!parsed || typeof parsed !== "object" || !parsed.articles || typeof parsed.articles !== "object") throw new Error(`invalid harness checkpoint: ${file}`);
  return { version: 1, updatedAt: parsed.updatedAt ?? new Date(0).toISOString(), articles: parsed.articles, runs: Array.isArray(parsed.runs) ? parsed.runs : [] };
}

function writeCheckpointAtomic(file: string, checkpoint: HarnessCheckpoint): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(checkpoint, null, 2));
  renameSync(tmp, file);
}

export function defaultCheckpointPath(): string {
  return path.join(config.dataDir, "harness-editor-checkpoint.json");
}

interface PendingRescore {
  normalized: HarnessNormalizedAnalysis;
  repairsUsed: number;
  attempts: number;
}

interface ActiveArticle {
  input: AnalyzeInputArticle;
  payload: HarnessArticlePayload;
  prefilter: { label: "PASS" | "UNKNOWN"; reason: string };
  threshold: number | null;
  participationMode: string;
  historical: boolean;
  submitAttempts: number;
  malformedAttempts: number;
  turnCount: number;
  receiptIds: number[];
  reused: boolean;
  baseMessages: ChatMessage[] | null;
  pendingRescore: PendingRescore | null;
}

interface CandidateMeta {
  participationMode: string;
  createdAt: Date;
  backfill: boolean;
  publishedAt: Date | null;
  discoveredAt: Date;
  processingState: string;
}

async function loadCandidateMeta(id: string): Promise<CandidateMeta | null> {
  const [row] = await sql<{ participation_mode: string; created_at: Date; backfill: boolean; published_at: Date | null; discovered_at: Date; processing_state: string }[]>`
    SELECT s.participation_mode, a.created_at, a.backfill, a.published_at, a.discovered_at, a.processing_state
    FROM articles a JOIN sources s ON s.id = a.source_id WHERE a.id = ${id}`;
  return row ? {
    participationMode: row.participation_mode, createdAt: row.created_at, backfill: row.backfill,
    publishedAt: row.published_at, discoveredAt: row.discovered_at, processingState: row.processing_state,
  } : null;
}

interface ParsedToolCall {
  id: string;
  name: string;
  argumentsRaw: unknown;
}

interface ParsedTurn {
  toolCalls: ParsedToolCall[];
  error?: string;
}

/** Normalizes native tool_calls or the JSON protocol's {tool, arguments} content into one shape. */
export function parseTurnOutput(result: ChatTurnResult, protocol: HarnessProtocol, turnIndex: number): ParsedTurn {
  if (protocol === "native") {
    if (!result.toolCalls.length) {
      return { toolCalls: [], error: `模型没有返回 tool_calls（finish_reason=${result.finishReason ?? "null"}${result.content ? `，文本 ${result.content.length} 字` : ""}）` };
    }
    return { toolCalls: result.toolCalls.map((call) => ({ id: call.id, name: call.function.name, argumentsRaw: call.function.arguments })) };
  }
  const text = result.content.trim();
  if (!text) return { toolCalls: [], error: "JSON 协议回复为空" };
  let parsed: unknown;
  try {
    parsed = extractJson(text);
  } catch (error) {
    return { toolCalls: [], error: `JSON 协议解析失败：${error instanceof Error ? error.message : String(error)}` };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { toolCalls: [], error: "JSON 协议回复必须是对象 {tool, arguments}" };
  const obj = parsed as Record<string, unknown>;
  const tool = typeof obj.tool === "string" ? obj.tool : typeof obj.name === "string" ? obj.name : "";
  if (!tool) return { toolCalls: [], error: "JSON 协议缺少 tool 字段" };
  return { toolCalls: [{ id: `json_${turnIndex}_0`, name: tool, argumentsRaw: obj.arguments ?? {} }] };
}

type JsonRepairFrame =
  | { kind: "object"; expect: "key_or_end" | "key" | "colon" | "value" | "comma_or_end" }
  | { kind: "array"; expect: "value_or_end" | "value" | "comma_or_end" };

/**
 * Deterministic, single-purpose repair for JSON object strings whose string VALUES contain
 * unescaped double quotes (e.g. English titles or verbatim quotes). Strictly rejects truncated
 * input, unescaped control chars, trailing commas, missing colons/values, or non-object payloads.
 */
export function repairUnescapedJsonQuotes(raw: string): string | null {
  const text = raw.trim();
  if (!text.startsWith("{") || !text.endsWith("}")) return null;
  const len = text.length;

  const isWs = (ch: string) => ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
  const skipWs = (pos: number): number => {
    let p = pos;
    while (p < len && isWs(text[p]!)) p += 1;
    return p;
  };
  const isValueStart = (ch: string | undefined): boolean =>
    ch !== undefined && (ch === '"' || ch === "{" || ch === "[" || ch === "-" || (ch >= "0" && ch <= "9") || ch === "t" || ch === "f" || ch === "n");

  const looksLikeObjectKeyAt = (pos: number): boolean => {
    if (text[pos] !== '"') return false;
    let p = pos + 1;
    while (p < len) {
      const ch = text[p]!;
      const code = ch.charCodeAt(0);
      if (code < 0x20) return false;
      if (ch === "\\") {
        if (p + 1 >= len) return false;
        p += 2;
        continue;
      }
      if (ch === '"') {
        const after = skipWs(p + 1);
        return text[after] === ":";
      }
      p += 1;
    }
    return false;
  };

  const canCloseContainer = (closeIdx: number, parentStack: JsonRepairFrame[]): boolean => {
    const after = skipWs(closeIdx + 1);
    if (parentStack.length === 0) return after === len;
    const parent = parentStack[parentStack.length - 1]!;
    const ch = text[after];
    if (parent.kind === "object") {
      if (ch === ",") return looksLikeObjectKeyAt(skipWs(after + 1));
      if (ch === "}") return canCloseContainer(after, parentStack.slice(0, -1));
      return false;
    }
    if (ch === ",") return isValueStart(text[skipWs(after + 1)]);
    if (ch === "]") return canCloseContainer(after, parentStack.slice(0, -1));
    return false;
  };

  const canCloseValueString = (quoteIdx: number, stack: JsonRepairFrame[]): boolean => {
    const top = stack[stack.length - 1];
    if (!top) return false;
    const after = skipWs(quoteIdx + 1);
    const ch = text[after];
    if (top.kind === "object") {
      if (ch === ",") return looksLikeObjectKeyAt(skipWs(after + 1));
      if (ch === "}") return canCloseContainer(after, stack.slice(0, -1));
      return false;
    }
    if (ch === ",") return isValueStart(text[skipWs(after + 1)]);
    if (ch === "]") return canCloseContainer(after, stack.slice(0, -1));
    return false;
  };

  const readNumber = (start: number): number => {
    let p = start;
    if (text[p] === "-") p += 1;
    if (p >= len) return -1;
    if (text[p] === "0") p += 1;
    else if (text[p]! >= "1" && text[p]! <= "9") {
      while (p < len && text[p]! >= "0" && text[p]! <= "9") p += 1;
    } else return -1;
    if (text[p] === ".") {
      p += 1;
      if (p >= len || text[p]! < "0" || text[p]! > "9") return -1;
      while (p < len && text[p]! >= "0" && text[p]! <= "9") p += 1;
    }
    if (text[p] === "e" || text[p] === "E") {
      p += 1;
      if (text[p] === "+" || text[p] === "-") p += 1;
      if (p >= len || text[p]! < "0" || text[p]! > "9") return -1;
      while (p < len && text[p]! >= "0" && text[p]! <= "9") p += 1;
    }
    return p;
  };

  const afterValue = (stack: JsonRepairFrame[]) => {
    const top = stack[stack.length - 1];
    if (top) top.expect = "comma_or_end";
  };

  const stack: JsonRepairFrame[] = [];
  let i = 0;
  let out = "";
  let escapedCount = 0;

  while (i < len) {
    i = skipWs(i);
    if (i >= len) break;
    const ch = text[i]!;

    if (stack.length === 0) {
      if (ch !== "{") return null;
      stack.push({ kind: "object", expect: "key_or_end" });
      out += ch;
      i += 1;
      continue;
    }

    const top = stack[stack.length - 1]!;
    if (top.kind === "object") {
      if (top.expect === "key_or_end" && ch === "}") {
        stack.pop();
        out += ch;
        i += 1;
        if (stack.length === 0) return skipWs(i) === len && escapedCount > 0 ? out : null;
        afterValue(stack);
        continue;
      }
      if (top.expect === "key_or_end" || top.expect === "key") {
        if (ch !== '"') return null;
        out += ch;
        i += 1;
        let closed = false;
        while (i < len) {
          const s = text[i]!;
          if (s.charCodeAt(0) < 0x20) return null;
          if (s === "\\") {
            if (i + 1 >= len) return null;
            out += text.slice(i, i + 2);
            i += 2;
            continue;
          }
          out += s;
          i += 1;
          if (s === '"') { closed = true; break; }
        }
        if (!closed) return null;
        top.expect = "colon";
        continue;
      }
      if (top.expect === "colon") {
        if (ch !== ":") return null;
        out += ch;
        i += 1;
        top.expect = "value";
        continue;
      }
      if (top.expect === "comma_or_end") {
        if (ch === ",") {
          out += ch;
          i += 1;
          top.expect = "key";
          continue;
        }
        if (ch === "}") {
          stack.pop();
          out += ch;
          i += 1;
          if (stack.length === 0) {
            if (skipWs(i) !== len || escapedCount === 0) return null;
            try {
              const parsed = JSON.parse(out) as unknown;
              return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? out : null;
            } catch {
              return null;
            }
          }
          afterValue(stack);
          continue;
        }
        return null;
      }
    } else {
      if (top.expect === "value_or_end" && ch === "]") {
        stack.pop();
        out += ch;
        i += 1;
        if (stack.length === 0) return null;
        afterValue(stack);
        continue;
      }
      if (top.expect === "comma_or_end") {
        if (ch === ",") {
          out += ch;
          i += 1;
          top.expect = "value";
          continue;
        }
        if (ch === "]") {
          stack.pop();
          out += ch;
          i += 1;
          if (stack.length === 0) return null;
          afterValue(stack);
          continue;
        }
        return null;
      }
    }

    // Expecting a JSON value (for either object value or array element).
    if (ch === "{") {
      stack.push({ kind: "object", expect: "key_or_end" });
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "[") {
      stack.push({ kind: "array", expect: "value_or_end" });
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '"') {
      out += ch;
      i += 1;
      let closed = false;
      while (i < len) {
        const s = text[i]!;
        if (s.charCodeAt(0) < 0x20) return null;
        if (s === "\\") {
          if (i + 1 >= len) return null;
          out += text.slice(i, i + 2);
          i += 2;
          continue;
        }
        if (s === '"') {
          if (canCloseValueString(i, stack)) {
            out += s;
            i += 1;
            closed = true;
            break;
          }
          out += '\\"';
          escapedCount += 1;
          i += 1;
          continue;
        }
        out += s;
        i += 1;
      }
      if (!closed) return null;
      afterValue(stack);
      continue;
    }
    if (text.startsWith("true", i)) {
      out += "true";
      i += 4;
      afterValue(stack);
      continue;
    }
    if (text.startsWith("false", i)) {
      out += "false";
      i += 5;
      afterValue(stack);
      continue;
    }
    if (text.startsWith("null", i)) {
      out += "null";
      i += 4;
      afterValue(stack);
      continue;
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      const end = readNumber(i);
      if (end < 0) return null;
      out += text.slice(i, end);
      i = end;
      afterValue(stack);
      continue;
    }
    return null;
  }

  return null;
}

const SUBMIT_ANALYSIS_ROOT_ONLY_KEYS = new Set([
  "articleId", "revision", "scope",
  "itemType", "subtype", "dimensions", "platforms", "topics", "subjects", "authorRole",
  "titleZh", "summaryZh", "reasonZh", "summaryEn", "reasonEn",
]);

/**
 * Lossless deterministic repair for `submit_analysis` JSON strings where the model omitted the single
 * closing `}` of `fact` right before a root-level field (including a repeated `titleEn` key).
 * Appending `}` at EOF would silently overwrite `fact.titleEn` with root `titleEn`, so we splice `}`
 * strictly before the comma introducing the first root-only key (or second `titleEn`) inside `fact`.
 */
export function repairUnclosedFactObject(raw: string): string | null {
  const text = raw.trim();
  if (!text.startsWith("{") || !text.endsWith("}")) return null;
  const len = text.length;

  const isWs = (ch: string) => ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
  const skipWs = (pos: number): number => {
    let p = pos;
    while (p < len && isWs(text[p]!)) p += 1;
    return p;
  };
  const isValueStart = (ch: string | undefined): boolean =>
    ch !== undefined && (ch === '"' || ch === "{" || ch === "[" || ch === "-" || (ch >= "0" && ch <= "9") || ch === "t" || ch === "f" || ch === "n");

  const looksLikeObjectKeyAt = (pos: number): boolean => {
    if (text[pos] !== '"') return false;
    let p = pos + 1;
    while (p < len) {
      const ch = text[p]!;
      if (ch.charCodeAt(0) < 0x20) return false;
      if (ch === "\\") {
        if (p + 1 >= len) return false;
        p += 2;
        continue;
      }
      if (ch === '"') return text[skipWs(p + 1)] === ":";
      p += 1;
    }
    return false;
  };

  interface FactScanFrame {
    kind: "object" | "array";
    expect: "key_or_end" | "key" | "colon" | "value" | "value_or_end" | "comma_or_end";
    isFact?: boolean;
    pendingKey?: string | null;
    pendingCommaIndex?: number;
  }

  let factSeen = false;
  let insertAt = -1;
  const factSeenKeys = new Set<string>();

  const canCloseContainer = (closeIdx: number, parentStack: FactScanFrame[]): boolean => {
    const after = skipWs(closeIdx + 1);
    if (parentStack.length === 0) return after === len;
    if (parentStack.length === 1 && parentStack[0]!.kind === "object" && insertAt > 0 && after === len) return true;
    const parent = parentStack[parentStack.length - 1]!;
    const ch = text[after];
    if (parent.kind === "object") {
      if (ch === ",") return looksLikeObjectKeyAt(skipWs(after + 1));
      if (ch === "}") return canCloseContainer(after, parentStack.slice(0, -1));
      return false;
    }
    if (ch === ",") return isValueStart(text[skipWs(after + 1)]);
    if (ch === "]") return canCloseContainer(after, parentStack.slice(0, -1));
    return false;
  };

  const canCloseValueString = (quoteIdx: number, stack: FactScanFrame[]): boolean => {
    const top = stack[stack.length - 1];
    if (!top) return false;
    const after = skipWs(quoteIdx + 1);
    const ch = text[after];
    if (top.kind === "object") {
      if (ch === ",") return looksLikeObjectKeyAt(skipWs(after + 1));
      if (ch === "}") return canCloseContainer(after, stack.slice(0, -1));
      return false;
    }
    if (ch === ",") return isValueStart(text[skipWs(after + 1)]);
    if (ch === "]") return canCloseContainer(after, stack.slice(0, -1));
    return false;
  };

  const readNumber = (start: number): number => {
    let p = start;
    if (text[p] === "-") p += 1;
    if (p >= len) return -1;
    if (text[p] === "0") p += 1;
    else if (text[p]! >= "1" && text[p]! <= "9") {
      while (p < len && text[p]! >= "0" && text[p]! <= "9") p += 1;
    } else return -1;
    if (text[p] === ".") {
      p += 1;
      if (p >= len || text[p]! < "0" || text[p]! > "9") return -1;
      while (p < len && text[p]! >= "0" && text[p]! <= "9") p += 1;
    }
    if (text[p] === "e" || text[p] === "E") {
      p += 1;
      if (text[p] === "+" || text[p] === "-") p += 1;
      if (p >= len || text[p]! < "0" || text[p]! > "9") return -1;
      while (p < len && text[p]! >= "0" && text[p]! <= "9") p += 1;
    }
    return p;
  };

  const afterValue = (stack: FactScanFrame[]) => {
    const top = stack[stack.length - 1];
    if (top) {
      top.expect = "comma_or_end";
      top.pendingKey = null;
    }
  };

  const stack: FactScanFrame[] = [];
  let i = 0;

  while (i < len) {
    i = skipWs(i);
    if (i >= len) break;
    const ch = text[i]!;

    if (stack.length === 0) {
      if (ch !== "{") return null;
      stack.push({ kind: "object", expect: "key_or_end", pendingKey: null, pendingCommaIndex: -1 });
      i += 1;
      continue;
    }

    const top = stack[stack.length - 1]!;
    if (top.kind === "object") {
      if (top.expect === "key_or_end" && ch === "}") {
        stack.pop();
        i += 1;
        if (stack.length === 0) return null;
        afterValue(stack);
        continue;
      }
      if (top.expect === "key_or_end" || top.expect === "key") {
        if (ch !== '"') return null;
        const keyStart = i;
        i += 1;
        let closed = false;
        while (i < len) {
          const s = text[i]!;
          if (s.charCodeAt(0) < 0x20) return null;
          if (s === "\\") {
            if (i + 1 >= len) return null;
            i += 2;
            continue;
          }
          i += 1;
          if (s === '"') { closed = true; break; }
        }
        if (!closed) return null;
        let key: string;
        try {
          key = JSON.parse(text.slice(keyStart, i)) as string;
        } catch {
          return null;
        }
        if (stack.length === 2 && top.isFact) {
          if (
            insertAt === -1
            && (top.pendingCommaIndex ?? -1) >= 0
            && (SUBMIT_ANALYSIS_ROOT_ONLY_KEYS.has(key) || (key === "titleEn" && factSeenKeys.has("titleEn")))
          ) {
            insertAt = top.pendingCommaIndex!;
          } else if (insertAt === -1) {
            factSeenKeys.add(key);
          }
        }
        top.pendingKey = key;
        top.expect = "colon";
        continue;
      }
      if (top.expect === "colon") {
        if (ch !== ":") return null;
        i += 1;
        top.expect = "value";
        continue;
      }
      if (top.expect === "comma_or_end") {
        if (ch === ",") {
          top.pendingCommaIndex = i;
          i += 1;
          top.expect = "key";
          continue;
        }
        if (ch === "}") {
          stack.pop();
          i += 1;
          if (stack.length === 0) return null;
          afterValue(stack);
          continue;
        }
        return null;
      }
    } else {
      if (top.expect === "value_or_end" && ch === "]") {
        stack.pop();
        i += 1;
        if (stack.length === 0) return null;
        afterValue(stack);
        continue;
      }
      if (top.expect === "comma_or_end") {
        if (ch === ",") {
          i += 1;
          top.expect = "value";
          continue;
        }
        if (ch === "]") {
          stack.pop();
          i += 1;
          if (stack.length === 0) return null;
          afterValue(stack);
          continue;
        }
        return null;
      }
    }

    if (ch === "{") {
      const enteringFact = stack.length === 1 && top.kind === "object" && top.pendingKey === "fact";
      if (enteringFact) factSeen = true;
      stack.push({ kind: "object", expect: "key_or_end", isFact: enteringFact, pendingKey: null, pendingCommaIndex: -1 });
      i += 1;
      continue;
    }
    if (ch === "[") {
      stack.push({ kind: "array", expect: "value_or_end" });
      i += 1;
      continue;
    }
    if (ch === '"') {
      i += 1;
      let closed = false;
      while (i < len) {
        const s = text[i]!;
        if (s.charCodeAt(0) < 0x20) return null;
        if (s === "\\") {
          if (i + 1 >= len) return null;
          i += 2;
          continue;
        }
        if (s === '"') {
          if (canCloseValueString(i, stack)) {
            i += 1;
            closed = true;
            break;
          }
          i += 1;
          continue;
        }
        i += 1;
      }
      if (!closed) return null;
      afterValue(stack);
      continue;
    }
    if (text.startsWith("true", i)) { i += 4; afterValue(stack); continue; }
    if (text.startsWith("false", i)) { i += 5; afterValue(stack); continue; }
    if (text.startsWith("null", i)) { i += 4; afterValue(stack); continue; }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      const end = readNumber(i);
      if (end < 0) return null;
      i = end;
      afterValue(stack);
      continue;
    }
    return null;
  }

  if (!factSeen || insertAt <= 0 || stack.length !== 1 || stack[0]!.kind !== "object") return null;
  const candidate = text.slice(0, insertAt) + "}" + text.slice(insertAt);
  const validateCandidate = (json: string): string | null => {
    try {
      const parsed = JSON.parse(json) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
      const obj = parsed as Record<string, unknown>;
      if (!obj.fact || typeof obj.fact !== "object" || Array.isArray(obj.fact)) return null;
      if (!("itemType" in obj)) return null;
      return json;
    } catch {
      return null;
    }
  };
  const direct = validateCandidate(candidate);
  if (direct !== null) return direct;
  const quoteRepaired = repairUnescapedJsonQuotes(candidate);
  return quoteRepaired !== null ? validateCandidate(quoteRepaired) : null;
}

export function parseToolArguments(raw: unknown, toolName?: string): { ok: true; args: Record<string, unknown>; repaired: boolean } | { ok: false; message: string } {
  if (raw === undefined || raw === null) return { ok: true, args: {}, repaired: false };
  if (typeof raw === "object" && !Array.isArray(raw)) return { ok: true, args: raw as Record<string, unknown>, repaired: false };
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!text) return { ok: true, args: {}, repaired: false };
    try {
      const parsed = JSON.parse(text) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ok: false, message: "工具参数必须是 JSON 对象" };
      return { ok: true, args: parsed as Record<string, unknown>, repaired: false };
    } catch (error) {
      const repaired = repairUnescapedJsonQuotes(text)
        ?? (toolName === "submit_analysis" ? repairUnclosedFactObject(text) : null);
      if (repaired !== null) {
        try {
          const parsed = JSON.parse(repaired) as unknown;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            return { ok: true, args: parsed as Record<string, unknown>, repaired: true };
          }
        } catch {
          // Fall through to the original JSON parse error message.
        }
      }
      return { ok: false, message: `工具参数不是合法 JSON：${error instanceof Error ? error.message : String(error)}` };
    }
  }
  return { ok: false, message: "工具参数必须是 JSON 对象" };
}

function percentile(samples: number[], p: number): number | null {
  if (!samples.length) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] ?? null;
}

function normalizeApiError(stage: string, error: unknown): {
  kind: string;
  status: number | null;
  code: string | null;
  message: string;
  signature: string;
  accessRefused: boolean;
} {
  const message = error instanceof Error ? error.message : String(error);
  const kind = error instanceof CircuitOpenError ? "circuit_open" : failureKind(error);
  const status = error instanceof ProviderRejectedError ? error.status : null;
  const accessRefused = error instanceof ProviderRejectedError ? error.accessRefused : false;
  let code: string | null = null;
  if (error instanceof ProviderRejectedError) {
    const jsonMatch = /^\S+ HTTP \d{3}: (\{.*\})$/.exec(error.message)?.[1];
    if (jsonMatch) {
      try {
        const parsed = JSON.parse(jsonMatch) as { code?: unknown };
        if (parsed.code !== undefined && parsed.code !== null && String(parsed.code).trim()) {
          code = String(parsed.code).slice(0, 64);
        }
      } catch {
        // Ignore unparseable detail body.
      }
    }
    if (!code) {
      const causeCode = (error as { cause?: { code?: string }; code?: string }).cause?.code ?? (error as { code?: string }).code;
      if (typeof causeCode === "string" && causeCode) code = causeCode.slice(0, 64);
    }
  }
  const signature = `api:${stage}:${kind}:${status ?? "none"}:${code ?? "none"}`;
  return { kind, status, code, message, signature, accessRefused };
}

interface CandidateEntry {
  id: string;
  expectedRevision?: number;
}

interface KeysetCursor {
  discoveredAt: Date;
  id: string;
}

// Mirrors !awaitsMaterial for automatic scans. Even textless X posts have displayable original copy.
export function hasHarnessMaterial() {
  return sql`(a.x_post IS NOT NULL OR a.body_text ~ '[^[:space:]]' OR a.excerpt ~ '[^[:space:]]')`;
}

function createCandidatePager(
  explicitSpecs: ParsedArticleSpec[] | null,
  retryFailed: boolean,
  onScanLimit: () => void,
): { next: () => Promise<CandidateEntry | null>; hasPending: () => boolean } {
  if (explicitSpecs) {
    const queue = [...explicitSpecs];
    return {
      next: async () => queue.shift() ?? null,
      hasPending: () => queue.length > 0,
    };
  }
  const cutoff = config.freezeArticlesBefore;
  const states = retryFailed ? ["new", "failed"] : ["new"];
  const buffer: CandidateEntry[] = [];
  let cursor: KeysetCursor | null = null;
  let exhausted = false;
  let scanned = 0;
  let warnedLimit = false;

  const fetchMore = async (): Promise<void> => {
    if (exhausted) return;
    if (scanned >= MAX_CANDIDATE_SCAN) {
      exhausted = true;
      if (!warnedLimit) {
        warnedLimit = true;
        onScanLimit();
      }
      return;
    }
    const remaining = Math.min(CANDIDATE_PAGE_SIZE, MAX_CANDIDATE_SCAN - scanned);
    const after = cursor
      ? sql`AND (a.discovered_at < ${cursor.discoveredAt}
                  OR (a.discovered_at = ${cursor.discoveredAt} AND a.id > ${cursor.id}))`
      : sql``;
    const rows = await sql<{ id: string; discovered_at: Date }[]>`
      SELECT a.id, a.discovered_at FROM articles a JOIN sources s ON s.id = a.source_id
      WHERE s.participation_mode = 'editorial'
        AND (${cutoff}::timestamptz IS NULL OR a.created_at >= ${cutoff}::timestamptz)
        AND a.processing_state IN ${sql(states)}
        AND (a.processing_retry_at IS NULL OR a.processing_retry_at <= now())
        AND ${hasHarnessMaterial()}
        ${after}
        AND NOT EXISTS (
          SELECT 1 FROM analyses an WHERE an.article_id = a.id AND an.input_revision = a.revision AND an.relevance IS NOT NULL
        )
      ORDER BY a.discovered_at DESC, a.id ASC
      LIMIT ${remaining}`;
    scanned += rows.length;
    if (rows.length < remaining) exhausted = true;
    else if (scanned >= MAX_CANDIDATE_SCAN && !warnedLimit) {
      warnedLimit = true;
      exhausted = true;
      onScanLimit();
    }
    if (rows.length) {
      const last = rows[rows.length - 1]!;
      cursor = { discoveredAt: last.discovered_at, id: last.id };
      for (const r of rows) buffer.push({ id: r.id });
    }
  };

  return {
    next: async () => {
      if (!buffer.length && !exhausted) await fetchMore();
      return buffer.shift() ?? null;
    },
    hasPending: () => buffer.length > 0 || !exhausted,
  };
}

function nextArticlePrompt(payload: HarnessArticlePayload, counts: HarnessCounts, remaining: number): string {
  return [
    `当前活动文章如下（articleId=${payload.articleId}，revision=${payload.revision}）。请分析后直接调用 submit_analysis 提交；不要调用 next_articles。`,
    JSON.stringify(payload),
    `进度：已处理 ${counts.processed} 篇，跳过 ${counts.skipped} 篇，失败 ${counts.failed} 篇，剩余 ${remaining} 篇。`,
  ].join("\n");
}

function finishPrompt(counts: HarnessCounts, remaining: number): string {
  return `队列中没有更多可分析文章（剩余 ${remaining} 篇）。请调用 finish 结束本次运行。进度：已处理 ${counts.processed} 篇，跳过 ${counts.skipped} 篇，失败 ${counts.failed} 篇。`;
}

function borderlineRescorePrompt(payload: HarnessArticlePayload): string {
  return [
    `请对当前文章（articleId=${payload.articleId}，revision=${payload.revision}）做一次独立的轻量五维复评。`,
    "不要重写标题、摘要或事实；只调用 submit_rescore，严格依据材料证据独立给出 sig、nov、cred、reson、act 五个 0–10 整数分。",
  ].join("\n");
}

function snapshotMessages(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((m) => (m.tool_calls ? { ...m, tool_calls: m.tool_calls.map((c) => ({ ...c, function: { ...c.function } })) } : { ...m }));
}

/** Runs the analysis-stage harness over the editorial queue. */
export async function runHarness(options: HarnessRunOptions = {}, deps: HarnessDeps = {}): Promise<HarnessRunReport> {
  const nowMs = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => {
    if (options.signal?.aborted) { resolve(); return; }
    const onAbort = () => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(() => {
      options.signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    options.signal?.addEventListener("abort", onAbort, { once: true });
  }));
  const protocol: HarnessProtocol = options.protocol ?? "native";
  const limit = Math.max(1, options.limit ?? 1);
  const maxRepairs = Math.max(0, options.maxRepairs ?? HARNESS_MAX_REPAIRS);
  const maxTokens = Math.max(512, options.maxTokens ?? HARNESS_MAX_TOKENS);
  const rescoreBand = options.rescoreBand ?? BORDERLINE_DELTA;
  if (!Number.isInteger(rescoreBand) || rescoreBand < 0) {
    throw new HarnessInvalidInputError("--rescore-band 必须是非负整数");
  }
  const peakSafetyMarginMs = options.peakSafetyMarginMs ?? DEFAULT_PEAK_SAFETY_MARGIN_MS;
  if (!Number.isFinite(peakSafetyMarginMs) || peakSafetyMarginMs < 0) {
    throw new HarnessInvalidInputError("peakSafetyMarginMs 必须是非负数字");
  }
  const explicitSpecs = options.articleIds !== undefined ? normalizeArticleSpecs(options.articleIds) : null;
  const explicitIds = new Set(explicitSpecs?.map((s) => s.id) ?? []);
  const dryRun = options.dryRun === true;
  const checkpointPath = options.checkpoint ?? defaultCheckpointPath();
  const runId = randomUUID();
  const startedAt = new Date(nowMs()).toISOString();
  const counts: HarnessCounts = { processed: 0, skipped: 0, failed: 0, blocked: 0, filtered: 0, repairs: 0, borderlineRescores: 0, jsonRepairedArguments: 0 };
  const articles: HarnessArticleRecord[] = [];
  const turns: HarnessTurnRecord[] = [];
  const errors: Array<{ kind: string; signature?: string; message: string }> = [];
  let handled = 0;
  let model = options.model ?? "";
  const freezeCutoff = config.freezeArticlesBefore;
  const reportWarnings: string[] = [];
  const warnedUnknownYears = new Set<number>();
  const notePeakStatus = (status: PeakWindowStatus) => {
    if (status.unknownYear && !warnedUnknownYears.has(status.year)) {
      warnedUnknownYears.add(status.year);
      const detail = `节假日离线表缺少 ${status.year} 年（${status.date}），已启用保守避峰策略（含周末均避开北京时间 09:00–12:00 / 14:00–18:00）`;
      reportWarnings.push(detail);
      console.warn(JSON.stringify({ level: "warn", msg: "harness calendar unknown year conservative mode", year: status.year, date: status.date, detail }));
    }
  };
  const warnExplicit = (message: string) => {
    reportWarnings.push(message);
    console.warn(JSON.stringify({ level: "warn", msg: "harness explicit --article", detail: message }));
  };
  const pager = createCandidatePager(
    explicitSpecs,
    options.retryFailed === true,
    () => reportWarnings.push(`queue scan reached its ${MAX_CANDIDATE_SCAN}-article limit; rerun after this batch to continue`),
  );
  if (dryRun) {
    // Planning only: no lock, no model resolution, no writes, no extraction.
    const planned: NonNullable<HarnessRunReport["planned"]> = [];
    while (planned.filter((p) => p.outcome === "ready").length < limit) {
      const candidate = await pager.next();
      if (!candidate) break;
      const { id, expectedRevision } = candidate;
      const input = await loadAnalyzeInput(id);
      if (!input) {
        if (explicitIds.has(id)) warnExplicit(`explicit article ${id} does not exist`);
        continue;
      }
      if (expectedRevision !== undefined && input.revision !== expectedRevision) {
        warnExplicit(`explicit article ${id} revision mismatch: expected ${expectedRevision}, got ${input.revision}`);
        planned.push({ articleId: input.id, revision: input.revision, title: input.title, bodyChars: 0, bodyTruncated: false, matchedEntityIds: [], outcome: "filtered", reason: "explicit_revision_mismatch" });
        counts.filtered += 1;
        continue;
      }
      if (explicitIds.has(id)) {
        const meta = await loadCandidateMeta(id);
        if (!meta) continue;
        const ineligible = meta.participationMode !== "editorial" ? `participation_mode=${meta.participationMode}`
          : freezeCutoff && meta.createdAt < freezeCutoff ? "frozen" : null;
        if (ineligible) {
          warnExplicit(`explicit article ${id} skipped: ${ineligible}`);
          planned.push({ articleId: input.id, revision: input.revision, title: input.title, bodyChars: 0, bodyTruncated: false, matchedEntityIds: [], outcome: "filtered", reason: `explicit_ineligible:${ineligible}` });
          counts.filtered += 1;
          continue;
        }
        if (meta.processingState !== "new") warnExplicit(`explicit article ${id} ignores processing_state=${meta.processingState}`);
      }
      if (waitsForPage(input)) {
        planned.push({ articleId: input.id, revision: input.revision, title: input.title, bodyChars: 0, bodyTruncated: false, matchedEntityIds: [], outcome: "filtered", reason: "waits_for_page" });
        counts.filtered += 1;
        continue;
      }
      if (awaitsMaterial(input)) {
        planned.push({ articleId: input.id, revision: input.revision, title: input.title, bodyChars: 0, bodyTruncated: false, matchedEntityIds: [], outcome: "filtered", reason: "awaits_material" });
        counts.filtered += 1;
        continue;
      }
      const pre = rulePrefilter(input);
      if (pre.label === "BLOCK") {
        planned.push({ articleId: input.id, revision: input.revision, title: input.title, bodyChars: 0, bodyTruncated: false, matchedEntityIds: [], outcome: "blocked", reason: pre.reason });
        counts.blocked += 1;
        continue;
      }
      const payload = buildHarnessPayload(input);
      planned.push({
        articleId: payload.articleId, revision: payload.revision, title: payload.title, bodyChars: payload.hints.charCount,
        bodyTruncated: payload.bodyTruncated, matchedEntityIds: payload.hints.matchedEntityIds, outcome: "ready",
      });
    }
    return {
      runId, dryRun: true, startedAt, finishedAt: new Date(nowMs()).toISOString(), stopReason: "dry_run",
      model: model || "dry-run", promptVersion: HARNESS_PROMPT_VERSION, protocol,
      counts, usage: emptyUsage(), articles, turns, errors, warnings: reportWarnings, planned,
    };
  }

  // Acquire the session-level advisory lock BEFORE reading checkpoint, resolving model, or selecting
  // candidates, and hold it until after the final report and checkpoint writes complete.
  // Outer callers (schedule.ts) may already hold the lock and pass deps.lockHeld.
  const runBody = async (assertLockHeld: () => Promise<void>): Promise<HarnessRunReport> => {

  let checkpoint: HarnessCheckpoint;
  const reserved: ActiveArticle[] = [];
  const callTurn = deps.callTurn ?? ((turnOpts: ChatTurnOptions) => chatTurn(turnOpts));
  const systemText = protocol === "json" ? HARNESS_PROTOCOL_JSON_SYSTEM : HARNESS_SYSTEM;
  const initialUser = "请处理待分析文章队列：需要文章时调用 next_articles；分析完成后调用 submit_analysis；全部完成时调用 finish。";
  const fixedMessages = (): ChatMessage[] => [{ role: "system", content: systemText }, { role: "user", content: initialUser }];
  let messages: ChatMessage[] = fixedMessages();
  let active: ActiveArticle | null = null;
  let prefetched: ActiveArticle | null = null;
  let stopReason = "";
  let stopMessage: string | undefined;
  let missingUsageStop = false;
  let finishRequest: { reason: string; note?: string } | null = null;
  let queueEmptyDelivered = false;
  let turnCount = 0;
  const maxTurns = Math.max(4, options.maxTurns ?? (limit * 8 + 20));
  const errorCounts = new Map<string, number>();
  let lastConsecutiveSig: string | null = null;
  let consecutiveSigCount = 0;
  const consecutiveMalformedByTool = new Map<string, number>();
  let consecutiveMalformedArticles = 0;
  const latencySamples: number[] = [];
  const totals = {
    calls: 0, reusedCalls: 0, missingUsageCalls: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, reasoningTokens: 0,
    estimatedCostCny: 0, peakCalls: 0, offPeakCalls: 0,
    firstPassAccepted: 0,
  };
  const postFirstCachedSamples: number[] = [];
  const remainingInQueue = () => (pager.hasPending() ? 1 : 0) + reserved.length;

  const priorBudgetRaw = Math.max(0, options.priorBudgetRaw ?? 0);
  const priorBudgetCny = Math.max(0, options.priorBudgetCny ?? 0);
  const rawTotal = () => priorBudgetRaw + totals.promptTokens + totals.completionTokens;
  const cnyTotal = () => priorBudgetCny + totals.estimatedCostCny;
  const hardBudgetExceeded = () =>
    (options.budgetRaw != null && rawTotal() >= options.budgetRaw)
    || (options.budgetCny != null && cnyTotal() >= options.budgetCny);
  const softBudgetExceeded = () =>
    (options.budgetRaw != null && rawTotal() >= options.budgetRaw * 0.8)
    || (options.budgetCny != null && cnyTotal() >= options.budgetCny * 0.8);
  const checkLifecycleStop = (): string | null => {
    if (options.signal?.aborted) return "shutdown";
    if (options.deadlineMs !== undefined && nowMs() >= options.deadlineMs) return "batch_deadline";
    return null;
  };
  const checkOffPeakNow = (): string | null => {
    const gate = evaluateOffPeakGate(nowMs(), peakSafetyMarginMs);
    notePeakStatus(gate.status);
    if (!options.offPeak) return null;
    return gate.allowed ? null : "peak_hours";
  };
  const stopForTakingNew = (): string | null => {
    if (missingUsageStop) return "missing_usage";
    const lifecycleStop = checkLifecycleStop();
    if (lifecycleStop) return lifecycleStop;
    if (hardBudgetExceeded()) return "budget_limit";
    if (checkOffPeakNow()) return "peak_hours";
    if (handled >= limit) return "limit_reached";
    if (softBudgetExceeded()) return "budget_soft_limit";
    return null;
  };
  const stopBeforeCall = (): string | null => {
    if (missingUsageStop) return "missing_usage";
    const lifecycleStop = checkLifecycleStop();
    if (lifecycleStop) return lifecycleStop;
    if (hardBudgetExceeded()) return "budget_limit";
    if (checkOffPeakNow()) return "peak_hours";
    if (!active && handled >= limit) return "limit_reached";
    if (!active && softBudgetExceeded()) return "budget_soft_limit";
    return null;
  };

  const completeReceiptsSafe = async (ids: readonly unknown[]) => {
    for (const id of normalizeReceiptIds(ids)) {
      await completeReceipt(sql, id);
    }
  };

  const resetConsecutiveError = () => {
    lastConsecutiveSig = null;
    consecutiveSigCount = 0;
  };

  const bumpError = (signature: string, kind: string, message: string): { total: number; consecutive: number } => {
    const total = (errorCounts.get(signature) ?? 0) + 1;
    errorCounts.set(signature, total);
    if (lastConsecutiveSig === signature) {
      consecutiveSigCount += 1;
    } else {
      lastConsecutiveSig = signature;
      consecutiveSigCount = 1;
    }
    errors.push({ kind, signature, message });
    return { total, consecutive: consecutiveSigCount };
  };

  const persistCheckpoint = (outcome: CheckpointArticle["state"], articleId: string, revision: number, receiptIds: number[], reason?: string) => {
    const cleanIds = normalizeReceiptIds(receiptIds);
    checkpoint.articles[`${articleId}@${revision}`] = {
      state: outcome, articleId, revision, at: new Date(nowMs()).toISOString(), receiptIds: cleanIds,
      ...(reason ? { reason: reason.slice(0, 500) } : {}),
    };
    checkpoint.updatedAt = new Date(nowMs()).toISOString();
    writeCheckpointAtomic(checkpointPath, checkpoint);
  };

  const recordFiltered = (input: AnalyzeInputArticle, reason: string) => {
    counts.filtered += 1;
    articles.push({ articleId: input.id, revision: input.revision, outcome: "filtered", reason });
  };

  const recordHandled = (input: AnalyzeInputArticle, outcome: "processed" | "skipped" | "failed" | "blocked", extra: Partial<HarnessArticleRecord> & { reason?: string }) => {
    counts[outcome] += 1;
    handled += 1;
    const cleanIds = normalizeReceiptIds(extra.receiptIds);
    const record: HarnessArticleRecord = {
      articleId: input.id,
      revision: input.revision,
      outcome,
      ...extra,
      ...(extra.receiptIds !== undefined ? { receiptIds: cleanIds } : {}),
    };
    articles.push(record);
    persistCheckpoint(outcome, input.id, input.revision, cleanIds, extra.reason);
  };

  const makeActive = (input: AnalyzeInputArticle, prefilter: { label: "PASS" | "UNKNOWN"; reason: string }, participationMode: string, historical: boolean): ActiveArticle => ({
    input, payload: buildHarnessPayload(input), prefilter, threshold: selectionThreshold(input.source),
    participationMode, historical, submitAttempts: 0, malformedAttempts: 0, turnCount: 0, receiptIds: [], reused: true,
    baseMessages: null, pendingRescore: null,
  });

  const historicalOf = (meta: CandidateMeta) => isHistorical({ backfill: meta.backfill, published_at: meta.publishedAt, discovered_at: meta.discoveredAt });

  const takeNextArticle = async (): Promise<ActiveArticle | null> => {
    for (;;) {
      const stop = stopForTakingNew();
      if (stop) {
        stopReason = stop;
        return null;
      }
      const candidate = await pager.next();
      if (!candidate) return null;
      const { id, expectedRevision } = candidate;
      const explicit = explicitIds.has(id);
      const input = await loadAnalyzeInput(id);
      if (!input) {
        if (explicit) warnExplicit(`explicit article ${id} does not exist`);
        continue;
      }
      if (expectedRevision !== undefined && input.revision !== expectedRevision) {
        warnExplicit(`explicit article ${id} revision mismatch: expected ${expectedRevision}, got ${input.revision}`);
        recordFiltered(input, "explicit_revision_mismatch");
        continue;
      }
      const meta = await loadCandidateMeta(id);
      if (!meta) continue;
      const ineligible = meta.participationMode !== "editorial" ? `participation_mode=${meta.participationMode}`
        : freezeCutoff && meta.createdAt < freezeCutoff ? "frozen" : null;
      if (ineligible) {
        if (explicit) {
          warnExplicit(`explicit article ${id} skipped: ${ineligible}`);
          recordFiltered(input, `explicit_ineligible:${ineligible}`);
        }
        continue;
      }
      if (explicit && meta.processingState !== "new") warnExplicit(`explicit article ${id} ignores processing_state=${meta.processingState}`);
      const alreadyAnalyzed = async (a: AnalyzeInputArticle): Promise<boolean> => {
        const [row] = await sql`SELECT 1 FROM analyses WHERE article_id = ${a.id} AND input_revision = ${a.revision} AND relevance IS NOT NULL LIMIT 1`;
        return !!row;
      };
      const checkpointed = (a: AnalyzeInputArticle, dbState: string) => {
        const entry = checkpoint.articles[`${a.id}@${a.revision}`];
        if (!entry) return false;
        // DB `processing_state = 'new'` means an operator explicitly requeued/reran this revision
        // (no analysis row exists yet, because `alreadyAnalyzed(input)` runs right before this check).
        if (entry.state === "failed" && (options.retryFailed || dbState === "new")) return false;
        if ((entry.state === "skipped" || entry.state === "blocked") && dbState === "new") return false;
        return true;
      };
      if (await alreadyAnalyzed(input)) {
        if (explicit) {
          warnExplicit(`explicit article ${id} skipped: current revision already analysed`);
          recordFiltered(input, "explicit_already_analyzed");
        }
        continue;
      }
      if (checkpointed(input, meta.processingState)) {
        if (explicit) {
          warnExplicit(`explicit article ${id} skipped: checkpoint has ${input.id}@${input.revision}`);
          recordFiltered(input, "explicit_checkpoint_skipped");
        }
        continue;
      }
      // Never call extractArticleBody synchronously from the harness runner:
      // leave pending extractions to the normal extraction queue.
      if (waitsForPage(input)) {
        recordFiltered(input, "waits_for_page");
        continue;
      }
      if (awaitsMaterial(input)) {
        recordFiltered(input, "awaits_material");
        continue;
      }
      const pre = rulePrefilter(input);
      if (pre.label === "BLOCK") {
        await assertLockHeld();
        const res = await commitHarnessBlock({ articleId: input.id, revision: input.revision, prefilter: { label: "BLOCK", reason: pre.reason } });
        if (res.stale) {
          counts.filtered += 1;
          articles.push({ articleId: input.id, revision: input.revision, outcome: "filtered", reason: "stale_revision", stale: true });
        } else {
          recordHandled(input, "blocked", { reason: pre.reason });
        }
        continue;
      }
      return makeActive(input, { label: pre.label === "UNKNOWN" ? "UNKNOWN" : "PASS", reason: pre.reason }, meta.participationMode, historicalOf(meta));
    }
  };

  const afterArticleCompleted = async (): Promise<{ nextArticle?: HarnessArticlePayload; noMore?: boolean; stop?: string }> => {
    active = null;
    const stop = stopForTakingNew();
    if (stop) {
      stopReason = stop;
      return { stop };
    }
    if (reserved.length) {
      active = reserved.shift()!;
    } else {
      active = await takeNextArticle();
      if (stopReason) return { stop: stopReason };
      if (!active) return { noMore: true };
    }
    return { nextArticle: active.payload };
  };

  const resetMessages = (reset: { nextArticle?: HarnessArticlePayload; noMore?: boolean }) => {
    messages = fixedMessages();
    if (reset.nextArticle) {
      messages.push({ role: "user", content: nextArticlePrompt(reset.nextArticle, counts, remainingInQueue()) });
      if (active) active.baseMessages = snapshotMessages(messages);
    } else {
      messages.push({ role: "user", content: finishPrompt(counts, remainingInQueue()) });
    }
  };

  const callWithStopLoss = async (turnOpts: ChatTurnOptions, stage: string): Promise<{ result: ChatTurnResult; peak: boolean }> => {
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await assertLockHeld();
      const lifecycleStop = checkLifecycleStop();
      if (lifecycleStop) {
        throw new StopLossError(lifecycleStop, lifecycleStop === "shutdown" ? "收到停机信号，停止发送新请求" : "达到单批运行时限，停止发送新请求");
      }
      if (hardBudgetExceeded()) {
        throw new StopLossError("budget_limit", "达到预算硬上限，停止发送新请求");
      }
      const gateStop = checkOffPeakNow();
      if (gateStop) {
        throw new StopLossError("peak_hours", "已进入或临近北京时间高峰时段，停止发送新请求");
      }
      const peak = evaluatePeakWindow(nowMs()).peak;
      try {
        const result = await callTurn(turnOpts);
        resetConsecutiveError();
        return { result, peak };
      } catch (error) {
        lastError = error;
        if (error instanceof HarnessLockLostError) throw error;
        if (isContentFilter(error)) throw new ContentFilterError(error instanceof Error ? error.message : String(error));
        const norm = normalizeApiError(stage, error);
        const { consecutive } = bumpError(norm.signature, `api:${norm.kind}`, norm.message.slice(0, 500));
        // Immediate stop (never retry) for non-retryable, unknown, local-gate, circuit, or unusable errors.
        if (norm.kind === "circuit_open") throw new StopLossError("circuit_open", `模型熔断器已开路，立即停止：${norm.message.slice(0, 200)}`);
        if (norm.kind === "off") throw new StopLossError("model_unavailable", `模型调用未开启或未配置，立即停止：${norm.message.slice(0, 200)}`);
        if (norm.kind === "budget") throw new StopLossError("service_budget_exhausted", `服务预算已满或未配置，立即停止：${norm.message.slice(0, 200)}`);
        if (norm.kind === "busy") throw new StopLossError("receipt_busy", `相同回执正在执行，立即停止：${norm.message.slice(0, 200)}`);
        if (norm.kind === "unknown") throw new StopLossError("unknown_receipt", `付费请求结果未知，已停止以免重复付费：${norm.message.slice(0, 200)}`);
        if (norm.kind === "refused") {
          if (norm.status === 401 || norm.status === 403) throw new StopLossError("auth_failed", `模型鉴权失败（HTTP ${norm.status}），立即停止：${norm.message.slice(0, 200)}`);
          if (norm.accessRefused) throw new StopLossError("quota_exhausted", `模型额度耗尽或账号拒访，立即停止：${norm.message.slice(0, 200)}`);
          throw new StopLossError("provider_refused", `供应商明确拒绝请求，立即停止：${norm.message.slice(0, 200)}`);
        }
        if (norm.kind === "unusable") throw new StopLossError("unusable_output", `模型返回不可用输出，立即停止：${norm.message.slice(0, 200)}`);
        if (norm.kind !== "outage") throw new StopLossError("call_error", `模型调用异常，立即停止：${norm.message.slice(0, 200)}`);
        if (consecutive >= 2) throw new StopLossError("same_error_twice", `同类模型调用失败连续两次：${norm.message.slice(0, 200)}`);
        if (attempt === 0) {
          await sleep(DEFAULT_RETRY_BACKOFF_MS);
          continue;
        }
        throw new StopLossError("provider_outage", `供应商瞬断重试仍失败，已停止：${norm.message.slice(0, 200)}`);
      }
    }
    throw lastError;
  };

  const recordTurnUsage = (
    result: ChatTurnResult,
    peak: boolean,
    turnOpts: ChatTurnOptions,
    record: Omit<HarnessTurnRecord, "promptTokens" | "completionTokens" | "cachedTokens" | "reasoningTokens" | "rawTokens" | "uncachedPromptTokens" | "estimatedCostCny" | "peak" | "latencyMs" | "reused" | "receiptId" | "model" | "finishReason" | "protocol" | "usageEstimated">,
  ) => {
    const charged = !result.reused;
    let usage: ParsedUsage;
    let cost: number;
    let usageEstimated = false;
    if (charged) {
      const checked = validateUsage(result.usage);
      if (checked.ok) {
        usage = checked.usage;
        cost = estimateCostCny(usage, peak);
      } else {
        usage = estimateConservativeUsage(turnOpts);
        cost = estimateCostCny(usage, true); // Worst-case uncached peak pricing.
        usageEstimated = true;
        totals.missingUsageCalls += 1;
        missingUsageStop = true;
        const warnMsg = `计费调用响应 usage 无效（${checked.reason}），已按保守上界计入 raw=${usage.promptTokens + usage.completionTokens}、CNY=${cost.toFixed(6)} 并停批（receiptId=${result.receiptId}）`;
        reportWarnings.push(warnMsg);
        errors.push({ kind: "missing_usage", signature: `missing_usage:${checked.reason}`, message: warnMsg });
        console.warn(JSON.stringify({ level: "warn", msg: "harness missingUsage conservative fallback", receiptId: result.receiptId, reason: checked.reason, estimatedRaw: usage.promptTokens + usage.completionTokens, estimatedCostCny: cost }));
      }
      totals.calls += 1;
      totals.promptTokens += usage.promptTokens;
      totals.completionTokens += usage.completionTokens;
      totals.cachedTokens += usage.cachedTokens;
      totals.reasoningTokens += usage.reasoningTokens;
      totals.estimatedCostCny += cost;
      if (peak) totals.peakCalls += 1; else totals.offPeakCalls += 1;
      if (record.turn >= 2 && !usageEstimated) {
        postFirstCachedSamples.push(usage.cachedTokens);
      }
      latencySamples.push(result.latencyMs);
    } else {
      usage = usageNumbers(result.usage);
      cost = 0;
      totals.reusedCalls += 1;
    }
    const turn: HarnessTurnRecord = {
      ...record,
      protocol,
      model: result.model,
      receiptId: result.receiptId,
      reused: result.reused,
      finishReason: result.finishReason,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      cachedTokens: usage.cachedTokens,
      reasoningTokens: usage.reasoningTokens,
      rawTokens: usage.promptTokens + usage.completionTokens,
      uncachedPromptTokens: Math.max(0, usage.promptTokens - usage.cachedTokens),
      estimatedCostCny: charged ? cost : 0,
      peak,
      latencyMs: result.latencyMs,
      ...(usageEstimated ? { usageEstimated: true } : {}),
    };
    turns.push(turn);
    return turn;
  };

  const usageSummary = (): HarnessUsageSummary => {
    const promptTokens = totals.promptTokens;
    const rawTokens = promptTokens + totals.completionTokens;
    const evaluated = counts.processed + counts.failed;
    const overallCacheHitRate = promptTokens > 0 ? totals.cachedTokens / promptTokens : 0;
    const { fixedPrefixTokens, fixedPrefixCacheHitRate } = computeFixedPrefixCacheStats(postFirstCachedSamples);
    return {
      calls: totals.calls,
      reusedCalls: totals.reusedCalls,
      missingUsageCalls: totals.missingUsageCalls,
      promptTokens,
      completionTokens: totals.completionTokens,
      cachedTokens: totals.cachedTokens,
      reasoningTokens: totals.reasoningTokens,
      uncachedPromptTokens: Math.max(0, promptTokens - totals.cachedTokens),
      rawTokens,
      estimatedCostCny: totals.estimatedCostCny,
      peakCalls: totals.peakCalls,
      offPeakCalls: totals.offPeakCalls,
      cacheHitRate: overallCacheHitRate,
      overallCacheHitRate,
      fixedPrefixTokens,
      fixedPrefixCacheHitRate,
      firstPassAccepted: totals.firstPassAccepted,
      firstPassRate: evaluated > 0 ? totals.firstPassAccepted / evaluated : 0,
      borderlineRescores: counts.borderlineRescores,
      jsonRepairedArguments: counts.jsonRepairedArguments,
      rawTokensPerArticle: handled > 0 ? rawTokens / handled : null,
      rawTokensPerProcessed: counts.processed > 0 ? rawTokens / counts.processed : null,
      latencyMs: { p50: percentile(latencySamples, 50), p95: percentile(latencySamples, 95) },
    };
  };

  const commitActive = async (
    target: ActiveArticle,
    normalized: HarnessNormalizedAnalysis,
    repairsUsed: number,
    scoreValues?: number[],
    borderlineRescore?: BorderlineRescoreRecord,
  ) => {
    const receiptIds = normalizeReceiptIds(target.receiptIds);
    await assertLockHeld();
    const committed = await commitHarnessAnalysis({
      articleId: target.input.id,
      revision: target.input.revision,
      normalized,
      prefilter: target.prefilter,
      threshold: target.threshold,
      model,
      receiptIds,
      reused: target.reused,
      protocol,
      repairsUsed,
      participationMode: target.participationMode,
      historical: target.historical,
      ...(scoreValues ? { scoreValues } : {}),
      ...(borderlineRescore ? { borderlineRescore } : {}),
    });
    const scores = scoreValues?.length ? scoreValues : [normalized.attentionScore];
    const finalScore = scores.length >= 2 ? aggregateBorderlineScores(scores[0]!, scores[1]!) : scores[0]!;
    const fallback = normalized.translationFallback;
    if (committed.stale) {
      counts.filtered += 1;
      articles.push({
        articleId: target.input.id,
        revision: target.input.revision,
        outcome: "filtered",
        reason: "stale_revision",
        repairsUsed,
        receiptIds,
        stale: true,
      });
      target.pendingRescore = null;
      const reset = await afterArticleCompleted();
      return {
        result: {
          ok: true,
          articleId: target.input.id,
          accepted: false,
          stale: true,
          ...(reset.nextArticle ? { nextArticle: reset.nextArticle } : {}),
          ...(reset.noMore ? { noMoreArticles: true } : {}),
        },
        reset,
      };
    }
    if (repairsUsed === 0) totals.firstPassAccepted += 1;
    consecutiveMalformedArticles = 0;
    recordHandled(target.input, "processed", {
      repairsUsed,
      receiptIds,
      warnings: normalized.warnings,
      ...(fallback ? { translationFallback: fallback } : {}),
      ...(normalized.numberWarnings?.length ? { numberWarnings: normalized.numberWarnings } : {}),
      ...(normalized.lengthTruncated?.length ? { lengthTruncated: normalized.lengthTruncated } : {}),
      scores,
      finalScore: target.threshold === null ? null : finalScore,
      borderlineRescored: Boolean(borderlineRescore),
    });
    target.pendingRescore = null;
    const reset = await afterArticleCompleted();
    return {
      result: {
        ok: true,
        articleId: target.input.id,
        accepted: true,
        normalized: { category: normalized.category, subtype: normalized.subtype, tags: normalized.tags, subjects: normalized.subjects, score: finalScore },
        warnings: normalized.warnings,
        repairsUsed,
        ...(fallback ? { translationFallback: fallback } : {}),
        ...(borderlineRescore ? { borderlineRescore: { firstScore: borderlineRescore.firstScore, secondScore: borderlineRescore.secondScore, finalScore: borderlineRescore.finalScore } } : {}),
        ...(reset.nextArticle ? { nextArticle: reset.nextArticle } : {}),
        ...(reset.noMore ? { noMoreArticles: true } : {}),
      },
      reset,
    };
  };

  const finishResult = (reason: string, note?: string) => ({
    ok: true, reason, ...(note ? { note } : {}), counts: { ...counts }, usage: usageSummary(),
  });

  const executeTool = async (call: ParsedToolCall, rescoreMeta?: { receiptId: number; reused: boolean }): Promise<{
    result: Record<string, unknown>;
    reset?: { nextArticle?: HarnessArticlePayload; noMore?: boolean; stop?: string };
    rescore?: boolean;
    snapshotBase?: boolean;
    finished?: { reason: string; note?: string };
    validation?: { tool: string; ok: boolean; error?: string; errorCodes?: string[]; repairsLeft?: number };
  }> => {
    const handleInvalidArguments = async (message: string) => {
      if (active?.pendingRescore) {
        const pending = active.pendingRescore;
        console.warn(JSON.stringify({ level: "warn", msg: "harness rescore malformed args fallback", articleId: active.input.id, revision: active.input.revision }));
        const committed = await commitActive(active, pending.normalized, pending.repairsUsed);
        return { ...committed, validation: { tool: call.name, ok: false, error: "rescore_fallback" } };
      }
      errors.push({ kind: "invalid_arguments", signature: `invalid_arguments:${call.name}`, message });
      const targetHint = active ? `（articleId=${active.payload.articleId}，revision=${active.payload.revision}）` : "";
      const hint = `请重新调用 ${call.name}${targetHint} 并传入一个完整合法的 JSON 对象；注意转义文本中的英文引号（\\"）和换行（\\n），检查嵌套对象（如 fact）的闭合花括号（}），避免输出截断。`;
      if (active && (call.name === "submit_analysis" || call.name === "skip_article")) {
        active.malformedAttempts += 1;
        if (active.malformedAttempts < 2) {
          return {
            result: {
              ok: false,
              error: "invalid_arguments",
              retryable: true,
              activeArticleRemains: true,
              articleId: active.payload.articleId,
              revision: active.payload.revision,
              message,
              hint,
            },
            validation: { tool: call.name, ok: false, error: "invalid_arguments" },
          };
        }
        const target = active;
        const summary = `工具参数连续无效（${call.name}）：${message}`.slice(0, 500);
        await assertLockHeld();
        const failRes = await markHarnessArticleFailed(target.input.id, target.input.revision, summary);
        await completeReceiptsSafe(target.receiptIds);
        if (failRes.stale) {
          counts.filtered += 1;
          articles.push({
            articleId: target.input.id,
            revision: target.input.revision,
            outcome: "filtered",
            reason: "stale_revision",
            repairsUsed: target.submitAttempts,
            receiptIds: normalizeReceiptIds(target.receiptIds),
            stale: true,
          });
        } else {
          recordHandled(target.input, "failed", {
            reason: summary,
            repairsUsed: target.submitAttempts,
            receiptIds: normalizeReceiptIds(target.receiptIds),
          });
          consecutiveMalformedArticles += 1;
        }
        if (consecutiveMalformedArticles >= 2) {
          active = null;
          stopReason = "same_error_twice";
          stopMessage = `连续 ${consecutiveMalformedArticles} 篇文章工具参数无效：${call.name}`;
          return {
            result: {
              ok: false,
              error: "invalid_arguments",
              retryable: false,
              failed: true,
              activeArticleRemains: false,
              articleId: target.input.id,
              revision: target.input.revision,
              message,
            },
            validation: { tool: call.name, ok: false, error: "invalid_arguments" },
          };
        }
        const reset = await afterArticleCompleted();
        return {
          result: {
            ok: false,
            error: "invalid_arguments",
            retryable: false,
            failed: !failRes.stale,
            activeArticleRemains: false,
            articleId: target.input.id,
            revision: target.input.revision,
            message,
            ...(reset.nextArticle ? { nextArticle: reset.nextArticle } : {}),
            ...(reset.noMore ? { noMoreArticles: true } : {}),
          },
          reset,
          validation: { tool: call.name, ok: false, error: "invalid_arguments" },
        };
      }
      const consecutive = (consecutiveMalformedByTool.get(call.name) ?? 0) + 1;
      consecutiveMalformedByTool.set(call.name, consecutive);
      const result = { ok: false, error: "invalid_arguments", retryable: true, message, hint };
      if (consecutive >= 2) { stopReason = "same_error_twice"; stopMessage = `工具参数连续无效：${call.name}`; }
      return { result, validation: { tool: call.name, ok: false, error: "invalid_arguments" } };
    };
    const parsedArgs = parseToolArguments(call.argumentsRaw, call.name);
    if (!parsedArgs.ok) return handleInvalidArguments(parsedArgs.message);
    const repaired = parsedArgs.repaired;
    const noteRepairedArguments = () => {
      if (!repaired) return;
      counts.jsonRepairedArguments += 1;
      console.warn(JSON.stringify({
        level: "warn",
        msg: "harness tool arguments json repaired",
        tool: call.name,
        articleId: active?.input.id ?? null,
        revision: active?.input.revision ?? null,
      }));
      consecutiveMalformedByTool.set(call.name, 0);
    };
    if (!repaired) consecutiveMalformedByTool.set(call.name, 0);
    const args = parsedArgs.args;

    if (active?.pendingRescore && call.name !== "submit_rescore") {
      const pending = active.pendingRescore;
      console.warn(JSON.stringify({ level: "warn", msg: "harness rescore unexpected tool fallback", articleId: active.input.id, tool: call.name }));
      const committed = await commitActive(active, pending.normalized, pending.repairsUsed);
      return { ...committed, validation: { tool: call.name, ok: false, error: "rescore_fallback" } };
    }

    if (call.name === "next_articles") {
      for (const key of Object.keys(args)) if (key !== "limit") {
        if (repaired) return handleInvalidArguments(`工具参数修复后校验未通过：next_articles 不认识的参数 ${key}`);
        return { result: { ok: false, error: "validation_failed", retryable: true, errors: [{ field: key, code: "schema_invalid", message: `next_articles 不认识的参数 ${key}`, hint: "next_articles 只接受 limit（1–3）。" }] } };
      }
      const rawLimit = args.limit ?? 1;
      if (typeof rawLimit !== "number" || !Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 3) {
        if (repaired) return handleInvalidArguments("工具参数修复后校验未通过：limit 必须是 1–3 的整数");
        return { result: { ok: false, error: "validation_failed", retryable: true, errors: [{ field: "limit", code: "schema_invalid", message: "limit 必须是 1–3 的整数", hint: "limit 取 1、2 或 3，默认 1。" }] } };
      }
      noteRepairedArguments();
      if (active) {
        return { result: { ok: true, remaining: remainingInQueue(), articles: [active.payload], activeArticleId: active.payload.articleId, note: "当前活动文章尚未提交，请先处理它。" } };
      }
      const batch: ActiveArticle[] = [];
      if (prefetched) {
        batch.push(prefetched);
        prefetched = null;
      }
      while (batch.length < rawLimit) {
        const next = await takeNextArticle();
        if (!next) break;
        batch.push(next);
      }
      if (!batch.length) {
        queueEmptyDelivered = true;
        return { result: { ok: true, remaining: 0, articles: [], queueEmpty: true } };
      }
      active = batch[0]!;
      if (batch.length > 1) reserved.push(...batch.slice(1));
      return {
        result: { ok: true, remaining: remainingInQueue(), articles: batch.map((a) => a.payload), activeArticleId: active.payload.articleId },
        snapshotBase: true,
      };
    }

    if (call.name === "submit_rescore") {
      if (!active || !active.pendingRescore) {
        return {
          result: { ok: false, error: "no_pending_rescore", message: "当前没有等待复评的临界带文章。" },
          validation: { tool: "submit_rescore", ok: false, error: "no_pending_rescore" },
        };
      }
      const pending = active.pendingRescore;
      const errList: FieldError[] = [];
      if (args.articleId !== active.payload.articleId || args.revision !== active.payload.revision) {
        errList.push({ field: "articleId", code: "wrong_article", message: `复评文章与当前待复评文章不一致：期望 ${active.payload.articleId}@${active.payload.revision}` });
      }
      const dimsCheck = validateDimensionsObject(args.dimensions, "dimensions");
      if (!dimsCheck.ok) errList.push(...dimsCheck.errors);
      if (errList.length || !dimsCheck.ok) {
        if (repaired) return handleInvalidArguments(`工具参数修复后校验未通过：${errList.slice(0, 4).map((e) => `${e.field}:${e.code}`).join("; ")}`);
        if (pending.attempts === 0) {
          pending.attempts += 1;
          return {
            result: { ok: false, error: "validation_failed", retryable: true, errors: errList },
            validation: { tool: "submit_rescore", ok: false, error: "validation_failed", errorCodes: [...new Set(errList.map((e) => e.code))], repairsLeft: 0 },
          };
        }
        console.warn(JSON.stringify({ level: "warn", msg: "harness rescore failed twice fallback", articleId: active.input.id, revision: active.input.revision }));
        const committed = await commitActive(active, pending.normalized, pending.repairsUsed);
        return { ...committed, validation: { tool: "submit_rescore", ok: false, error: "rescore_fallback" } };
      }
      noteRepairedArguments();
      const firstScore = pending.normalized.attentionScore;
      const secondScore = computeAttentionScore(pending.normalized.itemType, dimsCheck.dimensions);
      const finalScore = aggregateBorderlineScores(firstScore, secondScore);
      counts.borderlineRescores += 1;
      const borderRecord: BorderlineRescoreRecord = {
        firstScore,
        secondScore,
        finalScore,
        threshold: active.threshold!,
        secondDimensions: dimsCheck.dimensions,
        receiptId: rescoreMeta?.receiptId ?? 0,
        reused: rescoreMeta?.reused ?? false,
      };
      const committed = await commitActive(active, pending.normalized, pending.repairsUsed, [firstScore, secondScore], borderRecord);
      return { ...committed, validation: { tool: "submit_rescore", ok: true } };
    }

    if (call.name === "submit_analysis") {
      if (!active) return { result: { ok: false, error: "no_active_article", message: "当前没有活动文章，请先调用 next_articles 获取文章。" }, validation: { tool: "submit_analysis", ok: false, error: "no_active_article" } };
      let acceptedNormalized: HarnessNormalizedAnalysis | null = null;
      let acceptedRepairs = 0;
      const validation = validateSubmission(active.payload, args);
      if (!validation.ok) {
        if (repaired) {
          return handleInvalidArguments(`工具参数修复后校验未通过：${validation.errors.slice(0, 4).map((e) => `${e.field}:${e.code}`).join("; ")}`);
        }
        active.submitAttempts += 1;
        const repairsUsed = active.submitAttempts - 1;
        const repairsLeft = Math.max(0, maxRepairs - repairsUsed);
        if (repairsLeft > 0) {
          counts.repairs += 1;
          return {
            result: {
              ok: false, error: "validation_failed", retryable: true, activeArticleRemains: true,
              articleId: active.payload.articleId, revision: active.payload.revision,
              repairsUsed, repairsLeft, errors: validation.errors, warnings: validation.warnings,
            },
            validation: { tool: "submit_analysis", ok: false, error: "validation_failed", errorCodes: [...new Set(validation.errors.map((e) => e.code))], repairsLeft },
          };
        }
        const finalized = validateSubmission(active.payload, args, { finalizeFallback: true });
        if (!finalized.ok || !finalized.normalized) {
          const summary = `校验失败（自修 ${maxRepairs} 次后仍不通过）：${finalized.errors.slice(0, 4).map((e) => `${e.field}:${e.code}`).join("; ")}`;
          const target = active;
          await assertLockHeld();
          const failRes = await markHarnessArticleFailed(target.input.id, target.input.revision, summary);
          await completeReceiptsSafe(target.receiptIds);
          if (failRes.stale) {
            counts.filtered += 1;
            articles.push({ articleId: target.input.id, revision: target.input.revision, outcome: "filtered", reason: "stale_revision", repairsUsed: maxRepairs, receiptIds: normalizeReceiptIds(target.receiptIds), stale: true });
          } else {
            consecutiveMalformedArticles = 0;
            recordHandled(target.input, "failed", { reason: summary, repairsUsed: maxRepairs, receiptIds: normalizeReceiptIds(target.receiptIds), errors: finalized.errors });
          }
          const reset = await afterArticleCompleted();
          return {
            result: {
              ok: false, error: "validation_failed", retryable: false, failed: true, activeArticleRemains: false,
              articleId: target.input.id, revision: target.input.revision,
              repairsUsed: maxRepairs, repairsLeft: 0, errors: finalized.errors,
              ...(reset.nextArticle ? { nextArticle: reset.nextArticle } : {}),
              ...(reset.noMore ? { noMoreArticles: true } : {}),
            },
            reset,
            validation: { tool: "submit_analysis", ok: false, error: "validation_failed", errorCodes: [...new Set(finalized.errors.map((e) => e.code))], repairsLeft: 0 },
          };
        }
        acceptedNormalized = finalized.normalized;
        acceptedRepairs = maxRepairs;
      } else {
        noteRepairedArguments();
        acceptedNormalized = validation.normalized!;
        acceptedRepairs = active.submitAttempts;
      }

      if (active.threshold !== null && isBorderlineScore(acceptedNormalized.attentionScore, active.threshold, rescoreBand)) {
        if (missingUsageStop) {
          reportWarnings.push(`missingUsage conservative stop skipped borderline rescore for ${active.input.id}@${active.input.revision}`);
        } else {
          active.pendingRescore = { normalized: acceptedNormalized, repairsUsed: acceptedRepairs, attempts: 0 };
          return {
            result: { ok: true, pendingRescore: true, articleId: active.payload.articleId, revision: active.payload.revision },
            rescore: true,
            validation: { tool: "submit_analysis", ok: true, ...(acceptedRepairs === maxRepairs && !validation.ok ? { repairsLeft: 0 } : {}) },
          };
        }
      }

      const committed = await commitActive(active, acceptedNormalized, acceptedRepairs);
      return {
        ...committed,
        validation: { tool: "submit_analysis", ok: true, ...(acceptedRepairs === maxRepairs && !validation.ok ? { repairsLeft: 0 } : {}) },
      };
    }
    if (call.name === "skip_article") {
      if (!active) return { result: { ok: false, error: "no_active_article", message: "当前没有活动文章，无法跳过。" }, validation: { tool: "skip_article", ok: false, error: "no_active_article" } };
      const errors: FieldError[] = [];
      for (const key of Object.keys(args)) if (!["articleId", "revision", "reason", "note"].includes(key)) errors.push({ field: key, code: "schema_invalid", message: `skip_article 不认识的字段 ${key}`, hint: "skip_article 只接受 articleId、revision、reason、note。" });
      if (typeof args.articleId !== "string" || args.articleId !== active.payload.articleId || args.revision !== active.payload.revision) {
        errors.push({ field: "articleId", code: "wrong_article", message: `只能跳过当前活动文章 articleId=${active.payload.articleId} revision=${active.payload.revision}`, hint: "使用 next_articles 返回的 articleId 与 revision。" });
      }
      const reasons = ["insufficient_material", "not_news", "duplicate_hint", "unsafe", "other"];
      if (typeof args.reason !== "string" || !reasons.includes(args.reason)) errors.push({ field: "reason", code: "schema_invalid", message: `reason 必须是 ${reasons.join("/")} 之一`, hint: "从允许的 reason 枚举中选一个。" });
      if (args.note !== undefined && (typeof args.note !== "string" || Array.from(args.note).length > 200)) errors.push({ field: "note", code: "length_exceeded", message: "note 必须是不超过 200 字的字符串", hint: "note 最长 200 字。" });
      if (errors.length) {
        if (repaired) return handleInvalidArguments(`工具参数修复后校验未通过：${errors.slice(0, 4).map((e) => `${e.field}:${e.code}`).join("; ")}`);
        return { result: { ok: false, error: "validation_failed", retryable: true, activeArticleRemains: true, errors }, validation: { tool: "skip_article", ok: false, error: "validation_failed", errorCodes: [...new Set(errors.map((e) => e.code))] } };
      }
      noteRepairedArguments();
      const target = active;
      const reason = args.reason as string;
      const note = typeof args.note === "string" ? args.note : undefined;
      await assertLockHeld();
      const skipRes = await markHarnessArticleSkipped(target.input.id, target.input.revision, reason, note);
      await completeReceiptsSafe(target.receiptIds);
      if (skipRes.stale) {
        counts.filtered += 1;
        articles.push({ articleId: target.input.id, revision: target.input.revision, outcome: "filtered", reason: "stale_revision", receiptIds: normalizeReceiptIds(target.receiptIds), stale: true });
      } else {
        consecutiveMalformedArticles = 0;
        recordHandled(target.input, "skipped", { reason: note ? `${reason}: ${note}` : reason, receiptIds: normalizeReceiptIds(target.receiptIds) });
      }
      const reset = await afterArticleCompleted();
      return {
        result: { ok: true, skipped: true, articleId: target.input.id, ...(reset.nextArticle ? { nextArticle: reset.nextArticle } : {}), ...(reset.noMore ? { noMoreArticles: true } : {}) },
        reset,
        validation: { tool: "skip_article", ok: true },
      };
    }
    if (call.name === "finish") {
      if (active) {
        return { result: { ok: false, error: "article_active", message: "当前还有活动文章未提交；请先 submit_analysis 或 skip_article，再调用 finish。", activeArticleId: active.payload.articleId }, validation: { tool: "finish", ok: false, error: "article_active" } };
      }
      const errors: FieldError[] = [];
      for (const key of Object.keys(args)) if (!["reason", "note"].includes(key)) errors.push({ field: key, code: "schema_invalid", message: `finish 不认识的字段 ${key}`, hint: "finish 只接受 reason、note。" });
      const reasons = ["queue_empty", "budget_limit", "user_stop", "other"];
      if (typeof args.reason !== "string" || !reasons.includes(args.reason)) errors.push({ field: "reason", code: "schema_invalid", message: `reason 必须是 ${reasons.join("/")} 之一`, hint: "从允许的 reason 枚举中选一个。" });
      if (args.note !== undefined && (typeof args.note !== "string" || Array.from(args.note).length > 300)) errors.push({ field: "note", code: "length_exceeded", message: "note 必须是不超过 300 字的字符串", hint: "note 最长 300 字。" });
      if (errors.length) {
        if (repaired) return handleInvalidArguments(`工具参数修复后校验未通过：${errors.slice(0, 4).map((e) => `${e.field}:${e.code}`).join("; ")}`);
        return { result: { ok: false, error: "validation_failed", retryable: true, errors }, validation: { tool: "finish", ok: false, error: "validation_failed" } };
      }
      noteRepairedArguments();
      const reason = args.reason as string;
      const note = typeof args.note === "string" ? args.note : undefined;
      return { result: finishResult(reason, note), finished: { reason, note }, validation: { tool: "finish", ok: true } };
    }
    const { consecutive } = bumpError(`unknown_tool:${active ? "active" : "idle"}:${call.name}`, "unknown_tool", `未知工具 ${call.name}`);
    if (consecutive >= 2) { stopReason = "same_error_twice"; stopMessage = `未知工具连续两次：${call.name}`; }
    return {
      result: { ok: false, error: "unknown_tool", message: `未知工具 ${call.name}`, hint: `可用工具：${HARNESS_TOOLS.map((t) => t.function.name).join("、")}` },
      validation: { tool: call.name, ok: false, error: "unknown_tool" },
    };
  };

  let report: HarnessRunReport;
  model = options.model ?? (await (deps.modelFor?.() ?? modelFor("harness")));
  checkpoint = readCheckpoint(checkpointPath);
  if (!pager.hasPending() && !active) stopReason = "queue_empty";
  // Resolve pre-checks (waitsForPage skip, awaitsMaterial, rule BLOCK) before the model session:
  // a queue with only blocked/waiting articles makes no model call at all. The first eligible article
  // is prefetched so the model still starts by calling next_articles (which may request up to 3).
  if (!stopReason && !active && !prefetched) {
    prefetched = await takeNextArticle();
    if (!prefetched && !stopReason) stopReason = "queue_empty";
  }
  while (!stopReason && !finishRequest) {
      if (handled >= limit && !active) {
        stopReason = "limit_reached";
        break;
      }
      const turnStop = stopBeforeCall();
      if (turnStop) {
        stopReason = turnStop;
        break;
      }
      const activeBeforeRevCheck = active as ActiveArticle | null;
      if (activeBeforeRevCheck) {
        const [revRow] = await sql<{ revision: number }[]>`SELECT revision FROM articles WHERE id = ${activeBeforeRevCheck.input.id}`;
        if (!revRow || revRow.revision !== activeBeforeRevCheck.input.revision) {
          warnExplicit(`article ${activeBeforeRevCheck.input.id} revision changed mid-run (${activeBeforeRevCheck.input.revision} -> ${revRow?.revision ?? "deleted"}); aborting stale article`);
          recordFiltered(activeBeforeRevCheck.input, "revision_changed");
          const reset = await afterArticleCompleted();
          if (reset.stop) { stopReason = reset.stop; break; }
          if (reset.noMore) { stopReason = "queue_empty"; break; }
          resetMessages(reset);
          continue;
        }
      }
      if (turnCount >= maxTurns) {
        stopReason = "max_turns";
        stopMessage = `超过单次运行最大轮次 ${maxTurns}`;
        break;
      }
      turnCount += 1;
      const activeAtCall = active as ActiveArticle | null;
      const isRescoreTurn = Boolean(activeAtCall?.pendingRescore);
      const stage = activeAtCall ? (isRescoreTurn ? "rescore" : "article") : finishRequest ? "finish" : "session";
      const subject = activeAtCall
        ? isRescoreTurn
          ? `article:${activeAtCall.payload.articleId}@${activeAtCall.payload.revision}:harness:rescore${activeAtCall.pendingRescore!.attempts > 0 ? `:retry:${activeAtCall.pendingRescore!.attempts}` : ""}`
          : `article:${activeAtCall.payload.articleId}@${activeAtCall.payload.revision}:harness:turn:${activeAtCall.turnCount + 1}`
        : `harness:editor:turn:${turnCount}`;
      if (activeAtCall && !isRescoreTurn) activeAtCall.turnCount += 1;
      const turnOpts: ChatTurnOptions = {
        model, purpose: "harness_turn", subject, promptVersion: HARNESS_PROMPT_VERSION, messages,
        ...(protocol === "native" ? { tools: HARNESS_TOOLS } : {}),
        temperature: 0.2,
        maxTokens: isRescoreTurn ? HARNESS_RESCORE_MAX_TOKENS : maxTokens,
        omitReasoningHeadroom: true,
        extra: { ...HARNESS_REQUEST_EXTRA },
        timeoutMs: options.timeoutMs ?? 120_000, json: protocol === "json",
      };
      let result: ChatTurnResult;
      let peak: boolean;
      try {
        ({ result, peak } = await callWithStopLoss(turnOpts, stage));
      } catch (error) {
        if (error instanceof ContentFilterError) {
          if (activeAtCall) {
            const target = activeAtCall;
            const cleanIds = normalizeReceiptIds(target.receiptIds);
            await assertLockHeld();
            const blkRes = await commitHarnessContentBlocked({
              articleId: target.input.id, revision: target.input.revision, prefilter: target.prefilter,
              model, receiptIds: cleanIds,
            });
            if (blkRes.stale) {
              counts.filtered += 1;
              articles.push({ articleId: target.input.id, revision: target.input.revision, outcome: "filtered", reason: "stale_revision", receiptIds: cleanIds, stale: true });
            } else {
              recordHandled(target.input, "blocked", { reason: "content_filter", receiptIds: cleanIds });
            }
            const reset = await afterArticleCompleted();
            if (reset.stop) {
              stopReason = reset.stop;
              break;
            }
            resetMessages(reset);
            continue;
          }
          stopReason = "content_filter";
          stopMessage = error.message;
          break;
        }
        if (error instanceof StopLossError) {
          stopReason = error.reason;
          stopMessage = error.message;
          break;
        }
        throw error;
      }
      if (activeAtCall) {
        activeAtCall.receiptIds.push(result.receiptId);
        activeAtCall.reused = activeAtCall.reused && result.reused;
      }
      const turnRecord = recordTurnUsage(result, peak, turnOpts, {
        turn: turnCount, articleId: activeAtCall?.payload.articleId ?? null, revision: activeAtCall?.payload.revision ?? null,
        subject, toolCalls: [], validation: [],
      });
      const parsed = parseTurnOutput(result, protocol, turnCount);
      if (parsed.error) {
        if (activeAtCall?.pendingRescore) {
          const pending = activeAtCall.pendingRescore;
          console.warn(JSON.stringify({ level: "warn", msg: "harness rescore protocol error fallback", articleId: activeAtCall.input.id, error: parsed.error }));
          const committed = await commitActive(activeAtCall, pending.normalized, pending.repairsUsed);
          if (committed.reset.stop) { stopReason = committed.reset.stop; break; }
          resetMessages(committed.reset);
          continue;
        }
        turnRecord.error = parsed.error;
        const signature = `protocol:${stage}:${protocolSignature(parsed.error)}`;
        const { consecutive } = bumpError(signature, "protocol", parsed.error);
        if (consecutive >= 2) {
          stopReason = "same_error_twice";
          stopMessage = `模型输出协议错误连续两次：${parsed.error}`;
          break;
        }
        if (missingUsageStop) {
          stopReason = "missing_usage";
          break;
        }
        if (protocol === "native") messages = [...messages, { role: "assistant", content: result.content || "" }, { role: "user", content: `上一次回复没有有效工具调用（${parsed.error}）。请只调用提供的工具（next_articles / submit_analysis / submit_rescore / skip_article / finish），不要输出普通文本。` }];
        else messages = [...messages, { role: "assistant", content: result.content || "" }, { role: "user", content: `上一次回复不是合法工具调用 JSON（${parsed.error}）。请只输出一个 JSON 对象 {"tool":"...","arguments":{...}}。` }];
        continue;
      }
      turnRecord.toolCalls = parsed.toolCalls.map((c) => c.name);
      if (protocol === "native") {
        messages = [...messages, { role: "assistant", content: result.message.content ?? null, tool_calls: result.toolCalls }];
      } else {
        messages = [...messages, { role: "assistant", content: result.content }];
      }
      let pendingReset: { nextArticle?: HarnessArticlePayload; noMore?: boolean; stop?: string } | null = null;
      let enterRescore = false;
      for (const toolCall of parsed.toolCalls) {
        const outcome = await executeTool(toolCall, { receiptId: result.receiptId, reused: result.reused });
        if (outcome.validation) turnRecord.validation.push(outcome.validation);
        if (toolCall.name === "next_articles" || toolCall.name === "finish") {
          await completeReceiptsSafe([result.receiptId]);
        }
        if (protocol === "native") {
          messages = [...messages, { role: "tool", tool_call_id: toolCall.id, name: toolCall.name, content: JSON.stringify(outcome.result) }];
        } else {
          messages = [...messages, { role: "user", content: `工具返回（${toolCall.name}）：\n${JSON.stringify(outcome.result)}` }];
        }
        const currentAfter = active as ActiveArticle | null;
        if (outcome.snapshotBase && currentAfter) currentAfter.baseMessages = snapshotMessages(messages);
        if (outcome.rescore) enterRescore = true;
        if (outcome.reset) pendingReset = outcome.reset;
        if (outcome.finished) {
          finishRequest = { reason: outcome.finished.reason, ...(outcome.finished.note ? { note: outcome.finished.note } : {}) };
          break;
        }
        if (stopReason) break;
      }
      if (finishRequest) break;
      if (stopReason) break;
      if (missingUsageStop) {
        stopReason = "missing_usage";
        break;
      }
      const currentAfterLoop = active as ActiveArticle | null;
      if (enterRescore && currentAfterLoop?.pendingRescore) {
        messages = [
          ...(currentAfterLoop.baseMessages ? snapshotMessages(currentAfterLoop.baseMessages) : fixedMessages()),
          { role: "user", content: borderlineRescorePrompt(currentAfterLoop.payload) },
        ];
        continue;
      }
      if (pendingReset) {
        if (pendingReset.stop) {
          stopReason = pendingReset.stop;
          break;
        }
        resetMessages(pendingReset);
      }
      if (hardBudgetExceeded()) {
        stopReason = "budget_limit";
        break;
      }
    }

    if (!stopReason) {
      if (finishRequest) {
        const r = finishRequest.reason;
        stopReason = r === "queue_empty" ? "queue_empty" : r === "budget_limit" ? "budget_limit" : r === "user_stop" ? "user_stop" : "other";
        if (finishRequest.note) stopMessage = finishRequest.note;
      } else if (queueEmptyDelivered) {
        stopReason = "queue_empty";
      } else {
        stopReason = "completed";
      }
    }
    const finishedAt = new Date(nowMs()).toISOString();
    const usage = usageSummary();
    report = {
      runId, dryRun: false, startedAt, finishedAt, stopReason, ...(stopMessage ? { stopMessage } : {}),
      model, promptVersion: HARNESS_PROMPT_VERSION, protocol, counts, usage, articles, turns, errors, warnings: reportWarnings,
    };
    await assertLockHeld();
    if (options.reportPath) {
      mkdirSync(path.dirname(options.reportPath), { recursive: true });
      writeFileSync(options.reportPath, JSON.stringify(report, null, 2));
    }
    // Record a compact run summary in the checkpoint while still holding the advisory lock.
    checkpoint.runs = [...checkpoint.runs.slice(-19), { runId, startedAt, finishedAt, stopReason, counts: { ...counts }, estimatedCostCny: usage.estimatedCostCny }];
    checkpoint.updatedAt = finishedAt;
    writeCheckpointAtomic(checkpointPath, checkpoint);
    return report;
  };
  return deps.lockHeld ? runBody(deps.lockHeld) : withHarnessLock(runBody);
}

function emptyUsage(): HarnessUsageSummary {
  return {
    calls: 0, reusedCalls: 0, missingUsageCalls: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, reasoningTokens: 0,
    uncachedPromptTokens: 0, rawTokens: 0, estimatedCostCny: 0, peakCalls: 0, offPeakCalls: 0,
    cacheHitRate: 0, overallCacheHitRate: 0, fixedPrefixTokens: null, fixedPrefixCacheHitRate: 0,
    firstPassAccepted: 0, firstPassRate: 0, borderlineRescores: 0, jsonRepairedArguments: 0,
    rawTokensPerArticle: null, rawTokensPerProcessed: null,
    latencyMs: { p50: null, p95: null },
  };
}

// Exported for tests and diagnostics; keeps the number-source helper close to the runner.
export function articleMaterialChars(payload: HarnessArticlePayload): number {
  return Array.from(payloadMaterialText(payload)).length;
}
