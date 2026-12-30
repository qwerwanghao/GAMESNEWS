// Analysis harness loop against a local provider stub: native tools and JSON protocol, receipts and
// per-request thinking disabled, repair limits and fallback A, context pruning, raw/billed budgets,
// off-peak gate, checkpoint/resume idempotency, skip/finish, failure without partial writes and alerts,
// content.analyze guard, and receipt identity including per-call extra.
import { Reply, stub, tag } from "./setup.ts";
process.env.GAMESNEWS_PIPELINE_ENGINE = "harness";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { closeDb, sql } from "@gamesnews/backend/db";
import { upsertMaterial } from "@gamesnews/backend/content/materials";
import { analyzeArticle } from "@gamesnews/backend/editorial/analyze";
import { rerun } from "@gamesnews/backend/admin/content";
import { collectFindings } from "@gamesnews/backend/operations/alerts";
import { getBoss, recordRun, stopBoss } from "@gamesnews/backend/jobs/queue";
import { processArticle, queueProcessing, requeueFailed, sweepUnprocessed } from "@gamesnews/backend/jobs/content";
import { HARNESS_PROMPT_VERSION, HARNESS_SYSTEM, HARNESS_TOOLS } from "@gamesnews/backend/editorial/harness/tools";
import { HarnessInvalidInputError, runHarness, type HarnessProtocol } from "@gamesnews/backend/editorial/harness/runner";
import { commitHarnessAnalysis, commitHarnessBlock } from "@gamesnews/backend/editorial/harness/commit";
import {
  HARNESS_BUDGET_SETTING,
  HARNESS_IDLE_CRON,
  HARNESS_SCHEDULE_NAME,
  HARNESS_SLOTS_SETTING,
  HARNESS_STATE_SETTING,
  HARNESS_STOP_LOSS_SETTING,
  HARNESS_TWICE_CRON,
  clearHarnessStopLoss,
  countEligibleHarnessBacklog,
  getHarnessDailyBudget,
  getHarnessStopLoss,
  runHarnessScheduled,
} from "@gamesnews/backend/editorial/harness/schedule";
import { chatJson, chatTurn, formatConnectFailure, HARNESS_TURN_PURPOSES, HarnessNonTurnCallError } from "@gamesnews/backend/providers/llm";
import { groupArticle } from "@gamesnews/backend/events/group";
import {
  HARNESS_PENDING_REGROUP_SETTING,
  processPendingHarnessRegroups,
} from "@gamesnews/backend/events/harness-group";
import {
  HARNESS_PENDING_DIGEST_SETTING,
  processPendingHarnessDigests,
} from "@gamesnews/backend/events/harness-digest";
import { consolidate, linkRelatedStories } from "@gamesnews/backend/events/consolidate";
import { composeStoryDigest } from "@gamesnews/backend/events/digest";
import { backfillPendingHarnessReports, composeDaily, composeMonthly, composeWeekly } from "@gamesnews/backend/reports/compose";
import { HARNESS_PENDING_REPORT_SETTING } from "@gamesnews/backend/reports/harness-report";
import { loadTimeline } from "@gamesnews/backend/publication/timeline";
import { loadPool } from "@gamesnews/backend/publication/pool";
import { publishArticle } from "@gamesnews/backend/publication/publish";
import { loadItemDetail } from "@gamesnews/backend/publication/detail";
import { loadStoryDetail } from "@gamesnews/backend/publication/stories";
import { loadReport } from "@gamesnews/backend/publication/reports";
import { ProviderRejectedError } from "@gamesnews/backend/providers/receipts";
import { CircuitOpenError } from "@gamesnews/backend/providers/circuit";
import { registerSchedules } from "../apps/worker/src/schedules.ts";
import { config } from "@gamesnews/backend/config";

const T = tag();
const SOURCE = `harness-source-${T}`;
const BODY = "星海远征今日公布发售日期，将于 2026 年 3 月 5 日发售，售价 30,222 日元。2 million 玩家预约。";
const OFFLINE_CLOCK = Date.parse("2026-12-24T00:30:00Z"); // Thursday 08:30 Beijing (off-peak)
const tmpRoot = mkdtempSync(path.join(tmpdir(), "gamesnews-harness-loop-"));

interface Meta { id: string; revision: number; marker: string }
const meta = new Map<string, Meta>();

interface Scenario {
  protocol?: HarnessProtocol;
  argsFor: (articleId: string, attempt: number) => Record<string, unknown>;
  skip?: (articleId: string) => boolean;
  finishReason?: string;
  usage?: (turn: number) => Record<string, unknown>;
  nextLimit?: number;
  onTurn?: (turn: number, body: Record<string, any>) => void;
  errorStatus?: { status: number; body: unknown };
  custom?: (ctx: { turn: number; body: Record<string, any>; lastToolName: string | null; toolResult: any; promptArticle: { id: string; revision: number } | null; messages: Array<{ role: string; content: unknown; tool_calls?: unknown[] }> }) => Action | undefined;
}

interface Action { tool?: string; arguments?: unknown; noTool?: boolean; content?: string; httpError?: { status: number; body: unknown } }

let scenario: Scenario | null = null;
let attempts = new Map<string, number>();
const requests: Array<{ body: Record<string, any> }> = [];

const defaultUsage = (turn: number) => ({
  prompt_tokens: 1000,
  completion_tokens: 100,
  total_tokens: 1100,
  prompt_tokens_details: { cached_tokens: turn === 1 ? 0 : 900 },
  completion_tokens_details: { reasoning_tokens: 0 },
});

function encode(action: Action, protocol: HarnessProtocol, turn: number, usage: Record<string, unknown>) {
  if (protocol === "json") {
    const content = action.noTool
      ? action.content ?? ""
      : action.content ?? JSON.stringify({ tool: action.tool, arguments: action.arguments ?? {} });
    return { id: `stub-${turn}`, model: "test-model", choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }], usage };
  }
  const message: Record<string, unknown> = { role: "assistant", content: action.noTool ? action.content ?? "" : null };
  if (!action.noTool) {
    message.tool_calls = [{
      id: `call_${turn}`, type: "function",
      function: { name: action.tool, arguments: typeof action.arguments === "string" ? action.arguments : JSON.stringify(action.arguments ?? {}) },
    }];
  }
  return { id: `stub-${turn}`, model: "test-model", choices: [{ message, finish_reason: action.noTool ? "stop" : "tool_calls" }], usage };
}

function handleArticle(articleId: string, revision: number, protocol: HarnessProtocol, turn: number, usage: Record<string, unknown>) {
  const attempt = attempts.get(articleId) ?? 0;
  attempts.set(articleId, attempt + 1);
  if (scenario?.skip?.(articleId)) {
    return encode({ tool: "skip_article", arguments: { articleId, revision, reason: "not_news", note: "测试跳过" } }, protocol, turn, usage);
  }
  const args = { ...(scenario?.argsFor(articleId, attempt) ?? {}) } as Record<string, unknown>;
  if (!("articleId" in args)) args.articleId = articleId;
  if (!("revision" in args)) args.revision = revision;
  return encode({ tool: "submit_analysis", arguments: args }, protocol, turn, usage);
}

const provider = await stub((_hit, req) => {
  const body = JSON.parse(req.body) as Record<string, any>;
  const turn = requests.length + 1;
  requests.push({ body });
  scenario?.onTurn?.(turn, body);
  if (scenario?.errorStatus) return new Reply(scenario.errorStatus.status, scenario.errorStatus.body);
  const protocol: HarnessProtocol = scenario?.protocol ?? "native";
  const usage = scenario?.usage ? scenario.usage(turn) : defaultUsage(turn);
  const messages = body.messages as Array<{ role: string; content: unknown; tool_calls?: Array<{ function?: { name?: string } }> }>;
  const last = messages[messages.length - 1];
  const lastContent = typeof last?.content === "string" ? last.content : "";
  let lastToolName: string | null = null;
  let toolResult: any = null;
  let promptArticle: { id: string; revision: number } | null = null;
  if (last?.role === "tool") {
    lastToolName = messages[messages.length - 2]?.tool_calls?.[0]?.function?.name ?? null;
    try { toolResult = JSON.parse(String(last.content)); } catch { toolResult = null; }
  } else if (last?.role === "user" && lastContent.startsWith("工具返回（")) {
    const m = /^工具返回（([^）]+)）：\n?([\s\S]*)$/.exec(lastContent);
    lastToolName = m?.[1] ?? null;
    try { toolResult = JSON.parse(m?.[2] ?? ""); } catch { toolResult = null; }
  } else if (last?.role === "user" && lastContent.includes("当前活动文章如下")) {
    const id = /"articleId":"([^"]+)"/.exec(lastContent)?.[1];
    const revision = /"revision":(\d+)/.exec(lastContent)?.[1];
    if (id && revision) promptArticle = { id, revision: Number(revision) };
  }
  if (scenario?.custom) {
    const action = scenario.custom({ turn, body, lastToolName, toolResult, promptArticle, messages });
    if (action) {
      if (action.httpError) return new Reply(action.httpError.status, action.httpError.body);
      return encode(action, protocol, turn, usage);
    }
  }
  if (toolResult) {
    if (lastToolName === "next_articles") {
      const article = toolResult.articles?.[0];
      if (article) return handleArticle(article.articleId, article.revision, protocol, turn, usage);
      return encode({ tool: "finish", arguments: { reason: scenario?.finishReason ?? "queue_empty" } }, protocol, turn, usage);
    }
    if (lastToolName === "submit_analysis") {
      if (toolResult.ok === false && toolResult.retryable && toolResult.activeArticleRemains) {
        return handleArticle(toolResult.articleId, toolResult.revision, protocol, turn, usage);
      }
      if (toolResult.ok === false && toolResult.failed) {
        return encode({ tool: "finish", arguments: { reason: scenario?.finishReason ?? "queue_empty" } }, protocol, turn, usage);
      }
    }
    if (lastToolName === "skip_article" && toolResult.ok) {
      return encode({ tool: "finish", arguments: { reason: scenario?.finishReason ?? "queue_empty" } }, protocol, turn, usage);
    }
  }
  if (promptArticle) return handleArticle(promptArticle.id, promptArticle.revision, protocol, turn, usage);
  if (last?.role === "user" && lastContent.includes("请调用 finish")) {
    return encode({ tool: "finish", arguments: { reason: scenario?.finishReason ?? "queue_empty" } }, protocol, turn, usage);
  }
  if (last?.role === "user" && lastContent.includes("上一次回复")) {
    return encode({ tool: "next_articles", arguments: { limit: 1 } }, protocol, turn, usage);
  }
  return encode({ tool: "next_articles", arguments: { limit: scenario?.nextLimit ?? 1 } }, protocol, turn, usage);
});

const useScenario = (next: Scenario) => {
  scenario = next;
  attempts = new Map();
  requests.length = 0;
};
const hits = () => provider.hits();
const checkpointFile = (name: string) => path.join(tmpRoot, `${name}.json`);
const offlineNow = () => OFFLINE_CLOCK;

function validArgs(articleId: string, revision: number, overrides: Record<string, unknown> = {}) {
  return {
    articleId,
    revision,
    scope: "single",
    fact: {
      title: "星海远征公布发售日期",
      titleEn: "Star Voyage announces release date",
      subject: "星海远征",
      action: "公布",
      object: "发售日期",
      occurredAt: "2026-03-05",
      evidence: "星海远征今日公布发售日期",
      conditions: [{ quote: "将于 2026 年 3 月 5 日发售" }],
    },
    itemType: "game_release",
    subtype: "新作公布",
    dimensions: { sig: 9, nov: 9, cred: 9, reson: 8, act: 9 },
    platforms: ["PC", "主机"],
    topics: ["跨平台"],
    subjects: [],
    authorRole: "observer",
    titleZh: "星海远征公布发售日期",
    summaryZh: "星海远征今日公布发售日期，将于 2026 年 3 月 5 日发售，售价约 3 万日元。",
    reasonZh: "发售日期明确，适合关注新作的玩家。",
    titleEn: "Star Voyage announces release date",
    summaryEn: "Star Voyage will launch on March 5, 2026 for about 30,000 yen.",
    reasonEn: "A confirmed release date useful for players following the game.",
    ...overrides,
  };
}

let seq = 0;
async function makeArticle(marker: string, extra: Record<string, unknown> = {}): Promise<string> {
  const id = (await upsertMaterial({
    sourceId: SOURCE, url: `https://example.com/${T}-${marker}-${++seq}`, title: extra.title ?? `星海远征公布发售日期 ${marker}`,
    bodyText: "bodyText" in extra ? extra.bodyText : `${BODY}\n\n补充记录 ${marker} ${T}`, bodyStatus: "ok", via: "fetch",
    publishedAt: new Date("2026-12-23T01:00:00Z"), ...extra,
  } as never)).articleId;
  meta.set(id, { id, revision: 1, marker });
  return id;
}

const row = async (id: string) =>
  (await sql<{
    origin: string; model: string | null; prompt_version: string | null; relevance: string; selected: boolean; score: string | null;
    title_zh: string; summary_zh: string; title_en: string | null; summary_en: string | null; reason_zh: string | null; reason_en: string | null;
    category: string | null; tags: string[]; subjects: string[]; receipt_ids: number[]; input_revision: number; output: Record<string, any>;
  }[]>`SELECT origin, model, prompt_version, relevance, selected, score, title_zh, summary_zh, title_en, summary_en, reason_zh, reason_en,
      category, tags, subjects, receipt_ids, input_revision, output FROM analyses WHERE article_id = ${id} ORDER BY id DESC LIMIT 1`)[0]!;
const state = async (id: string) => (await sql<{ processing_state: string; processing_error: string | null; revision: number }[]>`
  SELECT processing_state, processing_error, revision FROM articles WHERE id = ${id}`)[0]!;
const analysisCount = async (id: string) => (await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM analyses WHERE article_id = ${id}`)[0]!.n;

before(async () => {
  await getBoss();
  process.env.LLM_BASE_URL = `${provider.url}/v1`;
  process.env.LLM_API_KEY = "test-key";
  process.env.LLM_MODEL = "test-model";
  process.env.LLM_EXTRA_JSON = '{"thinking":{"type":"enabled"},"reasoning_effort":"low"}';
  process.env.LLM_REASONING_TOKENS = "4000";
  process.env.HARNESS_MODEL = "default";
  process.env.MODEL_CALLS_ENABLED = "true";
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at) VALUES
    (${SOURCE}, 'Harness test source', 'rss', 'T1', 'editorial', '2100-01-01')`;
});

after(async () => {
  await provider.close();
  await stopBoss();
  await closeDb();
  rmSync(tmpRoot, { recursive: true, force: true });
});

beforeEach(async () => {
  // Each test starts with no cached model answers, clean circuit state, and no leftover unprocessed
  // articles from an earlier test that stopped early; within-test reuse still works.
  await sql`DELETE FROM receipts`;
  await sql`DELETE FROM settings WHERE key LIKE 'model.circuit.%'`;
  await sql`UPDATE articles SET processing_state = 'skipped', processing_error = 'test cleanup' WHERE processing_state = 'new'`;
  scenario = null;
  attempts = new Map();
  requests.length = 0;
});

test("harness native tools: per-request thinking disabled, receipts/usage, commit and publish", async () => {
  await getBoss();
  const id = await makeArticle("native");
  useScenario({
    protocol: "native",
    argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision),
  });
  const before = hits();
  const report = await runHarness({
    articleIds: [id], limit: 5, checkpoint: checkpointFile("native"), model: "default",
  }, { now: offlineNow });
  assert.equal(report.stopReason, "queue_empty");
  assert.deepEqual(report.counts, { processed: 1, skipped: 0, failed: 0, blocked: 0, filtered: 0, repairs: 0, borderlineRescores: 0, jsonRepairedArguments: 0 });
  assert.equal(report.turns.length, 3, "next_articles, submit_analysis, finish");
  assert.equal(hits() - before, 3);

  const body = requests[0]!.body;
  assert.equal(body.model, "test-model");
  assert.equal(body.temperature, 0.2);
  assert.equal(body.max_tokens, 4096, "thinking disabled does not add LLM_REASONING_TOKENS=4000");
  assert.deepEqual(body.thinking, { type: "disabled" }, "per-request extra overrides LLM_EXTRA_JSON");
  assert.equal(body.reasoning_effort, "none");
  assert.equal(body.tools.length, HARNESS_TOOLS.length);
  assert.equal(body.response_format, undefined, "native tool calls do not force json_object");
  assert.equal(body.messages[0].role, "system");
  assert.equal(body.messages[0].content, HARNESS_SYSTEM);
  assert.ok(body.messages[0].content.length > 0 && requests[2]!.body.messages[0].content === body.messages[0].content, "fixed prefix stable");
  assert.equal(JSON.stringify(body).includes("test-key"), false);
  assert.equal(JSON.stringify(report).includes("test-key"), false);

  const r = await row(id);
  assert.equal(r.origin, "model");
  assert.equal(r.model, "default");
  assert.equal(r.prompt_version, HARNESS_PROMPT_VERSION);
  assert.equal(r.input_revision, 1);
  assert.equal(r.relevance, "pass");
  assert.equal(r.selected, true);
  assert.equal(Number(r.score), 88);
  assert.equal(r.title_zh, "星海远征公布发售日期");
  assert.equal(r.title_en, "Star Voyage announces release date");
  assert.equal(r.output.harness.protocol, "native");
  assert.equal(r.output.harness.repairsUsed, 0);
  assert.equal(r.output.harness.promptVersion, HARNESS_PROMPT_VERSION);
  assert.deepEqual(r.output.harness.dimensions, { sig: 9, nov: 9, cred: 9, reson: 8, act: 9 });
  assert.deepEqual(r.output.scores, [88]);
  assert.ok(r.tags.includes("新作公布"));
  assert.ok(r.receipt_ids.length >= 1);
  const [receipt] = await sql<{ id: number; purpose: string; subject: string; status: string; model: string; usage: Record<string, any>; request: Record<string, any>; latency: number | null }[]>`
    SELECT r.id, r.purpose, r.subject, r.status, r.model, r.usage, r.request, a.latency_ms AS latency
    FROM receipts r LEFT JOIN receipt_attempts a ON a.receipt_id = r.id
    WHERE r.id = ${Number(r.receipt_ids[0]!)} ORDER BY a.attempt DESC LIMIT 1`;
  assert.equal(receipt!.purpose, "harness_turn");
  assert.match(receipt!.subject, new RegExp(`^article:${id}@1:harness:turn:\\d+$`));
  assert.equal(receipt!.status, "completed");
  assert.equal(receipt!.model, "test-model");
  assert.equal(receipt!.request.promptVersion, HARNESS_PROMPT_VERSION);
  assert.equal(receipt!.usage.prompt_tokens_details.cached_tokens, 900, "submit call cached_tokens preserved as-is");
  assert.equal(receipt!.usage.completion_tokens_details.reasoning_tokens, 0);
  assert.ok((receipt!.latency ?? 0) >= 0);
  const allReceipts = await sql<{ usage: Record<string, any> }[]>`SELECT usage FROM receipts WHERE id = ANY(${r.receipt_ids.map(Number)})`;
  assert.ok(allReceipts.some((x) => (x.usage?.prompt_tokens_details?.cached_tokens ?? 0) > 0), "cached_tokens preserved as-is");

  assert.equal((await state(id)).processing_state, "analyzed");
  assert.equal((await sql`SELECT 1 FROM publications WHERE article_id = ${id} AND visibility = 'public'`).length, 1);
  assert.equal((await sql`SELECT 1 FROM pgboss.job WHERE name = 'events.group' AND data->>'articleId' = ${id}`).length, 1);

  assert.equal(report.usage.calls, 3);
  assert.equal(report.usage.promptTokens, 3000);
  assert.equal(report.usage.completionTokens, 300);
  assert.equal(report.usage.cachedTokens, 1800);
  assert.equal(report.usage.rawTokens, 3300);
  assert.equal(report.usage.reasoningTokens, 0);
  assert.ok(report.usage.cacheHitRate > 0.5);
  assert.equal(report.usage.overallCacheHitRate, report.usage.cacheHitRate);
  assert.equal(report.usage.fixedPrefixTokens, 900);
  assert.equal(report.usage.fixedPrefixCacheHitRate, 1);
  assert.equal(report.usage.firstPassAccepted, 1);
  assert.equal(report.usage.firstPassRate, 1);
  assert.equal(report.usage.borderlineRescores, 0);
  assert.equal(report.usage.rawTokensPerArticle, 3300);
  assert.equal(report.usage.rawTokensPerProcessed, 3300);
  assert.ok(report.usage.estimatedCostCny > 0);
  assert.ok(report.usage.latencyMs.p50 !== null && report.usage.latencyMs.p95 !== null);
  assert.deepEqual(report.turns.map((t) => t.finishReason), ["tool_calls", "tool_calls", "tool_calls"]);
  assert.deepEqual(report.turns[1]!.toolCalls, ["submit_analysis"]);
  assert.equal(report.turns[1]!.validation[0]?.ok, true);
});

