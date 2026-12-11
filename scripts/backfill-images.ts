// Backfills representative card images (articles.card_image) for ordinary public news: a read-only,
// offline inventory by default, --apply to verify and write. Runs against an isolated copy of the database
// (docs/archive/plan-2026-11-free-offers-steam-lows.md: history is
// enriched on a restored backup first); it never loads .env — run it with the DATABASE_URL of the
// copy in the environment — and refuses to write in production. Walks articles by id (a stable
// cursor) in batches, leaves an article alone once it has an image, and reports every item: a real
// failure fails the run, an article without a usable picture is reported as missing, not as done.
//   node scripts/backfill-images.ts [--apply] [--limit 200] [--batch 50] [--after <articleId>]
import { parseArgs } from "node:util";
import { closeDb, sql } from "@gamesnews/backend/db";
import { cardCandidates, ensureCardImage, type EnsureCardImageResult } from "@gamesnews/backend/content/card-image";
import type { Cover } from "@gamesnews/backend/content/cover";
import type { MediaItem } from "@gamesnews/backend/content/materials";
import { storyReportCondition } from "@gamesnews/backend/publication/scope";

export interface BackfillManifestEntry {
  id: string;
  status: "unverified" | "would-set" | "set" | "missing" | "failed";
  from?: EnsureCardImageResult["from"];
  url?: string;
  reason?: EnsureCardImageResult["reason"];
  error?: string;
}

export interface BackfillOptions {
  apply: boolean;
  /** Stop after this many articles (default 200). */
  limit?: number;
  /** Articles read per query round (default 50). */
  batch?: number;
  /** Resume after this article id. */
  after?: string;
}

export interface BackfillSummary {
  apply: boolean;
  processed: number;
  wouldSet: number;
  unverified: number;
  set: number;
  missing: number;
  failed: number;
  reasons: Record<string, number>;
  cursor: string;
}

export function parseBackfillArgs(args: string[]): BackfillOptions {
  const { values, tokens } = parseArgs({
    args,
    options: { apply: { type: "boolean" }, limit: { type: "string" }, batch: { type: "string" }, after: { type: "string" } },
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
  for (const name of ["limit", "batch"] as const) {
    const value = values[name];
    if (value !== undefined && (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1)) {
      throw new Error(`--${name} must be a positive integer`);
    }
  }
  if (values.after !== undefined && !values.after.trim()) throw new Error("--after must be a non-empty article id");
  return { apply: values.apply ?? false, limit: Number(values.limit ?? 200), batch: Number(values.batch ?? 50), after: values.after };
}

export async function backfillCardImages(opts: BackfillOptions): Promise<{ manifest: BackfillManifestEntry[]; summary: BackfillSummary }> {
  const limit = opts.limit ?? 200;
  const batch = Math.min(opts.batch ?? 50, limit);
  const now = new Date();
  const manifest: BackfillManifestEntry[] = [];
  let after = opts.after ?? "";
  let processed = 0;
  let failures = 0;
  while (processed < limit) {
    // Public ordinary news without a card image, in a stable order the cursor walks: withdrawn
    // material, non-editorial channels and already-filled articles are outside the run.
    const rows = await sql<{ id: string; url: string; cover: Cover | null; media: MediaItem[]; body_html: string | null }[]>`
      SELECT a.id, a.url, a.cover, a.media, a.body_html FROM articles a
      JOIN publications p ON p.article_id = a.id
      JOIN sources s ON s.id = a.source_id
      WHERE a.card_image IS NULL AND a.id > ${after} AND p.channel = 'news' AND ${storyReportCondition(now)}
      ORDER BY a.id LIMIT ${Math.min(batch, limit - processed)}`;
    if (rows.length === 0) break;
    for (const row of rows) {
      const { id } = row;
      after = id;
      processed += 1;
      try {
        if (!opts.apply) {
          const candidate = cardCandidates({ url: row.url, cover: row.cover, media: row.media, bodyHtml: row.body_html })[0];
          manifest.push({ id, status: "unverified", ...(candidate ? { from: candidate.from, url: candidate.url } : {}) });
          continue;
        }
        const result = await ensureCardImage(id);
        if (result.status === "present") continue; // filled by a concurrent run: not ours to report
        manifest.push({ id, status: result.status === "set" ? "set" : result.status === "would-set" ? "would-set" : "missing",
          ...(result.from ? { from: result.from } : {}), ...(result.image ? { url: result.image.url } : {}), ...(result.reason ? { reason: result.reason } : {}) });
      } catch (error) {
        failures += 1;
        manifest.push({ id, status: "failed", error: String(error instanceof Error ? error.message : error).slice(0, 300) });
      }
    }
  }
  const counts = manifest.reduce((acc, m) => { acc[m.status] = (acc[m.status] ?? 0) + 1; return acc; }, {} as Record<string, number>);
  return {
    manifest,
    summary: {
      apply: opts.apply, processed,
      wouldSet: counts["would-set"] ?? 0, unverified: counts.unverified ?? 0, set: counts["set"] ?? 0, missing: counts["missing"] ?? 0, failed: failures,
      reasons: manifest.reduce((acc, m) => { if (m.reason) acc[m.reason] = (acc[m.reason] ?? 0) + 1; return acc; }, {} as Record<string, number>),
      cursor: after,
    },
  };
}

if (import.meta.main) {
  try {
    const options = parseBackfillArgs(process.argv.slice(2));
    if (process.env.NODE_ENV === "production" && options.apply) {
      console.error("refusing --apply with NODE_ENV=production: run the backfill on an isolated copy of the database (docs/deploy.md)");
      process.exit(2);
    }
    const target = new URL(process.env.DATABASE_URL ?? "postgres://unset/unset");
    const { manifest, summary } = await backfillCardImages(options);
    for (const entry of manifest) console.log(JSON.stringify(entry));
    console.log(JSON.stringify({ summary, database: `${target.hostname}${target.pathname}` }));
    await closeDb();
    process.exit(summary.failed > 0 ? 1 : 0);
  } catch (error) {
    console.error(String(error instanceof Error ? error.message : error));
    await closeDb().catch(() => {});
    process.exit(1);
  }
}
