// Standalone unit tests for scripts/eval-selection-core.ts harness mode: CLI validation,
// awaitsMaterial / rulePrefilter zero-call paths, deterministic 5D scoring, ±4 borderline rescore,
// rescoreBand=0 disable, rescore failure fallback, invalid output error accounting, and payload dedup.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatTurnOptions, ChatTurnResult } from "@gamesnews/backend/providers/llm";
import { HARNESS_MAX_TOKENS, HARNESS_REQUEST_EXTRA, HARNESS_RESCORE_MAX_TOKENS } from "@gamesnews/backend/editorial/harness/runner";
import { HARNESS_PROMPT_VERSION, HARNESS_SYSTEM, HARNESS_TOOLS } from "@gamesnews/backend/editorial/harness/tools";
import {
  HARNESS_EVAL_PURPOSE,
  evaluateHarnessSelectionCase,
  nonNegativeInt,
  parseEvalEngine,
  selectionGoldToInput,
  selectionMetrics,
  selectionThresholdMetrics,
  type HarnessFirstEvalEntry,
  type HarnessRescoreEvalEntry,
  type SelectionGoldRow,
} from "../scripts/eval-selection-core.ts";

function goldRow(overrides: Partial<SelectionGoldRow> & { caseId: string }): SelectionGoldRow {
  return {
    caseId: overrides.caseId,
    material: overrides.material ?? {
      title: `星海远征公布发售日期 ${overrides.caseId}`,
      sourceName: "星海官方博客",
      originalTitle: null,
      publishedAt: "2026-12-20T10:00:00+08:00",
      bodyZh: "星海远征将于 2027 年 3 月登陆 PC 和主机平台，首发定价 198 元，支持简体中文。",
      bodyOriginal: null,
    },
    sourceFacts: overrides.sourceFacts ?? {
      sourceKind: "rss",
      sourceTier: "T2",
      firstParty: false,
      language: "zh",
    },
    gold: overrides.gold ?? { decision: "select" },
    ...(overrides.samplingContext ? { samplingContext: overrides.samplingContext } : {}),
  };
}

let receiptSeq = 100;
function toolResult(name: string, args: unknown, opts: { reused?: boolean; receiptId?: number } = {}): ChatTurnResult {
  const id = `call_${name}_${receiptSeq}`;
  const rawArgs = typeof args === "string" ? args : JSON.stringify(args);
  const message = {
    role: "assistant" as const,
    content: null,
    tool_calls: [{ id, type: "function" as const, function: { name, arguments: rawArgs } }],
  };
  return {
    receiptId: opts.receiptId ?? receiptSeq++,
    reused: opts.reused ?? false,
    model: "deepseek-flash",
    usage: { prompt_tokens: 120, completion_tokens: 40 },
    latencyMs: 50,
    finishReason: "tool_calls",
    content: "",
    toolCalls: message.tool_calls,
    message,
  };
}

test("eval-selection CLI parsers validate --engine and --rescore-band strictly", () => {
  assert.equal(parseEvalEngine("score"), "score");
  assert.equal(parseEvalEngine("harness"), "harness");
  assert.throws(() => parseEvalEngine("hybrid"), /--engine/);
  assert.throws(() => parseEvalEngine("rules"), /--engine/);

  assert.equal(nonNegativeInt("0", "rescore-band"), 0);
  assert.equal(nonNegativeInt("4", "rescore-band"), 4);
  for (const bad of ["-1", "1.5", "", " ", "abc", "2e1", "NaN"]) {
    assert.throws(() => nonNegativeInt(bad, "rescore-band"), /non-negative integer/, bad);
  }
});

test("harness eval: awaitsMaterial and rulePrefilter BLOCK make zero model calls", async () => {
  let calls = 0;
  const callTurn = async () => { calls += 1; throw new Error("must not be called"); };

  const missingBody = selectionGoldToInput(goldRow({
    caseId: "no-body",
    material: {
      title: "仅有标题",
      sourceName: "游戏媒体",
      originalTitle: null,
      publishedAt: "2026-12-20T10:00:00+08:00",
      bodyZh: null,
      bodyOriginal: null,
    },
  }));
  const noBodyOut = await evaluateHarnessSelectionCase({ input: missingBody, model: "deepseek-flash", rescoreBand: 4, callTurn });
  assert.equal(noBodyOut.relevance, "unknown");
  assert.equal(noBodyOut.error, null);

  const blocked = selectionGoldToInput(goldRow({
    caseId: "off-topic",
    material: {
      title: "本周天气预报与菜谱推荐",
      sourceName: "综合资讯",
      originalTitle: null,
      publishedAt: "2026-12-20T10:00:00+08:00",
      bodyZh: "明日晴转多云，附带家常菜谱教程。",
      bodyOriginal: null,
    },
  }));
  const blockedOut = await evaluateHarnessSelectionCase({ input: blocked, model: "deepseek-flash", rescoreBand: 4, callTurn });
  assert.equal(blockedOut.relevance, "block");
  assert.equal(blockedOut.error, null);
  assert.equal(calls, 0);
});