test("harness JSON protocol fallback uses the same schema and validator", async () => {
  const id = await makeArticle("json");
  useScenario({
    protocol: "json",
    argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision),
  });
  const report = await runHarness({ articleIds: [id], limit: 5, checkpoint: checkpointFile("json"), model: "default", protocol: "json" }, { now: offlineNow });
  assert.equal(report.stopReason, "queue_empty");
  assert.equal(report.counts.processed, 1);
  assert.equal(report.turns.length, 3);
  const body = requests[0]!.body;
  assert.equal(body.tools, undefined, "JSON protocol sends no native tools");
  assert.deepEqual(body.response_format, { type: "json_object" });
  assert.ok(String(body.messages[0].content).includes("工具调用协议（JSON）"));
  assert.ok(String(body.messages[0].content).includes("submit_analysis"));
  assert.equal(body.max_tokens, 4096);
  const r = await row(id);
  assert.equal(r.output.harness.protocol, "json");
  assert.equal(r.title_zh, "星海远征公布发售日期");
  assert.equal(r.prompt_version, HARNESS_PROMPT_VERSION);
  const userToolMessage = requests[1]!.body.messages.find((m: any) => typeof m.content === "string" && m.content.startsWith("工具返回（next_articles）"));
  assert.ok(userToolMessage, "tool result returned as a JSON protocol message");
});

test("harness repair loop: 0/1/2 repairs succeed and over-limit fails without partial writes or alerts", async () => {
  const ids: string[] = [];
  for (let i = 0; i < 4; i += 1) ids.push(await makeArticle(`repair-${i}`));
  const badNumber = (articleId: string, revision: number, overrides: Record<string, unknown> = {}) => validArgs(articleId, revision, overrides);
  useScenario({
    protocol: "native",
    argsFor: (articleId, attempt) => {
      const revision = meta.get(articleId)!.revision;
      const which = meta.get(articleId)!.marker;
      if (which === "repair-0") return badNumber(articleId, revision);
      if (which === "repair-1") return attempt === 0 ? badNumber(articleId, revision, { summaryZh: "Star Voyage will launch on March 5." }) : badNumber(articleId, revision);
      if (which === "repair-2") {
        if (attempt === 0) return badNumber(articleId, revision, { summaryZh: "星海远征今日公布发售日期，售价 8 万日元。" });
        if (attempt === 1) return badNumber(articleId, revision, { summaryZh: "星海远征今日公布发售日期，售价 9 万日元。" });
        return badNumber(articleId, revision);
      }
      return badNumber(articleId, revision, { summaryZh: `星海远征今日公布发售日期，售价 ${7 + attempt} 万日元。` });
    },
  });
  const logs: string[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => { logs.push(args.map(String).join(" ")); };
  try {
    const report = await runHarness({ articleIds: ids, limit: 10, checkpoint: checkpointFile("repair"), model: "default" }, { now: offlineNow });
    assert.equal(report.stopReason, "queue_empty");
    assert.equal(report.counts.processed, 3);
    assert.equal(report.counts.failed, 1);
    assert.equal(report.counts.repairs, 5, "repair-1:1, repair-2:2, repair-3:2 (final failure not a repair turn)");
    assert.equal((await row(ids[0]!)).output.harness.repairsUsed, 0);
    assert.equal((await row(ids[1]!)).output.harness.repairsUsed, 1);
    assert.equal((await row(ids[2]!)).output.harness.repairsUsed, 2);
    const a1 = await row(ids[1]!);
    assert.equal(a1.receipt_ids.length, 2, "initial failed submit + successful repair are both recorded");
    const failed = ids[3]!;
    assert.equal(await analysisCount(failed), 0, "failed article writes no partial analysis");
    assert.equal((await sql`SELECT 1 FROM publications WHERE article_id = ${failed}`).length, 0, "failed article is not published");
    const st = await state(failed);
    assert.equal(st.processing_state, "failed");
    assert.match(st.processing_error ?? "", /^harness:/);
    assert.ok(logs.some((line) => line.includes("harness article failed") && line.includes(failed)), "structured warn log");

    const findings = await collectFindings(Date.now());
    const finding = findings.find((f) => f.key === "analysis.harnessFailed");
    assert.ok(finding, "failed harness article raises a finding");
    assert.equal(finding.level, "later");
    assert.ok(finding.detail?.includes(failed));
  } finally {
    console.error = originalError;
  }
});

test("harness context pruning keeps the fixed prefix + next article/status and paired tool messages", async () => {
  const a = await makeArticle("prune-one");
  const b = await makeArticle("prune-two");
  useScenario({
    protocol: "native",
    argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision),
  });
  const report = await runHarness({ articleIds: [a, b], limit: 5, checkpoint: checkpointFile("prune"), model: "default" }, { now: offlineNow });
  assert.equal(report.counts.processed, 2);
  assert.equal(report.stopReason, "queue_empty");
  const requestMessages = requests.map((r) => r.body.messages as Array<{ role: string; content: unknown; tool_calls?: Array<{ id: string }>; tool_call_id?: string }>);
  // request 1: next_articles; request 2: submit a; request 3: submit b after pruning; request 4: finish.
  assert.equal(requests.length, 4);
  const third = requestMessages[2]!;
  assert.equal(third[0]!.role, "system");
  assert.equal(third[0]!.content, HARNESS_SYSTEM);
  assert.equal(third[1]!.role, "user");
  assert.equal(third.length, 3, "old article and repair history are dropped");
  assert.equal(third[2]!.role, "user");
  assert.ok(String(third[2]!.content).includes('"articleId":"' + b + '"'));
  assert.ok(!JSON.stringify(third).includes(`"articleId":"${a}"`), "first article payload is gone");
  assert.ok(!JSON.stringify(third).includes("补充记录 prune-one"));
  const fourth = requestMessages[3]!;
  assert.equal(fourth.length, 3);
  assert.ok(!JSON.stringify(fourth).includes("补充记录 prune-one"));
  assert.ok(!JSON.stringify(fourth).includes("补充记录 prune-two"), "last article body dropped before finish");
  // Every assistant tool_call kept in a request has its tool result paired.
  for (const messages of requestMessages) {
    for (let i = 0; i < messages.length; i += 1) {
      if (messages[i]!.role === "assistant" && messages[i]!.tool_calls?.length) {
        for (const call of messages[i]!.tool_calls!) {
          assert.ok(messages.slice(i + 1).some((m) => m.role === "tool" && m.tool_call_id === call.id), `missing tool result for ${call.id}`);
        }
      }
    }
  }
});

test("harness budgets: raw soft/hard and estimated CNY limits stop taking new articles or calling", async () => {
  const softId = await makeArticle("budget-soft");
  useScenario({
    protocol: "native",
    argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision),
    usage: () => ({ prompt_tokens: 5000, completion_tokens: 1000, prompt_tokens_details: { cached_tokens: 4000 }, completion_tokens_details: { reasoning_tokens: 0 } }),
  });
  const soft = await runHarness({ articleIds: [softId], limit: 5, budgetRaw: 15_000, checkpoint: checkpointFile("budget-soft"), model: "default" }, { now: offlineNow });
  assert.equal(soft.stopReason, "budget_soft_limit");
  assert.equal(soft.counts.processed, 1, "current article completes at the soft cap; next article is not taken");
  assert.equal(soft.turns.length, 2, "next_articles + submit; no finish call after soft stop");
  assert.equal(soft.usage.rawTokens, 12_000);
  assert.ok(soft.usage.estimatedCostCny > 0);

  await sql`DELETE FROM receipts`;
  const hardId = await makeArticle("budget-hard");
  useScenario({
    protocol: "native",
    argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision),
    usage: () => ({ prompt_tokens: 5000, completion_tokens: 1000, prompt_tokens_details: { cached_tokens: 4000 }, completion_tokens_details: { reasoning_tokens: 0 } }),
  });
  const hard = await runHarness({ articleIds: [hardId], limit: 5, budgetRaw: 5000, checkpoint: checkpointFile("budget-hard"), model: "default" }, { now: offlineNow });
  assert.equal(hard.stopReason, "budget_limit");
  assert.equal(hard.turns.length, 1, "hard cap stops before the next model call");
  assert.equal(hard.counts.processed, 0);
  assert.equal(await analysisCount(hardId), 0);
  assert.equal((await state(hardId)).processing_state, "new");

  await sql`DELETE FROM receipts`;
  const cnyId = await makeArticle("budget-cny");
  useScenario({
    protocol: "native",
    argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision),
    usage: () => ({ prompt_tokens: 5000, completion_tokens: 1000, prompt_tokens_details: { cached_tokens: 4000 }, completion_tokens_details: { reasoning_tokens: 0 } }),
  });
  const cny = await runHarness({ articleIds: [cnyId], limit: 5, budgetCny: 0.003, checkpoint: checkpointFile("budget-cny"), model: "default" }, { now: offlineNow });
  assert.equal(cny.stopReason, "budget_limit");
  assert.equal(cny.turns.length, 1);
  assert.equal(cny.counts.processed, 0);
  // One off-peak call: uncached 1000*1 + cached 4000*0.02 + output 1000*4 = 5080 / 1e6.
  assert.ok(Math.abs(cny.usage.estimatedCostCny - 0.00508) < 1e-9);
  // These runs intentionally stopped before analysis; retire them so later queue-wide resume tests stay isolated.
  await sql`UPDATE articles SET processing_state = 'skipped', processing_error = 'test cleanup' WHERE id IN ${sql([hardId, cnyId])}`;
});

test("harness off-peak gate refuses peak calls and stops when 09:00 arrives", async () => {
  const peakId = await makeArticle("peak-refuse");
  useScenario({ protocol: "native", argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision) });
  const before = hits();
  const peakReport = await runHarness({ articleIds: [peakId], limit: 5, offPeak: true, checkpoint: checkpointFile("peak"), model: "default" }, {
    now: () => Date.parse("2026-12-24T01:30:00Z"), // Thursday 09:30 Beijing
  });
  assert.equal(peakReport.stopReason, "peak_hours");
  assert.equal(hits(), before, "no model call during peak hours");
  assert.equal(peakReport.turns.length, 0);
  assert.equal((await state(peakId)).processing_state, "new");

  const crossId = await makeArticle("peak-cross");
  let clock = Date.parse("2026-12-24T00:59:00Z"); // Thursday 08:59 Beijing
  useScenario({
    protocol: "native",
    argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision),
    onTurn: () => { clock = Date.parse("2026-12-24T01:00:02Z"); }, // crosses 09:00 after the first call
  });
  const beforeCross = hits();
  const crossReport = await runHarness({ articleIds: [crossId], limit: 5, offPeak: true, checkpoint: checkpointFile("peak-cross"), model: "default" }, {
    now: () => clock,
  });
  assert.equal(crossReport.stopReason, "peak_hours");
  assert.equal(hits() - beforeCross, 1, "stops before the call that would be in peak hours");
  assert.equal(crossReport.counts.processed, 0);
  assert.equal(await analysisCount(crossId), 0);
  assert.equal((await state(crossId)).processing_state, "new");
  await sql`UPDATE articles SET processing_state = 'skipped', processing_error = 'test cleanup' WHERE id IN ${sql([peakId, crossId])}`;
});

test("harness checkpoint/resume skips processed revisions, does not pay twice, and can retry failed articles", async () => {
  const first = await makeArticle("resume-one");
  const cp = checkpointFile("resume");
  useScenario({ protocol: "native", argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision) });
  const run1 = await runHarness({ articleIds: [first], limit: 5, checkpoint: cp, model: "default" }, { now: offlineNow });
  assert.equal(run1.counts.processed, 1);
  const hitsAfter1 = hits();
  assert.ok(existsSync(cp));

  // Same article again in the normal queue query: the current revision is already analysed → no calls.
  useScenario({ protocol: "native", argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision) });
  const run2 = await runHarness({ limit: 5, checkpoint: cp, model: "default" }, { now: offlineNow });
  assert.equal(hits(), hitsAfter1, "resume does not call the model or pay again");
  assert.equal(run2.turns.length, 0);
  assert.equal(run2.stopReason, "queue_empty");
  assert.equal(await analysisCount(first), 1);

  // Add a second article and resume from the same checkpoint: only the new revision is processed.
  const second = await makeArticle("resume-two");
  useScenario({ protocol: "native", argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision) });
  const run3 = await runHarness({ limit: 5, checkpoint: cp, model: "default" }, { now: offlineNow });
  // Only the new article is selected (the first is excluded by its analysis row).
  const processedIds = run3.articles.filter((a) => a.outcome === "processed").map((a) => a.articleId);
  assert.deepEqual(processedIds, [second]);
  assert.equal(await analysisCount(first), 1);
  assert.equal(await analysisCount(second), 1);

  // A failed article is retried only with retryFailed.
  const failedId = await makeArticle("resume-failed");
  useScenario({ protocol: "native", argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision, { summaryZh: "Star Voyage foreign copy." }) });
  const failRun = await runHarness({ articleIds: [failedId], limit: 3, checkpoint: cp, model: "default", maxRepairs: 0 }, { now: offlineNow });
  assert.equal(failRun.counts.failed, 1);
  useScenario({ protocol: "native", argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision) });
  const skipped = await runHarness({ limit: 3, checkpoint: cp, model: "default" }, { now: offlineNow });
  assert.equal(skipped.turns.length, 0, "failed article is not selected without retryFailed");
  assert.equal(skipped.counts.processed, 0);
  useScenario({ protocol: "native", argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision) });
  const retried = await runHarness({ articleIds: [failedId], limit: 3, checkpoint: cp, model: "default", retryFailed: true }, { now: offlineNow });
  assert.equal(retried.counts.processed, 1);
  assert.equal((await state(failedId)).processing_state, "analyzed");

  // Requeuing a failed article in DB (processing_state = 'new') must override a stale failed checkpoint entry without retryFailed.
  const requeuedId = await makeArticle("resume-requeued");
  useScenario({ protocol: "native", argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision, { summaryZh: "Star Voyage foreign copy." }) });
  const failRequeued = await runHarness({ articleIds: [requeuedId], limit: 3, checkpoint: cp, model: "default", maxRepairs: 0 }, { now: offlineNow });
  assert.equal(failRequeued.counts.failed, 1);
  const requeued = await requeueFailed(null);
  assert.ok(requeued.requeued >= 1);
  assert.equal((await state(requeuedId)).processing_state, "new");
  useScenario({ protocol: "native", argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision) });
  const rerunAfterRequeue = await runHarness({ limit: 5, checkpoint: cp, model: "default" }, { now: offlineNow });
  assert.ok(rerunAfterRequeue.articles.some((a) => a.articleId === requeuedId && a.outcome === "processed"));
  assert.equal((await state(requeuedId)).processing_state, "analyzed");
  assert.equal(await analysisCount(requeuedId), 1);
  const cpAfter = JSON.parse(readFileSync(cp, "utf8")) as { articles: Record<string, { state: string }> };
  assert.equal(cpAfter.articles[`${requeuedId}@${meta.get(requeuedId)!.revision}`]?.state, "processed");
});

test("harness stop-loss: the same API error twice stops the run without writing anything", async () => {
  const id = await makeArticle("api-error");
  useScenario({
    protocol: "native",
    argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision),
    errorStatus: { status: 503, body: { error: "temporary outage" } },
  });
  const before = hits();
  const report = await runHarness({ articleIds: [id], limit: 5, checkpoint: checkpointFile("api-error"), model: "default" }, { now: offlineNow, sleep: async () => {} });
  assert.equal(report.stopReason, "same_error_twice");
  assert.equal(hits() - before, 2, "retries once, then stops on the second identical failure");
  assert.equal(report.turns.length, 0, "no successful turn recorded");
  assert.equal(report.errors.filter((e) => e.kind === "api:outage").length, 2);
  assert.equal(await analysisCount(id), 0);
  assert.equal((await state(id)).processing_state, "new");
});

test("harness content filter follows the existing contentBlocked path without reader copy", async () => {
  const id = await makeArticle("content-filter");
  useScenario({
    protocol: "native",
    argsFor: () => ({}),
    custom: ({ turn, lastToolName }) => {
      if (turn === 1) return { tool: "next_articles", arguments: { limit: 1 } };
      if (lastToolName === "next_articles" || turn === 2) {
        return { httpError: { status: 400, body: { error: { code: "1301", message: "系统检测到不安全或敏感内容" } } } };
      }
      return { tool: "finish", arguments: { reason: "queue_empty" } };
    },
  });
  const report = await runHarness({ articleIds: [id], limit: 5, checkpoint: checkpointFile("content-filter"), model: "default" }, { now: offlineNow });
  assert.equal(report.counts.blocked, 1);
  assert.equal(report.stopReason, "queue_empty");
  const r = await row(id);
  assert.equal(r.origin, "model");
  assert.equal(r.relevance, "block");
  assert.equal(r.selected, false);
  assert.equal(r.output.contentBlocked, true);
  assert.equal((await state(id)).processing_state, "blocked");
  assert.equal((await sql`SELECT 1 FROM publications WHERE article_id = ${id} AND visibility = 'public'`).length, 0);
});

test("harness run lock refuses a concurrent run", async () => {
  const id = await makeArticle("lock");
  useScenario({ protocol: "native", argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision) });
  const blocker = await sql.reserve();
  await blocker`SELECT pg_advisory_lock(hashtext('gamesnews.harness.editor'))`;
  try {
    await assert.rejects(
      () => runHarness({ articleIds: [id], limit: 5, checkpoint: checkpointFile("lock"), model: "default" }, { now: offlineNow }),
      /holds the lock/,
    );
    assert.equal(await analysisCount(id), 0);
  } finally {
    await blocker`SELECT pg_advisory_unlock(hashtext('gamesnews.harness.editor'))`;
    blocker.release();
  }
});

test("harness skip and finish are recorded without reader copy", async () => {
  const id = await makeArticle("skip");
  useScenario({ protocol: "native", argsFor: () => ({}), skip: () => true, finishReason: "user_stop" });
  const report = await runHarness({ articleIds: [id], limit: 5, checkpoint: checkpointFile("skip"), model: "default" }, { now: offlineNow });
  assert.equal(report.stopReason, "user_stop");
  assert.equal(report.counts.skipped, 1);
  assert.equal(report.counts.processed, 0);
  assert.equal(await analysisCount(id), 0);
  const st = await state(id);
  assert.equal(st.processing_state, "skipped");
  assert.match(st.processing_error ?? "", /^harness skipped: not_news/);
  const lastTurn = report.turns[report.turns.length - 1]!;
  assert.deepEqual(lastTurn.toolCalls, ["finish"]);
  assert.equal(report.turns.some((t) => t.toolCalls.includes("skip_article")), true);
  const controlIds = report.turns.map((t) => t.receiptId);
  const controlRows = await sql<{ id: number; status: string }[]>`SELECT id, status FROM receipts WHERE id = ANY(${controlIds})`;
  assert.equal(controlRows.length, controlIds.length);
  for (const row of controlRows) {
    assert.equal(row.status, "completed", `control turn receipt #${row.id} must be completed`);
  }
});

test("harness fallback A stores the marker, logs a warn and raises the translationFallback finding while keeping Chinese", async () => {
  const id = await makeArticle("fallback-en");
  useScenario({
    protocol: "native",
    argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision, { summaryEn: "星海远征摘要为中文，Invalid English field.", titleEn: "Star Voyage announces release date" }),
  });
  const logs: string[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => { logs.push(args.map(String).join(" ")); };
  try {
    const report = await runHarness({ articleIds: [id], limit: 5, checkpoint: checkpointFile("fallback-en"), model: "default" }, { now: offlineNow });
    assert.equal(report.counts.processed, 1);
    const r = await row(id);
    assert.equal(r.title_zh, "星海远征公布发售日期");
    assert.equal(r.summary_zh, "星海远征今日公布发售日期，将于 2026 年 3 月 5 日发售，售价约 3 万日元。");
    assert.equal(r.title_en, "Star Voyage announces release date", "valid English title stays");
    assert.equal(r.summary_en, null, "failing English summary is cleared");
    assert.deepEqual(r.output.translationFallback.fields, ["summaryEn"]);
    assert.ok(r.output.translationFallback.reason.includes("summaryEn"));
    assert.ok(logs.some((line) => line.includes("harness analysis translation fallback") && line.includes(id)));
    assert.equal((await state(id)).processing_state, "analyzed");
    const findings = await collectFindings(Date.now());
    const finding = findings.find((f) => f.key === "analysis.translationFallback");
    assert.ok(finding, "fallback A appears as a finding");
    assert.ok(finding.detail?.includes(id));
  } finally {
    console.error = originalError;
  }

  // Chinese key fields failing after repairs: never write foreign text into titleZh/summaryZh.
  const zhId = await makeArticle("fallback-zh");
  useScenario({
    protocol: "native",
    argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision, { titleZh: "Star Voyage release date" }),
  });
  const zhReport = await runHarness({ articleIds: [zhId], limit: 5, checkpoint: checkpointFile("fallback-zh"), model: "default" }, { now: offlineNow });
  assert.equal(zhReport.counts.failed, 1);
  assert.equal(await analysisCount(zhId), 0);
  assert.equal((await sql`SELECT 1 FROM publications WHERE article_id = ${zhId}`).length, 0);
  assert.equal((await state(zhId)).processing_state, "failed");
});

