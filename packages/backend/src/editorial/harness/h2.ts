// Shared H2 tool-calling session primitive for Harness grouping, multi-report story digests, and
// weekly/monthly report overviews. Reuses the exact same production safety guardrails as analysis:
// - 2026 statutory holiday / workday peak window guard before every outbound turn
// - Strictly single-path chatTurn (no fallbackModel; circuit breaker enforced)
// - Thinking disabled per request + fixed prompt/tool prefix for cache hits
// - Shared Beijing natural-day budget ledger with fail-closed conservative billing on missing usage
// - Bounded repair loop + deterministic validation before any caller commits
import { beijingDate } from "@gamesnews/contracts/time";
import { config, parseHarnessBatchConfig } from "../../config.ts";
import { sql } from "../../db.ts";
import { shutdownSignal } from "../../lib/shutdown.ts";
import { CircuitOpenError } from "../../providers/circuit.ts";
import {
  chatTurn,
  extractJson,
  type ChatMessage,
  type ChatTool,
  type ChatTurnOptions,
  type ChatTurnResult,
} from "../../providers/llm.ts";
import { failureKind, isContentFilter, ProviderRejectedError } from "../../providers/receipts.ts";
import { usesHarnessPipeline } from "../engine.ts";
import { modelFor } from "../models.ts";
import { DEFAULT_PEAK_SAFETY_MARGIN_MS, evaluateOffPeakGate, evaluatePeakWindow } from "./calendar.ts";
import { normalizeReceiptIds } from "./commit.ts";
import {
  estimateConservativeUsage,
  estimateCostCny,
  HARNESS_REQUEST_EXTRA,
  parseToolArguments,
  validateUsage,
} from "./runner.ts";
import {
  getHarnessDailyBudget,
  getHarnessStopLoss,
  recordHarnessBudgetUsage,
  sanitizeHarnessError,
  tripHarnessStopLoss,
} from "./schedule.ts";

export type HarnessH2Purpose = "harness_group" | "harness_digest" | "harness_report";

export type HarnessH2DeferReason =
  | "disabled"
  | "invalid_config"
  | "model_calls_disabled"
  | "shutdown"
  | "stop_loss_paused"
  | "peak_hours"
  | "daily_budget_exhausted"
  | "missing_usage"
  | "circuit_open"
  | "auth_failed"
  | "quota_exhausted"
  | "content_filtered"
  | "outage"
  | "unknown_receipt"
  | "unusable_output"
  | "validation_exhausted";

const DEFERRABLE_REASONS: ReadonlySet<HarnessH2DeferReason> = new Set([
  "peak_hours",
  "daily_budget_exhausted",
  "stop_loss_paused",
  "circuit_open",
  "outage",
  "model_calls_disabled",
]);

/** Whether a failure reason represents a temporary operational gate suitable for off-peak catch-up. */
export function isDeferrableH2Reason(reason: HarnessH2DeferReason): boolean {
  return DEFERRABLE_REASONS.has(reason);
}

export interface HarnessH2CallOptions {
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  signal?: AbortSignal;
  model?: string;
  callTurn?: (opts: ChatTurnOptions) => Promise<ChatTurnResult>;
}

export interface HarnessH2SessionParams<T> extends HarnessH2CallOptions {
  purpose: HarnessH2Purpose;
  subjectBase: string;
  promptVersion: string;
  system: string;
  user: string;
  tool: ChatTool;
  validate: (args: Record<string, unknown>) => { ok: true; value: T } | { ok: false; errors: string[] };
  temperature?: number;
  maxTokens?: number;
  maxRepairs?: number;
  timeoutMs?: number;
}

export type HarnessH2SessionResult<T> =
  | { ok: true; value: T; model: string; receiptIds: number[] }
  | { ok: false; reason: HarnessH2DeferReason; receiptIds: number[]; errors?: string[]; message?: string };