test("harness eval: 5D deterministic scoring, ±4 borderline rescore, and rescoreBand=0 disable", async () => {
  const seen: ChatTurnOptions[] = [];
  // game_release weights: [sig:3, nov:2, cred:2, reson:2, act:1]
  // T2 threshold = 64.
  // First dims { sig: 6, nov: 6, cred: 6, reson: 6, act: 6 } -> 60 (|60 - 64| = 4 -> borderline!).
  // Second dims { sig: 7, nov: 7, cred: 7, reson: 7, act: 7 } -> 70 -> floor((60+70)/2) = 65 (>= 64 -> select).
  const firstDims = { sig: 6, nov: 6, cred: 6, reson: 6, act: 6 };
  const secondDims = { sig: 7, nov: 7, cred: 7, reson: 7, act: 7 };
  const callTurn = async (opts: ChatTurnOptions): Promise<ChatTurnResult> => {
    seen.push(opts);
    if (opts.maxTokens === HARNESS_RESCORE_MAX_TOKENS) {
      return toolResult("submit_rescore", { articleId: "gold-b1", revision: 1, dimensions: secondDims });
    }
    return toolResult("submit_analysis", {
      itemType: "game_release",
      subtype: "游戏发售",
      dimensions: firstDims,
      reasonZh: "重点新作公布发售日",
    });
  };

  const completed: number[] = [];
  const row = goldRow({ caseId: "b1", sourceFacts: { sourceKind: "rss", sourceTier: "T2", firstParty: false, language: "zh" } });
  const rescored = await evaluateHarnessSelectionCase({
    input: selectionGoldToInput(row),
    model: "deepseek-flash",
    rescoreBand: 4,
    callTurn,
    onCompleteReceipt: async (id) => { completed.push(id); },
  });
  assert.equal(seen.length, 2, "first analysis + borderline rescore");
  assert.equal(seen[0]!.purpose, HARNESS_EVAL_PURPOSE);
  assert.equal(seen[0]!.promptVersion, HARNESS_PROMPT_VERSION);
  assert.equal(seen[0]!.messages[0]!.content, HARNESS_SYSTEM);
  assert.deepEqual(seen[0]!.tools, HARNESS_TOOLS);
  assert.deepEqual(seen[0]!.extra, HARNESS_REQUEST_EXTRA);
  assert.equal(seen[0]!.omitReasoningHeadroom, true);
  assert.equal(seen[0]!.maxTokens, HARNESS_MAX_TOKENS);
  assert.equal(seen[1]!.maxTokens, HARNESS_RESCORE_MAX_TOKENS);
  assert.equal(seen[1]!.omitReasoningHeadroom, true);
  assert.deepEqual(seen[1]!.extra, HARNESS_REQUEST_EXTRA);
  assert.equal(rescored.firstScore, 60);
  assert.equal(rescored.secondScore, 70);
  assert.deepEqual(rescored.scores?.values, [65]);
  assert.equal(rescored.borderlineRescored, true);
  assert.equal(rescored.rescoreFallback, false);
  assert.equal(rescored.category, "releases");
  assert.equal(rescored.reason, "重点新作公布发售日");
  assert.equal(rescored.receiptIds.length, 2);
  assert.equal(completed.length, 2);

  // rescoreBand=0 disables borderline rescore completely.
  seen.length = 0;
  const disabled = await evaluateHarnessSelectionCase({
    input: selectionGoldToInput(row),
    model: "deepseek-flash",
    rescoreBand: 0,
    callTurn,
  });
  assert.equal(seen.length, 1, "no rescore when rescoreBand=0");
  assert.equal(disabled.firstScore, 60);
  assert.equal(disabled.secondScore, null);
  assert.deepEqual(disabled.scores?.values, [60]);
  assert.equal(disabled.borderlineRescored, false);

  // Outside ±4 band (60 vs T1_5=62 is inside, try 80 vs T2=64 -> |80-64|=16 > 4).
  seen.length = 0;
  const nonBorderline = await evaluateHarnessSelectionCase({
    input: selectionGoldToInput(goldRow({ caseId: "high" })),
    model: "deepseek-flash",
    rescoreBand: 4,
    callTurn: async (opts) => {
      seen.push(opts);
      return toolResult("submit_analysis", {
        itemType: "game_release",
        dimensions: { sig: 8, nov: 8, cred: 8, reson: 8, act: 8 },
      });
    },
  });
  assert.equal(seen.length, 1);
  assert.equal(nonBorderline.firstScore, 80);
  assert.equal(nonBorderline.borderlineRescored, false);
});

