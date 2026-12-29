// Figures for the about page, read through the public read layer. The counts are kept for ten minutes
// per process (the page itself is cached for five), an older copy being served while they are read
// again, so no reader waits for the full-table counts. The latest 精选 are read again for every answer:
// a withdrawal has to leave the list at once, not when a cache written before it expires.
import type { SiteStats } from "@gamesnews/contracts/site";
import { sql } from "../db.ts";
import { cached } from "../lib/cache.ts";
import { toSimplifiedZh } from "../lib/zh-simplified.ts";
import { publicSourceName } from "./rules.ts";
import { selectedCondition } from "./scope.ts";

export type { SiteStats };

/** How many sources the about page's river draws, at most. */
const SAMPLE = 180;

/** Everything but the latest items: full-table counts that may lag a few minutes behind. */
export type SiteCounts = Omit<SiteStats, "latest">;

const counts = cached(() => queryCounts(new Date()), { freshMs: 10 * 60_000, maxStaleMs: 60 * 60_000 });

export async function loadSiteStats(): Promise<SiteStats> {
  const [totals, latest] = await Promise.all([counts.get(), queryLatest(new Date())]);
  return { ...totals, latest };
}

async function queryCounts(now: Date): Promise<SiteCounts> {
  const dayAgo = new Date(now.getTime() - 24 * 3600_000);
  const [[row], kinds, sample] = await Promise.all([
    sql<Array<Omit<SiteCounts, "sourceKinds" | "day" | "sampleSources"> & { collected: number; selectedDay: number }>>`
      SELECT (SELECT count(*) FROM sources WHERE enabled)::int AS sources,
             (SELECT count(*) FROM publications p WHERE p.visibility <> 'withdrawn')::int AS items,
             (SELECT count(*) FROM publications p WHERE ${selectedCondition(now)})::int AS selected,
             (SELECT count(*) FROM reports WHERE kind = 'daily')::int AS dailies,
             (SELECT count(*) FROM publications p WHERE p.visibility <> 'withdrawn' AND p.discovered_at > ${dayAgo})::int AS collected,
             (SELECT count(*) FROM publications p WHERE ${selectedCondition(now)} AND p.timeline_at > ${dayAgo})::int AS "selectedDay"`,
    sql<{ kind: string; n: number }[]>`SELECT kind, count(*)::int AS n FROM sources WHERE enabled GROUP BY kind ORDER BY kind`,
    // A shuffle that holds for the day, so the river keeps its sources between visits.
    sql<{ name: string; kind: string; heat_only: boolean }[]>`
      SELECT name, kind, participation_mode = 'hot_signal' AS heat_only FROM sources WHERE enabled
      ORDER BY md5(id::text || ${now.toISOString().slice(0, 10)}), id LIMIT ${SAMPLE}`,
  ]);
  const { collected, selectedDay, ...totals } = row!;
  return {
    ...totals,
    sourceKinds: Object.fromEntries(kinds.map((k) => [k.kind, k.n])),
    day: { collected, selected: selectedDay },
    sampleSources: sample.map((s) => ({ name: publicSourceName(s.name), kind: s.kind, heatOnly: s.heat_only })),
  };
}

/** The latest 精选 as they are now: the same public scope its readers see, read for this answer. */
async function queryLatest(now: Date): Promise<SiteStats["latest"]> {
  const rows = await sql<{ id: string; title: string; title_en: string | null; source: string }[]>`
    SELECT p.article_id AS id, p.title, p.title_en, s.name AS source FROM publications p JOIN sources s ON s.id = p.source_id
    WHERE ${selectedCondition(now)} ORDER BY p.timeline_at DESC, p.article_id DESC LIMIT 8`;
  return rows.map((item) => ({ id: item.id, title: toSimplifiedZh(item.title), titleEn: item.title_en, source: publicSourceName(item.source) }));
}