test("harness pre-checks rule BLOCK, awaitsMaterial and waitsForPage before the model session", async () => {
  const blocked = await makeArticle("block", { title: "电影明星八卦周报", bodyText: "电视剧综艺和天气预报。" });
  useScenario({ protocol: "native", argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision) });
  const beforeBlock = hits();
  const blockReport = await runHarness({ articleIds: [blocked], limit: 5, checkpoint: checkpointFile("precheck-block"), model: "default" }, { now: offlineNow });
  assert.equal(hits(), beforeBlock, "rule BLOCK makes no model call");
  assert.equal(blockReport.counts.blocked, 1);
  assert.equal(blockReport.stopReason, "queue_empty");
  const blockRow = await row(blocked);
  assert.equal(blockRow.origin, "rule");
  assert.equal(blockRow.relevance, "block");
  assert.equal(blockRow.output.prefilter.label, "BLOCK");
  assert.equal((await state(blocked)).processing_state, "blocked");

  const waiting = await makeArticle("await-material", { title: "只有标题", bodyText: null, excerpt: null, bodyStatus: "none" });
  useScenario({ protocol: "native", argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision) });
  const beforeAwait = hits();
  const awaitReport = await runHarness({ articleIds: [waiting], limit: 5, checkpoint: checkpointFile("precheck-await"), model: "default" }, { now: offlineNow });
  assert.equal(hits(), beforeAwait, "title-only material waits without a model call");
  assert.equal(awaitReport.counts.filtered, 1);
  assert.equal(awaitReport.articles.find((a) => a.articleId === waiting)?.reason, "awaits_material");
  assert.equal(await analysisCount(waiting), 0);
  assert.equal((await state(waiting)).processing_state, "new");

  await sql`UPDATE articles SET body_status = 'unconfirmed', excerpt = E' \n\t' WHERE id = ${waiting}`;
  assert.equal((await countEligibleHarnessBacklog()).count, 0);
  const scan = await runHarness({ dryRun: true, limit: 5, checkpoint: checkpointFile("empty-scan") }, { now: offlineNow });
  assert.equal(scan.counts.filtered, 0, "automatic scans skip rows waiting for material");
  await sql`UPDATE articles SET excerpt = '补齐摘要后应自动入选候选' WHERE id = ${waiting}`;
  assert.equal((await countEligibleHarnessBacklog()).count, 1);
  await sql`UPDATE articles SET excerpt = NULL, x_post = '{"text":""}' WHERE id = ${waiting}`;
  assert.equal((await countEligibleHarnessBacklog()).count, 1, "textless X posts keep their original copy");

  const pending = await makeArticle("pending-body", { title: "星海远征公布发售日期 pending", bodyText: null, excerpt: null, bodyStatus: "pending" });
  assert.equal((await state(pending)).processing_state, "new");
  useScenario({ protocol: "native", argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision) });
  const beforePending = hits();
  const pendingReport = await runHarness({ articleIds: [pending], limit: 5, checkpoint: checkpointFile("precheck-pending"), model: "default" }, {
    now: offlineNow,
  });
  assert.equal(hits(), beforePending, "waitsForPage makes no model call");
  assert.equal(pendingReport.counts.filtered, 1);
  assert.equal(pendingReport.counts.processed, 0);
  assert.equal(pendingReport.articles.find((a) => a.articleId === pending)?.reason, "waits_for_page");
  assert.equal((await sql<{ body_status: string }[]>`SELECT body_status FROM articles WHERE id = ${pending}`)[0]!.body_status, "pending", "runner must not extract body synchronously");
  assert.equal((await state(pending)).processing_state, "new");
});

test("harness dry-run plans without model calls or database/checkpoint writes", async () => {
  const id = await makeArticle("dry");
  useScenario({ protocol: "native", argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision) });
  const before = hits();
  const cp = checkpointFile("dry");
  const report = await runHarness({ articleIds: [id], limit: 5, dryRun: true, checkpoint: cp, model: "default" }, { now: offlineNow });
  assert.equal(report.dryRun, true);
  assert.equal(report.stopReason, "dry_run");
  assert.equal(hits(), before, "dry-run never calls the model");
  assert.equal(existsSync(cp), false, "dry-run writes no checkpoint");
  assert.equal(await analysisCount(id), 0);
  assert.equal(report.planned?.some((p) => p.articleId === id && p.outcome === "ready"), true);
});

test("content.analyze is guarded when GAMESNEWS_PIPELINE_ENGINE=harness", async () => {
  const id = await makeArticle("guard");
  await assert.rejects(() => analyzeArticle(id), /GAMESNEWS_PIPELINE_ENGINE=harness/);
  assert.equal(await analysisCount(id), 0);
  assert.equal((await state(id)).processing_state, "new");
});

test("worker content.analyze safely drains legacy harness guard residue without consuming attempts or alerting", async () => {
  const id = await makeArticle("worker-guard");
  await sql`UPDATE articles SET processing_state = 'new', processing_attempts = 0, processing_queued_at = now(),
              processing_retry_at = now() + interval '10 minutes',
              processing_error = 'GAMESNEWS_PIPELINE_ENGINE=harness: legacy guard'
            WHERE id = ${id}`;
  const res = await processArticle(id);
  assert.equal(res.state, "harness-deferred");
  const [row] = await sql<{ processing_state: string; processing_attempts: number; processing_error: string | null; processing_retry_at: Date | null; processing_queued_at: Date | null }[]>`
    SELECT processing_state, processing_attempts, processing_error, processing_retry_at, processing_queued_at FROM articles WHERE id = ${id}`;
  assert.equal(row!.processing_state, "new");
  assert.equal(row!.processing_attempts, 0);
  assert.equal(row!.processing_error, null, "legacy guard error is cleared");
  assert.equal(row!.processing_retry_at, null, "legacy guard retry_at is cleared");
  assert.equal(row!.processing_queued_at, null, "queue stamp is cleared");
  assert.equal(await analysisCount(id), 0);
  const findings = await collectFindings(Date.now());
  const harnessFailed = findings.find((f) => f.key === "analysis.harnessFailed");
  assert.equal(harnessFailed?.detail?.includes(id) ?? false, false, "waiting new article must not appear in harnessFailed");

  // Terminal articles are never reset back to new by residual content.analyze jobs.
  for (const terminal of ["analyzed", "blocked", "skipped", "failed"] as const) {
    const tid = await makeArticle(`worker-terminal-${terminal}`);
    await sql`UPDATE articles SET processing_state = ${terminal}, processing_error = 'terminal-keep' WHERE id = ${tid}`;
    const tres = await processArticle(tid);
    assert.equal(tres.state, terminal);
    const [trow] = await sql<{ processing_state: string; processing_error: string | null }[]>`
      SELECT processing_state, processing_error FROM articles WHERE id = ${tid}`;
    assert.equal(trow!.processing_state, terminal);
    assert.equal(trow!.processing_error, "terminal-keep");
  }
});

test("harness explicit --article respects editorial/freeze eligibility and reports skips", async () => {
  const hotSource = `harness-hot-${T}`;
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at)
    VALUES (${hotSource}, 'Harness hot signal', 'x_search', 'T2', 'hot_signal', '2100-01-01') ON CONFLICT (id) DO NOTHING`;
  const hotId = (await upsertMaterial({
    sourceId: hotSource, url: `https://example.com/${T}-hot-${++seq}`, title: "星海远征公布发售日期 hot", bodyText: BODY,
    bodyStatus: "ok", via: "fetch", publishedAt: new Date("2026-12-23T01:00:00Z"),
  } as never)).articleId;
  meta.set(hotId, { id: hotId, revision: 1, marker: "hot" });
  useScenario({ protocol: "native", argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision) });
  const beforeHot = hits();
  const hotReport = await runHarness({ articleIds: [hotId], limit: 5, checkpoint: checkpointFile("explicit-hot"), model: "default" }, { now: offlineNow });
  assert.equal(hits(), beforeHot, "non-editorial explicit article makes no model call");
  assert.equal(hotReport.counts.processed, 0);
  assert.match(hotReport.articles.find((a) => a.articleId === hotId)?.reason ?? "", /^explicit_ineligible:participation_mode=hot_signal/);
  assert.ok(hotReport.warnings.some((w) => w.includes("explicit article") && w.includes("hot_signal")));
  assert.equal(await analysisCount(hotId), 0);

  const frozenId = await makeArticle("explicit-frozen");
  const previousFreeze = process.env.FREEZE_ARTICLES_BEFORE;
  process.env.FREEZE_ARTICLES_BEFORE = new Date(Date.now() + 3_600_000).toISOString();
  try {
    useScenario({ protocol: "native", argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision) });
    const beforeFrozen = hits();
    const frozenReport = await runHarness({ articleIds: [frozenId], limit: 5, checkpoint: checkpointFile("explicit-frozen"), model: "default" }, { now: offlineNow });
    assert.equal(hits(), beforeFrozen, "frozen explicit article makes no model call");
    assert.equal(frozenReport.counts.processed, 0);
    assert.equal(frozenReport.articles.find((a) => a.articleId === frozenId)?.reason, "explicit_ineligible:frozen");
    assert.ok(frozenReport.warnings.some((w) => w.includes("explicit article") && w.includes("frozen")));
    assert.equal(await analysisCount(frozenId), 0);
  } finally {
    if (previousFreeze === undefined) delete process.env.FREEZE_ARTICLES_BEFORE;
    else process.env.FREEZE_ARTICLES_BEFORE = previousFreeze;
  }

  const analyzedId = await makeArticle("explicit-analyzed");
  useScenario({ protocol: "native", argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision) });
  const first = await runHarness({ articleIds: [analyzedId], limit: 5, checkpoint: checkpointFile("explicit-analyzed"), model: "default" }, { now: offlineNow });
  assert.equal(first.counts.processed, 1);
  const hitsAfterFirst = hits();
  useScenario({ protocol: "native", argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision) });
  const again = await runHarness({ articleIds: [analyzedId], limit: 5, checkpoint: checkpointFile("explicit-analyzed"), model: "default" }, { now: offlineNow });
  assert.equal(hits(), hitsAfterFirst, "already analysed explicit article is skipped without a model call");
  assert.equal(again.turns.length, 0);
  assert.equal(again.articles.find((a) => a.articleId === analyzedId)?.reason, "explicit_already_analyzed");
  assert.ok(again.warnings.some((w) => w.includes("explicit article") && w.includes("already analysed")));
  assert.equal(await analysisCount(analyzedId), 1);
});

test("harness grouping uses the article's actual historical flag", async () => {
  const id = await makeArticle("historical-group", { backfill: "test", publishedAt: new Date("2026-06-01T00:00:00Z") });
  useScenario({ protocol: "native", argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision) });
  const report = await runHarness({ articleIds: [id], limit: 5, checkpoint: checkpointFile("historical-group"), model: "default" }, { now: offlineNow });
  assert.equal(report.counts.processed, 1);
  const [job] = await sql<{ priority: number }[]>`
    SELECT priority FROM pgboss.job WHERE name = 'events.group' AND data->>'articleId' = ${id} ORDER BY created_on DESC LIMIT 1`;
  assert.equal(Number(job?.priority), -2, "historical article gets history grouping priority");
});

test("chatTurn receipt identity includes merged per-call extra and preserves usage fields", async () => {
  const messages = [{ role: "system" as const, content: HARNESS_SYSTEM }, { role: "user" as const, content: `identity test ${T}` }];
  const base = {
    model: "default", purpose: "harness_turn", promptVersion: `${HARNESS_PROMPT_VERSION}+identity-${T}`, messages,
    temperature: 0.2, maxTokens: 4096, extra: { thinking: { type: "disabled" }, reasoning_effort: "none" }, json: false,
  };
  useScenario({ protocol: "native", argsFor: () => ({}), custom: () => ({ tool: "finish", arguments: { reason: "queue_empty" } }) });
  const before = hits();
  const first = await chatTurn({ ...base, subject: `identity:${T}:1` });
  const second = await chatTurn({ ...base, subject: `identity:${T}:2` });
  assert.equal(hits() - before, 1, "same identity reuses the receipt");
  assert.equal(first.reused, false);
  assert.equal(second.reused, true);
  assert.equal(second.receiptId, first.receiptId);
  assert.equal(requests[0]!.body.max_tokens, 4096);
  assert.deepEqual(requests[0]!.body.thinking, { type: "disabled" });
  const [saved] = await sql<{ usage: Record<string, any>; request: Record<string, any> }[]>`SELECT usage, request FROM receipts WHERE id = ${first.receiptId}`;
  assert.ok(saved!.usage.prompt_tokens_details);
  assert.ok(saved!.usage.completion_tokens_details);
  assert.equal(saved!.request.promptVersion, base.promptVersion);

  // A different merged extra (no harness override → LLM_EXTRA_JSON thinking enabled) is a new paid request.
  const third = await chatTurn({ ...base, subject: `identity:${T}:3`, extra: undefined, omitReasoningHeadroom: false });
  assert.equal(hits() - before, 2, "per-call extra is part of the receipt identity");
  assert.notEqual(third.receiptId, first.receiptId);
  assert.deepEqual(requests[1]!.body.thinking, { type: "enabled" });
  assert.equal(requests[1]!.body.reasoning_effort, "low");
  assert.equal(requests[1]!.body.max_tokens, 8096, "legacy call still adds reasoningTokens headroom");
});

test("harness borderline rescore: triggers within ±4 using cached base prefix, respects rescoreBand=0/custom, averages floor & records receipts", async () => {
  const borderId = await makeArticle("borderline-hit");
  // game_release weights [3,2,2,2,1]: first {6,6,6,7,6} = 18+12+12+14+6 = 62 (|62-60|=2 <= 4).
  // rescore {7,6,6,7,6} = 21+12+12+14+6 = 65 -> floor((62+65)/2) = 63 >= 60 (selected).
  useScenario({
    protocol: "native",
    argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision, { dimensions: { sig: 6, nov: 6, cred: 6, reson: 7, act: 6 } }),
    custom: ({ turn, lastToolName, toolResult, messages }) => {
      const last = messages[messages.length - 1];
      const lastText = typeof last?.content === "string" ? last.content : "";
      if (lastToolName === "submit_rescore" && toolResult?.ok) {
        return { tool: "finish", arguments: { reason: "queue_empty" } };
      }
      if (last?.role === "user" && lastText.includes("submit_rescore")) {
        assert.equal(messages.some((m) => m.role === "tool" && JSON.stringify(m.content).includes("accepted")), false, "rescore reuses base prefix without first submit");
        return {
          tool: "submit_rescore",
          arguments: { articleId: borderId, revision: meta.get(borderId)!.revision, dimensions: { sig: 7, nov: 6, cred: 6, reson: 7, act: 6 } },
        };
      }
      void turn;
      return undefined;
    },
  });
  const report = await runHarness({ articleIds: [borderId], limit: 5, checkpoint: checkpointFile("borderline-hit"), model: "default" }, { now: offlineNow });
  assert.equal(report.counts.processed, 1);
  assert.equal(report.counts.borderlineRescores, 1);
  assert.equal(report.usage.borderlineRescores, 1);
  assert.equal(report.turns.length, 4, "next_articles, submit_analysis, submit_rescore, finish");
  const rescoreReq = requests[2]!.body;
  assert.equal(rescoreReq.max_tokens, 512);
  assert.equal(rescoreReq.messages[0].content, HARNESS_SYSTEM);
  assert.match(report.turns[2]!.subject, /:harness:rescore$/);

  const r = await row(borderId);
  assert.equal(Number(r.score), 63);
  assert.equal(r.selected, true);
  assert.deepEqual(r.output.scores, [62, 65]);
  assert.equal(r.output.harness.borderlineRescore.firstScore, 62);
  assert.equal(r.output.harness.borderlineRescore.secondScore, 65);
  assert.equal(r.output.harness.borderlineRescore.finalScore, 63);
  assert.equal(r.receipt_ids.length, 2, "initial submit and rescore receipts are both linked");

  // Default ±4 skips rescore at diff 5 (score 65 vs threshold 60: 7*3+6*2+6*2+7*2+6*1 = 65).
  const outsideId = await makeArticle("borderline-outside");
  useScenario({
    protocol: "native",
    argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision, { dimensions: { sig: 7, nov: 6, cred: 6, reson: 7, act: 6 } }),
  });
  const outsideReport = await runHarness({ articleIds: [outsideId], limit: 5, checkpoint: checkpointFile("borderline-outside"), model: "default" }, { now: offlineNow });
  assert.equal(outsideReport.counts.processed, 1);
  assert.equal(outsideReport.counts.borderlineRescores, 0);
  assert.equal(outsideReport.turns.length, 3, "no rescore turn at diff 5 with default ±4");
  assert.equal(Number((await row(outsideId)).score), 65);

  // rescoreBand=0 disables rescore even within ±4 (score 62 vs threshold 60).
  const disabledId = await makeArticle("borderline-disabled");
  useScenario({
    protocol: "native",
    argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision, { dimensions: { sig: 6, nov: 6, cred: 6, reson: 7, act: 6 } }),
  });
  const disabledReport = await runHarness({ articleIds: [disabledId], limit: 5, rescoreBand: 0, checkpoint: checkpointFile("borderline-disabled"), model: "default" }, { now: offlineNow });
  assert.equal(disabledReport.counts.processed, 1);
  assert.equal(disabledReport.counts.borderlineRescores, 0);
  assert.equal(disabledReport.turns.length, 3, "rescoreBand=0 disables rescore");
  assert.equal(Number((await row(disabledId)).score), 62);

  // Custom rescoreBand=2 triggers at diff 2 (score 62 vs 60) and skips at diff 3 (score 63 vs 60).
  const customHitId = await makeArticle("borderline-custom-hit");
  useScenario({
    protocol: "native",
    argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision, { dimensions: { sig: 6, nov: 6, cred: 6, reson: 7, act: 6 } }),
    custom: ({ lastToolName, toolResult, messages }) => {
      const last = messages[messages.length - 1];
      const lastText = typeof last?.content === "string" ? last.content : "";
      if (lastToolName === "submit_rescore" && toolResult?.ok) return { tool: "finish", arguments: { reason: "queue_empty" } };
      if (last?.role === "user" && lastText.includes("submit_rescore")) {
        return { tool: "submit_rescore", arguments: { articleId: customHitId, revision: meta.get(customHitId)!.revision, dimensions: { sig: 6, nov: 6, cred: 6, reson: 7, act: 6 } } };
      }
      return undefined;
    },
  });
  const customHitReport = await runHarness({ articleIds: [customHitId], limit: 5, rescoreBand: 2, checkpoint: checkpointFile("borderline-custom-hit"), model: "default" }, { now: offlineNow });
  assert.equal(customHitReport.counts.borderlineRescores, 1);

  const customSkipId = await makeArticle("borderline-custom-skip");
  // {6,6,6,7,7} = 18+12+12+14+7 = 63 (diff 3 > 2).
  useScenario({
    protocol: "native",
    argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision, { dimensions: { sig: 6, nov: 6, cred: 6, reson: 7, act: 7 } }),
  });
  const customSkipReport = await runHarness({ articleIds: [customSkipId], limit: 5, rescoreBand: 2, checkpoint: checkpointFile("borderline-custom-skip"), model: "default" }, { now: offlineNow });
  assert.equal(customSkipReport.counts.borderlineRescores, 0);
  assert.equal(customSkipReport.turns.length, 3);

  // Graceful fallback when rescore fails twice: commits with single score instead of losing the article.
  const fbId = await makeArticle("borderline-fallback");
  useScenario({
    protocol: "native",
    argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision, { dimensions: { sig: 6, nov: 6, cred: 6, reson: 7, act: 6 } }),
    custom: ({ messages }) => {
      const last = messages[messages.length - 1];
      const lastText = typeof last?.content === "string" ? last.content : "";
      if (last?.role === "user" && lastText.includes("submit_rescore")) {
        return { tool: "submit_rescore", arguments: { articleId: fbId, revision: 1, dimensions: { sig: 99 } } };
      }
      if (last?.role === "tool" && lastText.includes("validation_failed") && lastText.includes("dimensions")) {
        return { tool: "submit_rescore", arguments: { articleId: fbId, revision: 1, dimensions: { sig: 99 } } };
      }
      return undefined;
    },
  });
  const fbReport = await runHarness({ articleIds: [fbId], limit: 5, checkpoint: checkpointFile("borderline-fb"), model: "default" }, { now: offlineNow });
  assert.equal(fbReport.counts.processed, 1);
  assert.equal(fbReport.counts.borderlineRescores, 0);
  const fbRow = await row(fbId);
  assert.equal(Number(fbRow.score), 62);
  assert.deepEqual(fbRow.output.scores, [62]);
});

