// Scheduled worker execution for the analysis-stage editor harness (PR B, item:134).
// Reuses existing `settings`, `job_runs`, `calendar.ts`, and `withHarnessLock`; zero new queues or tables.
import { addDays, beijingAt, beijingDate, beijingTime } from "@gamesnews/contracts/time";
import { audit } from "../../audit.ts";
import { config, parseHarnessBatchConfig, type HarnessBatchMode } from "../../config.ts";
import { sql } from "../../db.ts";
import { shutdownSignal } from "../../lib/shutdown.ts";
import { pipelineEngine } from "../engine.ts";
import { HARNESS_PENDING_DIGEST_SETTING, processPendingHarnessDigests } from "../../events/harness-digest.ts";
import { HARNESS_PENDING_REGROUP_SETTING, processPendingHarnessRegroups } from "../../events/harness-group.ts";
import { backfillPendingHarnessReports } from "../../reports/compose.ts";
import { HARNESS_PENDING_REPORT_SETTING } from "../../reports/harness-report.ts";
import { evaluateOffPeakGate, evaluatePeakWindow, type PeakDayKind, type PeakWindowStatus } from "./calendar.ts";
import { normalizeReceiptIds } from "./commit.ts";
import {
  defaultCheckpointPath,
  hasHarnessMaterial,
  HarnessLockLostError,
  HarnessRunLockedError,
  NORMAL_STOP_REASONS,
  runHarness,
  withHarnessLock,
  type HarnessCounts,
  type HarnessDeps,
  type HarnessUsageSummary,
} from "./runner.ts";
import { HARNESS_PROMPT_VERSION } from "./tools.ts";

export const HARNESS_SCHEDULE_NAME = "content.harness";
export const HARNESS_IDLE_CRON = "*/5 * * * *";
/** Morning slot 06:15 (before 08:00 daily edition), evening slot 19:15 (after 18:00 peak). */
export const HARNESS_TWICE_CRON = "15 6,19 * * *";
/** Strictly below 3600s; 25m soft batch deadline leaves 5m for in-flight turn timeout + cleanup. */
export const HARNESS_QUEUE_EXPIRE_SECONDS = 1800;
export const DEFAULT_BATCH_DURATION_LIMIT_MS = 1500_000;

export const HARNESS_BUDGET_SETTING = "harness.schedule.budget";
export const HARNESS_SLOTS_SETTING = "harness.schedule.slots";
export const HARNESS_STOP_LOSS_SETTING = "harness.schedule.stop_loss";
export const HARNESS_STATE_SETTING = "harness.schedule.state";

const RETENTION_DAYS = 30;
const SLOT_GRACE_MS = 75 * 60_000; // 06:15–07:30 or 19:15–20:30 Beijing

export interface TwiceSlotInfo {
  date: string;
  slot: "morning" | "evening";
  slotKey: string;
}

export interface HarnessDailyBudget {
  date: string;
  rawTokens: number;
  estimatedCostCny: number;
  processed: number;
  runs: number;
  updatedAt: string;
}

export interface HarnessStopLossState {
  active: boolean;
  reason: string;
  message: string;
  runId: string | null;
  slot: string | null;
  at: string;
  receiptIds: number[];
}

export interface HarnessScheduleState {
  lastRunAt: string | null;
  lastMode: HarnessBatchMode | null;
  lastSlot: string | null;
  lastStopReason: string | null;
  lastProgressAt: string | null;
  unknownYear: number | null;
  zeroProgressWindows: string[];
}

export interface HarnessJobUsage {
  calls: number;
  reusedCalls: number;
  missingUsageCalls: number;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  reasoningTokens: number;
  rawTokens: number;
  estimatedCostCny: number;
  peakCalls: number;
  offPeakCalls: number;
  overallCacheHitRate: number;
  fixedPrefixTokens: number | null;
  fixedPrefixCacheHitRate: number;
  firstPassRate: number;
}

export interface HarnessPeakWindowSummary {
  date: string;
  dayKind: PeakDayKind;
  peak: boolean;
  unknownYear: boolean;
}

