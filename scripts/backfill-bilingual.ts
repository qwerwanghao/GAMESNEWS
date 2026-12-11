// Backfill English titles, summaries, editorial reasons, story digests, and report translations for
// existing GAMESNEWS content without bypassing receipts or duplicating projection logic.
// Usage:
//   node --env-file=.env scripts/backfill-bilingual.ts --stage 1 --dry-run
//   node --env-file=.env scripts/backfill-bilingual.ts --stage 1 --apply --concurrency 3 --rpm 60
import { parseArgs } from "node:util";
import { z } from "zod";
import { closeDb, sql } from "@gamesnews/backend/db";
import { config } from "@gamesnews/backend/config";
import { modelFor } from "@gamesnews/backend/editorial/models";
import { publishArticle } from "@gamesnews/backend/publication/publish";
import { chatJson, MODELS } from "@gamesnews/backend/providers/llm";
import { completeReceipt } from "@gamesnews/backend/providers/receipts";
import { sectionEnOf, type RelatedReport, type StoredCitation, type StoredContent } from "@gamesnews/backend/reports/edition";
import { isChineseSource } from "@gamesnews/contracts/locale";
import { beijingDate, beijingTime } from "@gamesnews/contracts/time";
import { REPORTS, SITE } from "@gamesnews/site";

export const BACKFILL_PROMPT_VERSION = "bilingual-backfill-v1";

const DEFAULT_INPUT_PRICE_PER_1M = 0.15;
const DEFAULT_OUTPUT_PRICE_PER_1M = 0.6;
const ARTICLE_SYSTEM_OUTPUT_TOKENS = 220;
const STORY_SYSTEM_OUTPUT_TOKENS = 260;
const REPORT_SYSTEM_OUTPUT_TOKENS = 700;

export type BackfillStage = "1" | "2" | "all";

export interface BackfillOptions {
  stage: BackfillStage;
  mode: "dry-run" | "apply";
  json: boolean;
  poolLimit: number;
  batchSize: number;
  concurrency: number;
  rpm: number;
  limit: number | null;
  model: string | null;
  inputPricePer1M: number;
  outputPricePer1M: number;
}

interface ArticleBackfillRow {
  article_id: string;
  analysis_id: number;
  input_revision: number;
  source_id: string;
  source_name: string;
  source_language: string | null;
  original_title: string | null;
  article_title: string;
  article_url: string;
  excerpt: string | null;
  body_text: string | null;
  x_post: string | null;
  title_zh: string;
  summary_zh: string | null;
  reason_zh: string | null;
  selected: boolean;
  a_title_en: string | null;
  a_summary_en: string | null;
  a_reason_en: string | null;
  p_title_en: string | null;
  p_summary_en: string | null;
  p_reason_en: string | null;
}

interface StoryBackfillRow {
  story_id: number;
  public_id: string;
  version: number;
  title: string;
  title_en: string | null;
  digest: string | null;
  digest_en: string | null;
  latest: string | null;
  latest_en: string | null;
  latest_at: Date;
  stage: 1 | 2;
  reports_context: string;
}

interface ReportBackfillRow {
  id: number;
  kind: "daily" | "weekly" | "monthly";
  key: string;
  window_start: Date;
  window_end: Date;
  content: StoredContent & Record<string, unknown>;
  stage: 1 | 2;
}

export interface StageStats {
  articlesTotal: number;
  articlesNeedLlm: number;
  articlesHydrateOnly: number;
  storiesTotal: number;
  storiesNeedLlm: number;
  storiesHydrateOnly: number;
  reportsDailyTotal: number;
  reportsPeriodicTotal: number;
  reportsPeriodicNeedLlm: number;
  llmCalls: number;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  estimatedCostUsd: number;
  estimatedSeconds: number;
}

export interface DryRunPlan {
  stage: BackfillStage;
  poolLimit: number;
  model: string | null;
  inputPricePer1M: number;
  outputPricePer1M: number;
  stage1: StageStats;
  stage2: StageStats;
  total: StageStats;
}

export interface ApplyResult {
  stage: BackfillStage;
  stoppedEarly: boolean;
  articlesHydrated: number;
  articlesBackfilled: number;
  storiesHydrated: number;
  storiesBackfilled: number;
  reportsDailyHydrated: number;
  reportsPeriodicHydrated: number;
  reportsPeriodicBackfilled: number;
  llmCalls: number;
  errors: Array<{ target: string; error: string }>;
}

const ArticleTranslationSchema = z.object({
  titleEn: z.string().trim().min(1),
  summaryEn: z.string().trim().optional().default(""),
  reasonEn: z.string().trim().optional().default(""),
});

const StoryTranslationSchema = z.object({
  titleEn: z.string().trim().min(1),
  digestEn: z.string().trim().optional().default(""),
});

const PeriodicTranslationSchema = z.object({
  overviewEn: z.string().trim().optional().default(""),
  sectionsEn: z.record(z.string(), z.string()).optional().default({}),
});

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function estimateTokens(text: string): number {
  const clean = text.trim();
  if (!clean) return 0;
  // ~1.5 chars per token for CJK-heavy mixed text, ~4 chars for English -> ~2 chars is a conservative mixed average.
  return Math.max(1, Math.ceil(clean.length / 2));
}

function positiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer (got ${raw})`);
  return n;
}

function nonNegativeFloat(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${name} must be a non-negative number (got ${raw})`);
  return n;
}