/** Quick off-peak + safety gate check before loading H2 pending work or issuing a turn. */
export async function checkHarnessH2Gate(opts: HarnessH2CallOptions = {}): Promise<
  | { ok: true; nowMs: number; date: string; budgetRaw: number; budgetCny: number }
  | { ok: false; reason: HarnessH2DeferReason; message?: string }
> {
  if (!usesHarnessPipeline()) return { ok: false, reason: "disabled" };
  const env = opts.env ?? process.env;
  const modelsOn = opts.env ? opts.env.MODEL_CALLS_ENABLED === "true" : config.modelCallsEnabled && process.env.MODEL_CALLS_ENABLED !== "false";
  if (!modelsOn) return { ok: false, reason: "model_calls_disabled" };
  if (opts.signal?.aborted || shutdownSignal.signal.aborted) return { ok: false, reason: "shutdown" };
  const parsed = parseHarnessBatchConfig(env);
  if (!parsed.ok) return { ok: false, reason: "invalid_config", message: parsed.errors.join("；") };
  const stopLoss = await getHarnessStopLoss();
  if (stopLoss?.active) return { ok: false, reason: "stop_loss_paused", message: stopLoss.message };
  const nowMs = (opts.now ?? Date.now)();
  const gate = evaluateOffPeakGate(nowMs, DEFAULT_PEAK_SAFETY_MARGIN_MS);
  if (!gate.allowed) return { ok: false, reason: "peak_hours" };
  const date = beijingDate(nowMs);
  const daily = await getHarnessDailyBudget(date);
  if (daily.rawTokens >= parsed.config.budgetRaw || daily.estimatedCostCny >= parsed.config.budgetCny) {
    return { ok: false, reason: "daily_budget_exhausted" };
  }
  return { ok: true, nowMs, date, budgetRaw: parsed.config.budgetRaw, budgetCny: parsed.config.budgetCny };
}

function extractToolPayload(
  res: ChatTurnResult,
  toolName: string,
): { ok: true; args: Record<string, unknown>; toolCallId?: string } | { ok: false; message: string; toolCallId?: string } {
  const matchedCall = res.toolCalls.find((c) => c.function.name === toolName);
  if (matchedCall) {
    const parsed = parseToolArguments(matchedCall.function.arguments);
    if (!parsed.ok) return { ok: false, message: parsed.message, toolCallId: matchedCall.id };
    return { ok: true, args: parsed.args, toolCallId: matchedCall.id };
  }
  if (res.content.trim()) {
    try {
      const obj = extractJson(res.content);
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        const rec = obj as Record<string, unknown>;
        if (rec.tool === toolName && rec.arguments && typeof rec.arguments === "object" && !Array.isArray(rec.arguments)) {
          return { ok: true, args: rec.arguments as Record<string, unknown> };
        }
        return { ok: true, args: rec };
      }
    } catch {
      // Fall through to missing tool call error below.
    }
  }
  return { ok: false, message: `必须调用工具 ${toolName} 提交合法 JSON 对象参数` };
}

/**
 * Runs a bounded single-path H2 tool-calling session with peak gating, shared daily budget
 * accounting, fail-closed missing-usage stop-loss, and deterministic schema/content validation.
 */
