// Checks the selection against your own labelled samples (a "gold set"): each case runs the site's
// selection steps — either `--engine score` (default: editorial/analyze.ts prefilter + single score
// call) or `--engine harness` (production Harness payload/prompts/tools, 5D deterministic scoring and
// optional borderline rescore) — against the case's tier threshold, compared with your decision.
// A threshold sweep shows what another threshold would have done. The gold file has one case
// per line as eval-selection-core.ts describes; lines starting with // are skipped.
// Usage: node --env-file=.env scripts/eval-selection.ts [--engine score|harness] [--rescore-band 4] [--gold .data/gold.jsonl] [--models default,deepseek-flash] [--n 200] [--split all] [--label "..."]
// Receipts make re-runs free; "either" cases are excluded from decisive metrics. Each run is also
// imported into SelectBench (admin → SelectBench) with every case, unless --no-import is given.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { DEPLOYMENT } from "@gamesnews/site";
import { REPO_ROOT } from "@gamesnews/backend/config";
import { closeDb, sql } from "@gamesnews/backend/db";
import {
  SELECTION_PROMPT_VERSION,
  awaitsMaterial,
  buildScoreInput,
  runSelectionPrefilter,
  runSelectionScores,
  scoresSelect,
  selectionThreshold,
  shownScore,
  type AnalysisRun,
} from "@gamesnews/backend/editorial/analyze";
import { BORDERLINE_DELTA, type HarnessDimensions } from "@gamesnews/backend/editorial/harness/scoring";
import { HARNESS_PROMPT_VERSION } from "@gamesnews/backend/editorial/harness/tools";
import { chatTurn } from "@gamesnews/backend/providers/llm";
import { completeReceipt, rejectReceivedResponse } from "@gamesnews/backend/providers/receipts";
import { importSelectBenchRun } from "@gamesnews/backend/admin/selectbench";
import { evalModels, pmap, positiveInt, safeReportNamePart, sampleCases, usageFor } from "./eval-tools.ts";
import {
  evaluateHarnessSelectionCase,
  nonNegativeInt,
  parseEvalEngine,
  parseSelectionGoldJsonl,
  selectionGoldToInput,
  selectionMetrics,
  selectionThresholdMetrics,
  type HarnessFirstEvalEntry,
  type HarnessRescoreEvalEntry,
  type SelectionDecision,
  type SelectionGoldRow,
} from "./eval-selection-core.ts";

// Without options: the site's gold set (site.ts DEPLOYMENT.selectionGold), else the whole of .data/gold.jsonl
// (up to 200 cases), swept over a wide range of thresholds.
const own = DEPLOYMENT.selectionGold;
const defaults = own
  ? { gold: own.file, n: String(own.sample), split: own.split, sweep: own.sweep }
  : { gold: ".data/gold.jsonl", n: "200", split: "all", sweep: [40, 90] };

const { values } = parseArgs({
  options: {
    gold: { type: "string", default: defaults.gold },
    engine: { type: "string", default: "score" },
    "rescore-band": { type: "string", default: String(BORDERLINE_DELTA) },
    models: { type: "string" },
    n: { type: "string", default: defaults.n },
    split: { type: "string", default: defaults.split },
    concurrency: { type: "string", default: "6" },
    seed: { type: "string", default: "7" },
    label: { type: "string" },
    "no-import": { type: "boolean", default: false },
  },
});

const engine = parseEvalEngine(values.engine!);
const rescoreBand = nonNegativeInt(values["rescore-band"]!, "rescore-band");
const rows = parseSelectionGoldJsonl(readFileSync(path.resolve(REPO_ROOT, values.gold!), "utf8"));
const sample = sampleCases(rows, { split: values.split!, n: positiveInt(values.n!, "n"), seed: Number(values.seed) });
const concurrency = positiveInt(values.concurrency!, "concurrency");

/**
 * A case as the site's rules leave it: `relevance` is what the prefilter (or missing material) decided,
 * `scores` the score held against the case's tier threshold. The eval writes no reader-facing copy;
 * an item past the prefilter is taken as written up, as the site writes one for every such item.
 */