export function parseBackfillArgs(argv: string[]): BackfillOptions {
  const { values } = parseArgs({
    args: argv,
    options: {
      stage: { type: "string", default: "1" },
      "dry-run": { type: "boolean", default: false },
      apply: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      "pool-limit": { type: "string" },
      "batch-size": { type: "string" },
      concurrency: { type: "string" },
      rpm: { type: "string" },
      limit: { type: "string" },
      model: { type: "string" },
      "input-price-per-1m": { type: "string" },
      "output-price-per-1m": { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    console.log([
      "Usage: node --env-file=.env scripts/backfill-bilingual.ts [options]",
      "",
      "Options:",
      "  --stage 1|2|all            Stage 1 (selected/hot/recent), Stage 2 (pool/older), or all (default: 1)",
      "  --dry-run                  Estimate counts, tokens, cost, and time without any LLM calls (default)",
      "  --apply                    Execute backfill via chatJson + receipts",
      "  --json                     Print structured JSON output",
      "  --pool-limit <n>           Max non-selected eligible pool articles in Stage 2 (default: 2000)",
      "  --batch-size <n>           Items per batch (default: 20)",
      "  --concurrency <n>          Max parallel LLM calls (default: 3)",
      "  --rpm <n>                  Rate limit in LLM requests per minute (default: 60)",
      "  --limit <n>                Optional max items to process during --apply",
      "  --model <preset>           Override model key in site/models.ts (default: site capability setting)",
      "  --input-price-per-1m <n>   Estimated USD per 1M input tokens (default: 0.15)",
      "  --output-price-per-1m <n>  Estimated USD per 1M output tokens (default: 0.60)",
    ].join("\n"));
    process.exit(0);
  }

  if (values["dry-run"] && values.apply) {
    throw new Error("Pass either --dry-run or --apply, not both");
  }
  const stage = values.stage as BackfillStage;
  if (stage !== "1" && stage !== "2" && stage !== "all") {
    throw new Error(`Invalid --stage: ${values.stage}. Expected 1, 2, or all`);
  }
  if (values.model && !MODELS[values.model]) {
    throw new Error(`Unknown --model ${values.model}. Available: ${Object.keys(MODELS).join(", ")}`);
  }

  return {
    stage,
    mode: values.apply ? "apply" : "dry-run",
    json: Boolean(values.json),
    poolLimit: positiveInt(values["pool-limit"], 2000, "--pool-limit"),
    batchSize: positiveInt(values["batch-size"], 20, "--batch-size"),
    concurrency: positiveInt(values.concurrency, 3, "--concurrency"),
    rpm: positiveInt(values.rpm, 60, "--rpm"),
    limit: values.limit !== undefined ? positiveInt(values.limit, 1, "--limit") : null,
    model: values.model ?? null,
    inputPricePer1M: nonNegativeFloat(values["input-price-per-1m"], DEFAULT_INPUT_PRICE_PER_1M, "--input-price-per-1m"),
    outputPricePer1M: nonNegativeFloat(values["output-price-per-1m"], DEFAULT_OUTPUT_PRICE_PER_1M, "--output-price-per-1m"),
  };
}

function emptyStageStats(): StageStats {
  return {
    articlesTotal: 0,
    articlesNeedLlm: 0,
    articlesHydrateOnly: 0,
    storiesTotal: 0,
    storiesNeedLlm: 0,
    storiesHydrateOnly: 0,
    reportsDailyTotal: 0,
    reportsPeriodicTotal: 0,
    reportsPeriodicNeedLlm: 0,
    llmCalls: 0,
    estimatedInputTokens: 0,
    estimatedOutputTokens: 0,
    estimatedCostUsd: 0,
    estimatedSeconds: 0,
  };
}

function articleNeedsState(row: ArticleBackfillRow) {
  const needsPubTitle = !row.p_title_en?.trim();
  const hasSummary = Boolean(row.summary_zh?.trim());
  const needsPubSummary = hasSummary && !row.p_summary_en?.trim();
  const hasReason = row.selected && Boolean(row.reason_zh?.trim());
  const needsPubReason = hasReason && !row.p_reason_en?.trim();

  const needsLlmTitle = needsPubTitle && !row.a_title_en?.trim()
    && isChineseSource({ language: row.source_language, title: row.original_title ?? row.article_title, url: row.article_url });
  const needsLlmSummary = needsPubSummary && !row.a_summary_en?.trim();
  const needsLlmReason = needsPubReason && !row.a_reason_en?.trim();

  const needsPubUpdate = needsPubTitle || needsPubSummary || needsPubReason;
  const needsLlm = needsLlmTitle || needsLlmSummary || needsLlmReason;
  return { needsPubUpdate, needsLlm, needsLlmTitle, needsLlmSummary, needsLlmReason, hasSummary, hasReason };
}

function storyNeedsState(row: StoryBackfillRow) {
  const needsTitle = !row.title_en?.trim();
  const hasDigest = Boolean(row.digest?.trim());
  const needsDigest = hasDigest && !row.digest_en?.trim();
  const hasLatest = Boolean(row.latest?.trim());
  const needsLatest = hasLatest && !row.latest_en?.trim();
  const needsLlm = needsTitle || needsDigest;
  const needsAny = needsLlm || needsLatest;
  return { needsAny, needsLlm, needsTitle, needsDigest, needsLatest };
}

function reportNeedsPeriodicLlm(content: StoredContent): boolean {
  const hasOverview = Boolean(content.overview?.trim());
  if (hasOverview && !content.overviewEn?.trim()) return true;
  for (const theme of content.themes ?? []) {
    if (theme.summary?.trim() && !theme.summaryEn?.trim()) return true;
  }
  return false;
}

async function selectArticles(stage: 1 | 2, poolLimit: number): Promise<ArticleBackfillRow[]> {
  if (stage === 1) {
    return sql<ArticleBackfillRow[]>`
      SELECT
        p.article_id,
        p.analysis_id,
        a.input_revision,
        p.source_id,
        s.name AS source_name,
        art.language AS source_language,
        p.original_title,
        art.title AS article_title,
        art.url AS article_url,
        art.excerpt,
        left(art.body_text, 1600) AS body_text,
        art.x_post,
        p.title AS title_zh,
        p.summary AS summary_zh,
        p.reason AS reason_zh,
        p.selected,
        a.title_en AS a_title_en,
        a.summary_en AS a_summary_en,
        a.reason_en AS a_reason_en,
        p.title_en AS p_title_en,
        p.summary_en AS p_summary_en,
        p.reason_en AS p_reason_en
      FROM publications p
      JOIN analyses a ON a.id = p.analysis_id
      JOIN articles art ON art.id = p.article_id
      JOIN sources s ON s.id = p.source_id
      WHERE p.visibility = 'public'
        AND p.eligible
        AND p.selected
        AND (
          coalesce(p.title_en, '') = ''
          OR (coalesce(p.summary, '') <> '' AND coalesce(p.summary_en, '') = '')
          OR (coalesce(p.reason, '') <> '' AND coalesce(p.reason_en, '') = '')
        )
      ORDER BY p.timeline_at DESC, p.article_id
    `;
  }

  return sql<ArticleBackfillRow[]>`
    WITH recent_pool AS (
      SELECT p.article_id
      FROM publications p
      WHERE p.visibility = 'public'
        AND p.eligible
        AND NOT p.selected
      ORDER BY p.timeline_at DESC, p.article_id
      LIMIT ${poolLimit}
    )
    SELECT
      p.article_id,
      p.analysis_id,
      a.input_revision,
      p.source_id,
      s.name AS source_name,
      art.language AS source_language,
      p.original_title,
      art.title AS article_title,
      art.url AS article_url,
      art.excerpt,
      left(art.body_text, 1600) AS body_text,
      art.x_post,
      p.title AS title_zh,
      p.summary AS summary_zh,
      p.reason AS reason_zh,
      p.selected,
      a.title_en AS a_title_en,
      a.summary_en AS a_summary_en,
      a.reason_en AS a_reason_en,
      p.title_en AS p_title_en,
      p.summary_en AS p_summary_en,
      p.reason_en AS p_reason_en
    FROM recent_pool rp
    JOIN publications p ON p.article_id = rp.article_id
    JOIN analyses a ON a.id = p.analysis_id
    JOIN articles art ON art.id = p.article_id
    JOIN sources s ON s.id = p.source_id
    WHERE coalesce(p.title_en, '') = ''
      OR (coalesce(p.summary, '') <> '' AND coalesce(p.summary_en, '') = '')
    ORDER BY p.timeline_at DESC, p.article_id
  `;
}

async function selectStories(stage: 1 | 2): Promise<StoryBackfillRow[]> {
  return sql<StoryBackfillRow[]>`
    WITH hot_ids AS (
      SELECT DISTINCT (e->>'storyId')::int AS id
      FROM (
        SELECT entries FROM hot_rankings WHERE published ORDER BY computed_at DESC LIMIT 1
      ) hr,
      jsonb_array_elements(hr.entries) e
    ),
    classified AS (
      SELECT
        st.id AS story_id,
        st.public_id::text AS public_id,
        st.version,
        st.title,
        st.title_en,
        st.digest,
        st.digest_en,
        st.latest,
        st.latest_en,
        st.latest_at,
        CASE
          WHEN st.id IN (SELECT id FROM hot_ids)
            OR st.latest_at >= now() - interval '7 days'
          THEN 1
          ELSE 2
        END AS stage
      FROM stories st
      WHERE st.merged_into IS NULL
        AND EXISTS (
          SELECT 1 FROM publications p
          WHERE p.story_id = st.id AND p.visibility = 'public' AND p.eligible
        )
        AND (
          coalesce(st.title_en, '') = ''
          OR (coalesce(st.digest, '') <> '' AND coalesce(st.digest_en, '') = '')
          OR (coalesce(st.latest, '') <> '' AND coalesce(st.latest_en, '') = '')
        )
    )
    SELECT
      c.*,
      coalesce((
        SELECT string_agg(
          concat('- ', coalesce(nullif(p.title_en, ''), p.original_title, p.title), ' | ', coalesce(nullif(p.summary_en, ''), p.summary, '')),
          E'\n'
        )
        FROM (
          SELECT title, title_en, original_title, summary, summary_en
          FROM publications
          WHERE story_id = c.story_id AND visibility = 'public' AND eligible
          ORDER BY timeline_at DESC, article_id DESC
          LIMIT 8
        ) p
      ), '') AS reports_context
    FROM classified c
    WHERE c.stage = ${stage}
    ORDER BY c.latest_at DESC, c.story_id DESC
  `;
}

async function selectReports(): Promise<ReportBackfillRow[]> {
  return sql<ReportBackfillRow[]>`
    WITH ranked AS (
      SELECT
        id, kind, key, window_start, window_end, content,
        row_number() OVER (PARTITION BY kind ORDER BY key DESC) AS rn
      FROM reports
    )
    SELECT
      id, kind, key, window_start, window_end, content,
      CASE
        WHEN (kind = 'daily' AND rn <= 7)
          OR (kind = 'weekly' AND rn <= 2)
          OR (kind = 'monthly' AND rn <= 2)
        THEN 1
        ELSE 2
      END AS stage
    FROM ranked
    ORDER BY stage ASC, kind ASC, key DESC
  `;
}

type CitationLookup = Map<string, { titleEn: string | null; summaryEn: string | null }>;

async function loadCitationLookup(itemIds: string[]): Promise<CitationLookup> {
  const unique = [...new Set(itemIds.filter(Boolean))];
  if (!unique.length) return new Map();
  const rows = await sql<{ article_id: string; title_en: string | null; original_title: string | null; summary_en: string | null; title: string; language: string | null; url: string }[]>`
    SELECT p.article_id, p.title_en, p.original_title, p.summary_en, p.title, art.language, p.url
    FROM publications p
    JOIN articles art ON art.id = p.article_id
    WHERE p.article_id = ANY(${unique})
  `;
  const map: CitationLookup = new Map();
  for (const r of rows) {
    const titleEn = r.title_en?.trim()
      || (!isChineseSource({ language: r.language, title: r.original_title ?? r.title, url: r.url })
        ? collapseWhitespace(r.original_title ?? r.title)
        : null);
    map.set(r.article_id, {
      titleEn: titleEn || null,
      summaryEn: r.summary_en?.trim() || null,
    });
  }
  return map;
}

function collectReportItemIds(content: StoredContent): string[] {
  const ids: string[] = [];
  if (typeof content.leadItemId === "string" && content.leadItemId) ids.push(content.leadItemId);
  const pushCitations = (items?: StoredCitation[]) => {
    for (const item of items ?? []) {
      if (item.itemId) ids.push(item.itemId);
      for (const rel of (item.related ?? []) as RelatedReport[]) {
        if (rel.itemId) ids.push(rel.itemId);
      }
    }
  };
  pushCitations(content.sections?.flatMap((s) => s.items ?? []));
  pushCitations(content.flashes);
  pushCitations(content.picks);
  for (const theme of content.themes ?? []) pushCitations(theme.storyRefs);
  return ids;
}

function hydrateCitations(items: StoredCitation[] | undefined, lookup: CitationLookup): { items: StoredCitation[] | undefined; changed: boolean } {
  if (!items) return { items, changed: false };
  let changed = false;
  const next = items.map((item) => {
    const ref = lookup.get(item.itemId);
    const titleEn = item.titleEn?.trim() || ref?.titleEn || null;
    const summaryEn = item.summaryEn?.trim() || ref?.summaryEn || null;
    let relatedChanged = false;
    const nextRelated = item.related?.map((rel) => {
      const relRef = lookup.get(rel.itemId);
      const relTitleEn = rel.titleEn?.trim() || relRef?.titleEn || null;
      if (relTitleEn && relTitleEn !== (rel.titleEn ?? null)) {
        relatedChanged = true;
        return { ...rel, titleEn: relTitleEn };
      }
      return rel;
    });
    if ((titleEn && titleEn !== (item.titleEn ?? null))
      || (summaryEn && summaryEn !== (item.summaryEn ?? null))
      || relatedChanged) {
      changed = true;
      return {
        ...item,
        ...(titleEn ? { titleEn } : {}),
        ...(summaryEn ? { summaryEn } : {}),
        ...(nextRelated ? { related: nextRelated } : {}),
      };
    }
    return item;
  });
  return { items: next, changed };
}

function hydrateDailyContent(row: ReportBackfillRow, lookup: CitationLookup): { content: StoredContent & Record<string, unknown>; changed: boolean } {
  const content = row.content;
  let changed = false;
  const next: StoredContent & Record<string, unknown> = { ...content };

  if (content.lead) {
    if (!content.leadItemId) {
      const expectedTitleEn = REPORTS.quiet.titleEn;
      const expectedParagraphEn = REPORTS.quiet.paragraphEn
        .replace("{start}", `${beijingDate(row.window_start)} ${beijingTime(row.window_start)}`)
        .replace("{end}", `${beijingDate(row.window_end)} ${beijingTime(row.window_end)}`);
      if (content.lead.titleEn !== expectedTitleEn || content.lead.leadParagraphEn !== expectedParagraphEn) {
        next.lead = { ...content.lead, titleEn: expectedTitleEn, leadParagraphEn: expectedParagraphEn };
        changed = true;
      }
    } else {
      const ref = lookup.get(content.leadItemId);
      const titleEn = content.lead.titleEn?.trim() || ref?.titleEn || null;
      const leadParagraphEn = content.lead.leadParagraphEn?.trim() || ref?.summaryEn || null;
      if ((titleEn && titleEn !== (content.lead.titleEn ?? null))
        || (leadParagraphEn && leadParagraphEn !== (content.lead.leadParagraphEn ?? null))) {
        next.lead = {
          ...content.lead,
          ...(titleEn ? { titleEn } : {}),
          ...(leadParagraphEn ? { leadParagraphEn } : {}),
        };
        changed = true;
      }
    }
  }

  if (content.sections) {
    let secChanged = false;
    next.sections = content.sections.map((sec) => {
      const labelEn = sec.labelEn?.trim() || sectionEnOf(sec.label);
      const itemsRes = hydrateCitations(sec.items, lookup);
      if (labelEn !== (sec.labelEn ?? "") || itemsRes.changed) secChanged = true;
      return { ...sec, labelEn, ...(itemsRes.items ? { items: itemsRes.items } : {}) };
    });
    if (secChanged) changed = true;
  }

  for (const field of ["flashes", "picks"] as const) {
    const res = hydrateCitations(content[field], lookup);
    if (res.changed) {
      next[field] = res.items;
      changed = true;
    }
  }

  return { content: next, changed };
}

function hydratePeriodicMetadata(
  row: ReportBackfillRow,
  lookup: CitationLookup,
): { content: StoredContent & Record<string, unknown>; changed: boolean; needsLlm: boolean } {
  const content = row.content;
  let changed = false;
  const next: StoredContent & Record<string, unknown> = { ...content };

  const expectedTitleEn = row.kind === "weekly"
    ? `${SITE.name} Weekly · ${row.key}`
    : `${SITE.name} Monthly · ${row.key}`;
  if (content.title && !content.titleEn?.trim()) {
    next.titleEn = expectedTitleEn;
    changed = true;
  }

  if (typeof content.leadItemId === "string" && content.leadItemId) {
    const ref = lookup.get(content.leadItemId);
    if (ref?.titleEn && !content.headlineEn?.trim()) {
      next.headlineEn = ref.titleEn;
      changed = true;
    }
  }

  if (content.themes) {
    let themeChanged = false;
    next.themes = content.themes.map((theme) => {
      const headingEn = theme.headingEn?.trim() || sectionEnOf(theme.heading);
      const refsRes = hydrateCitations(theme.storyRefs, lookup);
      if (headingEn !== (theme.headingEn ?? "") || refsRes.changed) themeChanged = true;
      return {
        ...theme,
        headingEn,
        ...(refsRes.items ? { storyRefs: refsRes.items } : {}),
      };
    });
    if (themeChanged) changed = true;
  }

  return { content: next, changed, needsLlm: reportNeedsPeriodicLlm(next) };
}

function finalizeStats(stats: StageStats, concurrency: number, rpm: number, inputPrice: number, outputPrice: number): StageStats {
  const cost = (stats.estimatedInputTokens / 1_000_000) * inputPrice
    + (stats.estimatedOutputTokens / 1_000_000) * outputPrice;
  // Wall time constrained either by RPM or concurrency * ~1.5s average latency per call
  const byRpm = stats.llmCalls > 0 ? Math.ceil((stats.llmCalls / Math.max(1, rpm)) * 60) : 0;
  const byConcurrency = stats.llmCalls > 0 ? Math.ceil((stats.llmCalls / Math.max(1, concurrency)) * 1.5) : 0;
  return {
    ...stats,
    estimatedCostUsd: Number(cost.toFixed(4)),
    estimatedSeconds: Math.max(byRpm, byConcurrency),
  };
}

function sumStats(a: StageStats, b: StageStats, concurrency: number, rpm: number, inputPrice: number, outputPrice: number): StageStats {
  const combined: StageStats = {
    articlesTotal: a.articlesTotal + b.articlesTotal,
    articlesNeedLlm: a.articlesNeedLlm + b.articlesNeedLlm,
    articlesHydrateOnly: a.articlesHydrateOnly + b.articlesHydrateOnly,
    storiesTotal: a.storiesTotal + b.storiesTotal,
    storiesNeedLlm: a.storiesNeedLlm + b.storiesNeedLlm,
    storiesHydrateOnly: a.storiesHydrateOnly + b.storiesHydrateOnly,
    reportsDailyTotal: a.reportsDailyTotal + b.reportsDailyTotal,
    reportsPeriodicTotal: a.reportsPeriodicTotal + b.reportsPeriodicTotal,
    reportsPeriodicNeedLlm: a.reportsPeriodicNeedLlm + b.reportsPeriodicNeedLlm,
    llmCalls: a.llmCalls + b.llmCalls,
    estimatedInputTokens: a.estimatedInputTokens + b.estimatedInputTokens,
    estimatedOutputTokens: a.estimatedOutputTokens + b.estimatedOutputTokens,
    estimatedCostUsd: 0,
    estimatedSeconds: 0,
  };
  return finalizeStats(combined, concurrency, rpm, inputPrice, outputPrice);
}

function articlePrompt(row: ArticleBackfillRow): { system: string; user: string } {
  const body = (row.body_text || row.x_post || row.excerpt || "").slice(0, 1200).trim();
  const state = articleNeedsState(row);
  return {
    system: [
      `You are an experienced English video game industry editor writing for ${SITE.name}.`,
      "Translate and adapt Chinese game industry coverage into concise, idiomatic, journalistic English.",
      "Preserve exact official game titles, studio/publisher names, platform names, patch versions, prices, and dates.",
      "Never translate verbatim robotically; write crisp English headlines and summaries native to English gaming outlets (PC Gamer / Gematsu / Game Developer style).",
      "Return strictly a JSON object with keys: titleEn, summaryEn, reasonEn.",
    ].join("\n"),
    user: JSON.stringify({
      sourceName: row.source_name,
      sourceLanguage: row.source_language ?? "unknown",
      originalTitle: row.original_title ?? row.article_title,
      titleZh: row.title_zh,
      summaryZh: state.hasSummary ? row.summary_zh : null,
      editorialReasonZh: state.hasReason ? row.reason_zh : null,
      contextSnippet: body || null,
      instructions: {
        titleEn: "Required: natural English news headline (typically 8-18 words, no clickbait).",
        summaryEn: state.hasSummary ? "Required: 1-3 clear factual sentences in English covering the key news." : "Empty string (not needed).",
        reasonEn: state.hasReason ? "Required: 1 concise English sentence explaining why this item matters editorially." : "Empty string (not needed).",
      },
    }),
  };
}

function storyPrompt(row: StoryBackfillRow): { system: string; user: string } {
  const hasDigest = Boolean(row.digest?.trim());
  return {
    system: [
      `You are an English video game industry editor summarizing developing stories for ${SITE.name}.`,
      "Translate and adapt the story title and digest into accurate, natural English.",
      "Preserve every official game title, studio, platform, number, and timeline fact without inventing details.",
      "Return strictly a JSON object with keys: titleEn, digestEn.",
    ].join("\n"),
    user: JSON.stringify({
      titleZh: row.title,
      digestZh: hasDigest ? row.digest : null,
      recentReports: row.reports_context || null,
      instructions: {
        titleEn: "Required: concise English story headline naming the core game/subject and event.",
        digestEn: hasDigest ? "Required: concise 1-3 sentence English story recap reflecting the Chinese digest and verified facts." : "Empty string.",
      },
    }),
  };
}

function periodicReportPrompt(row: ReportBackfillRow, content: StoredContent): { system: string; user: string } {
  const themes = (content.themes ?? [])
    .filter((t) => t.summary?.trim() && !t.summaryEn?.trim())
    .map((t) => ({ heading: t.heading, headingEn: t.headingEn ?? sectionEnOf(t.heading), summaryZh: t.summary }));
  const sampleItems = (content.themes ?? []).flatMap((t) =>
    (t.storyRefs ?? []).slice(0, 6).map((item) => `- ${item.titleEn || item.title}: ${item.summaryEn || item.summary || ""}`),
  ).slice(0, 24);
  return {
    system: [
      `You are the senior English editor for ${SITE.name} adapting a ${row.kind} roundup (${row.key}).`,
      "Translate the Chinese overview and section introductions into natural, factual English.",
      "Keep all game titles, company names, figures, and dates faithful to the Chinese original and cited items.",
      "Return strictly a JSON object: { \"overviewEn\": string, \"sectionsEn\": { [chineseHeading: string]: string } }.",
    ].join("\n"),
    user: JSON.stringify({
      kind: row.kind,
      key: row.key,
      overviewZh: content.overview ?? null,
      sectionsNeedingEnglish: themes,
      citedStories: sampleItems,
    }),
  };
}

class RpmLimiter {
  private nextSlotMs = 0;
  private chain: Promise<void> = Promise.resolve();
  private readonly intervalMs: number;

  constructor(rpm: number) {
    this.intervalMs = rpm >= 60_000 ? 0 : Math.ceil(60_000 / Math.max(1, rpm));
  }

  async wait(): Promise<void> {
    if (this.intervalMs <= 0) return;
    const prev = this.chain;
    let release!: () => void;
    this.chain = new Promise<void>((r) => { release = r; });
    await prev;
    try {
      const now = Date.now();
      const target = Math.max(now, this.nextSlotMs);
      this.nextSlotMs = target + this.intervalMs;
      const delay = target - now;
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
    } finally {
      release();
    }
  }
}

async function runWithConcurrency<T>(
  items: T[],
  batchSize: number,
  concurrency: number,
  shouldStop: () => boolean,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  for (let start = 0; start < items.length; start += batchSize) {
    if (shouldStop()) break;
    const batch = items.slice(start, start + batchSize);
    let idx = 0;
    const runners = Array.from({ length: Math.min(concurrency, batch.length) }, async () => {
      while (!shouldStop()) {
        const current = idx++;
        if (current >= batch.length) break;
        await worker(batch[current]!);
      }
    });
    await Promise.all(runners);
  }
}

export async function buildDryRunPlan(opts: BackfillOptions): Promise<DryRunPlan> {
  const stagesToInspect: Array<1 | 2> = opts.stage === "all" ? [1, 2] : [opts.stage === "1" ? 1 : 2];
  const statsByStage: Record<1 | 2, StageStats> = { 1: emptyStageStats(), 2: emptyStageStats() };

  const allReports = await selectReports();
  const reportItemIds = allReports.flatMap((r) => collectReportItemIds(r.content));
  const reportLookup = await loadCitationLookup(reportItemIds);

  for (const s of stagesToInspect) {
    const st = statsByStage[s];
    const articles = await selectArticles(s, opts.poolLimit);
    st.articlesTotal = articles.length;
    for (const row of articles) {
      const needs = articleNeedsState(row);
      if (needs.needsLlm) {
        st.articlesNeedLlm++;
        st.llmCalls++;
        const prompt = articlePrompt(row);
        st.estimatedInputTokens += estimateTokens(prompt.system + "\n" + prompt.user);
        st.estimatedOutputTokens += ARTICLE_SYSTEM_OUTPUT_TOKENS;
      } else if (needs.needsPubUpdate) {
        st.articlesHydrateOnly++;
      }
    }

    const stories = await selectStories(s);
    st.storiesTotal = stories.length;
    for (const row of stories) {
      const needs = storyNeedsState(row);
      if (needs.needsLlm) {
        st.storiesNeedLlm++;
        st.llmCalls++;
        const prompt = storyPrompt(row);
        st.estimatedInputTokens += estimateTokens(prompt.system + "\n" + prompt.user);
        st.estimatedOutputTokens += STORY_SYSTEM_OUTPUT_TOKENS;
      } else if (needs.needsLatest) {
        st.storiesHydrateOnly++;
      }
    }

    for (const r of allReports) {
      if (r.stage !== s) continue;
      if (r.kind === "daily") {
        const { changed } = hydrateDailyContent(r, reportLookup);
        if (changed) st.reportsDailyTotal++;
      } else {
        const hydrated = hydratePeriodicMetadata(r, reportLookup);
        if (hydrated.changed || hydrated.needsLlm) {
          st.reportsPeriodicTotal++;
          if (hydrated.needsLlm) {
            st.reportsPeriodicNeedLlm++;
            st.llmCalls++;
            const prompt = periodicReportPrompt(r, hydrated.content);
            st.estimatedInputTokens += estimateTokens(prompt.system + "\n" + prompt.user);
            st.estimatedOutputTokens += REPORT_SYSTEM_OUTPUT_TOKENS;
          }
        }
      }
    }

    statsByStage[s] = finalizeStats(st, opts.concurrency, opts.rpm, opts.inputPricePer1M, opts.outputPricePer1M);
  }

  let selectedModel = opts.model;
  if (!selectedModel) {
    try {
      selectedModel = await modelFor("understand");
    } catch {
      selectedModel = "default";
    }
  }

  return {
    stage: opts.stage,
    poolLimit: opts.poolLimit,
    model: selectedModel,
    inputPricePer1M: opts.inputPricePer1M,
    outputPricePer1M: opts.outputPricePer1M,
    stage1: statsByStage[1],
    stage2: statsByStage[2],
    total: sumStats(statsByStage[1], statsByStage[2], opts.concurrency, opts.rpm, opts.inputPricePer1M, opts.outputPricePer1M),
  };
}

export async function runApplyBackfill(opts: BackfillOptions): Promise<ApplyResult> {
  if (!config.modelCallsEnabled) {
    throw new Error("MODEL_CALLS_ENABLED must be true for --apply");
  }

  const stagesToRun: Array<1 | 2> = opts.stage === "all" ? [1, 2] : [opts.stage === "1" ? 1 : 2];
  const limiter = new RpmLimiter(opts.rpm);
  const articleModel = opts.model ?? await modelFor("understand");
  const digestModel = opts.model ?? await modelFor("digest");
  const reportModel = opts.model ?? await modelFor("report");

  let stopRequested = false;
  const onSignal = () => { stopRequested = true; };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  const result: ApplyResult = {
    stage: opts.stage,
    stoppedEarly: false,
    articlesHydrated: 0,
    articlesBackfilled: 0,
    storiesHydrated: 0,
    storiesBackfilled: 0,
    reportsDailyHydrated: 0,
    reportsPeriodicHydrated: 0,
    reportsPeriodicBackfilled: 0,
    llmCalls: 0,
    errors: [],
  };

  let remainingLimit = opts.limit ?? Infinity;
  const takeBudget = () => {
    if (remainingLimit <= 0) return false;
    remainingLimit--;
    return true;
  };
  const shouldStop = () => stopRequested || remainingLimit <= 0;

  try {
    // 1. Articles (across requested stages)
    for (const stage of stagesToRun) {
      if (shouldStop()) break;
      const articles = await selectArticles(stage, opts.poolLimit);
      await runWithConcurrency(articles, opts.batchSize, opts.concurrency, shouldStop, async (row) => {
        const needs = articleNeedsState(row);
        if (!needs.needsPubUpdate) return;
        if (!needs.needsLlm) {
          await publishArticle(row.article_id);
          result.articlesHydrated++;
          return;
        }
        if (!takeBudget()) return;
        try {
          await limiter.wait();
          const prompt = articlePrompt(row);
          const res = await chatJson({
            model: articleModel,
            purpose: "backfill_article_bilingual",
            subject: `backfill:article:${row.article_id}:${row.input_revision}`,
            promptVersion: BACKFILL_PROMPT_VERSION,
            system: prompt.system,
            user: prompt.user,
            schema: ArticleTranslationSchema,
            temperature: 0.2,
            maxTokens: 600,
          });
          result.llmCalls++;
          const titleEn = collapseWhitespace(res.data.titleEn);
          const summaryEn = collapseWhitespace(res.data.summaryEn);
          const reasonEn = collapseWhitespace(res.data.reasonEn);
          await sql.begin(async (tx) => {
            await tx`
              UPDATE analyses
              SET
                title_en = coalesce(nullif(title_en, ''), ${titleEn}),
                summary_en = CASE
                  WHEN coalesce(summary_zh, '') <> '' THEN coalesce(nullif(summary_en, ''), ${summaryEn || null})
                  ELSE summary_en
                END,
                reason_en = CASE
                  WHEN coalesce(reason_zh, '') <> '' THEN coalesce(nullif(reason_en, ''), ${reasonEn || null})
                  ELSE reason_en
                END
              WHERE id = ${row.analysis_id}
            `;
            await completeReceipt(tx, res.receiptId);
          });
          await publishArticle(row.article_id);
          result.articlesBackfilled++;
        } catch (err) {
          result.errors.push({ target: `article:${row.article_id}`, error: err instanceof Error ? err.message : String(err) });
        }
      });
    }

    // 2. Stories & story_digests (after articles so latest_en can pull freshly backfilled publication title_en)
    for (const stage of stagesToRun) {
      if (shouldStop()) break;
      const stories = await selectStories(stage);
      await runWithConcurrency(stories, opts.batchSize, opts.concurrency, shouldStop, async (row) => {
        const needs = storyNeedsState(row);
        if (!needs.needsAny) return;
        const [latestRow] = await sql<{ title_en: string | null; original_title: string | null; title: string; language: string | null; url: string }[]>`
          SELECT p.title_en, p.original_title, p.title, art.language, p.url
          FROM publications p
          JOIN articles art ON art.id = p.article_id
          WHERE p.story_id = ${row.story_id} AND p.visibility = 'public' AND p.eligible
          ORDER BY p.timeline_at DESC, p.article_id DESC
          LIMIT 1
        `;
        const resolvedLatestEn = latestRow
          ? (latestRow.title_en?.trim()
            || (!isChineseSource({ language: latestRow.language, title: latestRow.original_title ?? latestRow.title, url: latestRow.url })
              ? collapseWhitespace(latestRow.original_title ?? latestRow.title)
              : null))
          : null;

        if (!needs.needsLlm) {
          if (!resolvedLatestEn) return;
          await sql.begin(async (tx) => {
            await tx`
              UPDATE stories SET latest_en = coalesce(nullif(latest_en, ''), ${resolvedLatestEn}), updated_at = now()
              WHERE id = ${row.story_id}
            `;
            await tx`
              UPDATE story_digests SET latest_en = coalesce(nullif(latest_en, ''), ${resolvedLatestEn})
              WHERE story_id = ${row.story_id} AND version = ${row.version}
            `;
          });
          result.storiesHydrated++;
          return;
        }
        if (!takeBudget()) return;
        try {
          await limiter.wait();
          const prompt = storyPrompt(row);
          const res = await chatJson({
            model: digestModel,
            purpose: "backfill_story_bilingual",
            subject: `backfill:story:${row.story_id}:v${row.version}`,
            promptVersion: BACKFILL_PROMPT_VERSION,
            system: prompt.system,
            user: prompt.user,
            schema: StoryTranslationSchema,
            temperature: 0.2,
            maxTokens: 700,
          });
          result.llmCalls++;
          const titleEn = collapseWhitespace(res.data.titleEn);
          const digestEn = collapseWhitespace(res.data.digestEn);
          const latestEn = resolvedLatestEn ?? titleEn;
          await sql.begin(async (tx) => {
            await tx`
              UPDATE stories
              SET
                title_en = coalesce(nullif(title_en, ''), ${titleEn}),
                digest_en = CASE WHEN coalesce(digest, '') <> '' THEN coalesce(nullif(digest_en, ''), ${digestEn || null}) ELSE digest_en END,
                latest_en = CASE WHEN coalesce(latest, '') <> '' THEN coalesce(nullif(latest_en, ''), ${latestEn}) ELSE latest_en END,
                updated_at = now()
              WHERE id = ${row.story_id}
            `;
            await tx`
              UPDATE story_digests
              SET
                digest_en = CASE WHEN coalesce(digest, '') <> '' THEN coalesce(nullif(digest_en, ''), ${digestEn || null}) ELSE digest_en END,
                latest_en = CASE WHEN coalesce(latest, '') <> '' THEN coalesce(nullif(latest_en, ''), ${latestEn}) ELSE latest_en END
              WHERE story_id = ${row.story_id} AND version = ${row.version}
            `;
            await completeReceipt(tx, res.receiptId);
          });
          result.storiesBackfilled++;
        } catch (err) {
          result.errors.push({ target: `story:${row.story_id}`, error: err instanceof Error ? err.message : String(err) });
        }
      });
    }

    // 3. Reports (dailies hydrated deterministically; weekly/monthly hydrated + optional LLM prose translation)
    const allReports = await selectReports();
    const lookup = await loadCitationLookup(allReports.flatMap((r) => collectReportItemIds(r.content)));
    for (const stage of stagesToRun) {
      if (shouldStop()) break;
      const stageReports = allReports.filter((r) => r.stage === stage);
      const dailies = stageReports.filter((r) => r.kind === "daily");
      for (const daily of dailies) {
        if (stopRequested) break;
        const { content, changed } = hydrateDailyContent(daily, lookup);
        if (!changed) continue;
        await sql`
          UPDATE reports SET content = ${sql.json(content as never)}, updated_at = now()
          WHERE id = ${daily.id}
        `;
        result.reportsDailyHydrated++;
      }

      const periodics = stageReports.filter((r) => r.kind !== "daily");
      await runWithConcurrency(periodics, opts.batchSize, opts.concurrency, shouldStop, async (row) => {
        const hydrated = hydratePeriodicMetadata(row, lookup);
        if (!hydrated.changed && !hydrated.needsLlm) return;

        if (!hydrated.needsLlm) {
          await sql`
            UPDATE reports SET content = ${sql.json(hydrated.content as never)}, updated_at = now()
            WHERE id = ${row.id}
          `;
          result.reportsPeriodicHydrated++;
          return;
        }

        if (!takeBudget()) return;
        try {
          await limiter.wait();
          const prompt = periodicReportPrompt(row, hydrated.content);
          const res = await chatJson({
            model: reportModel,
            purpose: "backfill_report_bilingual",
            subject: `backfill:report:${row.kind}:${row.key}`,
            promptVersion: BACKFILL_PROMPT_VERSION,
            system: prompt.system,
            user: prompt.user,
            schema: PeriodicTranslationSchema,
            temperature: 0.2,
            maxTokens: 1600,
          });
          result.llmCalls++;

          const nextContent: StoredContent & Record<string, unknown> = { ...hydrated.content };
          const overviewEn = collapseWhitespace(res.data.overviewEn);
          if (nextContent.overview?.trim() && overviewEn && !nextContent.overviewEn?.trim()) {
            nextContent.overviewEn = overviewEn;
          }
          if (nextContent.themes) {
            nextContent.themes = nextContent.themes.map((theme) => {
              const secEn = collapseWhitespace(res.data.sectionsEn?.[theme.heading] ?? "");
              if (theme.summary?.trim() && !theme.summaryEn?.trim() && secEn) {
                return { ...theme, summaryEn: secEn };
              }
              return theme;
            });
          }

          await sql.begin(async (tx) => {
            await tx`
              UPDATE reports SET content = ${tx.json(nextContent as never)}, updated_at = now()
              WHERE id = ${row.id}
            `;
            await completeReceipt(tx, res.receiptId);
          });
          result.reportsPeriodicBackfilled++;
        } catch (err) {
          result.errors.push({ target: `report:${row.kind}:${row.key}`, error: err instanceof Error ? err.message : String(err) });
        }
      });
    }

    result.stoppedEarly = stopRequested || remainingLimit <= 0 && opts.limit !== null;
    return result;
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}

function formatPlanText(plan: DryRunPlan): string {
  const fmtStage = (label: string, s: StageStats) => [
    `  ${label}:`,
    `    Articles: ${s.articlesTotal} (${s.articlesNeedLlm} LLM, ${s.articlesHydrateOnly} hydrate-only)`,
    `    Stories:  ${s.storiesTotal} (${s.storiesNeedLlm} LLM, ${s.storiesHydrateOnly} hydrate-only)`,
    `    Reports:  ${s.reportsDailyTotal} daily hydrate + ${s.reportsPeriodicTotal} periodic (${s.reportsPeriodicNeedLlm} LLM)`,
    `    LLM calls: ${s.llmCalls} (~${s.estimatedInputTokens} in + ~${s.estimatedOutputTokens} out tokens, ~$${s.estimatedCostUsd.toFixed(4)}, ~${s.estimatedSeconds}s)`,
  ].join("\n");

  const lines = [`Backfill Dry-Run Plan (stage=${plan.stage}, poolLimit=${plan.poolLimit}, model=${plan.model ?? "default"})`];
  if (plan.stage === "1" || plan.stage === "all") lines.push(fmtStage("Stage 1 (active selected / hot / recent)", plan.stage1));
  if (plan.stage === "2" || plan.stage === "all") lines.push(fmtStage("Stage 2 (pool / older history)", plan.stage2));
  lines.push(fmtStage("Total", plan.total));
  return lines.join("\n");
}

async function main() {
  const opts = parseBackfillArgs(process.argv.slice(2));
  try {
    if (opts.mode === "dry-run") {
      const plan = await buildDryRunPlan(opts);
      console.log(opts.json ? JSON.stringify(plan, null, 2) : formatPlanText(plan));
      return;
    }
    const result = await runApplyBackfill(opts);
    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `Backfill apply complete (stage=${result.stage}, llmCalls=${result.llmCalls}, `
        + `articles=${result.articlesBackfilled}+${result.articlesHydrated}h, `
        + `stories=${result.storiesBackfilled}+${result.storiesHydrated}h, `
        + `reports=${result.reportsDailyHydrated}d+${result.reportsPeriodicBackfilled}p+${result.reportsPeriodicHydrated}ph, `
        + `errors=${result.errors.length})`,
      );
      for (const e of result.errors) console.error(`  [${e.target}] ${e.error}`);
    }
    if (result.errors.length > 0) process.exitCode = 1;
  } finally {
    await closeDb();
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