test("harness malformed tool JSON recovery: concise retry hint, resets after success, tracks firstPassRate", async () => {
  const a = await makeArticle("malformed-1");
  const b = await makeArticle("malformed-2");
  let sawFirstMalformed = false;
  let sawSecondMalformed = false;
  useScenario({
    protocol: "native",
    argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision),
    custom: ({ lastToolName, toolResult, promptArticle }) => {
      if (lastToolName === "next_articles" && toolResult?.articles?.[0]?.articleId === a && !sawFirstMalformed) {
        sawFirstMalformed = true;
        return { tool: "submit_analysis", arguments: '{"articleId":"' + a + '","titleZh":"未闭合' };
      }
      if (promptArticle?.id === b && !sawSecondMalformed) {
        sawSecondMalformed = true;
        return { tool: "submit_analysis", arguments: '{"articleId":"' + b + '","titleZh":"再次未闭合' };
      }
      if (lastToolName === "submit_analysis" && toolResult?.error === "invalid_arguments") {
        assert.ok(String(toolResult.hint).includes("转义") || String(toolResult.hint).includes('\\"'), `hint should guide JSON escaping: ${toolResult.hint}`);
        assert.ok(String(toolResult.hint).includes(promptArticle?.id ?? a) || String(toolResult.message).includes("JSON"));
      }
      return undefined;
    },
  });
  const report = await runHarness({ articleIds: [a, b], limit: 5, checkpoint: checkpointFile("malformed"), model: "default" }, { now: offlineNow });
  assert.equal(report.stopReason, "queue_empty");
  assert.equal(report.counts.processed, 2, "isolated malformed JSON on two different articles both recover");
  assert.equal(report.counts.repairs, 0);
  assert.equal(report.usage.firstPassAccepted, 2);
  assert.equal(report.usage.firstPassRate, 1);
});

test("harness local JSON quote repair: accepts valid repaired submission with warn+counter and rejects repaired validation failures", async () => {
  const quoteId = await makeArticle("json-repair-ok", {
    bodyText: `${BODY} He said "Project X" arrives soon.`,
  });
  const goodArgs = validArgs(quoteId, meta.get(quoteId)!.revision, {
    titleEn: 'Star Voyage reveals "Project X" release date',
    fact: {
      title: "星海远征公布发售日期",
      titleEn: "Star Voyage announces release date",
      subject: "星海远征",
      action: "公布",
      object: "发售日期",
      occurredAt: "2026-03-05",
      evidence: 'He said "Project X" arrives soon.',
      conditions: [{ quote: "将于 2026 年 3 月 5 日发售" }],
    },
  });
  const brokenGoodJson = JSON.stringify(goodArgs)
    .replace('"titleEn":"Star Voyage reveals \\"Project X\\" release date"', '"titleEn":"Star Voyage reveals "Project X" release date"')
    .replace('"evidence":"He said \\"Project X\\" arrives soon."', '"evidence":"He said "Project X" arrives soon."');
  assert.throws(() => JSON.parse(brokenGoodJson));

  useScenario({
    protocol: "native",
    argsFor: () => ({}),
    custom: ({ lastToolName, toolResult }) => {
      if (lastToolName === "next_articles" && toolResult?.articles?.[0]?.articleId === quoteId) {
        return { tool: "submit_analysis", arguments: brokenGoodJson };
      }
      if (lastToolName === "submit_analysis" && toolResult?.ok) {
        return { tool: "finish", arguments: { reason: "queue_empty" } };
      }
      return undefined;
    },
  });

  const warns: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => { warns.push(args.map(String).join(" ")); };
  try {
    const report = await runHarness({ articleIds: [quoteId], limit: 5, checkpoint: checkpointFile("json-repair-ok"), model: "default" }, { now: offlineNow });
    assert.equal(report.stopReason, "queue_empty");
    assert.equal(report.counts.processed, 1);
    assert.equal(report.counts.repairs, 0);
    assert.equal(report.counts.jsonRepairedArguments, 1);
    assert.equal(report.usage.jsonRepairedArguments, 1);
    assert.ok(warns.some((line) => line.includes("harness tool arguments json repaired") && line.includes(quoteId)));
    const r = await row(quoteId);
    assert.equal(r.title_en, 'Star Voyage reveals "Project X" release date');
  } finally {
    console.warn = origWarn;
  }

  // Negative: unescaped quote JSON with a fabricated number fails full validation and does NOT increment jsonRepairedArguments.
  const badId = await makeArticle("json-repair-bad", {
    bodyText: `${BODY} He said "Project X" arrives soon.`,
  });
  const badArgs = validArgs(badId, meta.get(badId)!.revision, {
    titleEn: 'Star Voyage reveals "Project X" release date',
    summaryZh: "星海远征今日公布发售日期，售价 8 万日元。",
  });
  const brokenBadJson = JSON.stringify(badArgs)
    .replace('"titleEn":"Star Voyage reveals \\"Project X\\" release date"', '"titleEn":"Star Voyage reveals "Project X" release date"');
  assert.throws(() => JSON.parse(brokenBadJson));
  useScenario({
    protocol: "native",
    argsFor: () => ({}),
    custom: ({ lastToolName, toolResult }) => {
      if (lastToolName === "next_articles" && toolResult?.articles?.[0]?.articleId === badId) {
        return { tool: "submit_analysis", arguments: brokenBadJson };
      }
      if (lastToolName === "submit_analysis" && toolResult?.error === "invalid_arguments" && toolResult?.retryable) {
        return { tool: "submit_analysis", arguments: brokenBadJson };
      }
      return undefined;
    },
  });
  const badReport = await runHarness({ articleIds: [badId], limit: 5, checkpoint: checkpointFile("json-repair-bad"), model: "default" }, { now: offlineNow });
  assert.equal(badReport.stopReason, "queue_empty");
  assert.equal(badReport.counts.failed, 1);
  assert.equal(badReport.counts.processed, 0);
  assert.equal(badReport.counts.jsonRepairedArguments, 0);
  assert.equal(badReport.usage.jsonRepairedArguments, 0);
  assert.equal(await analysisCount(badId), 0);
});

test("harness lossless fact-brace repair preserves both fact.titleEn and root titleEn", async () => {
  const id = await makeArticle("fact-brace-repair");
  const args = validArgs(id, meta.get(id)!.revision, {
    titleEn: "Root Star Voyage launch date",
    fact: {
      title: "星海远征公布发售日期",
      titleEn: "Fact Star Voyage launch announcement",
      subject: "星海远征",
      action: "公布",
      object: "发售日期",
      occurredAt: "2026-03-05",
      evidence: "将于 2026 年 3 月 5 日发售",
      conditions: [{ quote: "将于 2026 年 3 月 5 日发售" }],
    },
  });
  const validJson = JSON.stringify(args);
  const brokenJson = validJson.replace('}]},"itemType":', '}],"itemType":');
  assert.notEqual(brokenJson, validJson);
  assert.throws(() => JSON.parse(brokenJson));

  useScenario({
    protocol: "native",
    argsFor: () => ({}),
    custom: ({ lastToolName, toolResult }) => {
      if (lastToolName === "next_articles" && toolResult?.articles?.[0]?.articleId === id) {
        return { tool: "submit_analysis", arguments: brokenJson };
      }
      if (lastToolName === "submit_analysis" && toolResult?.ok) {
        return { tool: "finish", arguments: { reason: "queue_empty" } };
      }
      return undefined;
    },
  });
  const report = await runHarness({ articleIds: [id], limit: 5, checkpoint: checkpointFile("fact-brace-repair"), model: "default" }, { now: offlineNow });
  assert.equal(report.stopReason, "queue_empty");
  assert.equal(report.counts.processed, 1);
  assert.equal(report.counts.jsonRepairedArguments, 1);
  const saved = await row(id);
  assert.equal(saved.title_en, "Root Star Voyage launch date");
  assert.equal(saved.output?.fact?.titleEn, "Fact Star Voyage launch announcement");
});

test("harness isolates a single malformed poison-pill article and stops after two consecutive malformed articles", async () => {
  const poisonId = await makeArticle("poison-pill");
  const goodId = await makeArticle("after-poison");
  useScenario({
    protocol: "native",
    argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision),
    custom: ({ lastToolName, toolResult, promptArticle }) => {
      if (lastToolName === "next_articles" && toolResult?.articles?.[0]?.articleId === poisonId) {
        return { tool: "submit_analysis", arguments: '{"articleId":"' + poisonId + '","titleZh":"截断' };
      }
      if (lastToolName === "submit_analysis" && toolResult?.error === "invalid_arguments" && toolResult?.retryable && toolResult?.articleId === poisonId) {
        assert.ok(String(toolResult.hint).includes("闭合花括号"), `hint should guide brace closing: ${toolResult.hint}`);
        return { tool: "submit_analysis", arguments: '{"articleId":"' + poisonId + '","titleZh":"再次截断' };
      }
      if (promptArticle?.id === poisonId) {
        return { tool: "submit_analysis", arguments: '{"articleId":"' + poisonId + '","titleZh":"截断' };
      }
      return undefined;
    },
  });
  const isolated = await runHarness({ articleIds: [poisonId, goodId], limit: 5, checkpoint: checkpointFile("poison-isolated"), model: "default" }, { now: offlineNow });
  assert.equal(isolated.stopReason, "queue_empty");
  assert.equal(isolated.counts.failed, 1);
  assert.equal(isolated.counts.processed, 1);
  assert.equal(await analysisCount(poisonId), 0);
  assert.equal(await analysisCount(goodId), 1);

  const bad1 = await makeArticle("sys-malformed-1");
  const bad2 = await makeArticle("sys-malformed-2");
  useScenario({
    protocol: "native",
    argsFor: () => ({}),
    custom: ({ lastToolName, toolResult, promptArticle }) => {
      const targetId = promptArticle?.id ?? toolResult?.articleId ?? toolResult?.articles?.[0]?.articleId;
      if (targetId === bad1 || targetId === bad2) {
        if (lastToolName === "next_articles" || (lastToolName === "submit_analysis" && toolResult?.error === "invalid_arguments" && toolResult?.retryable) || promptArticle?.id === targetId) {
          return { tool: "submit_analysis", arguments: '{"articleId":"' + targetId + '","titleZh":"坏 JSON' };
        }
      }
      return undefined;
    },
  });
  const stopped = await runHarness({ articleIds: [bad1, bad2], limit: 5, checkpoint: checkpointFile("sys-malformed"), model: "default" }, { now: offlineNow });
  assert.equal(stopped.stopReason, "same_error_twice");
  assert.equal(stopped.counts.failed, 2);
  assert.equal(stopped.counts.processed, 0);
});

test("harness fixedPrefixCacheHitRate stays accurate when large article bodies expand promptTokens", async () => {
  const a = await makeArticle("cache-metric-a");
  const b = await makeArticle("cache-metric-b");
  const samples = [
    { prompt_tokens: 5000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 } },
    { prompt_tokens: 8000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 4608 }, completion_tokens_details: { reasoning_tokens: 0 } },
    { prompt_tokens: 12000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 4608 }, completion_tokens_details: { reasoning_tokens: 0 } },
    { prompt_tokens: 9000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 6000 }, completion_tokens_details: { reasoning_tokens: 0 } },
  ];
  useScenario({
    protocol: "native",
    argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision),
    usage: (turn) => samples[turn - 1] ?? samples[samples.length - 1]!,
  });
  const report = await runHarness({ articleIds: [a, b], limit: 5, checkpoint: checkpointFile("cache-metric"), model: "default" }, { now: offlineNow });
  assert.equal(report.stopReason, "queue_empty");
  assert.equal(report.counts.processed, 2);
  assert.equal(report.turns.length, 4);
  const expectedOverall = (4608 + 4608 + 6000) / (5000 + 8000 + 12000 + 9000);
  assert.equal(report.usage.fixedPrefixTokens, 4608);
  assert.equal(report.usage.fixedPrefixCacheHitRate, 1);
  assert.ok(Math.abs(report.usage.cacheHitRate - expectedOverall) < 1e-12);
  assert.equal(report.usage.overallCacheHitRate, report.usage.cacheHitRate);
});

test("harness all-path peak guard intercepts retry backoff, submit_rescore, finish, and warns on unknown year", async () => {
  // 1) Crosses peak window during retry backoff sleep after a transient 503.
  const retryId = await makeArticle("peak-retry");
  let retryClock = Date.parse("2026-12-24T00:59:10Z"); // 08:59:10 Beijing (allowed)
  useScenario({
    protocol: "native",
    argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision),
    errorStatus: { status: 503, body: { error: "temporary" } },
  });
  const beforeRetry = hits();
  const retryReport = await runHarness({ articleIds: [retryId], limit: 3, offPeak: true, checkpoint: checkpointFile("peak-retry"), model: "default" }, {
    now: () => retryClock,
    sleep: async () => { retryClock = Date.parse("2026-12-24T00:59:45Z"); }, // 08:59:45 Beijing (within 30s margin!)
  });
  assert.equal(retryReport.stopReason, "peak_hours");
  assert.equal(hits() - beforeRetry, 1, "retry after backoff must stop at peak guard without sending 2nd request");

  // 2) Crosses peak window before submit_rescore.
  const rescoreId = await makeArticle("peak-rescore");
  let rescoreClock = Date.parse("2026-12-24T00:59:00Z"); // 08:59:00 Beijing
  useScenario({
    protocol: "native",
    argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision, { dimensions: { sig: 6, nov: 6, cred: 6, reson: 7, act: 6 } }),
    custom: ({ lastToolName, toolResult }) => {
      if (lastToolName === "next_articles" && toolResult?.articles?.[0]?.articleId === rescoreId) {
        rescoreClock = Date.parse("2026-12-24T01:00:05Z"); // 09:00:05 right before submit_rescore
      }
      return undefined;
    },
  });
  const beforeRescore = hits();
  const rescoreReport = await runHarness({ articleIds: [rescoreId], limit: 3, offPeak: true, checkpoint: checkpointFile("peak-rescore"), model: "default" }, {
    now: () => rescoreClock,
  });
  assert.equal(rescoreReport.stopReason, "peak_hours");
  assert.equal(hits() - beforeRescore, 2, "next_articles + submit_analysis sent; submit_rescore blocked by peak guard");

  // 3) Crosses peak window before finish (after submit_analysis is received and committed).
  await sql`DELETE FROM receipts`;
  const finishId = await makeArticle("peak-finish");
  let finishClock = Date.parse("2026-12-24T00:59:00Z");
  useScenario({
    protocol: "native",
    argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision),
    onTurn: (turn) => {
      if (turn === 2) {
        finishClock = Date.parse("2026-12-24T01:00:05Z"); // crosses 09:00 right as submit_analysis runs
      }
    },
  });
  const beforeFinish = hits();
  const finishReport = await runHarness({ articleIds: [finishId], limit: 3, offPeak: true, checkpoint: checkpointFile("peak-finish"), model: "default" }, {
    now: () => finishClock,
  });
  assert.equal(finishReport.stopReason, "peak_hours");
  assert.equal(finishReport.counts.processed, 1);
  assert.equal(hits() - beforeFinish, 2, "finish call blocked after entering peak hours");

  // 4) Unknown year (2028) conservative mode emits warning and blocks Saturday 10:00 Beijing.
  const unknownId = await makeArticle("peak-unknown-year");
  const unknownReport = await runHarness({ articleIds: [unknownId], limit: 3, offPeak: true, checkpoint: checkpointFile("peak-unknown"), model: "default" }, {
    now: () => Date.parse("2028-01-01T02:00:00Z"), // Saturday 10:00 Beijing in unconfigured year 2028
  });
  assert.equal(unknownReport.stopReason, "peak_hours");
  assert.ok(unknownReport.warnings.some((w) => w.includes("2028")));
});

test("chatTurn integrates circuit breaker (open / cached does not clear / half-open probe) and stays strictly single-path", async () => {
  const baseMsg = [{ role: "system" as const, content: HARNESS_SYSTEM }, { role: "user" as const, content: `circuit-${T}` }];
  const before = hits();
  // First seed a valid cached receipt to verify reusing it later cannot clear an open circuit.
  useScenario({ protocol: "native", argsFor: () => ({}), custom: () => ({ tool: "finish", arguments: { reason: "queue_empty" } }) });
  const cached = await chatTurn({ model: "default", purpose: "harness_turn", subject: `circuit-seed:${T}`, promptVersion: "v1", messages: baseMsg, json: false });
  assert.equal(cached.reused, false);
  const afterSeed = hits();

  useScenario({ protocol: "native", argsFor: () => ({}), errorStatus: { status: 503, body: { error: "down" } } });
  for (let i = 0; i < 10; i += 1) {
    await assert.rejects(
      () => chatTurn({ model: "default", purpose: "harness_turn", subject: `circuit-fail:${T}:${i}`, promptVersion: "v1", messages: [{ role: "user", content: `f-${T}-${i}` }], json: false }),
    );
  }
  assert.equal(hits() - afterSeed, 10);
  const [circuitRow] = await sql<{ value: { openUntil: number } }[]>`SELECT value FROM settings WHERE key = 'model.circuit.llm'`;
  assert.ok((circuitRow?.value?.openUntil ?? 0) > Date.now(), "10 transport failures must open model.circuit.llm");

  // Reusing cached answer must NOT clear open circuit.
  const reused = await chatTurn({ model: "default", purpose: "harness_turn", subject: `circuit-seed:${T}`, promptVersion: "v1", messages: baseMsg, json: false });
  assert.equal(reused.reused, true);
  const [stillOpen] = await sql<{ value: { openUntil: number } }[]>`SELECT value FROM settings WHERE key = 'model.circuit.llm'`;
  assert.ok((stillOpen?.value?.openUntil ?? 0) > Date.now(), "cached reuse must not clear open circuit");

  // Next distinct call fails immediately with CircuitOpenError without hitting provider or reserving receipt.
  const hitsWhenOpen = hits();
  await assert.rejects(
    () => chatTurn({ model: "default", purpose: "harness_turn", subject: `circuit-blocked:${T}`, promptVersion: "v1", messages: [{ role: "user", content: `blocked-${T}` }], json: false }),
    CircuitOpenError,
  );
  assert.equal(hits(), hitsWhenOpen, "open circuit makes 0 HTTP requests");
  assert.equal((await sql`SELECT 1 FROM receipts WHERE subject = ${`circuit-blocked:${T}`}`).length, 0);

  // Half-open probe after cooldown closes circuit on success.
  await sql`UPDATE settings SET value = jsonb_set(value, '{openUntil}', ${sql.json(Date.now() - 1)}) WHERE key = 'model.circuit.llm'`;
  useScenario({ protocol: "native", argsFor: () => ({}), custom: () => ({ tool: "finish", arguments: { reason: "queue_empty" } }) });
  const probe = await chatTurn({ model: "default", purpose: "harness_turn", subject: `circuit-probe:${T}`, promptVersion: "v1", messages: [{ role: "user", content: `probe-${T}` }], json: false });
  assert.equal(probe.model, "default", "strictly single-path: stays on default model");
  const [closedRow] = await sql<{ value: { openUntil: number; failures: number } }[]>`SELECT value FROM settings WHERE key = 'model.circuit.llm'`;
  assert.equal(closedRow?.value?.openUntil, 0);
  assert.equal(closedRow?.value?.failures, 0);
  assert.ok(hits() > before);
});

