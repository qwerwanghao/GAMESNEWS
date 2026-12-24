// Backfills Chinese title/summary for published foreign-language articles produced by the rule
// pipeline (analyses.origin = 'rule', title_zh is still non-Chinese). One small model call per
// article, validated with the same length/identity/number guards as the score-call translation.
// Dry-run is read-only and prints the article count and token estimate; --apply writes analyses
// and republishes the article projection. X short posts and original link-only posts keep their
// existing original display and are intentionally skipped.
//
// Usage:
//   node --env-file=.env scripts/backfill-rule-translations.ts --dry-run
//   node --env-file=.env scripts/backfill-rule-translations.ts --apply --limit 100
import { parseArgs } from "node:util";
import { z } from "zod";
import { closeDb, sql } from "@gamesnews/backend/db";
import { config } from "@gamesnews/backend/config";
import { modelFor } from "@gamesnews/backend/editorial/models";
import { promptText, promptVersion } from "@gamesnews/backend/editorial/prompts";
import { normalizeRuleTranslation } from "@gamesnews/backend/editorial/rules";
import { cleanArticleTextForLLM, isShortTweetInput, looksZh, type TranslateInput } from "@gamesnews/backend/editorial/writing";
import { originalPostCopy, withXArticle } from "@gamesnews/backend/content/posts";
import { collapseWhitespace } from "@gamesnews/backend/lib/text";
import { republishTx } from "@gamesnews/backend/publication/publish";
import { chatJson, MODELS } from "@gamesnews/backend/providers/llm";
import { completeReceipt } from "@gamesnews/backend/providers/receipts";

export const BACKFILL_ZH_TRANSLATION_PROMPT_VERSION = promptVersion("backfill-zh-translation");
export const BACKFILL_ZH_TRANSLATION_SYSTEM = promptText("backfill-zh-translation");
const DEFAULT_INPUT_PRICE_PER_1M = 0.15;
const DEFAULT_OUTPUT_PRICE_PER_1M = 0.6;
const ESTIMATED_OUTPUT_TOKENS = 180;

const TranslationSchema = z.object({
  titleZh: z.string().trim().optional().catch(""),
  summaryZh: z.string().trim().optional().catch(""),
});

export interface BackfillOptions {
  apply: boolean;
  json: boolean;
  limit: number | null;
  model: string | null;
  inputPricePer1M: number;
  outputPricePer1M: number;
}

export interface RuleArticleRow {
  article_id: string;
  analysis_id: number;
  input_revision: number;
  source_id: string;
  source_name: string;
  source_kind: string;
  source_owner_entity_id: string | null;
  article_title: string;
  article_url: string;
  language: string | null;
  published_at: Date | null;
  publication_time: string | null;
  body_text: string | null;
  excerpt: string | null;
  x_post: Record<string, any> | null;
  x_article: { text?: string; html?: string } | null;
  title_zh: string;
  summary_zh: string | null;
  title_en: string | null;
  summary_en: string | null;
}

export interface RuleTranslationPlan {
  mode: "dry-run";
  model: string | null;
  publishedRuleForeign: number;
  skippedShortX: number;
  skippedOriginalPost: number;
  targets: number;
  inputPricePer1M: number;
  outputPricePer1M: number;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  estimatedTotalTokens: number;
  estimatedCostUsd: number;
}

export interface RuleTranslationApplyResult {
  targets: number;
  llmCalls: number;
  updated: number;
  invalid: number;
  skipped: number;
  errors: Array<{ articleId: string; error: string }>;
}

function positiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer (got ${raw})`);
  return value;
}

function nonNegativeFloat(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be a non-negative number (got ${raw})`);
  return value;
}

export function parseBackfillArgs(argv: string[]): BackfillOptions {
  const { values, tokens } = parseArgs({
    args: argv,
    options: {
      apply: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      limit: { type: "string" },
      model: { type: "string" },
      "input-price-per-1m": { type: "string" },
      "output-price-per-1m": { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
    strict: true,
    allowPositionals: false,
    tokens: true,
  });
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== "option") continue;
    if (seen.has(token.name)) throw new Error(`--${token.name} may only be specified once`);
    seen.add(token.name);
  }
  if (values.help) {
    console.log([
      "Usage: node --env-file=.env scripts/backfill-rule-translations.ts [options]",
      "",
      "Options:",
      "  --dry-run                  Print target count and token estimate without model calls (default)",
      "  --apply                    Execute the backfill via chatJson + receipts and republish",
      "  --json                     Print structured JSON output",
      "  --limit <n>                Optional max targets during --apply",
      "  --model <preset>           Override model key in site/models.ts (default: understand capability)",
      "  --input-price-per-1m <n>   Estimated USD per 1M input tokens (default: 0.15)",
      "  --output-price-per-1m <n>  Estimated USD per 1M output tokens (default: 0.60)",
    ].join("\n"));
    process.exit(0);
  }
  if (values.apply && values["dry-run"]) throw new Error("Pass either --apply or --dry-run, not both");
  if (values.model && !MODELS[values.model]) {
    throw new Error(`Unknown --model ${values.model}. Available: ${Object.keys(MODELS).join(", ")}`);
  }
  const limit = values.limit === undefined ? null : positiveInt(values.limit, 0, "--limit");
  return {
    apply: values.apply === true,
    json: values.json === true,
    limit,
    model: values.model ?? null,
    inputPricePer1M: nonNegativeFloat(values["input-price-per-1m"], DEFAULT_INPUT_PRICE_PER_1M, "--input-price-per-1m"),
    outputPricePer1M: nonNegativeFloat(values["output-price-per-1m"], DEFAULT_OUTPUT_PRICE_PER_1M, "--output-price-per-1m"),
  };
}