test("harness eval: rescore failure falls back to first score; invalid first output charges coverage and completeAccuracy", async () => {
  const rejected: Array<[number, string]> = [];
  const fallback = await evaluateHarnessSelectionCase({
    input: selectionGoldToInput(goldRow({ caseId: "rescore-fail" })),
    model: "deepseek-flash",
    rescoreBand: 4,
    callTurn: async (opts) => opts.maxTokens === HARNESS_RESCORE_MAX_TOKENS
      ? toolResult("submit_rescore", { dimensions: { sig: 11, nov: 5, cred: 5, reson: 5, act: 5 } })
      : toolResult("submit_analysis", { itemType: "game_release", dimensions: { sig: 6, nov: 6, cred: 6, reson: 6, act: 6 } }),
    onRejectReceipt: async (id, reason) => { rejected.push([id, reason]); },
  });
  assert.equal(fallback.error, null);
  assert.equal(fallback.firstScore, 60);
  assert.deepEqual(fallback.scores?.values, [60]);
  assert.equal(fallback.borderlineRescored, false);
  assert.equal(fallback.rescoreFallback, true);
  assert.ok(fallback.rescoreError);
  assert.ok(fallback.rescoreReceiptId !== null);
  assert.equal(rejected.length, 1);

  const invalid = await evaluateHarnessSelectionCase({
    input: selectionGoldToInput(goldRow({ caseId: "bad-first" })),
    model: "deepseek-flash",
    rescoreBand: 4,
    maxRepairs: 0,
    callTurn: async () => toolResult("submit_analysis", { itemType: "unknown_type", dimensions: { sig: 5, nov: 5, cred: 5, reson: 5, act: 5 } }),
    onRejectReceipt: async (id, reason) => { rejected.push([id, reason]); },
  });
  assert.equal(invalid.relevance, null);
  assert.equal(invalid.scores, null);
  assert.match(invalid.error ?? "", /invalid itemType/);
  assert.equal(invalid.receiptIds.length, 1);
  assert.equal(rejected.length, 2);

  const metrics = selectionMetrics([
    { gold: "select", decision: "reject" }, // fallback (60 < 64)
    { gold: "select", decision: null }, // invalid first output
  ]);
  assert.equal(metrics.decisiveGold, 2);
  assert.equal(metrics.decisive, 1);
  assert.equal(metrics.errors, 1);
  assert.equal(metrics.coverage, 0.5);
  assert.equal(metrics.completeAccuracy, 0);

  const sweepRow = selectionThresholdMetrics([
    { gold: "select", available: fallback.error === null, passed: fallback.relevance === "pass", scores: fallback.scores },
    { gold: "select", available: invalid.error === null, passed: invalid.relevance === "pass", scores: invalid.scores },
  ], 60);
  assert.equal(sweepRow.coverage, 0.5);
  assert.equal(sweepRow.acc, 1);
  assert.equal(sweepRow.completeAcc, 0.5);
});

