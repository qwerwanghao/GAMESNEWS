// End-to-end DB tests for scripts/eval-selection.ts --engine harness:
// 1. Works under default GAMESNEWS_PIPELINE_ENGINE=harness without polluting HARNESS_TURN_PURPOSES.
// 2. Runs 5D scoring + ±4 borderline rescore + invalid output accounting + report metadata.
// 3. Reuses receipts on repeat runs with zero duplicate HTTP calls.
// 4. Imports cleanly into SelectBench (selectbench_runs / selectbench_results).
import { pointModels, stub, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { promisify } from "node:util";
import { REPO_ROOT } from "@gamesnews/backend/config";
import { closeDb, sql } from "@gamesnews/backend/db";
import { CAPABILITIES } from "@gamesnews/backend/editorial/models";
import { HARNESS_TURN_PURPOSES } from "@gamesnews/backend/providers/llm";
import { HARNESS_EVAL_PURPOSE } from "../scripts/eval-selection-core.ts";

const exec = promisify(execFile);
const T = tag();

after(async () => {
  await closeDb();
});

async function runEval(args: string[], providerUrl: string) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GAMESNEWS_PIPELINE_ENGINE: "harness",
    MODEL_CALLS_ENABLED: "true",
    HARNESS_MODEL: "deepseek-flash",
  };
  pointModels(providerUrl, ["deepseek-flash"], env);
  const { stdout, stderr } = await exec(process.execPath, ["scripts/eval-selection.ts", ...args], {
    cwd: REPO_ROOT,
    env,
    timeout: 60_000,
  });
  return { stdout, stderr };
}