test("callWithStopLoss stops immediately on off/budget/busy/circuit/unknown/auth/quota/unusable and retries transient outage once", async () => {
  const id = await makeArticle("stoploss-matrix");
  const cases: Array<{ name: string; expectedReason: string; expectedHits: number; run: () => Promise<import("@gamesnews/backend/editorial/harness/runner").HarnessRunReport> }> = [
    {
      name: "off",
      expectedReason: "model_unavailable",
      expectedHits: 0,
      run: async () => {
        const prev = config.modelCallsEnabled;
        config.modelCallsEnabled = false;
        try { return await runHarness({ articleIds: [id], limit: 2, checkpoint: checkpointFile("sl-off"), model: "default" }, { now: offlineNow }); }
        finally { config.modelCallsEnabled = prev; }
      },
    },
    {
      name: "budget",
      expectedReason: "service_budget_exhausted",
      expectedHits: 0,
      run: async () => {
        await sql`UPDATE budgets SET per_day = 0 WHERE service = 'llm'`;
        try { return await runHarness({ articleIds: [id], limit: 2, checkpoint: checkpointFile("sl-budget"), model: "default" }, { now: offlineNow }); }
        finally { await sql`UPDATE budgets SET per_day = 10000 WHERE service = 'llm'`; }
      },
    },
    {
      name: "circuit_open",
      expectedReason: "circuit_open",
      expectedHits: 0,
      run: async () => {
        await sql`INSERT INTO settings (key, value, updated_by) VALUES ('model.circuit.llm', ${sql.json({ failures: 10, firstFailureAt: Date.now(), openUntil: Date.now() + 60_000, probe: null, probeUntil: 0 })}, 'test')
          ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
        return runHarness({ articleIds: [id], limit: 2, checkpoint: checkpointFile("sl-circuit"), model: "default" }, { now: offlineNow });
      },
    },
    {
      name: "auth_401",
      expectedReason: "auth_failed",
      expectedHits: 1,
      run: async () => {
        useScenario({ protocol: "native", argsFor: () => ({}), errorStatus: { status: 401, body: { error: { code: "invalid_api_key", message: "bad key" } } } });
        return runHarness({ articleIds: [id], limit: 2, checkpoint: checkpointFile("sl-401"), model: "default" }, { now: offlineNow });
      },
    },
    {
      name: "quota_402",
      expectedReason: "quota_exhausted",
      expectedHits: 1,
      run: async () => {
        useScenario({ protocol: "native", argsFor: () => ({}), errorStatus: { status: 402, body: { error: { message: "insufficient balance" } } } });
        return runHarness({ articleIds: [id], limit: 2, checkpoint: checkpointFile("sl-402"), model: "default" }, { now: offlineNow });
      },
    },
    {
      name: "unusable_output",
      expectedReason: "unusable_output",
      expectedHits: 1,
      run: async () => {
        useScenario({ protocol: "native", argsFor: () => ({}), custom: () => ({ httpError: { status: 200, body: "not-json" } }) });
        return runHarness({ articleIds: [id], limit: 2, checkpoint: checkpointFile("sl-unusable"), model: "default" }, { now: offlineNow });
      },
    },
    {
      name: "unknown_timeout",
      expectedReason: "unknown_receipt",
      expectedHits: 0,
      run: async () => runHarness({ articleIds: [id], limit: 2, timeoutMs: 25, checkpoint: checkpointFile("sl-unknown"), model: "default" }, {
        now: offlineNow,
        callTurn: async () => { throw new (await import("@gamesnews/backend/providers/receipts")).ReceiptUnknownError(999, "timeout"); },
      }),
    },
    {
      name: "busy_receipt",
      expectedReason: "receipt_busy",
      expectedHits: 0,
      run: async () => runHarness({ articleIds: [id], limit: 2, checkpoint: checkpointFile("sl-busy"), model: "default" }, {
        now: offlineNow,
        callTurn: async () => { throw new (await import("@gamesnews/backend/providers/receipts")).ReceiptBusyError("in flight"); },
      }),
    },
  ];
  for (const c of cases) {
    await sql`DELETE FROM receipts`;
    await sql`DELETE FROM settings WHERE key LIKE 'model.circuit.%' OR key LIKE 'provider.stop.%'`;
    const before = hits();
    const report = await c.run();
    assert.equal(report.stopReason, c.expectedReason, `${c.name} stopReason`);
    assert.equal(hits() - before, c.expectedHits, `${c.name} HTTP hits`);
    if (c.name === "unknown_timeout") assert.equal(report.errors.length, 1);
  }

  // Transient 503 with varying error text normalizes to the same signature and stops after 2 hits.
  await sql`DELETE FROM receipts`;
  await sql`DELETE FROM settings WHERE key LIKE 'model.circuit.%' OR key LIKE 'provider.stop.%'`;
  let n = 0;
  useScenario({
    protocol: "native",
    argsFor: () => ({}),
    custom: () => {
      n += 1;
      return { httpError: { status: 503, body: { error: { code: "overloaded", message: `req-${n}-${Date.now()}` } } } };
    },
  });
  const beforeOutage = hits();
  const outageReport = await runHarness({ articleIds: [id], limit: 2, checkpoint: checkpointFile("sl-outage"), model: "default" }, {
    now: offlineNow,
    sleep: async () => {},
  });
  assert.equal(outageReport.stopReason, "same_error_twice");
  assert.equal(hits() - beforeOutage, 2);
});

test("missing or invalid usage applies conservative upper-bound billing and stops batch; reused turn does not trigger", async () => {
  const cases: Array<{ name: string; usage: unknown }> = [
    { name: "null", usage: null },
    { name: "negative", usage: { prompt_tokens: -5, completion_tokens: 10 } },
    { name: "float", usage: { prompt_tokens: 100.5, completion_tokens: 10 } },
    { name: "cached_gt_prompt", usage: { prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 150 } } },
  ];
  for (const c of cases) {
    await sql`DELETE FROM receipts`;
    const id = await makeArticle(`missing-usage-${c.name}`);
    const nextId = await makeArticle(`missing-usage-next-${c.name}`);
    useScenario({
      protocol: "native",
      argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision),
      usage: () => c.usage as Record<string, unknown>,
    });
    const before = hits();
    const warns: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => { warns.push(args.map(String).join(" ")); };
    try {
      const report = await runHarness({ articleIds: [id, nextId], limit: 5, checkpoint: checkpointFile(`mu-${c.name}`), model: "default" }, { now: offlineNow });
      assert.equal(report.stopReason, "missing_usage", c.name);
      assert.equal(report.usage.missingUsageCalls, 1, c.name);
      assert.ok(report.usage.rawTokens > 0, `${c.name} must bill conservative non-zero rawTokens`);
      assert.ok(report.usage.estimatedCostCny > 0, `${c.name} must bill conservative non-zero CNY`);
      assert.equal(report.turns[0]?.usageEstimated, true, c.name);
      assert.equal(hits() - before, 1, `${c.name} must stop batch without further model calls`);
      assert.ok(warns.some((w) => w.includes("missingUsage")), c.name);
    } finally {
      console.warn = origWarn;
    }
    await sql`UPDATE articles SET processing_state = 'skipped', processing_error = 'test cleanup' WHERE id IN ${sql([id, nextId])}`;
  }

  // Reused turn with missing usage must NOT trigger missing_usage stop-loss.
  const reuseId = await makeArticle("missing-usage-reused");
  useScenario({ protocol: "native", argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision) });
  const reusedReport = await runHarness({ articleIds: [reuseId], limit: 2, checkpoint: checkpointFile("mu-reused"), model: "default" }, {
    now: offlineNow,
    callTurn: async () => ({
      receiptId: 12, reused: true, model: "default", usage: null, latencyMs: 0, finishReason: "tool_calls", content: "",
      toolCalls: [{ id: "c1", type: "function", function: { name: "finish", arguments: '{"reason":"queue_empty"}' } }],
      message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "finish", arguments: '{"reason":"queue_empty"}' } }] },
    }),
  });
  assert.equal(reusedReport.stopReason, "queue_empty");
  assert.equal(reusedReport.usage.missingUsageCalls, 0);
});

test("receiptIds are deduplicated preserving order across report, checkpoint, and DB", async () => {
  const id = await makeArticle("dedup-receipts");
  let callNum = 0;
  useScenario({ protocol: "native", argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision) });
  const cp = checkpointFile("dedup-receipts");
  const report = await runHarness({ articleIds: [id], limit: 2, checkpoint: cp, model: "default" }, {
    now: offlineNow,
    callTurn: async () => {
      callNum += 1;
      const usage = { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 } };
      if (callNum === 1) {
        const tc = { id: "c1", type: "function" as const, function: { name: "next_articles", arguments: '{"limit":1}' } };
        return { receiptId: 10, reused: false, model: "default", usage, latencyMs: 1, finishReason: "tool_calls", content: "", toolCalls: [tc], message: { role: "assistant", content: null, tool_calls: [tc] } };
      }
      if (callNum === 2) {
        const tc = { id: "c2", type: "function" as const, function: { name: "submit_analysis", arguments: JSON.stringify(validArgs(id, 1, { summaryZh: "Star Voyage foreign" })) } };
        return { receiptId: 42, reused: false, model: "default", usage, latencyMs: 1, finishReason: "tool_calls", content: "", toolCalls: [tc], message: { role: "assistant", content: null, tool_calls: [tc] } };
      }
      if (callNum === 3) {
        const tc = { id: "c3", type: "function" as const, function: { name: "submit_analysis", arguments: JSON.stringify(validArgs(id, 1)) } };
        return { receiptId: 42, reused: false, model: "default", usage, latencyMs: 1, finishReason: "tool_calls", content: "", toolCalls: [tc], message: { role: "assistant", content: null, tool_calls: [tc] } };
      }
      const tc = { id: "c4", type: "function" as const, function: { name: "finish", arguments: '{"reason":"queue_empty"}' } };
      return { receiptId: 99, reused: false, model: "default", usage, latencyMs: 1, finishReason: "tool_calls", content: "", toolCalls: [tc], message: { role: "assistant", content: null, tool_calls: [tc] } };
    },
  });
  assert.equal(report.counts.processed, 1);
  assert.deepEqual(report.articles[0]?.receiptIds, [42]);
  const savedCp = JSON.parse(readFileSync(cp, "utf8")) as { articles: Record<string, { receiptIds: number[] }> };
  assert.deepEqual(savedCp.articles[`${id}@1`]?.receiptIds, [42]);
  assert.deepEqual((await row(id)).receipt_ids, [42]);
});

test("candidate keyset pagination scans beyond 500 articles and honors processing_retry_at", async () => {
  // Insert 505 newer articles waiting for page extraction (filtered after paging) plus 1 older eligible article and 1 backed-off article.
  const olderEligible = await makeArticle("page-eligible");
  await sql`UPDATE articles SET discovered_at = '2026-12-01T00:00:00Z' WHERE id = ${olderEligible}`;
  const backedOff = await makeArticle("page-backoff");
  await sql`UPDATE articles SET discovered_at = '2026-12-24T00:00:00Z', processing_retry_at = now() + interval '1 hour' WHERE id = ${backedOff}`;
  const dueRetry = await makeArticle("page-due-retry");
  await sql`UPDATE articles SET discovered_at = '2026-12-23T00:00:00Z', processing_retry_at = now() - interval '1 minute' WHERE id = ${dueRetry}`;

  const values = Array.from({ length: 505 }, (_, i) => ({
    id: `bulk-${T}-${i}`,
    source_id: SOURCE,
    identity_key: `bulk-${T}-${i}`,
    url: `https://example.com/${T}-bulk-${i}`,
    title: `等待正文 ${i}`,
    body_text: null,
    excerpt: "有摘要，但仍在等待正文",
    body_status: "pending",
    discovered_at: new Date("2026-12-22T00:00:00Z"),
    timeline_at: new Date("2026-12-22T00:00:00Z"),
    processing_state: "new",
  }));
  await sql`INSERT INTO articles ${sql(values)}`;

  useScenario({ protocol: "native", argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision) });
  const report = await runHarness({ limit: 5, checkpoint: checkpointFile("keyset-page"), model: "default" }, { now: offlineNow });
  const processed = report.articles.filter((a) => a.outcome === "processed").map((a) => a.articleId);
  assert.ok(processed.includes(dueRetry), "due processing_retry_at article must be picked up");
  assert.ok(processed.includes(olderEligible), "article behind >500 filtered rows must not starve");
  assert.ok(!processed.includes(backedOff), "future processing_retry_at article must be skipped");
});

test("explicit --article rejects invalid lists, checks @revision, and aborts on mid-run revision bump", async () => {
  const id = await makeArticle("rev-check");
  await assert.rejects(() => runHarness({ articleIds: [], limit: 1 }), HarnessInvalidInputError);
  await assert.rejects(() => runHarness({ articleIds: [id, id], limit: 1 }), HarnessInvalidInputError);
  await assert.rejects(() => runHarness({ articleIds: Array.from({ length: 501 }, (_, i) => `x-${i}`), limit: 1 }), HarnessInvalidInputError);

  const beforeMismatch = hits();
  const mismatchReport = await runHarness({ articleIds: [`${id}@99`], limit: 1, checkpoint: checkpointFile("rev-mismatch"), model: "default" }, { now: offlineNow });
  assert.equal(hits(), beforeMismatch);
  assert.equal(mismatchReport.counts.processed, 0);
  assert.equal(mismatchReport.articles.find((a) => a.articleId === id)?.reason, "explicit_revision_mismatch");

  // Mid-run revision bump between next_articles and submit_analysis stops writing stale result.
  useScenario({
    protocol: "native",
    argsFor: (articleId) => validArgs(articleId, 1),
  });
  let bumped = false;
  const origCall = async (opts: Parameters<typeof chatTurn>[0]) => {
    if (!bumped && opts.subject.includes(":turn:1")) {
      bumped = true;
      await sql`UPDATE articles SET revision = 2 WHERE id = ${id}`;
    }
    return chatTurn(opts);
  };
  const bumpReport = await runHarness({ articleIds: [`${id}@1`], limit: 1, checkpoint: checkpointFile("rev-bump"), model: "default" }, {
    now: offlineNow,
    callTurn: origCall,
  });
  assert.equal(bumpReport.counts.processed, 0);
  assert.equal(bumpReport.articles.find((a) => a.articleId === id)?.reason, "revision_changed");
  assert.equal(await analysisCount(id), 0);
});

test("CLI exit codes: lock conflict exits 2 without modifying checkpoint; abnormal stop exits 1; normal exits 0", async () => {
  const runCli = (args: string[], env: NodeJS.ProcessEnv) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(process.execPath, ["scripts/harness-editor.ts", ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => { stdout += String(chunk); });
      child.stderr.on("data", (chunk) => { stderr += String(chunk); });
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    });
  const id = await makeArticle("cli-exit");
  const cp = checkpointFile("cli-lock");
  const sentinel = JSON.stringify({ version: 1, updatedAt: "2026-01-01T00:00:00.000Z", articles: {}, runs: [] });
  writeFileSync(cp, sentinel);

  const cliEnv = { ...process.env, GAMESNEWS_PIPELINE_ENGINE: "harness", MODEL_CALLS_ENABLED: "true" };
  const blocker = await sql.reserve();
  await blocker`SELECT pg_advisory_lock(hashtext('gamesnews.harness.editor'))`;
  try {
    const lockedRes = await runCli([`--article=${id}`, "--limit=1", `--checkpoint=${cp}`], cliEnv);
    assert.equal(lockedRes.status, 2, `lock conflict must exit 2, got ${lockedRes.status}: ${lockedRes.stderr}`);
    assert.equal(readFileSync(cp, "utf8"), sentinel, "lock conflict must not touch checkpoint");
  } finally {
    await blocker`SELECT pg_advisory_unlock(hashtext('gamesnews.harness.editor'))`;
    blocker.release();
  }

  const authReportPath = checkpointFile("cli-auth-report");
  useScenario({ protocol: "native", argsFor: () => ({}), errorStatus: { status: 401, body: { error: { code: "invalid_api_key", message: "bad" } } } });
  const authRes = await runCli([`--article=${id}`, "--limit=1", `--checkpoint=${checkpointFile("cli-auth")}`, `--report=${authReportPath}`], cliEnv);
  assert.equal(authRes.status, 1, `auth_failed stop-loss must exit 1, got ${authRes.status}: ${authRes.stderr}`);
  assert.equal(JSON.parse(readFileSync(authReportPath, "utf8")).stopReason, "auth_failed");

  await sql`DELETE FROM receipts`;
  const okReportPath = checkpointFile("cli-ok-report");
  useScenario({ protocol: "native", argsFor: (articleId) => validArgs(articleId, 1) });
  const okRes = await runCli([`--article=${id}`, "--limit=1", `--checkpoint=${checkpointFile("cli-ok")}`, `--report=${okReportPath}`], cliEnv);
  assert.equal(okRes.status, 0, `normal run must exit 0, got ${okRes.status}: ${okRes.stderr}`);
  const okReport = JSON.parse(readFileSync(okReportPath, "utf8"));
  assert.equal(okReport.stopReason, "limit_reached");
  assert.equal(okReport.counts.processed, 1);
});

// ======================== PR B (item:134) DB tests ========================

test("PR B schedule: idle daily shared budget, lock conflict ok, stop-loss persistence & clear, job_runs sanitization", async () => {
  await sql`DELETE FROM settings WHERE key LIKE 'harness.schedule.%'`;
  await sql`DELETE FROM audit_log WHERE action = 'harness.stop_loss.clear'`;
  const a1 = await makeArticle("sched-b1");
  const a2 = await makeArticle("sched-b2");
  const a3 = await makeArticle("sched-b3");
  useScenario({
    protocol: "native",
    argsFor: (articleId) => validArgs(articleId, 1),
    usage: () => ({ prompt_tokens: 1000, completion_tokens: 500, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 } }),
  });

  // Lock conflict returns ok with stopReason: locked and does not trip stop-loss.
  const blocker = await sql.reserve();
  await blocker`SELECT pg_advisory_lock(hashtext('gamesnews.harness.editor'))`;
  try {
    const locked = await runHarnessScheduled({
      env: { ...process.env, GAMESNEWS_PIPELINE_ENGINE: "harness", MODEL_CALLS_ENABLED: "true", HARNESS_BATCH_MODE: "idle", HARNESS_BATCH_LIMIT: "1", HARNESS_BUDGET_RAW: "6000", HARNESS_BUDGET_CNY: "10" },
      now: offlineNow,
      checkpointPath: checkpointFile("sched-locked"),
    });
    assert.equal(locked.stopReason, "locked");
    assert.equal(await getHarnessStopLoss(), null);
  } finally {
    await blocker`SELECT pg_advisory_unlock(hashtext('gamesnews.harness.editor'))`;
    blocker.release();
  }

  // First idle run processes 1 article (2 turns * 1500 = 3000 raw tokens, 50% of 6000 daily budget; limit_reached skips finish).
  const envIdle = { ...process.env, GAMESNEWS_PIPELINE_ENGINE: "harness", MODEL_CALLS_ENABLED: "true", HARNESS_BATCH_MODE: "idle", HARNESS_BATCH_LIMIT: "1", HARNESS_BUDGET_RAW: "6000", HARNESS_BUDGET_CNY: "10" };
  const r1 = await recordRun(HARNESS_SCHEDULE_NAME, () => runHarnessScheduled({ env: envIdle, now: offlineNow, checkpointPath: checkpointFile("sched-idle") }));
  assert.equal(r1.counts.processed, 1);
  assert.equal(r1.dailyBudget?.rawTokens, 3000);
  const daily1 = await getHarnessDailyBudget("2026-12-24");
  assert.equal(daily1.rawTokens, 3000);

  // Second idle run reuses the cached initial next_articles receipt (0 cost) and charges submit_analysis (+1500 -> 4500).
  await runHarnessScheduled({ env: envIdle, now: () => OFFLINE_CLOCK + 5 * 60_000, checkpointPath: checkpointFile("sched-idle") });
  const daily2 = await getHarnessDailyBudget("2026-12-24");
  assert.equal(daily2.rawTokens, 4500, `expected shared daily budget to accumulate across runs (reusing turn 1 receipt), got ${daily2.rawTokens}`);

  // Third idle run charges submit_analysis (+1500 -> 6000, reaching 100% daily budget hard limit).
  await runHarnessScheduled({ env: envIdle, now: () => OFFLINE_CLOCK + 10 * 60_000, checkpointPath: checkpointFile("sched-idle") });
  const daily3 = await getHarnessDailyBudget("2026-12-24");
  assert.equal(daily3.rawTokens, 6000);

  // Fourth idle run hits persisted daily budget exhausted and makes 0 model calls.
  const beforeExhausted = hits();
  const r4 = await runHarnessScheduled({ env: envIdle, now: () => OFFLINE_CLOCK + 15 * 60_000, checkpointPath: checkpointFile("sched-idle") });
  assert.equal(r4.stopReason, "daily_budget_exhausted");
  assert.equal(hits(), beforeExhausted);
  assert.ok([a1, a2, a3].length === 3);

  // Stop-loss persistence + job_runs marked failed with sanitized detail + recovery clear.
  await sql`DELETE FROM settings WHERE key = ${HARNESS_BUDGET_SETTING}`;
  await sql`DELETE FROM receipts`;
  const a4 = await makeArticle("sched-stoploss");
  useScenario({ protocol: "native", argsFor: () => ({}), errorStatus: { status: 401, body: { error: { message: "bad Bearer sk-secret1234567890" } } } });
  await assert.rejects(
    () => recordRun(HARNESS_SCHEDULE_NAME, () => runHarnessScheduled({ env: { ...envIdle, HARNESS_BUDGET_RAW: "100000" }, now: offlineNow, checkpointPath: checkpointFile("sched-sl") })),
  );
  const [failedJob] = await sql<{ status: string; error: string | null; detail: Record<string, any> }[]>`
    SELECT status, error, detail FROM job_runs WHERE job = ${HARNESS_SCHEDULE_NAME} ORDER BY id DESC LIMIT 1`;
  assert.equal(failedJob!.status, "failed");
  assert.equal(failedJob!.detail.stopReason, "auth_failed");
  assert.doesNotMatch(String(failedJob!.error ?? ""), /sk-secret1234567890/);
  assert.ok((await getHarnessStopLoss())?.active);

  // Subsequent 5-min cron tick stays paused with 0 model calls while stop-loss is active.
  const beforePaused = hits();
  const paused = await runHarnessScheduled({ env: { ...envIdle, HARNESS_BUDGET_RAW: "100000" }, now: () => OFFLINE_CLOCK + 5 * 60_000, checkpointPath: checkpointFile("sched-sl") });
  assert.equal(paused.stopReason, "stop_loss_paused");
  assert.equal(hits(), beforePaused);

  assert.equal(await clearHarnessStopLoss("test-op", "fixed api key"), true);
  assert.equal(await getHarnessStopLoss(), null);
  assert.equal((await sql`SELECT 1 FROM audit_log WHERE action = 'harness.stop_loss.clear'`).length, 1);

  // Invalid config rejects with failed job_runs and 0 model calls.
  const beforeInvalid = hits();
  await assert.rejects(
    () => recordRun(HARNESS_SCHEDULE_NAME, () => runHarnessScheduled({ env: { ...envIdle, HARNESS_RESCORE_BAND: "-2" }, now: offlineNow, checkpointPath: checkpointFile("sched-inv") })),
  );
  assert.equal(hits(), beforeInvalid);
  assert.ok(a4);
});

