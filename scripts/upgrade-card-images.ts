// Upgrade low-resolution public news card images, never bodies or semantic revisions.
// Default: offline inventory. --verify: guarded online dry-run. --apply: verify and write.
// Does not load .env or enable collection: pass DATABASE_URL and COLLECT_ENABLED explicitly.
// node scripts/upgrade-card-images.ts [--verify | --apply] [--limit 200] [--batch 50] [--after <id>]
import { closeDb, sql } from "@gamesnews/backend/db";
import { upgradeCardImage, type CardImage, type UpgradeCardImageResult } from "@gamesnews/backend/content/card-image";
import { ImageBudgetExceeded } from "@gamesnews/backend/media/images";
import { storyReportCondition } from "@gamesnews/backend/publication/scope";

export interface UpgradeCardImagesOptions {
  apply?: boolean;
  verify?: boolean;
  limit?: number;
  batch?: number;
  after?: string;
}

type Entry = Omit<UpgradeCardImageResult, "status"> & {
  id: string;
  url: string;
  status: UpgradeCardImageResult["status"] | "unverified" | "failed";
  error?: string;
};

export async function upgradeCardImages(opts: UpgradeCardImagesOptions = {}) {
  const limit = opts.limit ?? 200;
  const batch = opts.batch ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || !Number.isInteger(batch) || batch < 1) throw new Error("limit and batch must be positive integers");
  const manifest: Entry[] = [];
  let after = opts.after ?? "";
  let budgetStopped = false;
  while (manifest.length < limit && !budgetStopped) {
    const rows = await sql<{ id: string; card_image: CardImage }[]>`
      SELECT a.id, a.card_image FROM articles a JOIN publications p ON p.article_id = a.id
      JOIN sources s ON s.id = a.source_id
      WHERE a.card_image IS NOT NULL AND (a.card_image->>'width')::int < 720
        AND a.id > ${after} AND p.channel = 'news' AND ${storyReportCondition(new Date())}
      ORDER BY a.id LIMIT ${Math.min(batch, limit - manifest.length)}`;
    if (!rows.length) break;
    for (const row of rows) {
      try {
        const result = opts.apply || opts.verify
          ? await upgradeCardImage(row.id, { apply: opts.apply === true })
          : { status: "unverified" as const };
        manifest.push({ id: row.id, url: row.card_image.url, ...result });
        after = row.id;
      } catch (error) {
        if (error instanceof ImageBudgetExceeded) {
          // Resume after the last completed item, not after the request denied by the budget.
          budgetStopped = true;
          break;
        }
        manifest.push({ id: row.id, url: row.card_image.url, status: "failed", error: String(error instanceof Error ? error.message : error).slice(0, 300) });
        after = row.id;
      }
    }
  }
  const counts = manifest.reduce((acc, entry) => {
    acc[entry.status] = (acc[entry.status] ?? 0) + 1;
    return acc;
  }, {} as Record<string, number>);
  return { manifest, summary: { apply: opts.apply === true, verify: opts.verify === true || opts.apply === true,
    processed: manifest.length, counts, cursor: after, budgetStopped } };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const value = (flag: string) => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
  try {
    const { manifest, summary } = await upgradeCardImages({ apply: args.includes("--apply"), verify: args.includes("--verify"),
      limit: Number(value("--limit") ?? 200), batch: Number(value("--batch") ?? 50), after: value("--after") });
    for (const entry of manifest) console.log(JSON.stringify(entry));
    const target = new URL(process.env.DATABASE_URL!);
    console.log(JSON.stringify({ summary, database: `${target.hostname}${target.pathname}` }));
    process.exitCode = summary.budgetStopped || summary.counts.failed ? 1 : 0;
  } catch (error) {
    console.error(String(error instanceof Error ? error.message : error));
    process.exitCode = 1;
  } finally { await closeDb(); }
}
