// Duplicate reports of one news fact ("另外 N 家也报道了"). Members must pass the same visibility, pool
// eligibility and parent-page filters as the card they open under.
import { detectSourceLanguage } from "@gamesnews/contracts/locale";
import type { CategoryKey, ChannelKey } from "@gamesnews/contracts/taxonomy";
import type { GroupReportsResponse } from "@gamesnews/contracts/site";
import { sql } from "../db.ts";
import { categoryCondition, channelCondition, tagCondition } from "./items.ts";
import { evidenceCondition, listedCondition } from "./scope.ts";
import { publicSourceName } from "./rules.ts";
import { imageView } from "./images.ts";
import { toSimplifiedZh } from "../lib/zh-simplified.ts";

export interface GroupReportsQuery {
  factPublicId: string;
  channel: ChannelKey;
  category: CategoryKey | null;
  tag: string | null;
}

/** A fact has a few dozen reports at most; the cap only bounds an odd one. */
const MAX_REPORTS = 100;

/** The fact's public reports under the filters, newest first; null when it has none. */
export async function loadGroupReports(q: GroupReportsQuery, now = new Date()): Promise<GroupReportsResponse | null> {
  const members = await sql<{ id: string; title: string; title_en: string | null; original_title: string | null; language: string | null; timeline_at: Date; url: string; source_name: string; card_image: unknown; category: string | null; channel: "news" | "x"; first_party: boolean; tags: string[] }[]>`
    SELECT p.article_id AS id, p.title, p.title_en, p.original_title, a.language, p.timeline_at, p.url, s.name AS source_name,
      a.card_image, p.category, p.channel, (s.tier = 'T1') AS first_party, p.tags
    FROM facts f JOIN fact_articles fa ON fa.fact_id = f.id JOIN publications p ON p.article_id = fa.article_id
    JOIN sources s ON s.id = p.source_id LEFT JOIN articles a ON a.id = p.article_id
    WHERE f.public_id = ${q.factPublicId} AND ${evidenceCondition()} AND ${listedCondition(now)}
      ${channelCondition(q.channel)} ${categoryCondition(q.category)} ${tagCondition(q.tag)}
    ORDER BY p.timeline_at DESC, p.article_id ASC
    LIMIT ${MAX_REPORTS}`;
  if (members.length === 0) return null;
  return {
    factId: q.factPublicId,
    reports: members.map((m) => ({
      id: m.id,
      title: toSimplifiedZh(m.title),
      titleEn: m.title_en ?? null,
      sourceLanguage: detectSourceLanguage({ language: m.language, title: m.original_title ?? m.title, url: m.url }),
      source: { name: publicSourceName(m.source_name) },
      timelineAt: m.timeline_at.toISOString(),
      originalUrl: m.url,
      image: imageView(m.card_image, m.url),
      category: m.category,
      channel: m.channel,
      firstParty: m.first_party,
      tags: m.tags,
    })),
  };
}