export async function runHarnessH2Session<T>(params: HarnessH2SessionParams<T>): Promise<HarnessH2SessionResult<T>> {
  const toolName = params.tool.function.name;
  const maxRepairs = Math.max(0, params.maxRepairs ?? 2);
  const callTurn = params.callTurn ?? ((opts: ChatTurnOptions) => chatTurn(opts));
  const nowFn = params.now ?? Date.now;
  const receiptIds: number[] = [];
  const messages: ChatMessage[] = [
    { role: "system", content: params.system },
    { role: "user", content: params.user },
  ];

  let resolvedModel: string | null = params.model ?? null;

  for (let attempt = 0; attempt <= maxRepairs; attempt += 1) {
    const gate = await checkHarnessH2Gate(params);
    if (!gate.ok) {
      return { ok: false, reason: gate.reason, receiptIds: normalizeReceiptIds(receiptIds), ...(gate.message ? { message: gate.message } : {}) };
    }
    if (resolvedModel === null) {
      resolvedModel = await modelFor("harness");
    }

    const turnOpts: ChatTurnOptions = {
      model: resolvedModel,
      purpose: params.purpose,
      subject: attempt === 0 ? `${params.subjectBase}:turn:1` : `${params.subjectBase}:repair:${attempt}`,
      promptVersion: params.promptVersion,
      messages: [...messages],
      tools: [params.tool],
      temperature: params.temperature ?? 0,
      maxTokens: params.maxTokens ?? 1200,
      omitReasoningHeadroom: true,
      extra: { ...HARNESS_REQUEST_EXTRA },
      timeoutMs: params.timeoutMs ?? 60_000,
      json: false,
    };

    const callStartedMs = nowFn();
    let res: ChatTurnResult;
    try {
      res = await callTurn(turnOpts);
    } catch (error) {
      const msg = sanitizeHarnessError(error instanceof Error ? error.message : String(error));
      if (error instanceof CircuitOpenError) {
        return { ok: false, reason: "circuit_open", receiptIds: normalizeReceiptIds(receiptIds), message: msg };
      }
      if (error instanceof ProviderRejectedError) {
        // Saved moderation refusals are replayed for identical input. Settle only this item.
        if (isContentFilter(error)) {
          return { ok: false, reason: "content_filtered", receiptIds: normalizeReceiptIds(receiptIds), message: msg };
        }
        if (error.status === 401 || error.status === 403) {
          await tripHarnessStopLoss({ reason: "auth_failed", message: msg, runId: null, slot: params.purpose, at: new Date(nowFn()).toISOString(), receiptIds });
          return { ok: false, reason: "auth_failed", receiptIds: normalizeReceiptIds(receiptIds), message: msg };
        }
        if (error.accessRefused) {
          await tripHarnessStopLoss({ reason: "quota_exhausted", message: msg, runId: null, slot: params.purpose, at: new Date(nowFn()).toISOString(), receiptIds });
          return { ok: false, reason: "quota_exhausted", receiptIds: normalizeReceiptIds(receiptIds), message: msg };
        }
        return { ok: false, reason: "outage", receiptIds: normalizeReceiptIds(receiptIds), message: msg };
      }
      const kind = failureKind(error);
      if (kind === "unknown") return { ok: false, reason: "unknown_receipt", receiptIds: normalizeReceiptIds(receiptIds), message: msg };
      if (kind === "off") return { ok: false, reason: "model_calls_disabled", receiptIds: normalizeReceiptIds(receiptIds), message: msg };
      if (kind === "budget") return { ok: false, reason: "daily_budget_exhausted", receiptIds: normalizeReceiptIds(receiptIds), message: msg };
      if (kind === "unusable") return { ok: false, reason: "unusable_output", receiptIds: normalizeReceiptIds(receiptIds), message: msg };
      return { ok: false, reason: "outage", receiptIds: normalizeReceiptIds(receiptIds), message: msg };
    }

    receiptIds.push(res.receiptId);

    if (!res.reused) {
      const usageCheck = validateUsage(res.usage);
      const usageDate = beijingDate(callStartedMs);
      if (!usageCheck.ok) {
        const conservative = estimateConservativeUsage(turnOpts);
        const conservativeCost = estimateCostCny(conservative, true);
        await recordHarnessBudgetUsage(
          usageDate,
          {
            rawTokens: conservative.promptTokens + conservative.completionTokens,
            estimatedCostCny: conservativeCost,
            incrementRuns: false,
          },
          nowFn(),
        );
        const msg = `${params.purpose} missing/invalid usage (${usageCheck.reason}); conservative upper bound billed and stop-loss tripped`;
        await tripHarnessStopLoss({
          reason: "missing_usage",
          message: msg,
          runId: null,
          slot: params.purpose,
          at: new Date(nowFn()).toISOString(),
          receiptIds,
        });
        return { ok: false, reason: "missing_usage", receiptIds: normalizeReceiptIds(receiptIds), message: msg };
      }
      const peak = evaluatePeakWindow(callStartedMs).peak;
      await recordHarnessBudgetUsage(
        usageDate,
        {
          rawTokens: usageCheck.usage.promptTokens + usageCheck.usage.completionTokens,
          estimatedCostCny: estimateCostCny(usageCheck.usage, peak),
          incrementRuns: false,
        },
        nowFn(),
      );
    }

    const extracted = extractToolPayload(res, toolName);
    let errors: string[];
    if (extracted.ok) {
      const checked = params.validate(extracted.args);
      if (checked.ok) {
        return { ok: true, value: checked.value, model: res.model, receiptIds: normalizeReceiptIds(receiptIds) };
      }
      errors = checked.errors;
    } else {
      errors = [extracted.message];
    }

    if (attempt >= maxRepairs) {
      return { ok: false, reason: "validation_exhausted", receiptIds: normalizeReceiptIds(receiptIds), errors };
    }

    messages.push(res.message);
    const feedback = `校验失败，请修正后重新调用 ${toolName}（不要输出解释）：\n- ${errors.slice(0, 8).join("\n- ")}`;
    if (extracted.toolCallId) {
      messages.push({ role: "tool", tool_call_id: extracted.toolCallId, name: toolName, content: feedback });
    } else {
      messages.push({ role: "user", content: feedback });
    }
  }

  return { ok: false, reason: "validation_exhausted", receiptIds: normalizeReceiptIds(receiptIds) };
}