test("harness eval: identical payloads share first turn across differing tiers while keeping per-case rescore gating", async () => {
  let firstCalls = 0;
  let rescoreCalls = 0;
  const sharedFirst = new Map<string, Promise<HarnessFirstEvalEntry>>();
  const sharedRescore = new Map<string, Promise<HarnessRescoreEvalEntry>>();
  const callTurn = async (opts: ChatTurnOptions): Promise<ChatTurnResult> => {
    if (opts.maxTokens === HARNESS_RESCORE_MAX_TOKENS) {
      rescoreCalls += 1;
      return toolResult("submit_rescore", { dimensions: { sig: 7, nov: 7, cred: 7, reson: 7, act: 7 } });
    }
    firstCalls += 1;
    // score = 60 -> borderline for T1 (60) AND T2 (64) with band 4, let's check both share rescore too.
    return toolResult("submit_analysis", { itemType: "game_release", dimensions: { sig: 6, nov: 6, cred: 6, reson: 6, act: 6 } });
  };
  const baseMaterial = {
    title: "同一篇测试报道",
    sourceName: "来源 A",
    originalTitle: null,
    publishedAt: "2026-12-20T10:00:00+08:00",
    bodyZh: "游戏平台宣布新版本即将上线，支持 PC。",
    bodyOriginal: null,
  };
  // Same model-visible payload (id + url + material) differing only in source tier / decision threshold.
  const a = { ...selectionGoldToInput(goldRow({ caseId: "dup-a", material: baseMaterial, sourceFacts: { sourceKind: "rss", sourceTier: "T1", firstParty: false, language: "zh" } })), id: "gold-shared", url: "https://example.invalid/shared" };
  const b = { ...selectionGoldToInput(goldRow({ caseId: "dup-b", material: baseMaterial, sourceFacts: { sourceKind: "rss", sourceTier: "T2", firstParty: false, language: "zh" } })), id: "gold-shared", url: "https://example.invalid/shared" };
  const [ra, rb] = await Promise.all([
    evaluateHarnessSelectionCase({ input: a, model: "deepseek-flash", rescoreBand: 4, callTurn, sharedFirst, sharedRescore }),
    evaluateHarnessSelectionCase({ input: b, model: "deepseek-flash", rescoreBand: 4, callTurn, sharedFirst, sharedRescore }),
  ]);
  assert.equal(firstCalls, 1);
  assert.equal(rescoreCalls, 1);
  assert.equal(ra.scores?.threshold, 60);
  assert.equal(rb.scores?.threshold, 64);
  assert.deepEqual(ra.scores?.values, [65]);
  assert.deepEqual(rb.scores?.values, [65]);
  assert.equal(rb.reused, true);
});

test("harness eval: malformed JSON triggers repair retry; exhausting maxRepairs fails closed", async () => {
  const rejected: number[] = [];
  const completed: number[] = [];
  let nextReceipt = 100;
  let calls = 0;
  const recovered = await evaluateHarnessSelectionCase({
    input: selectionGoldToInput(goldRow({ caseId: "repair-ok" })),
    model: "deepseek-flash",
    rescoreBand: 0,
    callTurn: async () => {
      calls += 1;
      const receiptId = nextReceipt++;
      if (calls === 1) {
        return {
          receiptId,
          reused: false,
          model: "deepseek-flash",
          usage: null,
          latencyMs: 5,
          finishReason: "tool_calls",
          content: "",
          toolCalls: [{ id: "tc-bad", type: "function", function: { name: "submit_analysis", arguments: '{"itemType":"game_release" broken' } }],
          message: { role: "assistant", content: null },
        };
      }
      return { ...toolResult("submit_analysis", { itemType: "game_release", dimensions: { sig: 7, nov: 7, cred: 8, reson: 7, act: 6 } }), receiptId };
    },
    onRejectReceipt: async (id) => { rejected.push(id); },
    onCompleteReceipt: async (id) => { completed.push(id); },
  });
  assert.equal(calls, 2);
  assert.equal(recovered.error, null);
  assert.equal(recovered.firstScore, 71);
  assert.deepEqual(recovered.receiptIds, [100, 101]);
  assert.deepEqual(rejected, [100]);
  assert.deepEqual(completed, [101]);

  let badCalls = 0;
  const rejectedBad: number[] = [];
  const exhausted = await evaluateHarnessSelectionCase({
    input: selectionGoldToInput(goldRow({ caseId: "repair-fail" })),
    model: "deepseek-flash",
    rescoreBand: 0,
    maxRepairs: 2,
    callTurn: async () => {
      badCalls += 1;
      const receiptId = nextReceipt++;
      return {
        receiptId,
        reused: false,
        model: "deepseek-flash",
        usage: null,
        latencyMs: 5,
        finishReason: "tool_calls",
        content: "",
        toolCalls: [{ id: `tc-${badCalls}`, type: "function", function: { name: "submit_analysis", arguments: "{invalid" } }],
        message: { role: "assistant", content: null },
      };
    },
    onRejectReceipt: async (id) => { rejectedBad.push(id); },
  });
  assert.equal(badCalls, 3);
  assert.equal(exhausted.relevance, null);
  assert.equal(exhausted.scores, null);
  assert.ok(exhausted.error);
  assert.deepEqual(exhausted.receiptIds, [102, 103, 104]);
  assert.deepEqual(rejectedBad, [102, 103, 104]);
  const m = selectionMetrics([{ gold: "select", decision: null }]);
  assert.equal(m.coverage, 0);
  assert.equal(m.completeAccuracy, 0);
});