test("PR B schedule: twice mode slot deduplication, restart no-backfill, SIGTERM graceful stop, and conditional cron registration", async () => {
  await sql`DELETE FROM settings WHERE key LIKE 'harness.schedule.%'`;
  const id = await makeArticle("twice-1");
  useScenario({ protocol: "native", argsFor: (articleId) => validArgs(articleId, 1) });
  const envTwice = { ...process.env, GAMESNEWS_PIPELINE_ENGINE: "harness", MODEL_CALLS_ENABLED: "true", HARNESS_BATCH_MODE: "twice", HARNESS_BATCH_LIMIT: "1", HARNESS_BUDGET_RAW: "100000", HARNESS_BUDGET_CNY: "5" };

  // Outside slot (e.g. 08:30 Beijing) does not backfill.
  const beforeOut = hits();
  const outside = await runHarnessScheduled({ env: envTwice, now: offlineNow, checkpointPath: checkpointFile("twice") });
  assert.equal(outside.stopReason, "outside_twice_slot");
  assert.equal(hits(), beforeOut);

  // Morning slot 06:15 Beijing runs once.
  const morningMs = Date.parse("2026-12-23T22:15:00Z"); // 2026-12-24 06:15 Beijing
  const m1 = await runHarnessScheduled({ env: envTwice, now: () => morningMs, checkpointPath: checkpointFile("twice") });
  assert.equal(m1.slot, "2026-12-24:morning");
  assert.equal(m1.counts.processed, 1);

  // Re-trigger / restart inside same morning slot does not rerun.
  const beforeDup = hits();
  const m2 = await runHarnessScheduled({ env: envTwice, now: () => morningMs + 10 * 60_000, checkpointPath: checkpointFile("twice") });
  assert.equal(m2.stopReason, "slot_already_used");
  assert.equal(hits(), beforeDup);

  // Evening slot 19:15 Beijing runs normally even after morning slot.
  await makeArticle("twice-2");
  const eveningMs = Date.parse("2026-12-24T11:15:00Z"); // 2026-12-24 19:15 Beijing
  const e1 = await runHarnessScheduled({ env: envTwice, now: () => eveningMs, checkpointPath: checkpointFile("twice") });
  assert.equal(e1.slot, "2026-12-24:evening");
  assert.equal(e1.counts.processed, 1);

  // SIGTERM graceful stop lets in-flight turn persist its receipt and stops before next turn.
  const sId = await makeArticle("sigterm-1");
  const ac = new AbortController();
  let calls = 0;
  const sigReport = await runHarness({ articleIds: [sId], limit: 1, signal: ac.signal, checkpoint: checkpointFile("sigterm"), model: "default" }, {
    now: offlineNow,
    callTurn: async (opts) => {
      calls += 1;
      const res = await chatTurn(opts);
      ac.abort(); // Simulate SIGTERM arriving while turn 1 is in flight
      return res;
    },
  });
  assert.equal(calls, 1);
  assert.equal(sigReport.stopReason, "shutdown");
  assert.equal((await sql`SELECT 1 FROM receipts WHERE purpose = 'harness_turn' AND status IN ('received', 'completed')`).length >= 1, true);
  assert.ok(id);

  // Conditional cron registration and retirement in schedules.ts.
  const boss = await getBoss();
  const prevMode = process.env.HARNESS_BATCH_MODE;
  const prevModel = process.env.MODEL_CALLS_ENABLED;
  try {
    process.env.HARNESS_BATCH_MODE = "idle";
    process.env.MODEL_CALLS_ENABLED = "true";
    await registerSchedules(boss);
    const idleSched = (await boss.getSchedules()).find((s) => s.name === `cron.${HARNESS_SCHEDULE_NAME}`);
    assert.equal(idleSched?.cron, HARNESS_IDLE_CRON);

    process.env.HARNESS_BATCH_MODE = "twice";
    await registerSchedules(boss);
    const twiceSched = (await boss.getSchedules()).find((s) => s.name === `cron.${HARNESS_SCHEDULE_NAME}`);
    assert.equal(twiceSched?.cron, HARNESS_TWICE_CRON);

    process.env.HARNESS_BATCH_MODE = "off";
    await registerSchedules(boss);
    assert.equal(await boss.getQueue(`cron.${HARNESS_SCHEDULE_NAME}`), null);
  } finally {
    if (prevMode === undefined) delete process.env.HARNESS_BATCH_MODE;
    else process.env.HARNESS_BATCH_MODE = prevMode;
    if (prevModel === undefined) delete process.env.MODEL_CALLS_ENABLED;
    else process.env.MODEL_CALLS_ENABLED = prevModel;
  }
});

test("PR B routing & rerun guard: queueProcessing skips content.analyze for editorial, sweep unblocked, admin rerun 409", async () => {
  const ed = await makeArticle("route-ed");
  const realRetry = new Date(Date.now() + 30 * 60_000);
  await sql`UPDATE articles SET processing_queued_at = now(), processing_retry_at = ${realRetry} WHERE id = ${ed}`;
  const jobId = await queueProcessing(ed, { attemptTag: "tag-keep" });
  assert.equal(jobId, null, "editorial article must not enqueue content.analyze under harness");
  const [edRow] = await sql<{ processing_state: string; processing_queued_at: Date | null; processing_attempt_tag: string | null; processing_retry_at: Date | null }[]>`
    SELECT processing_state, processing_queued_at, processing_attempt_tag, processing_retry_at FROM articles WHERE id = ${ed}`;
  assert.equal(edRow!.processing_state, "new");
  assert.equal(edRow!.processing_queued_at, null);
  assert.equal(edRow!.processing_attempt_tag, "tag-keep");
  assert.equal(edRow!.processing_retry_at?.getTime(), realRetry.getTime(), "real processing_retry_at preserved");

  // Pending extraction editorial article still routes to extractBody.
  const extractId = await makeArticle("route-extract", { bodyText: null, excerpt: null, bodyStatus: "pending" });
  const extJob = await queueProcessing(extractId);
  assert.ok(extJob, "pending extraction still enqueues");

  // Non-editorial hot_signal still routes to group.
  const hotSource = `harness-route-hot-${T}`;
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at)
    VALUES (${hotSource}, 'Hot route', 'x_search', 'T2', 'hot_signal', '2100-01-01') ON CONFLICT (id) DO NOTHING`;
  const hotId = (await upsertMaterial({
    sourceId: hotSource, url: `https://example.com/${T}-hot-route`, title: "hot signal", bodyText: "discussion",
    bodyStatus: "ok", via: "fetch", publishedAt: new Date("2026-12-23T01:00:00Z"),
  } as never)).articleId;
  assert.ok(await queueProcessing(hotId), "non-editorial signal routes to group");

  // sweepUnprocessed with >500 waiting editorial new articles must not starve pending extraction or non-editorial.
  const filler = Array.from({ length: 505 }, (_, i) => ({
    id: `sweep-fill-${T}-${i}`, source_id: SOURCE, identity_key: `sweep-fill-${T}-${i}`,
    url: `https://example.com/${T}-sweep-${i}`, title: `filler ${i}`, body_text: BODY, body_status: "ok",
    created_at: new Date(Date.now() - 10 * 60_000), discovered_at: new Date(Date.now() - 5 * 60_000),
    timeline_at: new Date(Date.now() - 5 * 60_000), processing_state: "new",
  }));
  await sql`INSERT INTO articles ${sql(filler)}`;
  const oldExt = await makeArticle("sweep-old-ext", { bodyText: null, excerpt: null, bodyStatus: "pending" });
  await sql`UPDATE articles SET created_at = now() - interval '20 minutes', discovered_at = now() - interval '20 minutes', processing_queued_at = NULL WHERE id = ${oldExt}`;
  const oldHot = (await upsertMaterial({
    sourceId: hotSource, url: `https://example.com/${T}-old-hot`, title: "old hot signal", bodyText: "discussion",
    bodyStatus: "ok", via: "fetch", publishedAt: new Date("2026-12-23T01:00:00Z"),
  } as never)).articleId;
  await sql`UPDATE articles SET created_at = now() - interval '20 minutes', discovered_at = now() - interval '20 minutes', processing_queued_at = NULL WHERE id = ${oldHot}`;
  const swept = await sweepUnprocessed();
  assert.ok(swept.enqueued >= 2, `sweep must reach pending extraction and hot signal past >500 editorial rows, got ${swept.enqueued}`);

  // admin/content.ts rerun returns 409 Conflict when same revision already has an analysis under harness.
  const analyzedId = await makeArticle("rerun-409");
  await sql`UPDATE articles SET processing_state = 'analyzed' WHERE id = ${analyzedId}`;
  await sql`INSERT INTO analyses (article_id, input_revision, origin, model, prompt_version, receipt_ids, relevance, title_zh, summary_zh, score, selected, output)
            VALUES (${analyzedId}, 1, 'model', 'default', 'v', '{}', 'pass', '标题', '摘要', 80, true, '{}')`;
  await assert.rejects(
    () => rerun(analyzedId, "analyze", `rerun-409-${T}`, "admin"),
    (err: unknown) => (err as { code?: string }).code === "conflict",
  );
  // Fresh article without analysis for current revision is allowed.
  const freshId = await makeArticle("rerun-fresh");
  const allowed = await rerun(freshId, "analyze", `rerun-fresh-${T}`, "admin");
  assert.ok(allowed !== null);
});

test("PR B atomic commit: analysis, publication, group enqueue, queue stamp clear in one TX; stale excluded from processed", async () => {
  await getBoss();
  const id = await makeArticle("atomic-ok");
  const receiptRow = (await sql<{ id: number }[]>`
    INSERT INTO receipts (logical_key, service, model, purpose, subject, status, request, response)
    VALUES (${`atomic-${T}`}, 'llm', 'test-model', 'harness_turn', ${`article:${id}@1`}, 'received', '{}', '{}') RETURNING id`)[0]!;
  const args = validArgs(id, 1);
  const res = await commitHarnessAnalysis({
    articleId: id,
    revision: 1,
    normalized: {
      articleId: id, revision: 1, scope: "single", fact: args.fact as never,
      itemType: "game_release", subtype: "新作公布", category: "releases", tags: ["新作公布"],
      platforms: ["PC"], topics: [], subjects: [], authorRole: "observer",
      dimensions: { sig: 9, nov: 9, cred: 9, reson: 8, act: 9 },
      scoreWeights: { version: "v2-selection-score-2026", itemType: "game_release", weights: { sig: 3, nov: 2, cred: 2, reson: 2, act: 1 } },
      attentionScore: 88, titleZh: "星海远征公布发售日期", summaryZh: "星海远征今日公布发售日期，将于 2026 年 3 月 5 日发售。",
      reasonZh: "明确日期。", titleEn: "Star Voyage release date", summaryEn: "Star Voyage launches March 5, 2026.",
      reasonEn: "Confirmed date.",
      identityGuard: { outcome: "pass", unsupportedTitleEntityIds: [], unsupportedSummaryEntityIds: [] },
      warnings: [],
    },
    prefilter: { label: "PASS", reason: "ok" },
    threshold: 60,
    model: "default",
    receiptIds: [receiptRow.id],
    reused: false,
    protocol: "native",
    repairsUsed: 0,
    participationMode: "editorial",
    historical: false,
  });
  assert.equal(res.stale, false);
  assert.equal((await sql`SELECT 1 FROM publications WHERE article_id = ${id}`).length, 1);
  assert.equal((await sql`SELECT 1 FROM pgboss.job WHERE name = 'events.group' AND singleton_key = ${id}`).length, 1);
  const [st] = await sql<{ processing_queued_at: Date | null; processing_attempts: number; processing_retry_at: Date | null }[]>`
    SELECT processing_queued_at, processing_attempts, processing_retry_at FROM articles WHERE id = ${id}`;
  assert.equal(st!.processing_queued_at, null);
  assert.equal(st!.processing_attempts, 0);
  assert.equal(st!.processing_retry_at, null);

  // Stale commit inside runHarness must keep audit row in analyses while NOT counting as processed or firstPassAccepted.
  const staleId = await makeArticle("atomic-stale");
  let bumped = false;
  useScenario({ protocol: "native", argsFor: (articleId) => validArgs(articleId, 1) });
  const origCommit = await runHarness({ articleIds: [staleId], limit: 1, checkpoint: checkpointFile("stale-race"), model: "default" }, {
    now: offlineNow,
    callTurn: async (opts) => {
      const r = await chatTurn(opts);
      if (!bumped && opts.subject.includes(":turn:1") && r.toolCalls.some((c) => c.function.name === "submit_analysis")) {
        bumped = true;
        await sql`UPDATE articles SET revision = 2 WHERE id = ${staleId}`;
      }
      return r;
    },
  });
  assert.equal(bumped, true, "revision bump must happen right after submit_analysis turn returns");
  assert.equal(await analysisCount(staleId), 1, "stale commit still stores audit row in analyses");
  assert.equal((await sql`SELECT 1 FROM publications WHERE article_id = ${staleId}`).length, 0, "stale commit must not write publication");
  assert.equal((await sql`SELECT 1 FROM pgboss.job WHERE name = 'events.group' AND singleton_key = ${staleId}`).length, 0, "stale commit must not enqueue grouping");
  assert.equal(origCommit.counts.processed, 0);
  assert.equal(origCommit.usage.firstPassAccepted, 0);
  assert.equal(origCommit.articles.find((a) => a.articleId === staleId)?.outcome, "filtered");
  assert.equal(origCommit.articles.find((a) => a.articleId === staleId)?.reason, "stale_revision");

  // Block commit atomically writes publication and clears queue stamps.
  const blockId = await makeArticle("atomic-block");
  await sql`UPDATE articles SET processing_queued_at = now() WHERE id = ${blockId}`;
  const blk = await commitHarnessBlock({ articleId: blockId, revision: 1, prefilter: { label: "BLOCK", reason: "noise" } });
  assert.equal(blk.stale, false);
  assert.equal((await sql`SELECT 1 FROM publications WHERE article_id = ${blockId}`).length, 1);
  assert.equal((await sql<{ processing_queued_at: Date | null }[]>`SELECT processing_queued_at FROM articles WHERE id = ${blockId}`)[0]!.processing_queued_at, null);
});