export interface HarnessH2Summary {
  pendingReportsBefore: number;
  pendingRegroupsBefore: number;
  pendingDigestsBefore: number;
  reportsBackfilled: number;
  regroupsProcessed: number;
  digestsProcessed: number;
  pendingReportsAfter: number;
  pendingRegroupsAfter: number;
  pendingDigestsAfter: number;
}

export interface HarnessJobSummary {
  runId: string | null;
  mode: string;
  slot: string | null;
  engine: string;
  promptVersion: string;
  stopReason: string;
  counts: HarnessCounts;
  receiptIds: number[];
  usage: HarnessJobUsage;
  dailyBudget?: { date: string; rawTokens: number; estimatedCostCny: number; limitRaw: number; limitCny: number };
  peakWindow?: HarnessPeakWindowSummary;
  h2?: HarnessH2Summary;
  message?: string;
}

function toPeakSummary(status: PeakWindowStatus): HarnessPeakWindowSummary {
  return {
    date: status.date,
    dayKind: status.dayKind,
    peak: status.peak,
    unknownYear: status.unknownYear,
  };
}

export class HarnessBatchError extends Error {
  readonly detail: HarnessJobSummary;
  constructor(message: string, detail: HarnessJobSummary) {
    super(sanitizeHarnessError(message));
    this.detail = detail;
  }
}

function zeroCounts(): HarnessCounts {
  return { processed: 0, skipped: 0, failed: 0, blocked: 0, filtered: 0, repairs: 0, borderlineRescores: 0, jsonRepairedArguments: 0 };
}

function zeroUsage(): HarnessJobUsage {
  return {
    calls: 0, reusedCalls: 0, missingUsageCalls: 0, promptTokens: 0, completionTokens: 0,
    cachedTokens: 0, reasoningTokens: 0, rawTokens: 0, estimatedCostCny: 0,
    peakCalls: 0, offPeakCalls: 0, overallCacheHitRate: 0,
    fixedPrefixTokens: null, fixedPrefixCacheHitRate: 0, firstPassRate: 0,
  };
}

/** Strips bearer tokens, API keys, and URL credentials from persisted error strings. */
export function sanitizeHarnessError(message: string): string {
  return String(message ?? "")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[REDACTED_KEY]")
    .replace(/((?:api[_-]?key|token|secret|password)\s*[=:]\s*)["']?[^\s"'&,;]+["']?/gi, "$1[REDACTED]")
    .replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+:[^/\s@]+@)/gi, "$1[REDACTED]@")
    .slice(0, 300);
}

/**
 * Returns the active `twice` slot for `ms` (Beijing time), or null outside the allowed execution
 * windows ([06:15, 07:30) and [19:15, 20:30)). Applies identically on weekends and statutory holidays;
 * restarts outside a window never backfill a missed slot.
 */
export function twiceSlotFor(ms: number): TwiceSlotInfo | null {
  const date = beijingDate(ms);
  const morningStart = beijingAt(date, "06:15").getTime();
  if (ms >= morningStart && ms < morningStart + SLOT_GRACE_MS) {
    return { date, slot: "morning", slotKey: `${date}:morning` };
  }
  const eveningStart = beijingAt(date, "19:15").getTime();
  if (ms >= eveningStart && ms < eveningStart + SLOT_GRACE_MS) {
    return { date, slot: "evening", slotKey: `${date}:evening` };
  }
  return null;
}

/**
 * Identifies the current Beijing off-peak window for zero-progress tracking, or null inside peak hours.
 * Peak-enforced days split into 00:00–09:00 / 12:00–14:00 / 18:00–24:00; non-peak days use the same
 * three time segments (00:00–09:00 / 09:00–14:00 / 14:00–24:00) so prolonged stalls alert reliably.
 */
export function offPeakWindowId(ms: number): string | null {
  const status = evaluatePeakWindow(ms);
  if (status.peak) return null;
  const hhmm = beijingTime(ms);
  if (hhmm < "09:00") return `${status.date}:offpeak-1`;
  if (hhmm < "14:00") return `${status.date}:offpeak-2`;
  return `${status.date}:offpeak-3`;
}

