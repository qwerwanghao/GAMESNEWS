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
import { collectFindings } from "@gamesnews/backend/operations/alerts";
import { getBoss, stopBoss } from "@gamesnews/backend/jobs/queue";
import { processArticle } from "@gamesnews/backend/jobs/content";
import { HARNESS_PROMPT_VERSION, HARNESS_SYSTEM, HARNESS_TOOLS } from "@gamesnews/backend/editorial/harness/tools";
import { HarnessInvalidInputError, runHarness, type HarnessProtocol } from "@gamesnews/backend/editorial/harness/runner";
import { chatTurn } from "@gamesnews/backend/providers/llm";
import { CircuitOpenError } from "@gamesnews/backend/providers/circuit";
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
});

test("harness stop-loss: the same API error twice stops the run without writing anything", async () => {
  const id = await makeArticle("api-error");
  useScenario({
    protocol: "native",
    argsFor: (articleId) => validArgs(articleId, meta.get(articleId)!.revision),
    errorStatus: { status: 503, body: { error: "temporary outage" } },
  });
  const before = hits();
  const report = await runHarness({ articleIds: [id], limit: 5, checkpoint: checkpointFile("api-error"), model: "default" }, { now: offlineNow });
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

test("worker content.analyze pauses under the harness guard without consuming attempts or marking failed", async () => {
  const id = await makeArticle("worker-guard");
  const logs: string[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => { logs.push(args.map(String).join(" ")); };
  try {
    for (let pass = 0; pass < 3; pass += 1) {
      const res = await processArticle(id);
      assert.equal(res.state, "harness-guard");
      assert.ok(res.retryAt && res.retryAt.getTime() > Date.now(), "backs off instead of retrying immediately");
    }
    const [row] = await sql<{ processing_state: string; processing_attempts: number; processing_error: string | null; processing_retry_at: Date | null }[]>`
      SELECT processing_state, processing_attempts, processing_error, processing_retry_at FROM articles WHERE id = ${id}`;
    assert.equal(row!.processing_state, "new", "not turned into an ordinary failed article");
    assert.equal(row!.processing_attempts, 0, "guard is a configuration state, not an article attempt");
    assert.match(row!.processing_error ?? "", /GAMESNEWS_PIPELINE_ENGINE=harness/);
    assert.ok(row!.processing_retry_at && row!.processing_retry_at.getTime() > Date.now());
    assert.equal(await analysisCount(id), 0);
    assert.ok(logs.some((line) => line.includes("harness engine guard") && line.includes(id)), "structured error log");
    const findings = await collectFindings(Date.now());
    const finding = findings.find((f) => f.key === "analysis.harnessFailed");
    assert.ok(finding, "guard-paused article is visible in findings");
    assert.ok(finding.detail?.includes(id));
  } finally {
    console.error = originalError;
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
      if (lastToolName === "submit_analysis" && toolResult?.error === "invalid_arguments") {
        return { tool: "submit_analysis", arguments: brokenBadJson };
      }
      return undefined;
    },
  });
  const badReport = await runHarness({ articleIds: [badId], limit: 5, checkpoint: checkpointFile("json-repair-bad"), model: "default" }, { now: offlineNow });
  assert.equal(badReport.stopReason, "same_error_twice");
  assert.equal(badReport.counts.processed, 0);
  assert.equal(badReport.counts.jsonRepairedArguments, 0);
  assert.equal(badReport.usage.jsonRepairedArguments, 0);
  assert.equal(await analysisCount(badId), 0);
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

  // 4) Unknown year (2027) conservative mode emits warning and blocks Saturday 10:00 Beijing.
  const unknownId = await makeArticle("peak-unknown-year");
  const unknownReport = await runHarness({ articleIds: [unknownId], limit: 3, offPeak: true, checkpoint: checkpointFile("peak-unknown"), model: "default" }, {
    now: () => Date.parse("2027-01-02T02:00:00Z"), // Saturday 10:00 Beijing in unconfigured year 2027
  });
  assert.equal(unknownReport.stopReason, "peak_hours");
  assert.ok(unknownReport.warnings.some((w) => w.includes("2027")));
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
  // Insert 505 newer articles that await material (filtered out) plus 1 older eligible article and 1 backed-off article.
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
    title: `只有标题 ${i}`,
    body_text: null,
    excerpt: null,
    body_status: "none",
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