interface Outcome {
  r: SelectionGoldRow;
  relevance: "pass" | "block" | "unknown" | null;
  scores: AnalysisRun["scores"];
  receiptIds: number[];
  error: string | null;
  itemType?: string | null;
  category?: string | null;
  reason?: string | null;
  dimensions?: HarnessDimensions | null;
  firstScore?: number | null;
  secondScore?: number | null;
  secondDimensions?: HarnessDimensions | null;
  borderlineRescored?: boolean;
  rescoreFallback?: boolean;
  rescoreReceiptId?: number | null;
  rescoreError?: string | null;
  reused?: boolean;
}

/** The site's decision for the case, at its tier threshold or at `threshold`; null when the case failed. */
const decide = (x: Outcome, threshold?: number): SelectionDecision | null =>
  x.error !== null ? null : x.relevance === "pass" && scoresSelect(x.scores, threshold) ? "select" : "reject";

const models = await evalModels(values.models, engine === "harness" ? "harness" : "score");

const report: Record<string, unknown> = {};
for (const model of models) {
  const started = performance.now();
  // Two gold cases can have different source metadata / thresholds while rendering the same prompt.
  // Share only the model call result (including a failure); prefilter and threshold semantics remain per case.
  const scoreRequests = new Map<string, Promise<{ scores: AnalysisRun["scores"]; receiptIds: number[]; error: string | null }>>();
  const harnessFirstRequests = new Map<string, Promise<HarnessFirstEvalEntry>>();
  const harnessRescoreRequests = new Map<string, Promise<HarnessRescoreEvalEntry>>();
  const results = await pmap(sample, concurrency, async (r): Promise<Outcome> => {
    const input = selectionGoldToInput(r);
    if (engine === "harness") {
      const res = await evaluateHarnessSelectionCase({
        input,
        model,
        rescoreBand,
        callTurn: chatTurn,
        onCompleteReceipt: (id) => completeReceipt(sql, id),
        onRejectReceipt: (id, reason) => rejectReceivedResponse(id, reason),
        sharedFirst: harnessFirstRequests,
        sharedRescore: harnessRescoreRequests,
      });
      return { r, ...res };
    }
    const receiptIds: number[] = [];
    const outcome = (relevance: Outcome["relevance"], scores: AnalysisRun["scores"] = null, error: string | null = null): Outcome =>
      ({ r, relevance, scores, receiptIds, error });
    // Only a title: the site waits for material, without a model call.
    if (awaitsMaterial(input)) return outcome("unknown");
    try {
      const prefilter = await runSelectionPrefilter(input, {}, (id) => receiptIds.push(id));
      if (prefilter.label === "BLOCK") return outcome("block");
      const threshold = selectionThreshold(input.source);
      if (threshold === null) return outcome("pass");

      const key = buildScoreInput(input);
      let request = scoreRequests.get(key);
      if (!request) {
        const sharedReceiptIds: number[] = [];
        request = runSelectionScores(input, { scoreModel: model }, (id) => sharedReceiptIds.push(id)).then(
          (scores) => ({ scores, receiptIds: sharedReceiptIds, error: null }),
          (error: unknown) => ({ scores: null, receiptIds: sharedReceiptIds, error: String(error).slice(0, 200) }),
        );
        scoreRequests.set(key, request);
      }
      const shared = await request;
      receiptIds.push(...shared.receiptIds);
      if (shared.error) return outcome(null, null, shared.error);
      // Model output is independent of source tier; the decision threshold is not.
      return outcome("pass", shared.scores ? { ...shared.scores, threshold } : null);
    } catch (error) {
      return outcome(null, null, String(error).slice(0, 200));
    }
  });
  const metrics = selectionMetrics(results.map((x) => ({ gold: x.r.gold.decision, decision: decide(x) })));
  const mistakes: Array<Record<string, unknown>> = [];
  for (const x of results) {
    const pred = decide(x);
    const gold = x.r.gold.decision;
    if (pred === null || gold === "either") continue;
    const extra = engine === "harness" ? { firstScore: x.firstScore ?? null, borderlineRescored: x.borderlineRescored ?? false } : {};
    if (pred === "select" && gold === "reject") mistakes.push({ kind: "FP", title: x.r.material.title, score: shownScore(x.scores), ...extra, stratum: x.r.samplingContext?.samplingStratum ?? null });
    else if (pred === "reject" && gold === "select") mistakes.push({ kind: "FN", title: x.r.material.title, score: shownScore(x.scores), relevance: x.relevance, ...extra, stratum: x.r.samplingContext?.samplingStratum ?? null });
  }
  const usage = await usageFor(results.flatMap((x) => x.receiptIds));
  const harnessStats = engine === "harness" ? {
    borderlineRescores: results.filter((x) => x.borderlineRescored).length,
    rescoreFallbacks: results.filter((x) => x.rescoreFallback).length,
    reusedCalls: results.filter((x) => x.reused).length,
  } : {};
  const summary = {
    model,
    ...metrics,
    ...harnessStats,
    ...usage,
    wallSeconds: Math.round((performance.now() - started) / 1000),
  };
  console.log(JSON.stringify(summary));
  // Threshold sweep keeps valid-output metrics, while coverage and completeAcc charge decisive failures.
  const thresholdCases = results.map((x) => ({ gold: x.r.gold.decision, available: x.error === null, passed: x.relevance === "pass", scores: x.scores }));
  const sweep = [];
  for (let t = defaults.sweep[0]; t <= defaults.sweep[1]; t += 2) {
    sweep.push(selectionThresholdMetrics(thresholdCases, t));
  }
  console.log(sweep.map((s) =>
    `  t=${s.t} acc=${s.acc} completeAcc=${s.completeAcc} coverage=${s.coverage} P=${s.P} R=${s.R} F1=${s.F1} sel=${s.sel}`
  ).join("\n"));
  const cases = results.map((x) => ({
    caseId: x.r.caseId,
    title: x.r.material.title,
    stratum: x.r.samplingContext?.samplingStratum ?? null,
    gold: x.r.gold.decision,
    decision: decide(x),
    score: shownScore(x.scores),
    relevance: x.relevance,
    receiptId: x.receiptIds[0] ?? null,
    error: x.error,
    ...(engine === "harness" ? {
      category: x.category ?? null,
      reason: x.reason ?? null,
      itemType: x.itemType ?? null,
      dimensions: x.dimensions ?? null,
      firstScore: x.firstScore ?? null,
      secondScore: x.secondScore ?? null,
      secondDimensions: x.secondDimensions ?? null,
      borderlineRescored: x.borderlineRescored ?? false,
      rescoreReceiptId: x.rescoreReceiptId ?? null,
      rescoreError: x.rescoreError ?? null,
    } : {}),
  }));
  report[model] = { summary, sweep, mistakes, cases };
}
const outDir = path.join(REPO_ROOT, ".data/eval");
mkdirSync(outDir, { recursive: true });
const splitName = safeReportNamePart(values.split!);
const file = path.join(outDir, `selection-${splitName}-${sample.length}-${Date.now()}.json`);
const meta = {
  split: values.split,
  n: sample.length,
  seed: Number(values.seed),
  ...(engine === "harness" ? { engine, rescoreBand } : {}),
  promptVersion: engine === "harness" ? HARNESS_PROMPT_VERSION : SELECTION_PROMPT_VERSION,
  createdAt: new Date().toISOString(),
};
writeFileSync(file, JSON.stringify({ meta, models: report }, null, 2));
console.log(`report: ${file}`);
if (!values["no-import"]) {
  const run = await importSelectBenchRun({ meta, models: report }, values.label ?? `${values.split} ${sample.length} 条 · ${Object.keys(report).join(" / ")}`, "script:eval-selection");
  console.log(`SelectBench run: ${run.id}`);
}
await closeDb();