/** Counts distinct completed off-peak windows strictly between `fromMs` and `toMs` (capped for alert scans). */
export function completedOffPeakWindowsBetween(fromMs: number, toMs: number, maxCount = 3): number {
  if (!(toMs > fromMs)) return 0;
  const seen = new Set<string>();
  const stepMs = 30 * 60_000;
  const current = offPeakWindowId(toMs);
  for (let t = fromMs; t < toMs; t += stepMs) {
    const id = offPeakWindowId(t);
    if (id && id !== current) {
      seen.add(id);
      if (seen.size >= maxCount) break;
    }
  }
  return seen.size;
}

export function buildSanitizedJobSummary(input: {
  runId: string | null;
  mode: string;
  slot: string | null;
  engine: string;
  promptVersion: string;
  stopReason: string;
  counts?: HarnessCounts;
  receiptIds?: readonly unknown[];
  usage?: HarnessUsageSummary | HarnessJobUsage;
  dailyBudget?: HarnessJobSummary["dailyBudget"];
  peakWindow?: HarnessPeakWindowSummary;
  h2?: HarnessH2Summary;
  message?: string;
}): HarnessJobSummary {
  const u = input.usage;
  const usage: HarnessJobUsage = u
    ? {
        calls: u.calls,
        reusedCalls: u.reusedCalls,
        missingUsageCalls: u.missingUsageCalls,
        promptTokens: u.promptTokens,
        completionTokens: u.completionTokens,
        cachedTokens: u.cachedTokens,
        reasoningTokens: u.reasoningTokens,
        rawTokens: u.rawTokens,
        estimatedCostCny: u.estimatedCostCny,
        peakCalls: u.peakCalls,
        offPeakCalls: u.offPeakCalls,
        overallCacheHitRate: "overallCacheHitRate" in u ? u.overallCacheHitRate : 0,
        fixedPrefixTokens: u.fixedPrefixTokens,
        fixedPrefixCacheHitRate: u.fixedPrefixCacheHitRate,
        firstPassRate: u.firstPassRate,
      }
    : zeroUsage();
  return {
    runId: input.runId,
    mode: input.mode,
    slot: input.slot,
    engine: input.engine,
    promptVersion: input.promptVersion,
    stopReason: input.stopReason,
    counts: input.counts ? { ...input.counts } : zeroCounts(),
    receiptIds: normalizeReceiptIds(input.receiptIds),
    usage,
    ...(input.dailyBudget ? { dailyBudget: { ...input.dailyBudget } } : {}),
    ...(input.peakWindow ? { peakWindow: { ...input.peakWindow } } : {}),
    ...(input.h2 ? { h2: { ...input.h2 } } : {}),
    ...(input.message ? { message: sanitizeHarnessError(input.message) } : {}),
  };
}

async function readSetting<T>(key: string): Promise<T | null> {
  const [row] = await sql<{ value: T }[]>`SELECT value FROM settings WHERE key = ${key}`;
  return row?.value ?? null;
}

async function countPendingQueue(settingKey: string): Promise<number> {
  const queue = await readSetting<unknown[]>(settingKey);
  return Array.isArray(queue) ? queue.length : 0;
}

async function writeSetting(key: string, value: unknown, updatedBy = "harness.schedule"): Promise<void> {
  await sql`
    INSERT INTO settings (key, value, updated_by)
    VALUES (${key}, ${sql.json(value as never)}, ${updatedBy})
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`;
}

export async function getHarnessDailyBudget(date: string): Promise<HarnessDailyBudget> {
  const stored = await readSetting<Record<string, HarnessDailyBudget>>(HARNESS_BUDGET_SETTING);
  const existing = stored?.[date];
  if (existing && typeof existing.rawTokens === "number" && typeof existing.estimatedCostCny === "number") {
    return existing;
  }
  return { date, rawTokens: 0, estimatedCostCny: 0, processed: 0, runs: 0, updatedAt: new Date(0).toISOString() };
}

