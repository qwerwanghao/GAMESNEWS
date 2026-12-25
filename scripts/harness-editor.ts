// Runs the analysis-stage editor harness over the editorial queue. Requires
// GAMESNEWS_PIPELINE_ENGINE=harness; dry-run only plans without model calls or writes.
// Usage: node --env-file=.env scripts/harness-editor.ts --limit 10 --budget-raw 400000 --budget-cny 2 --off-peak --checkpoint .data/harness-checkpoint.json --report .data/harness-report.json
import { parseArgs } from "node:util";
import { config } from "@gamesnews/backend/config";
import { closeDb } from "@gamesnews/backend/db";
import { pipelineEngine } from "@gamesnews/backend/editorial/engine";
import {
  HarnessInvalidInputError,
  HarnessRunLockedError,
  defaultCheckpointPath,
  exitCodeForReport,
  parseArticleSpecList,
  runHarness,
} from "@gamesnews/backend/editorial/harness/runner";
import { BORDERLINE_DELTA } from "@gamesnews/backend/editorial/harness/scoring";
import { stopBoss } from "@gamesnews/backend/jobs/queue";

const USAGE = `用法：node --env-file=.env scripts/harness-editor.ts [选项]
需要 GAMESNEWS_PIPELINE_ENGINE=harness（非 --dry-run 还需要 MODEL_CALLS_ENABLED=true）。
  --limit <n>            最多处理 n 篇（默认 1）
  --budget-raw <tokens>  raw tokens 硬上限（prompt+completion，80% 软上限停止取新篇）
  --budget-cny <元>      计费估算硬上限（空闲 输入1/输出4/缓存0.02 元/百万；高峰 2/8/0.04；80% 软上限）
  --off-peak             仅空闲时段调用（北京时间工作日 09–12、14–18 为高峰，高峰禁调用并停止）
  --dry-run              只列出候选与预检结果，不调用模型、不写库不写 checkpoint
  --checkpoint <path>    checkpoint 文件（默认 GAMESNEWS_DATA_DIR/harness-editor-checkpoint.json）
  --report <path>        写出完整 JSON 运行报告
  --protocol native|json 工具协议（默认 native；JSON 为兜底）
  --model <preset>       模型预设名（默认 HARNESS_MODEL / 模型页 / default）
  --max-repairs <n>      单篇最多自修次数（默认 2）
  --max-tokens <n>       请求 max_tokens（默认 4096，关闭思考不叠加 reasoning 额度）
  --rescore-band <n>     临界带复评半宽（非负整数，默认 4，0 表示禁用临界带复评）
  --timeout-ms <n>       单次请求超时（毫秒，至少 1，默认 120000）
  --retry-failed         允许重试 checkpoint 与库中 failed 的文章
  --article <id[@rev],…> 只处理指定文章（逗号分隔，禁止空串/重复/>500 条；支持 @rev 版本校验）
退出码：0 正常完成或预期停止（如到达限额/预算/峰窗）；1 运行异常或非正常止损（熔断/鉴权/额度/缺 usage/连续同类失败等）；2 参数错误、锁冲突、引擎或开关未开启。`;

let values: ReturnType<typeof parseArgs<{
  options: {
    limit: { type: "string"; default: "1" };
    "budget-raw": { type: "string" };
    "budget-cny": { type: "string" };
    "off-peak": { type: "boolean"; default: false };
    "dry-run": { type: "boolean"; default: false };
    checkpoint: { type: "string" };
    report: { type: "string" };
    protocol: { type: "string"; default: "native" };
    model: { type: "string" };
    "max-repairs": { type: "string"; default: "2" };
    "max-tokens": { type: "string"; default: "4096" };
    "rescore-band": { type: "string"; default: string };
    "timeout-ms": { type: "string" };
    "retry-failed": { type: "boolean"; default: false };
    article: { type: "string" };
    help: { type: "boolean"; default: false };
  };
}>>["values"];
try {
  ({ values } = parseArgs({
    options: {
      limit: { type: "string", default: "1" },
      "budget-raw": { type: "string" },
      "budget-cny": { type: "string" },
      "off-peak": { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      checkpoint: { type: "string" },
      report: { type: "string" },
      protocol: { type: "string", default: "native" },
      model: { type: "string" },
      "max-repairs": { type: "string", default: "2" },
      "max-tokens": { type: "string", default: "4096" },
      "rescore-band": { type: "string", default: String(BORDERLINE_DELTA) },
      "timeout-ms": { type: "string" },
      "retry-failed": { type: "boolean", default: false },
      article: { type: "string" },
      help: { type: "boolean", default: false },
    },
  }));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(2);
}

if (values.help) {
  console.log(USAGE);
  process.exit(0);
}

function positiveInt(name: string, raw: string | undefined, fallback?: number): number | undefined {
  if (raw === undefined) return fallback;
  if (raw.trim() === "") {
    console.error(`${name} 必须是非负整数`);
    process.exit(2);
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    console.error(`${name} 必须是非负整数`);
    process.exit(2);
  }
  return value;
}

function nonNegative(name: string, raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    console.error(`${name} 必须是非负数字`);
    process.exit(2);
  }
  return value;
}