function estimateTokens(text: string): number {
  const clean = text.trim();
  if (!clean) return 0;
  // Conservative mixed CJK/English ratio (same estimate basis as backfill-bilingual.ts).
  return Math.max(1, Math.ceil(clean.length / 2));
}

function translationInputOf(row: RuleArticleRow): TranslateInput {
  const post = withXArticle(row.x_post, row.x_article);
  const isX = row.source_kind === "x_search" || !!post;
  const title = collapseWhitespace(row.title_zh || row.article_title);
  const mainText = isX ? String(post?.text ?? title) : undefined;
  return {
    title,
    text: isX ? (mainText ?? "") : (row.body_text ?? row.excerpt ?? ""),
    sourceKind: isX ? "x_search" : row.source_kind,
    sourceName: row.source_name,
    documentUrl: row.article_url,
    sourceOwnerEntityId: row.source_owner_entity_id,
    mainText,
    quotedText: post?.quoted?.text ? String(post.quoted.text) : undefined,
    quotedAuthor: post?.quoted?.handle ? String(post.quoted.handle) : undefined,
    publishedAt: row.published_at ?? undefined,
    publicationTime: row.publication_time,
  };
}

function promptOf(row: RuleArticleRow, input: TranslateInput): { system: string; user: string } {
  const isX = input.sourceKind === "x_search";
  const quoted = input.quotedText ? `[引用 @${input.quotedAuthor ?? ""}]：${input.quotedText}` : "";
  const body = isX
    ? [input.mainText ?? "", quoted].filter(Boolean).join("\n\n")
    : cleanArticleTextForLLM(input.text);
  const lead = Array.from(body || input.title).slice(0, 1_200).join("");
  return { system: BACKFILL_ZH_TRANSLATION_SYSTEM, user: JSON.stringify({ title: input.title, body: lead }) };
}

async function selectTargets(opts: { limit?: number | null } = {}): Promise<{
  rows: RuleArticleRow[];
  publishedRuleForeign: number;
  skippedShortX: number;
  skippedOriginalPost: number;
}> {
  const all = await sql<RuleArticleRow[]>`
    SELECT a.id AS article_id, an.id AS analysis_id, an.input_revision,
      a.source_id, s.name AS source_name, s.kind AS source_kind, s.owner_entity_id AS source_owner_entity_id,
      a.title AS article_title, a.url AS article_url, a.language, a.published_at, a.publication_time,
      a.body_text, a.excerpt, a.x_post, a.x_article,
      an.title_zh, an.summary_zh, an.title_en, an.summary_en
    FROM publications p
    JOIN articles a ON a.id = p.article_id
    JOIN sources s ON s.id = a.source_id
    JOIN LATERAL (
      SELECT id, input_revision, origin, title_zh, summary_zh, title_en, summary_en
      FROM analyses x
      WHERE x.article_id = a.id AND x.input_revision = a.revision
      ORDER BY x.id DESC
      LIMIT 1
    ) an ON true
    WHERE p.visibility = 'public'
      AND an.origin = 'rule'
      AND coalesce(an.title_zh, '') <> ''
    ORDER BY p.timeline_at DESC, a.id`;
  let publishedRuleForeign = 0;
  let skippedShortX = 0;
  let skippedOriginalPost = 0;
  const rows: RuleArticleRow[] = [];
  for (const row of all) {
    if (looksZh(row.title_zh)) continue;
    publishedRuleForeign += 1;
    const input = translationInputOf(row);
    if (isShortTweetInput(input)) {
      skippedShortX += 1;
      continue;
    }
    if (originalPostCopy(row.x_post, row.article_url, row.x_article)) {
      skippedOriginalPost += 1;
      continue;
    }
    rows.push(row);
  }
  return {
    rows: opts.limit ? rows.slice(0, opts.limit) : rows,
    publishedRuleForeign,
    skippedShortX,
    skippedOriginalPost,
  };
}

async function resolveModel(opts: BackfillOptions): Promise<string> {
  if (opts.model) return opts.model;
  try {
    return await modelFor("understand");
  } catch {
    return "default";
  }
}