/**
 * Atomically adds token/cost usage into the shared Beijing natural-day budget ledger
 * (`settings['harness.schedule.budget']`). Serialized with an advisory transaction lock so
 * concurrent analysis / grouping / digest / report calls never lose updates.
 */
export async function recordHarnessBudgetUsage(
  date: string,
  delta: { rawTokens: number; estimatedCostCny: number; processed?: number; incrementRuns?: boolean },
  nowMs = Date.now(),
): Promise<HarnessDailyBudget> {
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${HARNESS_BUDGET_SETTING}))`;
    const [row] = await tx<{ value: Record<string, HarnessDailyBudget> }[]>`
      SELECT value FROM settings WHERE key = ${HARNESS_BUDGET_SETTING} FOR UPDATE`;
    const stored = row?.value ?? {};
    const cutoff = addDays(date, -RETENTION_DAYS);
    const pruned: Record<string, HarnessDailyBudget> = {};
    for (const [k, v] of Object.entries(stored)) {
      if (k >= cutoff) pruned[k] = v;
    }
    const prev = pruned[date] ?? { date, rawTokens: 0, estimatedCostCny: 0, processed: 0, runs: 0, updatedAt: "" };
    const next: HarnessDailyBudget = {
      date,
      rawTokens: prev.rawTokens + Math.max(0, delta.rawTokens),
      estimatedCostCny: prev.estimatedCostCny + Math.max(0, delta.estimatedCostCny),
      processed: prev.processed + Math.max(0, delta.processed ?? 0),
      runs: prev.runs + (delta.incrementRuns === false ? 0 : 1),
      updatedAt: new Date(nowMs).toISOString(),
    };
    pruned[date] = next;
    await tx`
      INSERT INTO settings (key, value, updated_by)
      VALUES (${HARNESS_BUDGET_SETTING}, ${tx.json(pruned as never)}, 'harness.schedule')
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`;
    return next;
  });
}

export async function getHarnessTwiceSlots(): Promise<Record<string, { at: string; runId: string | null }>> {
  return (await readSetting<Record<string, { at: string; runId: string | null }>>(HARNESS_SLOTS_SETTING)) ?? {};
}

async function claimTwiceSlot(slotKey: string, date: string, nowMs: number): Promise<void> {
  const stored = await getHarnessTwiceSlots();
  const cutoff = addDays(date, -RETENTION_DAYS);
  const pruned: Record<string, { at: string; runId: string | null }> = {};
  for (const [k, v] of Object.entries(stored)) {
    if (k.slice(0, 10) >= cutoff) pruned[k] = v;
  }
  pruned[slotKey] = { at: new Date(nowMs).toISOString(), runId: null };
  await writeSetting(HARNESS_SLOTS_SETTING, pruned);
}

export async function getHarnessStopLoss(): Promise<HarnessStopLossState | null> {
  const state = await readSetting<HarnessStopLossState>(HARNESS_STOP_LOSS_SETTING);
  return state?.active ? state : null;
}

export async function tripHarnessStopLoss(state: Omit<HarnessStopLossState, "active">): Promise<void> {
  await writeSetting(HARNESS_STOP_LOSS_SETTING, {
    active: true,
    ...state,
    message: sanitizeHarnessError(state.message),
    receiptIds: normalizeReceiptIds(state.receiptIds),
  });
}

/** Clears an active cross-batch stop-loss flag (operator/test recovery) and records an audit entry. */
export async function clearHarnessStopLoss(actor: string, reason: string): Promise<boolean> {
  const trimmed = reason.trim();
  if (!trimmed) throw new Error("reason is required");
  return sql.begin(async (tx) => {
    const [row] = await tx<{ value: HarnessStopLossState }[]>`SELECT value FROM settings WHERE key = ${HARNESS_STOP_LOSS_SETTING} FOR UPDATE`;
    const before = row?.value ?? null;
    if (!before?.active) return false;
    await tx`DELETE FROM settings WHERE key = ${HARNESS_STOP_LOSS_SETTING}`;
    await audit(actor, "harness.stop_loss.clear", `settings:${HARNESS_STOP_LOSS_SETTING}`, trimmed, before, null, { db: tx });
    return true;
  });
}

export async function getHarnessScheduleState(): Promise<HarnessScheduleState> {
  const stored = await readSetting<Partial<HarnessScheduleState>>(HARNESS_STATE_SETTING);
  return {
    lastRunAt: stored?.lastRunAt ?? null,
    lastMode: stored?.lastMode ?? null,
    lastSlot: stored?.lastSlot ?? null,
    lastStopReason: stored?.lastStopReason ?? null,
    lastProgressAt: stored?.lastProgressAt ?? null,
    unknownYear: typeof stored?.unknownYear === "number" ? stored.unknownYear : null,
    zeroProgressWindows: Array.isArray(stored?.zeroProgressWindows) ? stored.zeroProgressWindows.slice(-6) : [],
  };
}

/** Counts eligible editorial articles ready for harness analysis (excludes pending extraction, frozen, backed off, already analyzed). */
export async function countEligibleHarnessBacklog(nowMs = Date.now(), discoveredBeforeMs?: number): Promise<{ count: number; oldestMs: number | null }> {
  const cutoff = config.freezeArticlesBefore;
  const before = discoveredBeforeMs !== undefined ? new Date(discoveredBeforeMs) : null;
  const [row] = await sql<{ n: number; oldest: Date | null }[]>`
    SELECT count(*)::int AS n, min(a.discovered_at) AS oldest
    FROM articles a JOIN sources s ON s.id = a.source_id
    WHERE s.participation_mode = 'editorial'
      AND a.processing_state = 'new'
      AND ${hasHarnessMaterial()}
      AND (${cutoff}::timestamptz IS NULL OR a.created_at >= ${cutoff}::timestamptz)
      AND (${before}::timestamptz IS NULL OR a.discovered_at <= ${before}::timestamptz)
      AND (a.processing_retry_at IS NULL OR a.processing_retry_at <= ${new Date(nowMs)})
      AND NOT (
        a.body_status = 'pending'
        AND coalesce(a.body_text, '') = ''
        AND a.x_post IS NULL
      )
      AND NOT (
        a.body_status = 'pending'
        AND (s.kind IN ('x_search', 'web_list') OR (s.config->>'fetchPublicContent') = 'true' OR s.config ? 'detail')
      )
      AND NOT EXISTS (
        SELECT 1 FROM analyses an WHERE an.article_id = a.id AND an.input_revision = a.revision AND an.relevance IS NOT NULL
      )`;
  return { count: row?.n ?? 0, oldestMs: row?.oldest ? row.oldest.getTime() : null };
}

export interface RunHarnessScheduledOptions {
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  signal?: AbortSignal;
  checkpointPath?: string;
  batchDurationLimitMs?: number;
  runHarnessDeps?: HarnessDeps;
}

/**
 * Single cron invocation of the worker-managed harness batch loop (`content.harness`).
 * - Lock conflicts return `{ stopReason: "locked" }` (ok, never a fault).
 * - Invalid env config or abnormal stop-loss throws `HarnessBatchError` with a sanitized summary
 *   so `recordRun` persists `job_runs.detail` and marks `job_runs.status = 'failed'`.
 */
export async function runHarnessScheduled(opts: RunHarnessScheduledOptions = {}): Promise<HarnessJobSummary> {
  const env = opts.env ?? process.env;
  const nowFn = opts.now ?? Date.now;
  const signal = opts.signal ?? shutdownSignal.signal;
  const engine = pipelineEngine();
  const parsed = parseHarnessBatchConfig(env);

  if (engine !== "harness" || env.MODEL_CALLS_ENABLED !== "true") {
    return buildSanitizedJobSummary({
      runId: null,
      mode: parsed.ok ? parsed.config.mode : parsed.rawMode,
      slot: null,
      engine,
      promptVersion: HARNESS_PROMPT_VERSION,
      stopReason: "disabled",
    });
  }

  if (!parsed.ok) {
    const message = `Harness 批调度参数非法，已拒绝执行：${parsed.errors.join("；")}`;
    console.error(JSON.stringify({ level: "error", msg: "harness schedule invalid config", errors: parsed.errors }));
    throw new HarnessBatchError(message, buildSanitizedJobSummary({
      runId: null,
      mode: parsed.rawMode,
      slot: null,
      engine,
      promptVersion: HARNESS_PROMPT_VERSION,
      stopReason: "invalid_config",
      message,
    }));
  }

  const cfg = parsed.config;
  if (cfg.mode === "off") {
    return buildSanitizedJobSummary({
      runId: null,
      mode: "off",
      slot: null,
      engine,
      promptVersion: HARNESS_PROMPT_VERSION,
      stopReason: "disabled",
    });
  }

  if (signal.aborted) {
    return buildSanitizedJobSummary({
      runId: null,
      mode: cfg.mode,
      slot: null,
      engine,
      promptVersion: HARNESS_PROMPT_VERSION,
      stopReason: "shutdown",
    });
  }

  try {
    return await withHarnessLock(async (assertLockHeld) => {
      const startMs = nowFn();
      const today = beijingDate(startMs);
      const prevState = await getHarnessScheduleState();
      const peakStatus = evaluatePeakWindow(startMs);
      const nextUnknownYear = peakStatus.unknownYear ? peakStatus.year : null;

      const stopLoss = await getHarnessStopLoss();
      if (stopLoss) {
        return buildSanitizedJobSummary({
          runId: null,
          mode: cfg.mode,
          slot: null,
          engine,
          promptVersion: HARNESS_PROMPT_VERSION,
          stopReason: "stop_loss_paused",
          message: stopLoss.message,
        });
      }

      let slotKey: string | null = null;
      if (cfg.mode === "twice") {
        const slotInfo = twiceSlotFor(startMs);
        if (!slotInfo) {
          return buildSanitizedJobSummary({
            runId: null,
            mode: cfg.mode,
            slot: null,
            engine,
            promptVersion: HARNESS_PROMPT_VERSION,
            stopReason: "outside_twice_slot",
          });
        }
        slotKey = slotInfo.slotKey;
        const slots = await getHarnessTwiceSlots();
        if (slots[slotKey]) {
          return buildSanitizedJobSummary({
            runId: null,
            mode: cfg.mode,
            slot: slotKey,
            engine,
            promptVersion: HARNESS_PROMPT_VERSION,
            stopReason: "slot_already_used",
          });
        }
      }

      const gate = evaluateOffPeakGate(startMs);
      const peakWindow = toPeakSummary(gate.status);
      if (!gate.allowed) {
        await writeSetting(HARNESS_STATE_SETTING, { ...prevState, lastRunAt: new Date(startMs).toISOString(), lastMode: cfg.mode, lastSlot: slotKey, lastStopReason: "peak_hours", unknownYear: nextUnknownYear });
        if (prevState.lastStopReason !== "peak_hours" || cfg.mode === "twice") {
          console.info(JSON.stringify({
            level: "info",
            msg: "harness schedule skipped peak_hours",
            mode: cfg.mode,
            slot: slotKey,
            peakWindow,
          }));
        }
        return buildSanitizedJobSummary({
          runId: null,
          mode: cfg.mode,
          slot: slotKey,
          engine,
          promptVersion: HARNESS_PROMPT_VERSION,
          stopReason: "peak_hours",
          peakWindow,
        });
      }

      const daily = await getHarnessDailyBudget(today);
      const budgetInfo = () => ({
        date: today,
        rawTokens: daily.rawTokens,
        estimatedCostCny: daily.estimatedCostCny,
        limitRaw: cfg.budgetRaw,
        limitCny: cfg.budgetCny,
      });
      if (daily.rawTokens >= cfg.budgetRaw || daily.estimatedCostCny >= cfg.budgetCny) {
        await writeSetting(HARNESS_STATE_SETTING, { ...prevState, lastRunAt: new Date(startMs).toISOString(), lastMode: cfg.mode, lastSlot: slotKey, lastStopReason: "daily_budget_exhausted", unknownYear: nextUnknownYear });
        return buildSanitizedJobSummary({
          runId: null,
          mode: cfg.mode,
          slot: slotKey,
          engine,
          promptVersion: HARNESS_PROMPT_VERSION,
          stopReason: "daily_budget_exhausted",
          dailyBudget: budgetInfo(),
        });
      }
      if (daily.rawTokens >= cfg.budgetRaw * 0.8 || daily.estimatedCostCny >= cfg.budgetCny * 0.8) {
        await writeSetting(HARNESS_STATE_SETTING, { ...prevState, lastRunAt: new Date(startMs).toISOString(), lastMode: cfg.mode, lastSlot: slotKey, lastStopReason: "budget_soft_limit", unknownYear: nextUnknownYear });
        return buildSanitizedJobSummary({
          runId: null,
          mode: cfg.mode,
          slot: slotKey,
          engine,
          promptVersion: HARNESS_PROMPT_VERSION,
          stopReason: "budget_soft_limit",
          dailyBudget: budgetInfo(),
        });
      }

      if (cfg.mode === "twice" && slotKey) {
        // Claim before executing so crashes/restarts never backfill or repeat a slot.
        await claimTwiceSlot(slotKey, today, startMs);
      }

      const deadlineMs = startMs + (opts.batchDurationLimitMs ?? DEFAULT_BATCH_DURATION_LIMIT_MS);
      let report;
      try {
        report = await runHarness(
          {
            limit: cfg.limit,
            budgetRaw: cfg.budgetRaw,
            budgetCny: cfg.budgetCny,
            priorBudgetRaw: daily.rawTokens,
            priorBudgetCny: daily.estimatedCostCny,
            offPeak: true,
            rescoreBand: cfg.rescoreBand,
            signal,
            deadlineMs,
            checkpoint: opts.checkpointPath ?? defaultCheckpointPath(),
          },
          { ...opts.runHarnessDeps, now: nowFn, lockHeld: assertLockHeld },
        );
      } catch (error) {
        const reason = error instanceof HarnessLockLostError ? "lock_lost" : "run_error";
        const message = sanitizeHarnessError(error instanceof Error ? error.message : String(error));
        const summary = buildSanitizedJobSummary({
          runId: null,
          mode: cfg.mode,
          slot: slotKey,
          engine,
          promptVersion: HARNESS_PROMPT_VERSION,
          stopReason: reason,
          message,
          dailyBudget: budgetInfo(),
          peakWindow,
        });
        await tripHarnessStopLoss({ reason, message, runId: null, slot: slotKey, at: new Date(nowFn()).toISOString(), receiptIds: [] });
        await writeSetting(HARNESS_STATE_SETTING, { ...prevState, lastRunAt: new Date(nowFn()).toISOString(), lastMode: cfg.mode, lastSlot: slotKey, lastStopReason: reason, unknownYear: nextUnknownYear });
        throw new HarnessBatchError(message, summary);
      }

      const receiptIds = normalizeReceiptIds([
        ...report.articles.flatMap((a) => a.receiptIds ?? []),
        ...report.turns.map((t) => t.receiptId),
      ]);
      const updatedDaily = await recordHarnessBudgetUsage(
        today,
        {
          rawTokens: report.usage.rawTokens,
          estimatedCostCny: report.usage.estimatedCostCny,
          processed: report.counts.processed,
          incrementRuns: true,
        },
        nowFn(),
      );
      const madeProgress = report.counts.processed + report.counts.blocked + report.counts.skipped > 0;
      const windowId = offPeakWindowId(startMs);
      let zeroProgressWindows = prevState.zeroProgressWindows;
      if (madeProgress || report.stopReason === "queue_empty") {
        zeroProgressWindows = [];
      } else if (
        windowId
        && report.stopReason !== "shutdown"
        && report.stopReason !== "peak_hours"
        && report.stopReason !== "budget_soft_limit"
        && report.stopReason !== "budget_limit"
      ) {
        const backlog = await countEligibleHarnessBacklog(nowFn());
        if (backlog.count > 0 && !zeroProgressWindows.includes(windowId)) {
          zeroProgressWindows = [...zeroProgressWindows, windowId].slice(-6);
        }
      }

      const endIso = new Date(nowFn()).toISOString();
      await writeSetting(HARNESS_STATE_SETTING, {
        lastRunAt: endIso,
        lastMode: cfg.mode,
        lastSlot: slotKey,
        lastStopReason: report.stopReason,
        lastProgressAt: madeProgress ? endIso : prevState.lastProgressAt,
        unknownYear: nextUnknownYear,
        zeroProgressWindows,
      });

      const summary = buildSanitizedJobSummary({
        runId: report.runId,
        mode: cfg.mode,
        slot: slotKey,
        engine,
        promptVersion: report.promptVersion,
        stopReason: report.stopReason,
        counts: report.counts,
        receiptIds,
        usage: report.usage,
        dailyBudget: {
          date: today,
          rawTokens: updatedDaily.rawTokens,
          estimatedCostCny: updatedDaily.estimatedCostCny,
          limitRaw: cfg.budgetRaw,
          limitCny: cfg.budgetCny,
        },
        peakWindow,
        ...(report.stopMessage ? { message: report.stopMessage } : {}),
      });

      if (!NORMAL_STOP_REASONS.has(report.stopReason)) {
        const message = sanitizeHarnessError(report.stopMessage ?? `harness stopped abnormally: ${report.stopReason}`);
        await tripHarnessStopLoss({
          reason: report.stopReason,
          message,
          runId: report.runId,
          slot: slotKey,
          at: endIso,
          receiptIds,
        });
        throw new HarnessBatchError(message, summary);
      }

      if (!["peak_hours", "budget_limit", "budget_soft_limit", "shutdown", "batch_deadline"].includes(report.stopReason)) {
        try {
          const [pendingReportsBefore, pendingRegroupsBefore, pendingDigestsBefore] = await Promise.all([
            countPendingQueue(HARNESS_PENDING_REPORT_SETTING),
            countPendingQueue(HARNESS_PENDING_REGROUP_SETTING),
            countPendingQueue(HARNESS_PENDING_DIGEST_SETTING),
          ]);
          const reportRes = await backfillPendingHarnessReports({ now: nowFn, env });
          const regroupRes = await processPendingHarnessRegroups({ now: nowFn, env });
          const digestRes = await processPendingHarnessDigests({ now: nowFn, env });
          const [pendingReportsAfter, pendingRegroupsAfter, pendingDigestsAfter] = await Promise.all([
            countPendingQueue(HARNESS_PENDING_REPORT_SETTING),
            countPendingQueue(HARNESS_PENDING_REGROUP_SETTING),
            countPendingQueue(HARNESS_PENDING_DIGEST_SETTING),
          ]);
          const h2: HarnessH2Summary = {
            pendingReportsBefore,
            pendingRegroupsBefore,
            pendingDigestsBefore,
            reportsBackfilled: reportRes.backfilled,
            regroupsProcessed: regroupRes.settled,
            digestsProcessed: digestRes.updated,
            pendingReportsAfter,
            pendingRegroupsAfter,
            pendingDigestsAfter,
          };
          summary.h2 = h2;
          const hadH2Activity = pendingReportsBefore + pendingRegroupsBefore + pendingDigestsBefore > 0
            || reportRes.backfilled + regroupRes.settled + digestRes.updated > 0;
          if (hadH2Activity) {
            console.info(JSON.stringify({
              level: "info",
              msg: "harness h2 catch-up",
              mode: cfg.mode,
              slot: slotKey,
              peakWindow,
              h2,
              reports: reportRes,
              regroups: regroupRes,
              digests: digestRes,
            }));
          }
        } catch (error) {
          console.error(JSON.stringify({
            level: "warn",
            msg: "harness h2 catch-up failed",
            err: sanitizeHarnessError(error instanceof Error ? error.message : String(error)),
          }));
        }
      }

      return summary;
    });
  } catch (error) {
    if (error instanceof HarnessRunLockedError) {
      return buildSanitizedJobSummary({
        runId: null,
        mode: cfg.mode,
        slot: null,
        engine,
        promptVersion: HARNESS_PROMPT_VERSION,
        stopReason: "locked",
      });
    }
    throw error;
  }
}