test("eval-selection --engine harness: 5D rescore, receipt reuse, error accounting, and SelectBench import", async (t) => {
  const createdReports: string[] = [];
  const dir = mkdtempSync(path.join(tmpdir(), "selection-eval-harness-"));
  const provider = await stub((hit, req) => {
    const body = JSON.parse(req.body) as { messages: Array<{ role: string; content?: string }>; max_tokens?: number };
    const joined = body.messages.map((m) => m.content ?? "").join("\n");
    const isRescore = body.max_tokens === 512;
    if (joined.includes(`bad-${T}`)) {
      return {
        id: `stub-${hit}`,
        choices: [{ finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id: `c_${hit}`, type: "function", function: { name: "submit_analysis", arguments: JSON.stringify({ itemType: "bad_type", dimensions: { sig: 5, nov: 5, cred: 5, reson: 5, act: 5 } }) } }] } }],
        usage: { prompt_tokens: 100, completion_tokens: 20 },
      };
    }
    if (isRescore) {
      return {
        id: `stub-${hit}`,
        choices: [{ finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id: `c_${hit}`, type: "function", function: { name: "submit_rescore", arguments: JSON.stringify({ articleId: `gold-border-${T}`, revision: 1, dimensions: { sig: 7, nov: 7, cred: 7, reson: 7, act: 7 } }) } }] } }],
        usage: { prompt_tokens: 110, completion_tokens: 15 },
      };
    }
    const dims = joined.includes(`border-${T}`)
      ? { sig: 6, nov: 6, cred: 6, reson: 6, act: 6 } // 60 vs T2=64 -> borderline rescore -> floor((60+70)/2)=65
      : { sig: 3, nov: 3, cred: 3, reson: 3, act: 3 }; // 30 -> reject without rescore
    return {
      id: `stub-${hit}`,
      choices: [{ finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id: `c_${hit}`, type: "function", function: { name: "submit_analysis", arguments: JSON.stringify({ itemType: "game_release", subtype: "游戏发售", dimensions: dims, reasonZh: "评测样本" }) } }] } }],
      usage: { prompt_tokens: 100, completion_tokens: 30 },
    };
  });
  t.after(async () => {
    await provider.close();
    rmSync(dir, { recursive: true, force: true });
    for (const file of createdReports) rmSync(file, { force: true });
  });

  // Verify eval purpose stays isolated from production harness capability statistics.
  assert.equal(HARNESS_TURN_PURPOSES.has(HARNESS_EVAL_PURPOSE), false);
  assert.equal(CAPABILITIES.harness.purposes.includes(HARNESS_EVAL_PURPOSE), false);

  const goldFile = path.join(dir, "gold.jsonl");
  const cases = [
    {
      caseId: `border-${T}`,
      material: { title: `星海新作公布发售 border-${T}`, sourceName: "媒体 A", originalTitle: null, publishedAt: "2026-12-20T10:00:00+08:00", bodyZh: `星海新作公布发售日期，登陆 PC 平台。border-${T}`, bodyOriginal: null },
      sourceFacts: { sourceKind: "rss", sourceTier: "T2", firstParty: false, language: "zh" },
      samplingContext: { benchmarkSplit: "dev", samplingStratum: "borderline" },
      gold: { decision: "select" },
    },
    {
      caseId: `low-${T}`,
      material: { title: `小型活动公告 low-${T}`, sourceName: "媒体 B", originalTitle: null, publishedAt: "2026-12-20T10:00:00+08:00", bodyZh: `某游戏开启周末日常小活动。low-${T}`, bodyOriginal: null },
      sourceFacts: { sourceKind: "rss", sourceTier: "T2", firstParty: false, language: "zh" },
      samplingContext: { benchmarkSplit: "dev", samplingStratum: "noise" },
      gold: { decision: "reject" },
    },
    {
      caseId: `block-${T}`,
      material: { title: `本周天气预报与菜谱推荐 block-${T}`, sourceName: "杂项", originalTitle: null, publishedAt: "2026-12-20T10:00:00+08:00", bodyZh: "晴转多云，附家常菜谱。", bodyOriginal: null },
      sourceFacts: { sourceKind: "rss", sourceTier: "T2", firstParty: false, language: "zh" },
      samplingContext: { benchmarkSplit: "dev", samplingStratum: "offtopic" },
      gold: { decision: "reject" },
    },
    {
      caseId: `bad-${T}`,
      material: { title: `异常输出样本 bad-${T}`, sourceName: "媒体 C", originalTitle: null, publishedAt: "2026-12-20T10:00:00+08:00", bodyZh: `某游戏宣布新补丁测试计划。bad-${T}`, bodyOriginal: null },
      sourceFacts: { sourceKind: "rss", sourceTier: "T2", firstParty: false, language: "zh" },
      samplingContext: { benchmarkSplit: "dev", samplingStratum: "error" },
      gold: { decision: "select" },
    },
  ];
  writeFileSync(goldFile, cases.map((c) => JSON.stringify(c)).join("\n"));

  const first = await runEval(["--engine", "harness", "--rescore-band", "4", "--gold", goldFile, "--models", "deepseek-flash", "--concurrency", "1", "--label", `harness-eval-${T}`], provider.url);
  const firstReportPath = /^report:\s+(.+)$/m.exec(first.stdout)?.[1]?.trim();
  const firstRunId = /^SelectBench run:\s+(.+)$/m.exec(first.stdout)?.[1]?.trim();
  assert.ok(firstReportPath && firstRunId, first.stdout + first.stderr);
  createdReports.push(firstReportPath);

  // border (first + rescore = 2) + low (1) + bad (first + 2 repairs = 3) + block (0) = 6 HTTP calls.
  assert.equal(provider.hits(), 6);

  const report = JSON.parse(readFileSync(firstReportPath, "utf8")) as {
    meta: { engine?: string; rescoreBand?: number; promptVersion: string };
    models: {
      "deepseek-flash": {
        summary: { decisiveGold: number; decisive: number; errors: number; coverage: number; completeAccuracy: number; borderlineRescores: number };
        cases: Array<{ caseId: string; decision: string | null; score: number | null; firstScore: number | null; secondScore: number | null; borderlineRescored: boolean; dimensions: Record<string, number> | null }>;
      };
    };
  };
  assert.equal(report.meta.engine, "harness");
  assert.equal(report.meta.rescoreBand, 4);
  const modelReport = report.models["deepseek-flash"];
  assert.equal(modelReport.summary.decisiveGold, 4);
  assert.equal(modelReport.summary.decisive, 3);
  assert.equal(modelReport.summary.errors, 1);
  assert.equal(modelReport.summary.coverage, 0.75);
  assert.equal(modelReport.summary.completeAccuracy, 0.75);
  assert.equal(modelReport.summary.borderlineRescores, 1);

  const byId = new Map(modelReport.cases.map((c) => [c.caseId, c]));
  assert.equal(byId.get(`border-${T}`)?.firstScore, 60);
  assert.equal(byId.get(`border-${T}`)?.secondScore, 70);
  assert.equal(byId.get(`border-${T}`)?.score, 65);
  assert.equal(byId.get(`border-${T}`)?.borderlineRescored, true);
  assert.equal(byId.get(`border-${T}`)?.decision, "select");
  assert.deepEqual(byId.get(`border-${T}`)?.dimensions, { sig: 6, nov: 6, cred: 6, reson: 6, act: 6 });
  assert.equal(byId.get(`block-${T}`)?.decision, "reject");
  assert.equal(byId.get(`bad-${T}`)?.decision, null);

  // SelectBench rows imported cleanly.
  const [sbRun] = await sql<{ id: string; sample_size: number; prompt_version: string }[]>`
    SELECT id, sample_size, prompt_version FROM selectbench_runs WHERE id = ${firstRunId}`;
  assert.equal(sbRun?.sample_size, 4);
  assert.equal(sbRun?.prompt_version, report.meta.promptVersion);
  const sbRows = await sql<{ case_id: string; decision: string | null; score: number | null }[]>`
    SELECT case_id, decision, score FROM selectbench_results WHERE run_id = ${firstRunId} ORDER BY case_id`;
  assert.equal(sbRows.length, 4);

  // Repeat run with --no-import and omitted --models exercises evalModels(undefined, "harness")
  // and reuses completed receipts (0 duplicate HTTP calls).
  const validGoldFile = path.join(dir, "valid.jsonl");
  writeFileSync(validGoldFile, cases.slice(0, 3).map((c) => JSON.stringify(c)).join("\n"));
  const hitsBefore = provider.hits();
  const second = await runEval(["--engine", "harness", "--rescore-band", "4", "--gold", validGoldFile, "--concurrency", "1", "--no-import"], provider.url);
  const secondReportPath = /^report:\s+(.+)$/m.exec(second.stdout)?.[1]?.trim();
  assert.ok(secondReportPath, second.stdout + second.stderr);
  createdReports.push(secondReportPath);
  assert.equal(provider.hits(), hitsBefore, "repeat run reuses completed receipts with zero HTTP calls");

  const receipts = await sql<{ purpose: string; status: string }[]>`
    SELECT purpose, status FROM receipts WHERE purpose = ${HARNESS_EVAL_PURPOSE} AND subject LIKE ${`gold-%-${T}%`} ORDER BY id`;
  assert.ok(receipts.length >= 6);
  assert.equal(receipts.filter((r) => r.status === "completed").length, 3);
  assert.equal(receipts.filter((r) => r.status === "failed").length, 3);
});