test("PR B alerts: peak/twice waiting silent; true failures, stop-loss, missing usage, unknown year, missed slot, zero progress alert accurately", async () => {
  await sql`DELETE FROM settings WHERE key LIKE 'harness.schedule.%'`;
  const prevMode = process.env.HARNESS_BATCH_MODE;
  const prevCollect = process.env.COLLECT_ENABLED;
  const prevModel = process.env.MODEL_CALLS_ENABLED;
  try {
    process.env.COLLECT_ENABLED = "true";
    process.env.MODEL_CALLS_ENABLED = "true";
    process.env.HARNESS_BATCH_MODE = "idle";

    // Create 12 overdue editorial-ready new articles waiting for off-peak window.
    const waitingIds: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      const wid = await makeArticle(`alert-wait-${i}`);
      waitingIds.push(wid);
    }
    await sql`UPDATE articles SET discovered_at = '2026-12-23T22:00:00Z' WHERE id IN ${sql(waitingIds)}`; // 2026-12-24 06:00 Beijing

    // Peak hour 09:30 Beijing (01:30Z): content.process must NOT alert on editorial-ready waiting articles.
    const peakFindings = await collectFindings(Date.parse("2026-12-24T01:30:00Z"));
    assert.equal(peakFindings.find((f) => f.key === "content.process"), undefined, "peak waiting must not trigger content.process");
    const peakFailedDetail = peakFindings.find((f) => f.key === "analysis.harnessFailed")?.detail ?? "";
    assert.equal(waitingIds.some((wid) => peakFailedDetail.includes(wid)), false, "waiting new articles must not appear in harnessFailed");

    // Stop-loss & missing_usage alerts.
    await sql`INSERT INTO settings (key, value) VALUES (${HARNESS_STOP_LOSS_SETTING}, ${sql.json({
      active: true, reason: "missing_usage", message: "missing usage", runId: "r1", slot: null, at: "2026-12-24T00:30:00Z", receiptIds: [1],
    })}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    const muFindings = await collectFindings(Date.parse("2026-12-24T01:30:00Z"));
    assert.ok(muFindings.find((f) => f.key === "harness.missingUsage"), "missing_usage must alert");

    await sql`UPDATE settings SET value = ${sql.json({
      active: true, reason: "auth_failed", message: "401", runId: "r2", slot: null, at: "2026-12-24T00:30:00Z", receiptIds: [],
    })} WHERE key = ${HARNESS_STOP_LOSS_SETTING}`;
    const slFindings = await collectFindings(Date.parse("2026-12-24T01:30:00Z"));
    assert.ok(slFindings.find((f) => f.key === "harness.stopLoss"), "stop_loss must alert");
    await sql`DELETE FROM settings WHERE key = ${HARNESS_STOP_LOSS_SETTING}`;

    // Unknown year calendar reminder (2028-01-05).
    const uyFindings = await collectFindings(Date.parse("2028-01-05T00:30:00Z"));
    assert.ok(uyFindings.find((f) => f.key === "harness.unknownYearCalendar"), "unknown year must alert");

    // Zero progress across 2 consecutive valid off-peak windows in idle mode.
    await sql`INSERT INTO settings (key, value) VALUES (${HARNESS_STATE_SETTING}, ${sql.json({
      lastRunAt: "2026-12-24T04:30:00Z", lastMode: "idle", lastSlot: null, lastStopReason: "other",
      lastProgressAt: null, unknownYear: null, zeroProgressWindows: ["2026-12-24:offpeak-1", "2026-12-24:offpeak-2"],
    })}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    const zpFindings = await collectFindings(Date.parse("2026-12-24T04:35:00Z"));
    assert.ok(zpFindings.find((f) => f.key === "harness.zeroProgress"), "2 zero-progress off-peak windows must alert");
    await sql`DELETE FROM settings WHERE key = ${HARNESS_STATE_SETTING}`;

    // twice mode: missed morning slot at 07:15 Beijing with backlog triggers harness.twiceMissedSlot; clears once recorded.
    process.env.HARNESS_BATCH_MODE = "twice";
    const missedFindings = await collectFindings(Date.parse("2026-12-23T23:15:00Z")); // 2026-12-24 07:15 Beijing
    const missedSlot = missedFindings.find((f) => f.key === "harness.twiceMissedSlot");
    assert.ok(missedSlot, "missed morning slot must alert");
    assert.match(missedSlot!.action ?? "", /\bcontent\.harness\b/);
    assert.doesNotMatch(missedSlot!.action ?? "", /cron\.content\.harness/);
    await sql`INSERT INTO settings (key, value) VALUES (${HARNESS_SLOTS_SETTING}, ${sql.json({ "2026-12-24:morning": { at: "2026-12-23T22:15:00Z", runId: "r-m" } })})
              ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    const afterSlotFindings = await collectFindings(Date.parse("2026-12-24T04:00:00Z")); // 12:00 Beijing between slots
    assert.equal(afterSlotFindings.find((f) => f.key === "harness.twiceMissedSlot"), undefined);
    assert.equal(afterSlotFindings.find((f) => f.key === "content.process"), undefined, "twice waiting between slots must not false-alarm");
    await sql`DELETE FROM settings WHERE key = ${HARNESS_SLOTS_SETTING}`;

    // Real harness: failed article alerts in analysis.harnessFailed.
    const realFailId = await makeArticle("alert-real-fail");
    await sql`UPDATE articles SET processing_state = 'failed', processing_error = 'harness: validation exhausted' WHERE id = ${realFailId}`;
    const rfFindings = await collectFindings(Date.parse("2026-12-24T01:30:00Z"));
    assert.ok(rfFindings.find((f) => f.key === "analysis.harnessFailed")?.detail?.includes(realFailId));
  } finally {
    if (prevMode === undefined) delete process.env.HARNESS_BATCH_MODE;
    else process.env.HARNESS_BATCH_MODE = prevMode;
    if (prevCollect === undefined) delete process.env.COLLECT_ENABLED;
    else process.env.COLLECT_ENABLED = prevCollect;
    if (prevModel === undefined) delete process.env.MODEL_CALLS_ENABLED;
    else process.env.MODEL_CALLS_ENABLED = prevModel;
  }
});

test("PR B & item:137 H2 whitelist double-lock: chatJson and non-whitelist chatTurn rejected; public reads & single-report digest make 0 calls", async () => {
  await sql`DELETE FROM settings WHERE key LIKE 'harness.schedule.%' OR key LIKE 'harness.h2.%'`;
  const whitelist = [...HARNESS_TURN_PURPOSES];
  const nonTurnBefore = (await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM receipt_attempts a JOIN receipts r ON r.id = a.receipt_id WHERE NOT (r.purpose = ANY(${whitelist}))`)[0]!.n;

  // Defensive double-lock rejects chatJson and non-whitelist chatTurn under harness.
  await assert.rejects(
    () => chatJson({ model: "default", purpose: "score_article", subject: "s", promptVersion: "v", system: "", user: "hi", schema: { parse: (v: unknown) => v } as never }),
    HarnessNonTurnCallError,
  );
  await assert.rejects(
    () => chatTurn({ model: "default", purpose: "group_article", subject: "s", promptVersion: "v", messages: [{ role: "user", content: "hi" }] }),
    HarnessNonTurnCallError,
  );

  // Full downstream: deterministic single-report digest, daily report, public reads make 0 model calls.
  const e1 = await makeArticle("h2-e1", { publishedAt: new Date("2026-12-22T02:00:00Z") });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, model, prompt_version, receipt_ids, relevance, category, tags, title_zh, summary_zh, score, selected, output)
            VALUES (${e1}, 1, 'model', 'default', 'v', '{}', 'pass', 'releases', '{"新作公布"}', '星海远征公布发售日期', '星海远征将于 2026 年 3 月 5 日发售，售价 30,222 日元。', 85, true, '{"scope":"single"}')`;
  await sql`UPDATE articles SET processing_state = 'analyzed', discovered_at = '2026-12-22T02:30:00Z', timeline_at = '2026-12-22T02:30:00Z' WHERE id = ${e1}`;
  await publishArticle(e1);

  const beforeSingle = hits();
  const g1 = await groupArticle(e1, { now: () => OFFLINE_CLOCK });
  assert.ok(g1.storyId);
  await composeStoryDigest(g1.storyId!, { now: () => OFFLINE_CLOCK });
  await linkRelatedStories();

  // Signal-only grouping makes 0 model calls.
  const sigSrc = `harness-h2-sig-${T}`;
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at)
    VALUES (${sigSrc}, 'H2 signal', 'x_search', 'T2', 'hot_signal', '2100-01-01') ON CONFLICT (id) DO NOTHING`;
  const sigId = (await upsertMaterial({
    sourceId: sigSrc, url: `https://example.com/${T}-h2-sig`, title: "discussion", bodyText: "星海远征发售讨论",
    bodyStatus: "ok", via: "fetch", publishedAt: new Date("2026-12-22T04:00:00Z"),
  } as never)).articleId;
  await groupArticle(sigId, { signalOnly: true });

  // Daily report & public reads make 0 model calls.
  await sql`UPDATE articles SET backfill = false, discovered_at = '2026-12-22T01:00:00Z', timeline_at = '2026-12-22T01:00:00Z', grouping_status = 'complete', grouped_at = '2026-12-22T01:05:00Z', selection_adds_value = true WHERE id = ${e1}`;
  await sql`UPDATE analyses SET created_at = '2026-12-22T01:02:00Z' WHERE article_id = ${e1}`;
  await sql`UPDATE publications SET backfill = false, selected = true, visibility = 'public', eligible = true, timeline_at = '2026-12-22T01:00:00Z', sort_at = '2026-12-22T01:00:00Z', selected_ready_at = '2026-12-22T01:02:00Z', visible_after = '2026-12-22T01:05:00Z' WHERE article_id = ${e1}`;
  await composeDaily("2026-12-23", "h2-test");
  await loadTimeline({ channel: "all", category: null, tag: null, limit: 10 });
  await loadPool({ channel: "all", category: null, tag: null, page: 1 });
  await loadItemDetail(e1);
  if (g1.storyId) await loadStoryDetail(g1.storyId);
  await loadReport("daily", "2026-12-23");
  await consolidate([g1.storyId!]);
  assert.equal(hits(), beforeSingle, "single-report digest, signal, daily, and public reads must make 0 HTTP calls");

  const nonTurnAfter = (await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM receipt_attempts a JOIN receipts r ON r.id = a.receipt_id WHERE NOT (r.purpose = ANY(${whitelist}))`)[0]!.n;
  assert.equal(nonTurnAfter, nonTurnBefore, "H2 regression: zero non-whitelist receipt_attempts");
});

async function refuseH2Content(): Promise<never> {
  throw new ProviderRejectedError('llm HTTP 422: {"code":"unprocessable_entity_error","message":"input new_sensitive (1026)"}', 422, false);
}

test("item:137 H2 Module A (grouping): short-circuits 0 calls, tool disambiguation with ID repair, peak degrade + off-peak regroup", async () => {
  await sql`DELETE FROM settings WHERE key LIKE 'harness.schedule.%' OR key LIKE 'harness.h2.%'`;
  const baseAt = new Date("2026-12-22T02:00:00Z");

  // Seed anchor story.
  const anchor = await makeArticle("h2a-anchor", { title: "星际方舟公布发售日", publishedAt: baseAt });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, model, prompt_version, receipt_ids, relevance, category, tags, title_zh, title_en, summary_zh, summary_en, score, selected, output)
            VALUES (${anchor}, 1, 'model', 'default', 'v', '{}', 'pass', 'releases', '{"新作公布"}',
              '星际方舟公布 2026 年发售日', 'Star Ark announces 2026 launch date',
              '官方确认《星际方舟》将于 2026 年 3 月 5 日登陆 Steam，售价 198 元。', 'Official post confirms Star Ark launches March 5, 2026 on Steam for 198 CNY.',
              86, true, '{"scope":"single"}')`;
  await sql`UPDATE articles SET processing_state = 'analyzed', discovered_at = ${baseAt}, timeline_at = ${baseAt} WHERE id = ${anchor}`;
  await publishArticle(anchor);
  const gAnchor = await groupArticle(anchor, { now: () => OFFLINE_CLOCK });
  assert.equal(gAnchor.verdict, "new-story");
  const anchorStoryId = gAnchor.storyId!;

  // 1) Same URL short-circuit -> 0 calls.
  const sameUrlId = await makeArticle("h2a-sameurl", { publishedAt: new Date(baseAt.getTime() + 60_000) });
  await sql`UPDATE articles SET url = (SELECT url FROM articles WHERE id = ${anchor}), processing_state = 'analyzed', discovered_at = ${baseAt}, timeline_at = ${baseAt} WHERE id = ${sameUrlId}`;
  await sql`INSERT INTO analyses (article_id, input_revision, origin, model, prompt_version, receipt_ids, relevance, category, tags, title_zh, summary_zh, score, selected, output)
            VALUES (${sameUrlId}, 1, 'model', 'default', 'v', '{}', 'pass', 'releases', '{"新作公布"}', '星际方舟转帖', '转帖链接内容。', 80, true, '{"scope":"single"}')`;
  const beforeShort = hits();
  const gSame = await groupArticle(sameUrlId, { now: () => OFFLINE_CLOCK });
  assert.equal(gSame.verdict, "same-url");
  assert.equal(hits(), beforeShort, "same-url short-circuit must make 0 calls");

  // 2) Ambiguous follow-up during workday peak (10:00 Beijing = 02:00Z on Thursday 2026-12-24) -> 0 calls, standalone, queued.
  const followPeak = await makeArticle("h2a-peak", { title: "星际方舟确认联机模式", publishedAt: new Date(baseAt.getTime() + 2 * 3600_000) });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, model, prompt_version, receipt_ids, relevance, category, tags, title_zh, title_en, summary_zh, summary_en, score, selected, output)
            VALUES (${followPeak}, 1, 'model', 'default', 'v', '{}', 'pass', 'releases', '{"新作公布"}',
              '星际方舟确认发售同步支持联机', 'Star Ark confirms launch co-op support',
              '媒体报道《星际方舟》在 2026 年 3 月发售时将开放合作联机，玩家可四人组队。', 'Outlet reports Star Ark will support 4-player co-op at launch in March 2026.',
              82, true, '{"scope":"single"}')`;
  await sql`UPDATE articles SET processing_state = 'analyzed', discovered_at = ${new Date(baseAt.getTime() + 2 * 3600_000)}, timeline_at = ${new Date(baseAt.getTime() + 2 * 3600_000)} WHERE id = ${followPeak}`;
  await publishArticle(followPeak);
  const peakMs = Date.parse("2026-12-24T02:00:00Z"); // Thursday 10:00 Beijing (PEAK)
  const beforePeak = hits();
  const gPeak = await groupArticle(followPeak, { now: () => peakMs });
  assert.equal(gPeak.verdict, "new-story");
  assert.equal(hits(), beforePeak, "peak hour grouping must make 0 calls");
  const pendingRows = await sql<{ value: Array<{ articleId: string }> }[]>`SELECT value FROM settings WHERE key = ${HARNESS_PENDING_REGROUP_SETTING}`;
  assert.equal(pendingRows[0]?.value.some((p) => p.articleId === followPeak), true, "deferred article must be queued for off-peak regroup");

  const outage = await processPendingHarnessRegroups({ now: () => OFFLINE_CLOCK, callTurn: async () => {
    throw new ProviderRejectedError("llm HTTP 503: unavailable", 503, true);
  } });
  assert.equal(outage.deferred, 1);
  const refused = await processPendingHarnessRegroups({ now: () => OFFLINE_CLOCK, callTurn: refuseH2Content });
  assert.deepEqual(refused, { checked: 1, merged: 0, settled: 1, deferred: 0 });
  assert.equal((await processPendingHarnessRegroups({ now: () => OFFLINE_CLOCK })).checked, 0);
  await sql`INSERT INTO settings (key, value) VALUES (${HARNESS_PENDING_REGROUP_SETTING}, ${sql.json(pendingRows[0]!.value)})`;

  // 3) Off-peak catch-up invokes harness_group, repairs hallucinated storyId, merges into anchorStoryId, and debits shared budget.
  let groupTurn = 0;
  scenario = {
    protocol: "native",
    argsFor: () => ({}),
    custom: () => {
      groupTurn += 1;
      if (groupTurn === 1) {
        return { tool: "submit_grouping", arguments: { decision: "same_story", storyId: 9999999, reason: "错误 ID 测试", storyTitle: null } };
      }
      return { tool: "submit_grouping", arguments: { decision: "same_story", storyId: anchorStoryId, reason: "同一游戏的联机后续报道", storyTitle: null } };
    },
  };
  const caught = await processPendingHarnessRegroups({ now: () => OFFLINE_CLOCK });
  assert.equal(caught.merged, 1, "off-peak regroup must merge deferred article");
  assert.equal(groupTurn, 2, "invalid storyId must trigger repair turn");
  const [groupRec] = await sql<{ purpose: string }[]>`SELECT purpose FROM receipts WHERE purpose = 'harness_group' LIMIT 1`;
  assert.equal(groupRec?.purpose, "harness_group");
  const budgetAfterGroup = await getHarnessDailyBudget("2026-12-24");
  assert.ok(budgetAfterGroup.rawTokens > 0, "harness_group must debit shared daily budget");
});

test("item:137 H2 Module B (multi-report digest): single-report 0 calls, >=2 bilingual synthesis, validation fallback, peak defer + off-peak upgrade", async () => {
  await sql`DELETE FROM settings WHERE key LIKE 'harness.schedule.%' OR key LIKE 'harness.h2.%'`;
  const at1 = new Date("2026-12-22T02:00:00Z");
  const at2 = new Date("2026-12-22T05:00:00Z");

  const r1 = await makeArticle("h2b-r1", { publishedAt: at1 });
  const r2 = await makeArticle("h2b-r2", { publishedAt: at2 });
  for (const [id, title, titleEn, summary, summaryEn, at] of [
    [r1, "星海远征定档 3 月 5 日", "Star Voyage launches March 5", "官方宣布《星海远征》将于 2026 年 3 月 5 日登陆 Steam，售价 198 元。", "Star Voyage launches March 5, 2026 on Steam for 198 CNY.", at1],
    [r2, "星海远征确认 4 人联机", "Star Voyage confirms 4-player co-op", "后续报道确认《星海远征》发售当日同步开放 4 人联机。", "Follow-up confirms Star Voyage supports 4-player co-op at launch.", at2],
  ] as const) {
    await sql`INSERT INTO analyses (article_id, input_revision, origin, model, prompt_version, receipt_ids, relevance, category, tags, title_zh, title_en, summary_zh, summary_en, score, selected, output)
              VALUES (${id}, 1, 'model', 'default', 'v', '{}', 'pass', 'releases', '{"新作公布"}', ${title}, ${titleEn}, ${summary}, ${summaryEn}, 85, true, '{"scope":"single"}')`;
    await sql`UPDATE articles SET processing_state = 'analyzed', discovered_at = ${at}, timeline_at = ${at}, grouping_status = 'complete', grouped_at = ${at} WHERE id = ${id}`;
    await publishArticle(id);
  }
  const [story] = await sql<{ id: number }[]>`INSERT INTO stories (public_id, title, first_report_at, latest_at, origin) VALUES (gen_random_uuid(), '星海远征定档', ${at1}, ${at2}, 'model') RETURNING id`;
  const [fact] = await sql<{ id: number }[]>`INSERT INTO facts (public_id, story_id, title, created_at) VALUES (${`fh2b${T}`}, ${story!.id}, '星海远征定档', ${at1}) RETURNING id`;
  await sql`INSERT INTO fact_articles (fact_id, article_id, role) VALUES (${fact!.id}, ${r1}, 'primary')`;

  // Single-report story -> 0 calls.
  const beforeSingle = hits();
  await composeStoryDigest(story!.id, { now: () => OFFLINE_CLOCK });
  assert.equal(hits(), beforeSingle, "single-report story must make 0 calls");

  // Add second report -> peak window falls back to template and queues pending digest.
  await sql`INSERT INTO fact_articles (fact_id, article_id, role) VALUES (${fact!.id}, ${r2}, 'report')`;
  const peakMs = Date.parse("2026-12-24T02:00:00Z");
  await composeStoryDigest(story!.id, { now: () => peakMs });
  assert.equal(hits(), beforeSingle, "peak multi-report digest must make 0 calls");
  const pendingDigest = await sql<{ value: Array<{ storyId: number }> }[]>`SELECT value FROM settings WHERE key = ${HARNESS_PENDING_DIGEST_SETTING}`;
  assert.equal(pendingDigest[0]?.value.some((p) => p.storyId === story!.id), true);

  const refused = await processPendingHarnessDigests({ now: () => OFFLINE_CLOCK, callTurn: refuseH2Content });
  assert.deepEqual(refused, { checked: 1, updated: 0, deferred: 0 });
  assert.equal((await processPendingHarnessDigests({ now: () => OFFLINE_CLOCK })).checked, 0);

  // Off-peak validation exhaustion falls back cleanly (never writes invented number 999).
  scenario = {
    protocol: "native",
    argsFor: () => ({}),
    custom: () => ({
      tool: "submit_story_digest",
      arguments: {
        title: "星海远征售价 999 元",
        titleEn: "Star Voyage costs 999 CNY",
        digest: "官方确认《星海远征》售价 999 元，并支持联机模式。",
        digestEn: "Star Voyage costs 999 CNY and supports 4-player co-op.",
        latest: "确认联机支持",
        latestEn: "Co-op confirmed.",
      },
    }),
  };
  await composeStoryDigest(story!.id, { rewrite: true, now: () => OFFLINE_CLOCK });
  const [afterBad] = await sql<{ digest: string }[]>`SELECT digest FROM stories WHERE id = ${story!.id}`;
  assert.doesNotMatch(afterBad!.digest, /999/, "invalid digest must fall back to template, never write 999");

  // Off-peak valid bilingual synthesis upgrades the story (clear stubbed 999 receipts first so the new stub scenario runs).
  await sql`DELETE FROM receipts WHERE purpose = 'harness_digest' AND subject LIKE ${`story:${story!.id}@%`}`;
  await sql`INSERT INTO settings (key, value) VALUES (${HARNESS_PENDING_DIGEST_SETTING}, ${sql.json([{ storyId: story!.id, inputsHash: "x", reason: "peak_hours", queuedAt: new Date().toISOString() }])})
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  scenario = {
    protocol: "native",
    argsFor: () => ({}),
    custom: () => ({
      tool: "submit_story_digest",
      arguments: {
        title: "星海远征定档并确认 4 人联机",
        titleEn: "Star Voyage sets launch with 4-player co-op",
        digest: "官方确认《星海远征》将于 2026 年 3 月 5 日登陆 Steam，售价 198 元，发售当日开放 4 人联机。",
        digestEn: "Star Voyage officially launches on Steam on March 5, 2026 for 198 CNY with 4-player co-op at release.",
        latest: "续报确认支持 4 人联机",
        latestEn: "Follow-up confirms 4-player co-op support.",
      },
    }),
  };
  const up = await processPendingHarnessDigests({ now: () => OFFLINE_CLOCK });
  assert.equal(up.updated, 1);
  const [afterGood] = await sql<{ digest: string; digest_en: string; latest: string; latest_en: string }[]>`
    SELECT digest, digest_en, latest, latest_en FROM stories WHERE id = ${story!.id}`;
  assert.match(afterGood!.digest, /198 元/);
  assert.match(afterGood!.digest_en, /198 CNY/);
  assert.equal(afterGood!.latest, "续报确认支持 4 人联机");
  assert.equal(afterGood!.latest_en, "Follow-up confirms 4-player co-op support.");
});