const limit = positiveInt("--limit", values.limit, 1)!;
if (limit < 1) { console.error("--limit 至少为 1"); process.exit(2); }
const maxRepairs = positiveInt("--max-repairs", values["max-repairs"], 2)!;
const maxTokens = positiveInt("--max-tokens", values["max-tokens"], 4096)!;
const rescoreBand = positiveInt("--rescore-band", values["rescore-band"], BORDERLINE_DELTA)!;
const timeoutMs = positiveInt("--timeout-ms", values["timeout-ms"]);
if (timeoutMs !== undefined && timeoutMs < 1) { console.error("--timeout-ms 至少为 1"); process.exit(2); }
const protocol = values.protocol === "json" ? "json" : values.protocol === "native" ? "native" : null;
if (!protocol) { console.error("--protocol 只能是 native 或 json"); process.exit(2); }
const budgetRaw = nonNegative("--budget-raw", values["budget-raw"]);
const budgetCny = nonNegative("--budget-cny", values["budget-cny"]);
const dryRun = values["dry-run"] === true;
let articleSpecs: string[] | undefined;
if (values.article !== undefined) {
  try {
    const parsed = parseArticleSpecList(values.article);
    articleSpecs = parsed.map((s) => (s.expectedRevision !== undefined ? `${s.id}@${s.expectedRevision}` : s.id));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
}

if (pipelineEngine() !== "harness") {
  console.error("GAMESNEWS_PIPELINE_ENGINE 不是 harness；请设置 GAMESNEWS_PIPELINE_ENGINE=harness 后再运行（旧管线在 content.analyze 中运行）。");
  process.exit(2);
}
if (dryRun) {
  try {
    const report = await runHarness({
      limit, budgetRaw, budgetCny, offPeak: values["off-peak"] === true, dryRun: true, protocol,
      maxRepairs, maxTokens, rescoreBand, ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(articleSpecs ? { articleIds: articleSpecs } : {}),
    });
    console.log(JSON.stringify(report, null, 2));
    await closeDb();
    process.exit(0);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    await closeDb().catch(() => {});
    process.exit(error instanceof HarnessInvalidInputError ? 2 : 1);
  }
}
if (!config.modelCallsEnabled) {
  console.error("MODEL_CALLS_ENABLED 不是 true；真实运行需要打开模型调用开关（或使用 --dry-run）。");
  process.exit(2);
}

let exitCode = 0;
try {
  const report = await runHarness({
    limit, budgetRaw, budgetCny, offPeak: values["off-peak"] === true, dryRun: false,
    checkpoint: values.checkpoint ?? defaultCheckpointPath(),
    reportPath: values.report ?? null,
    protocol, maxRepairs, maxTokens, rescoreBand,
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(values.model ? { model: values.model } : {}),
    retryFailed: values["retry-failed"] === true,
    ...(articleSpecs ? { articleIds: articleSpecs } : {}),
  });
  console.log(JSON.stringify(report, null, 2));
  if (values.report) console.error(`报告已写入 ${values.report}`);
  exitCode = exitCodeForReport(report);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  exitCode = error instanceof HarnessRunLockedError || error instanceof HarnessInvalidInputError ? 2 : 1;
} finally {
  await stopBoss().catch(() => {});
  await closeDb().catch(() => {});
}
process.exit(exitCode);