// Bounded atomic pending queues persisted in existing `settings` (zero DB migration).

const MAX_PENDING_ITEMS = 200;

export async function readHarnessPendingQueue<T>(settingKey: string): Promise<T[]> {
  const [row] = await sql<{ value: T[] }[]>`SELECT value FROM settings WHERE key = ${settingKey}`;
  return Array.isArray(row?.value) ? row.value : [];
}

export async function upsertHarnessPendingItem<T extends { queuedAt: string }>(
  settingKey: string,
  item: T,
  sameKey: (existing: T) => boolean,
  maxAgeMs = 7 * 86_400_000,
): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${settingKey}))`;
    const [row] = await tx<{ value: T[] }[]>`SELECT value FROM settings WHERE key = ${settingKey} FOR UPDATE`;
    const existing = Array.isArray(row?.value) ? row.value : [];
    const cutoff = Date.now() - maxAgeMs;
    const kept = existing.filter((entry) => {
      if (sameKey(entry)) return false;
      const t = Date.parse(entry.queuedAt);
      return Number.isFinite(t) && t >= cutoff;
    });
    const next = [...kept, item].slice(-MAX_PENDING_ITEMS);
    await tx`
      INSERT INTO settings (key, value, updated_by)
      VALUES (${settingKey}, ${tx.json(next as never)}, 'harness.h2')
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`;
  });
}

export async function removeHarnessPendingItem<T>(
  settingKey: string,
  match: (existing: T) => boolean,
): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${settingKey}))`;
    const [row] = await tx<{ value: T[] }[]>`SELECT value FROM settings WHERE key = ${settingKey} FOR UPDATE`;
    const existing = Array.isArray(row?.value) ? row.value : [];
    const next = existing.filter((entry) => !match(entry));
    if (next.length === existing.length) return;
    if (next.length === 0) {
      await tx`DELETE FROM settings WHERE key = ${settingKey}`;
    } else {
      await tx`
        UPDATE settings SET value = ${tx.json(next as never)}, updated_by = 'harness.h2', updated_at = now()
        WHERE key = ${settingKey}`;
    }
  });
}