test("item:137 H2 Module C (weekly/monthly report): Monday 10:00 peak 0 calls + template + off-peak backfill + missing_usage stop-loss", async () => {
  await sql`DELETE FROM settings WHERE key LIKE 'harness.schedule.%' OR key LIKE 'harness.h2.%'`;
  await sql`DELETE FROM reports WHERE kind = 'weekly' AND key = '2026-W52'`;
  // Seed 3 selected reports inside 2026-W52 (2026-12-21..2026-12-27) and a daily for composePeriod.
  const entries = [
    ["h2c-1", "星海远征定档 198 元", "Star Voyage launches at 198 CNY", "2026-12-21T02:00:00Z"],
    ["h2c-2", "极光工作室公布新 DLC", "Aurora Studio reveals new DLC", "2026-12-22T02:00:00Z"],
    ["h2c-3", "云端计划开启测试", "Project Cloud opens playtest", "2026-12-23T02:00:00Z"],
  ] as const;
  for (const [slug, title, titleEn, iso] of entries) {
    const id = await makeArticle(slug, { publishedAt: new Date(iso) });
    await sql`INSERT INTO analyses (article_id, input_revision, origin, model, prompt_version, receipt_ids, relevance, category, tags, title_zh, title_en, summary_zh, summary_en, score, selected, output)
              VALUES (${id}, 1, 'model', 'default', 'v', '{}', 'pass', 'releases', '{"新作公布"}', ${title}, ${titleEn}, ${`${title}，官方今日公布详情。`}, ${`${titleEn} with official details.`}, 85, true, '{"scope":"single"}')`;
    await sql`UPDATE articles SET backfill = false, processing_state = 'analyzed', discovered_at = ${iso}, timeline_at = ${iso}, grouping_status = 'complete', grouped_at = ${iso}, selection_adds_value = true WHERE id = ${id}`;
    await publishArticle(id);
    await sql`UPDATE publications SET backfill = false, selected = true, visibility = 'public', eligible = true, timeline_at = ${iso}, sort_at = ${iso}, selected_ready_at = ${iso}, visible_after = ${iso} WHERE article_id = ${id}`;
  }
  await composeDaily("2026-12-22", "h2c-seed");
  await composeDaily("2026-12-23", "h2c-seed");
  await composeDaily("2026-12-24", "h2c-seed");

  // Monday 2026-12-28 10:00 Beijing = 02:00Z (WORKDAY PEAK): 0 calls, publishes template, queues pending backfill.
  const mondayPeak = Date.parse("2026-12-28T02:00:00Z");
  const beforePeak = hits();
  await composeWeekly("2026-W52", "h2c-peak", { now: () => mondayPeak });
  assert.equal(hits(), beforePeak, "Monday 10:00 weekly report MUST make 0 model calls");
  const [peakRow] = await sql<{ content: { overview: string | null; generator: { written: boolean } } }[]>`
    SELECT content FROM reports WHERE kind = 'weekly' AND key = '2026-W52'`;
  assert.equal(peakRow!.content.overview, null);
  assert.equal(peakRow!.content.generator.written, false);
  const pendingRep = await sql<{ value: Array<{ kind: string; key: string }> }[]>`SELECT value FROM settings WHERE key = ${HARNESS_PENDING_REPORT_SETTING}`;
  assert.equal(pendingRep[0]?.value.some((p) => p.kind === "weekly" && p.key === "2026-W52"), true);

  // Also verify monthly report on the 1st at 10:30 Beijing (2026-12-01 Tuesday peak) makes 0 calls.
  await sql`DELETE FROM reports WHERE kind = 'monthly' AND key = '2026-11'`;
  const novAt = "2026-11-15T02:00:00Z";
  const novId = await makeArticle("h2c-nov", { publishedAt: new Date(novAt) });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, model, prompt_version, receipt_ids, relevance, category, tags, title_zh, title_en, summary_zh, summary_en, score, selected, output)
            VALUES (${novId}, 1, 'model', 'default', 'v', '{}', 'pass', 'releases', '{"新作公布"}', '十一月测试动态', 'November test update', '十一月测试动态摘要。', 'November test update summary.', 82, true, '{"scope":"single"}')`;
  await sql`UPDATE articles SET backfill = false, processing_state = 'analyzed', discovered_at = ${novAt}, timeline_at = ${novAt}, grouping_status = 'complete', grouped_at = ${novAt}, selection_adds_value = true WHERE id = ${novId}`;
  await publishArticle(novId);
  await sql`UPDATE publications SET backfill = false, selected = true, visibility = 'public', eligible = true, timeline_at = ${novAt}, sort_at = ${novAt}, selected_ready_at = ${novAt}, visible_after = ${novAt} WHERE article_id = ${novId}`;
  await composeDaily("2026-11-16", "h2c-nov-seed");
  const dec1Peak = Date.parse("2026-12-01T02:30:00Z"); // Tuesday 10:30 Beijing (PEAK)
  const beforeMonthlyPeak = hits();
  await composeMonthly("2026-11", "h2c-monthly-peak", { now: () => dec1Peak });
  assert.equal(hits(), beforeMonthlyPeak, "1st-of-month 10:30 monthly report MUST make 0 model calls");
  const [mRow] = await sql<{ content: { overview: string | null } }[]>`SELECT content FROM reports WHERE kind = 'monthly' AND key = '2026-11'`;
  assert.equal(mRow!.content.overview, null);
  assert.equal(
    (await sql<{ value: Array<{ kind: string; key: string }> }[]>`SELECT value FROM settings WHERE key = ${HARNESS_PENDING_REPORT_SETTING}`)[0]?.value.some((p) => p.kind === "monthly" && p.key === "2026-11"),
    true,
  );
  // A permanent refusal on the first issue must not strand the other one.
  await sql`UPDATE settings SET value = jsonb_build_array(value->1, value->0) WHERE key = ${HARNESS_PENDING_REPORT_SETTING}`;

  // Off-peak backfill writes validated bilingual overview and section intros, keeps revision, clears marker.
  const offPeakMon = Date.parse("2026-12-28T04:30:00Z"); // Monday 12:30 Beijing (off-peak)
  scenario = {
    protocol: "native",
    argsFor: () => ({}),
    custom: () => ({
      tool: "submit_report_overview",
      arguments: {
        overview: "本周星海远征定档 198 元，极光工作室公布新 DLC，云端计划开启测试。",
        overviewEn: "This week Star Voyage launched at 198 CNY, Aurora Studio revealed new DLC, and Project Cloud opened a playtest.",
        sections: { 新作发售: "星海远征定档、极光工作室新 DLC 与云端计划测试构成本周主线。" },
        sectionsEn: { 新作发售: "Star Voyage pricing, Aurora Studio DLC, and Project Cloud playtest led the week." },
      },
    }),
  };
  const bf = await backfillPendingHarnessReports({
    now: () => offPeakMon,
    callTurn: (opts) => opts.subject.includes("monthly") ? refuseH2Content() : chatTurn(opts),
  });
  assert.deepEqual(bf, { checked: 2, backfilled: 1, deferred: 0 });
  const [original] = await sql`SELECT rr.content FROM report_revisions rr JOIN reports r ON r.id = rr.report_id
    WHERE r.kind = 'weekly' AND r.key = '2026-W52' AND rr.reason = 'harness-offpeak-overview'`;
  assert.deepEqual(original?.content, peakRow!.content);
  assert.equal((await sql`SELECT content->>'overview' AS overview FROM reports WHERE kind = 'monthly' AND key = '2026-11'`)[0]?.overview, null);
  const [filled] = await sql<{ revision: number; content: { overview: string; overviewEn: string; generator: { written: boolean } } }[]>`
    SELECT revision, content FROM reports WHERE kind = 'weekly' AND key = '2026-W52'`;
  assert.match(filled!.content.overview, /198 元/);
  assert.match(filled!.content.overviewEn, /198 CNY/);
  assert.equal(filled!.content.generator.written, true);
  assert.ok(filled!.revision >= 2, "backfill must create an audit revision");
  assert.equal((await sql`SELECT 1 FROM settings WHERE key = ${HARNESS_PENDING_REPORT_SETTING}`).length, 0);

  // Missing usage on an H2 call triggers fail-closed conservative billing & persistent stop-loss.
  await sql`DELETE FROM settings WHERE key LIKE 'harness.schedule.%'`;
  await sql`DELETE FROM receipts WHERE purpose = 'harness_report' AND subject LIKE 'report:weekly:2026-W52:%'`;
  scenario = {
    protocol: "native",
    argsFor: () => ({}),
    usage: () => ({}) as Record<string, unknown>,
    custom: () => ({
      tool: "submit_report_overview",
      arguments: {
        overview: "本周星海远征定档 198 元，极光工作室公布新 DLC，云端计划开启测试。",
        overviewEn: "This week Star Voyage launched at 198 CNY, Aurora Studio revealed new DLC, and Project Cloud opened a playtest.",
        sections: { 新作发售: "本周多款新作定档并开启测试。" },
        sectionsEn: { 新作发售: "Multiple titles set dates and opened tests." },
      },
    }),
  };
  await composeWeekly("2026-W52", "h2c-missing-usage", { now: () => offPeakMon });
  const sl = await getHarnessStopLoss();
  assert.equal(sl?.active, true);
  assert.equal(sl?.reason, "missing_usage");
});

test("Harness selected push end-to-end: T1 and T1_5 push Feishu card, T2 skips, valve off skips, and hot_signal attaches via lexical similarity", async () => {
  await getBoss();
  const { pushSelected } = await import("@gamesnews/backend/notify/selected");
  const targetKey = `harness-feishu-${T}`;
  const webhookHits: Array<{ body: string }> = [];
  const webhook = await stub((_hit, req) => {
    webhookHits.push({ body: req.body });
    return { code: 0, msg: "ok" };
  });
  const savedValve = config.feishuContentPushEnabled;
  const savedWebhook = process.env.TEST_HARNESS_FEISHU_WEBHOOK;
  process.env.TEST_HARNESS_FEISHU_WEBHOOK = `${webhook.url}/hook`;
  await sql`INSERT INTO notify_targets (key, purpose, kind, enabled, enabled_at, config_ref, note)
            VALUES (${targetKey}, 'content', 'feishu_webhook', true, now() - interval '1 day', 'TEST_HARNESS_FEISHU_WEBHOOK', 'harness test')`;

  const t15Source = `harness-t15-${T}`;
  const t2Source = `harness-t2-${T}`;
  const hotSource = `harness-hot-${T}`;
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, first_party, next_fetch_at) VALUES
    (${t15Source}, 'Unreal Engine Blog', 'rss', 'T1_5', 'editorial', false, '2100-01-01'),
    (${t2Source}, 'Media Outlet', 'rss', 'T2', 'editorial', false, '2100-01-01'),
    (${hotSource}, 'Reddit r/Games', 'rss', 'T2', 'hot_signal', false, '2100-01-01')
    ON CONFLICT (id) DO NOTHING`;

  const commitSelected = async (sourceId: string, label: string, opts: { titleZh: string; titleEn: string; summaryZh: string; summaryEn: string; reasonZh: string; score: number }) => {
    const id = (await upsertMaterial({
      sourceId,
      url: `https://example.com/${T}-${label}`,
      title: opts.titleEn,
      bodyText: `${opts.summaryEn} ${opts.titleEn}`,
      bodyStatus: "ok",
      via: "fetch",
      publishedAt: new Date(),
    } as never)).articleId;
    const args = validArgs(id, 1);
    const committed = await commitHarnessAnalysis({
      articleId: id,
      revision: 1,
      normalized: {
        articleId: id,
        revision: 1,
        scope: "single",
        fact: { ...(args.fact as Record<string, unknown>), title: opts.titleZh, titleEn: opts.titleEn } as never,
        itemType: "game_release",
        subtype: "新作公布",
        category: "releases",
        tags: ["新作公布"],
        platforms: ["PC"],
        topics: [],
        subjects: [],
        authorRole: "principal",
        dimensions: { sig: 9, nov: 9, cred: 9, reson: 8, act: 9 },
        scoreWeights: { version: "v2-selection-score-2026", itemType: "game_release", weights: { sig: 3, nov: 2, cred: 2, reson: 2, act: 1 } },
        attentionScore: opts.score,
        titleZh: opts.titleZh,
        summaryZh: opts.summaryZh,
        reasonZh: opts.reasonZh,
        titleEn: opts.titleEn,
        summaryEn: opts.summaryEn,
        reasonEn: "Confirmed release.",
        identityGuard: { outcome: "pass", unsupportedTitleEntityIds: [], unsupportedSummaryEntityIds: [] },
        warnings: [],
      },
      prefilter: { label: "PASS", reason: "ok" },
      threshold: 60,
      model: "default",
      receiptIds: [],
      reused: false,
      protocol: "native",
      repairsUsed: 0,
      participationMode: "editorial",
      historical: false,
    });
    assert.equal(committed.stale, false);
    // Wait: before grouping finishes, the article is NOT yet selected and has no notify.selected job.
    assert.equal((await sql`SELECT 1 FROM pgboss.job WHERE name = 'notify.selected' AND singleton_key = ${`selected:${id}`}`).length, 0);
    const grouped = await groupArticle(id, { now: () => OFFLINE_CLOCK });
    assert.ok(grouped.storyId, `${label} should produce a story`);
    assert.equal((await sql`SELECT 1 FROM pgboss.job WHERE name = 'notify.selected' AND singleton_key = ${`selected:${id}`}`).length, 1);
    return { id, storyId: grouped.storyId! };
  };

  try {
    // 1) Valve OFF -> skipped, zero HTTP requests.
    config.feishuContentPushEnabled = false;
    const offItem = await commitSelected(SOURCE, "feishu-off", {
      titleZh: `星海远征开关测试 ${T}`,
      titleEn: `Star Voyage Switch Test ${T}`,
      summaryZh: `星海远征今日开启测试，支持 PC 平台。${T}`,
      summaryEn: `Star Voyage playtest launches today on PC ${T}.`,
      reasonZh: "官方确认测试日期。",
      score: 88,
    });
    const offOut = await pushSelected(offItem.id);
    assert.equal(offOut.status, "skipped");
    assert.equal(webhookHits.length, 0);
    const [offDelivery] = await sql<{ status: string; response: string }[]>`
      SELECT status, response FROM deliveries WHERE target_key = ${targetKey} AND subject_id = ${offItem.id}`;
    assert.equal(offDelivery?.status, "skipped");
    assert.match(offDelivery?.response ?? "", /disabled/);

    // 2) Valve ON -> T1 pushes bilingual card fields (titleZh, summaryZh, reasonZh) cleanly.
    config.feishuContentPushEnabled = true;
    const t1Item = await commitSelected(SOURCE, "feishu-t1", {
      titleZh: `空洞骑士丝之歌定档九月 ${T}`,
      titleEn: `Hollow Knight Silksong launches September 4 on PC ${T}`,
      summaryZh: `《空洞骑士：丝之歌》将于 9 月 4 日登陆 PC 与主机。${T}`,
      summaryEn: `Hollow Knight Silksong officially launches September 4 on PC and consoles ${T}.`,
      reasonZh: "发售日期正式确认。",
      score: 91,
    });
    const t1Out = await pushSelected(t1Item.id);
    assert.equal(t1Out.status, "pushed");
    const t1Payload = JSON.parse(webhookHits.at(-1)!.body) as { msg_type: string; card: { schema: string; body: { elements: Array<{ content?: string }> } } };
    assert.equal(t1Payload.msg_type, "interactive");
    assert.equal(t1Payload.card.schema, "2.0");
    const cardText = t1Payload.card.body.elements.map((e) => e.content ?? "").join("\n");
    assert.match(cardText, new RegExp(`空洞骑士丝之歌定档九月 ${T}`));
    assert.match(cardText, new RegExp(`登陆 PC 与主机`));
    assert.match(cardText, /推荐理由/);
    assert.match(cardText, /发售日期正式确认/);

    // 3) T1_5 also pushes.
    const t15Item = await commitSelected(t15Source, "feishu-t15", {
      titleZh: `虚幻引擎发布新版本工具 ${T}`,
      titleEn: `Unreal Engine ships new rendering release ${T}`,
      summaryZh: `虚幻引擎公布全新渲染与跨平台工具更新。${T}`,
      summaryEn: `Unreal Engine announced new rendering and cross-platform tools ${T}.`,
      reasonZh: "准官方引擎里程碑更新。",
      score: 85,
    });
    const t15Out = await pushSelected(t15Item.id);
    assert.equal(t15Out.status, "pushed");

    // 4) T2 never pushes even when selected.
    const t2Item = await commitSelected(t2Source, "feishu-t2", {
      titleZh: `媒体报道示例 ${T}`,
      titleEn: `Media outlet story example ${T}`,
      summaryZh: `媒体转述了独立游戏展会的最新消息。${T}`,
      summaryEn: `Media outlet covered an indie showcase update ${T}.`,
      reasonZh: "媒体报道。",
      score: 90,
    });
    const hitsBeforeT2 = webhookHits.length;
    const t2Out = await pushSelected(t2Item.id);
    assert.deepEqual(t2Out, { status: "skipped", reason: "not a first-party source" });
    assert.equal(webhookHits.length, hitsBeforeT2);

    // 5) hot_signal Reddit post attaches to the T1 story via English lexical similarity under harness mode.
    const hotId = (await upsertMaterial({
      sourceId: hotSource,
      url: `https://www.reddit.com/r/Games/comments/${T}/silksong/`,
      title: `Hollow Knight Silksong launches September 4 on PC ${T}`,
      author: "/u/IndieFan",
      bodyText: `Discussion thread for Hollow Knight Silksong launching September 4 on PC and consoles ${T}.`,
      bodyStatus: "ok",
      via: "fetch",
      publishedAt: new Date(),
    } as never)).articleId;
    const hotGrouped = await groupArticle(hotId, { signalOnly: true, now: () => OFFLINE_CLOCK });
    assert.equal(hotGrouped.verdict, "signal");
    assert.equal(hotGrouped.storyId, t1Item.storyId);
  } finally {
    config.feishuContentPushEnabled = savedValve;
    if (savedWebhook === undefined) delete process.env.TEST_HARNESS_FEISHU_WEBHOOK;
    else process.env.TEST_HARNESS_FEISHU_WEBHOOK = savedWebhook;
    await sql`UPDATE notify_targets SET enabled = false WHERE key = ${targetKey}`;
    await webhook.close();
  }
});

test("harness retries transient connect failures with code diagnostics and aborts backoff immediately on shutdown signal", async () => {
  const makeConnectErr = () => {
    const cause = Object.assign(new Error("getaddrinfo EAI_AGAIN api.minimax.cn"), { code: "EAI_AGAIN" });
    return formatConnectFailure(new TypeError("fetch failed", { cause }))!;
  };

  // 1) First connect failure retries once and succeeds without triggering stop-loss.
  const okId = await makeArticle("connect-retry-ok");
  const okRev = meta.get(okId)!.revision;
  let attemptsOk = 0;
  const retryReport = await runHarness(
    { articleIds: [okId], limit: 2, checkpoint: checkpointFile("connect-retry-ok"), model: "default" },
    {
      now: offlineNow,
      sleep: async () => {},
      callTurn: async () => {
        attemptsOk += 1;
        if (attemptsOk === 1) throw makeConnectErr();
        const toolCall = attemptsOk === 2
          ? { id: "c1", type: "function" as const, function: { name: "next_articles", arguments: JSON.stringify({ limit: 1 }) } }
          : attemptsOk === 3
            ? { id: "c2", type: "function" as const, function: { name: "submit_analysis", arguments: JSON.stringify(validArgs(okId, okRev)) } }
            : { id: "c3", type: "function" as const, function: { name: "finish", arguments: JSON.stringify({ reason: "queue_empty" }) } };
        return {
          receiptId: 9000 + attemptsOk,
          reused: true,
          model: "default",
          usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
          latencyMs: 5,
          finishReason: "tool_calls",
          content: "",
          toolCalls: [toolCall],
          message: { role: "assistant" as const, content: null, tool_calls: [toolCall] },
        };
      },
    },
  );
  assert.equal(retryReport.stopReason, "queue_empty");
  assert.equal(retryReport.counts.processed, 1);
  assert.equal(attemptsOk, 4, "1 failed attempt + 1 retried next_articles + 1 submit_analysis + 1 finish");

  // 2) Two consecutive EAI_AGAIN failures stop with same_error_twice and preserve code + detail.
  const failId = await makeArticle("connect-retry-twice");
  let attemptsFail = 0;
  const failReport = await runHarness(
    { articleIds: [failId], limit: 2, checkpoint: checkpointFile("connect-retry-twice"), model: "default" },
    {
      now: offlineNow,
      sleep: async () => {},
      callTurn: async () => {
        attemptsFail += 1;
        throw makeConnectErr();
      },
    },
  );
  assert.equal(failReport.stopReason, "same_error_twice");
  assert.equal(attemptsFail, 2);
  assert.ok(failReport.errors.some((e) => e.signature?.includes("EAI_AGAIN") && e.message.includes("getaddrinfo EAI_AGAIN api.minimax.cn")));
  assert.match(failReport.stopMessage ?? "", /\[EAI_AGAIN\]/);

  // 3) Default sleep wakes up immediately when AbortSignal fires during backoff.
  const abortId = await makeArticle("connect-retry-abort");
  const controller = new AbortController();
  let attemptsAbort = 0;
  const startedAt = Date.now();
  const abortReport = await runHarness(
    { articleIds: [abortId], limit: 2, checkpoint: checkpointFile("connect-retry-abort"), model: "default", signal: controller.signal },
    {
      now: offlineNow,
      callTurn: async () => {
        attemptsAbort += 1;
        setTimeout(() => controller.abort(), 50);
        throw makeConnectErr();
      },
    },
  );
  const elapsedMs = Date.now() - startedAt;
  assert.equal(abortReport.stopReason, "shutdown");
  assert.equal(attemptsAbort, 1, "must not fire second attempt after abort during backoff");
  assert.ok(elapsedMs < 1500, `expected immediate abort wakeup (<1500ms), got ${elapsedMs}ms`);
});