export async function buildDryRunPlan(opts: BackfillOptions): Promise<RuleTranslationPlan> {
  const selected = await selectTargets({ limit: opts.limit });
  const model = await resolveModel(opts);
  let estimatedInputTokens = 0;
  for (const row of selected.rows) {
    const prompt = promptOf(row, translationInputOf(row));
    estimatedInputTokens += estimateTokens(`${prompt.system}\n${prompt.user}`);
  }
  const estimatedOutputTokens = selected.rows.length * ESTIMATED_OUTPUT_TOKENS;
  const estimatedTotalTokens = estimatedInputTokens + estimatedOutputTokens;
  const estimatedCostUsd = (estimatedInputTokens / 1_000_000) * opts.inputPricePer1M + (estimatedOutputTokens / 1_000_000) * opts.outputPricePer1M;
  return {
    mode: "dry-run",
    model,
    publishedRuleForeign: selected.publishedRuleForeign,
    skippedShortX: selected.skippedShortX,
    skippedOriginalPost: selected.skippedOriginalPost,
    targets: selected.rows.length,
    inputPricePer1M: opts.inputPricePer1M,
    outputPricePer1M: opts.outputPricePer1M,
    estimatedInputTokens,
    estimatedOutputTokens,
    estimatedTotalTokens,
    estimatedCostUsd,
  };
}

export async function runApplyBackfill(opts: BackfillOptions): Promise<RuleTranslationApplyResult> {
  if (!config.modelCallsEnabled) throw new Error("MODEL_CALLS_ENABLED must be true for --apply");
  const selected = await selectTargets({ limit: opts.limit });
  const model = await resolveModel(opts);
  const result: RuleTranslationApplyResult = {
    targets: selected.rows.length,
    llmCalls: 0,
    updated: 0,
    invalid: 0,
    skipped: 0,
    errors: [],
  };
  for (const row of selected.rows) {
    const input = translationInputOf(row);
    const prompt = promptOf(row, input);
    try {
      const res = await chatJson({
        model,
        purpose: "backfill_rule_translation",
        subject: `backfill:article:${row.article_id}:${row.input_revision}`,
        promptVersion: BACKFILL_ZH_TRANSLATION_PROMPT_VERSION,
        system: prompt.system,
        user: prompt.user,
        schema: TranslationSchema,
        temperature: 0.2,
        maxTokens: 600,
      });
      if (!res.reused) result.llmCalls += 1;
      const normalized = normalizeRuleTranslation(input, res.data);
      if (!normalized) {
        await completeReceipt(sql, res.receiptId);
        result.invalid += 1;
        continue;
      }
      const written = await sql.begin(async (tx) => {
        const updated = await tx`
          UPDATE analyses
          SET title_zh = ${normalized.titleZh}, summary_zh = ${normalized.summaryZh}
          WHERE id = ${row.analysis_id} AND input_revision = ${row.input_revision} AND origin = 'rule'
          RETURNING id`;
        if (!updated.count) {
          await completeReceipt(tx, res.receiptId);
          return false;
        }
        await completeReceipt(tx, res.receiptId);
        await republishTx(tx, row.article_id);
        return true;
      });
      if (written) result.updated += 1;
      else result.skipped += 1;
    } catch (error) {
      result.errors.push({ articleId: row.article_id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return result;
}

function formatPlanText(plan: RuleTranslationPlan): string {
  return [
    `Rule-translation backfill Dry-Run Plan (model=${plan.model ?? "default"})`,
    `  Published rule foreign articles: ${plan.publishedRuleForeign} (skipped X short: ${plan.skippedShortX}, original posts: ${plan.skippedOriginalPost})`,
    `  Targets needing Chinese copy: ${plan.targets}`,
    `  Estimated tokens: ~${plan.estimatedInputTokens} in + ~${plan.estimatedOutputTokens} out = ~${plan.estimatedTotalTokens} (setup-only; separate from per-article score)`,
    `  Estimated cost: ~$${plan.estimatedCostUsd.toFixed(4)} (input $${plan.inputPricePer1M}/1M, output $${plan.outputPricePer1M}/1M)`,
  ].join("\n");
}

async function main() {
  const opts = parseBackfillArgs(process.argv.slice(2));
  try {
    if (opts.apply) {
      const result = await runApplyBackfill(opts);
      if (opts.json) console.log(JSON.stringify(result, null, 2));
      else {
        console.log(`Backfill apply complete (targets=${result.targets}, llmCalls=${result.llmCalls}, updated=${result.updated}, invalid=${result.invalid}, skipped=${result.skipped}, errors=${result.errors.length})`);
        for (const error of result.errors) console.error(`  [${error.articleId}] ${error.error}`);
      }
      if (result.errors.length > 0) process.exitCode = 1;
      return;
    }
    const plan = await buildDryRunPlan(opts);
    console.log(opts.json ? JSON.stringify(plan, null, 2) : formatPlanText(plan));
  } finally {
    await closeDb();
  }
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
