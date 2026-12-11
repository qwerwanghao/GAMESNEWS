import { sql } from "@gamesnews/backend/db";
import { sha256, stableJson } from "@gamesnews/backend/lib/ids";
import type { SitemapEntry } from "@gamesnews/backend/modules";
import { GENRE_RANKINGS } from "../../rankings.ts";
import { PICKS } from "../../picks.ts";

export async function discoveryEntries(): Promise<SitemapEntry[]> {
  const [row] = await sql<{ fetched_at: string | null }[]>`SELECT value->>'fetchedAt' AS fetched_at FROM settings WHERE key = 'rankings.snapshot'`;
  const rankingsRevision = row?.fetched_at || "steam-genre-rankings";
  return [
    { loc: "/freebies", revision: "offers", changefreq: "hourly", priority: 0.7 },
    { loc: "/freebies/steam", revision: "steam-prices", changefreq: "daily", priority: 0.7 },
    { loc: "/rankings", revision: rankingsRevision, changefreq: "daily", priority: 0.7 },
    { loc: "/picks", revision: sha256(stableJson(PICKS.map((p) => [p.slug, p.updatedAt]))), changefreq: "monthly", priority: 0.6 },
    ...GENRE_RANKINGS.map((g) => ({ loc: `/rankings/${g.slug}`, revision: rankingsRevision, changefreq: "daily", priority: 0.5 })),
    ...PICKS.map((p) => ({ loc: `/picks/${p.slug}`, revision: p.updatedAt, changefreq: "monthly", priority: 0.5 })),
    ...PICKS.flatMap((p) => (p.years ?? []).map((y) => ({
      loc: `/picks/${p.slug}/${y.year}`,
      revision: p.updatedAt,
      changefreq: "monthly" as const,
      priority: 0.5,
    }))),
  ];
}
