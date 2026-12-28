// Reports through the public read layer: website DTOs and the v1 shapes. Only real reports are
// listed; a missing date is a 404, never another day. Withdrawn citations are marked, not shown.
import { detectSourceLanguage, isChineseSource } from "@gamesnews/contracts/locale";
import { FULL_BODY_CONDITION } from "./items.ts";
import type { ReportCitation, ReportDetail, ReportIndexEntry, ReportNavigationEntry, ReportKind } from "@gamesnews/contracts/site";
import { REPORTS, SITE, withSubject } from "@gamesnews/site";
import { sql } from "../db.ts";
import { cached, type Cached } from "../lib/cache.ts";
import { toSimplifiedZh, toSimplifiedZhNullable } from "../lib/zh-simplified.ts";
import { proxiedImage, proxiedImageSet } from "../media/imgproxy.ts";
import { isoWeekRange, monthRange } from "@gamesnews/contracts/time";
import { dailyUrl, itemUrl, periodUrl, siteUrl } from "./links.ts";
import { publicSourceName } from "./rules.ts";
import { listedCondition } from "./scope.ts";
import { mentionsIn } from "./mentions.ts";
import { imageView } from "./images.ts";
import { sectionEnOf, type StoredCitation, type StoredContent } from "../reports/edition.ts";

export type { ReportKind };

interface ReportRow {
  kind: ReportKind;
  key: string;
  window_start: Date;
  window_end: Date;
  content: StoredContent;
  generated_at: Date;
}

interface Availability {
  available: boolean;
  titleEn: string | null;
  originalTitle: string | null;
  language: string | null;
  /** The article's public summary, for issues saved before summaries were frozen into them. */
  summary: string | null;
  summaryEn: string | null;
  firstParty: boolean;
  sourceId: string | null;
  sourceName: string | null;
  sourceIcon: string | null;
  publishedAt: Date | null;
  storyId: string | null;
  image: ReturnType<typeof imageView>;
}

async function availability(ids: string[]): Promise<Map<string, Availability>> {
  const out = new Map<string, Availability>();
  if (ids.length === 0) return out;
  const rows = await sql<{
    id: string; available: boolean; title_en: string | null; original_title: string | null; language: string | null;
    summary: string | null; summary_en: string | null; first_party: boolean; source_id: string; source_name: string | null;
    icon_url: string | null; story_id: string | null; at: Date | null; url: string; card_image: unknown;
  }[]>`
    SELECT p.article_id AS id, (${listedCondition(new Date())}) AS available, p.title_en, p.original_title, a.language,
      p.summary, p.summary_en, (s.tier = 'T1') AS first_party, p.source_id, s.name AS source_name, s.icon_url,
      st.public_id::text AS story_id, coalesce(p.published_at, p.discovered_at) AS at, p.url,
      -- A prepared thumbnail is separate from body access; withdrawn or unreleased reports lend neither.
      CASE WHEN (${listedCondition(new Date())}) THEN a.card_image END AS card_image
    FROM publications p LEFT JOIN sources s ON s.id = p.source_id LEFT JOIN stories st ON st.id = p.story_id
    LEFT JOIN articles a ON a.id = p.article_id
    WHERE p.article_id IN ${sql(ids)}`;
  for (const r of rows) {
    out.set(r.id, {
      available: r.available,
      titleEn: r.title_en,
      originalTitle: r.original_title,
      language: r.language,
      summary: r.summary,
      summaryEn: r.summary_en,
      firstParty: r.first_party,
      sourceId: r.source_id,
      sourceName: r.source_name,
      sourceIcon: r.icon_url,
      publishedAt: r.at,
      storyId: r.story_id,
      image: imageView(r.card_image, r.url),
    });
  }
  return out;
}

/** Ids among `ids` that are no longer public. Ids absent from this database stay cited as published. */
async function unavailableIds(ids: string[]): Promise<Set<string>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return new Set();
  const rows = await sql<{ id: string }[]>`
    SELECT p.article_id AS id FROM publications p
    WHERE p.article_id = ANY(${unique}::text[]) AND NOT (${listedCondition(new Date())})`;
  return new Set(rows.map((r) => r.id));
}

/**
 * Directory/feed metadata only: citation summaries and full report prose stay in the detail read. Issue
 * numbers count the whole series of the kind before the limit applies, so the 401st issue is numbered
 * 401 although the index keeps 400; a back-filled or deleted issue renumbers the ones after it.
 */
export async function reportIndexRows(kind: ReportKind, limit: number) {
  return sql<{ key: string; issue_number: number; content: StoredContent; generated_at: Date }[]>`
    SELECT key, generated_at, (row_number() OVER (ORDER BY key))::int AS issue_number, jsonb_build_object(
      'lead', content->'lead', 'headline', content->'headline', 'headlineEn', content->'headlineEn',
      'title', content->'title', 'titleEn', content->'titleEn',
      'leadItemId', content->'leadItemId', 'highlights', content->'highlights',
      CASE WHEN kind = 'daily' THEN 'sections' ELSE 'themes' END,
      jsonb_build_array(jsonb_build_object(CASE WHEN kind = 'daily' THEN 'items' ELSE 'storyRefs' END,
        (SELECT coalesce(jsonb_agg(jsonb_build_object('itemId', item->'itemId', 'title', item->'title', 'titleEn', item->'titleEn') ORDER BY ord), '[]'::jsonb)
         FROM jsonb_array_elements(jsonb_path_query_array(content,
           CASE WHEN kind = 'daily' THEN '$.sections[*].items[*]'::jsonpath ELSE '$.themes[*].storyRefs[*]'::jsonpath END
         )) WITH ORDINALITY AS cited(item, ord))))) AS content
    FROM reports WHERE kind = ${kind} ORDER BY key DESC LIMIT ${limit}`;
}

/** The entries an issue cites in reading order: a daily's sections, a weekly's or monthly's themes. */
function entriesOf(content: StoredContent, kind: "daily" | "periodic"): StoredCitation[] {
  return kind === "daily" ? (content.sections ?? []).flatMap((s) => s.items ?? []) : (content.themes ?? []).flatMap((t) => t.storyRefs ?? []);
}

/**
 * The entries an issue may lead with, in order. An issue that names its lead item (composed by rule)
 * leads with that entry, then its highlights, then the rest; an issue without a written lead with its
 * entries as cited. A written lead is matched to its citation just as its cover is, so its
 * withdrawal can replace that lead too. An unmatched written lead has no individual citation.
 */
function leadCandidates(content: StoredContent, kind: "daily" | "periodic"): StoredCitation[] {
  const entries = entriesOf(content, kind);
  const leadId = content.leadItemId ?? writtenLeadId(content, kind, entries);
  if (!leadId) return (kind === "daily" ? content.lead?.title : periodicHeadline(content)) ? [] : entries;
  const byId = new Map(entries.filter((e) => e.itemId).map((e) => [String(e.itemId), e]));
  const order = new Set([leadId, ...(content.highlights ?? []), ...entries.map((e) => e.itemId)].filter(Boolean).map(String));
  return [...order].map((id) => byId.get(id)).filter((e): e is StoredCitation => !!e);
}

export interface IssueLead { itemId: string | null; title: string; titleEn?: string | null; leadParagraph: string | null; leadParagraphEn?: string | null }

/** A written lead's citation, using the same title match as a daily's front-page picture. */
function writtenLeadId(content: StoredContent, kind: "daily" | "periodic", entries = entriesOf(content, kind)): string | null {
  const title = kind === "daily" ? content.lead?.title : periodicHeadline(content);
  if (!title) return null;
  return leadItemOf(title, [], entries)?.itemId ?? null;
}

/**
 * The lead an issue shows, everywhere it is shown (page, indexes, feeds, v1, MCP). An issue that
 * names its lead item leads with that entry's own title and summary; once the item is withdrawn, the
 * next candidate still public leads in its own words, so a withdrawn report is never set above the
 * others. An earlier issue keeps its written lead, else its first cited item still public. A weekly's
 * or monthly's lead has no paragraph of its own (see periodOverview). `gone` must cover the candidates
 * before the first public one (see {@link unavailableHeadlineIds}); entries read without summaries lead
 * without a paragraph.
 */
export function issueLead(content: StoredContent, kind: "daily" | "periodic", gone: Set<string>): IssueLead | null {
  const candidates = leadCandidates(content, kind);
  if (!candidates.length) {
    const title = kind === "daily" ? content.lead?.title : periodicHeadline(content);
    const titleEn = kind === "daily" ? content.lead?.titleEn : content.headlineEn;
    return title
      ? {
        itemId: null,
        title: String(title),
        ...(titleEn ? { titleEn: String(titleEn) } : {}),
        leadParagraph: kind === "daily" ? content.lead?.leadParagraph ?? null : null,
        ...(kind === "daily" && content.lead?.leadParagraphEn ? { leadParagraphEn: content.lead.leadParagraphEn } : {}),
      }
      : null;
  }
  const first = candidates.find((e) => !e.itemId || !gone.has(String(e.itemId)));
  if (!first) return null;
  const lead: Omit<IssueLead, "leadParagraph"> = {
    itemId: first.itemId ? String(first.itemId) : null,
    title: String(first.title ?? ""),
    ...(first.titleEn ? { titleEn: String(first.titleEn) } : {}),
  };
  const writtenId = content.leadItemId ? null : writtenLeadId(content, kind);
  // A daily's written lead is what its lead item was matched to, so it is there whenever writtenId is.
  const written = kind === "daily" ? content.lead : undefined;
  if (writtenId && first.itemId === writtenId) {
    const titleEn = written?.titleEn ?? first.titleEn ?? content.headlineEn ?? null;
    const leadParagraphEn = written?.leadParagraphEn ?? first.summaryEn ?? null;
    return {
      ...lead,
      title: String(written?.title ?? periodicHeadline(content)),
      ...(titleEn ? { titleEn: String(titleEn) } : {}),
      leadParagraph: written?.leadParagraph ?? null,
      ...(leadParagraphEn ? { leadParagraphEn } : {}),
    };
  }
  if (kind === "periodic") return { ...lead, leadParagraph: null };
  const own = first.itemId === content.leadItemId ? content.lead?.leadParagraph : undefined;
  const ownEn = first.itemId === content.leadItemId ? content.lead?.leadParagraphEn : undefined;
  const leadParagraphEn = typeof ownEn === "string" ? ownEn : (content.leadItemId || writtenId) && typeof first.summaryEn === "string" ? first.summaryEn : null;
  return {
    ...lead,
    leadParagraph: typeof own === "string" ? own : (content.leadItemId || writtenId) && typeof first.summary === "string" ? first.summary : null,
    ...(leadParagraphEn ? { leadParagraphEn } : {}),
  };
}

/**
 * Projected indexes and feeds keep no citation prose. Fetch just a replacement lead's frozen
 * paragraph after choosing it, in one batch; the 400-issue navigation stays free of full summaries.
 */
async function dailyLeads(rows: Array<{ key: string; content: StoredContent }>, gone: Set<string>): Promise<Map<string, IssueLead | null>> {
  const leads = new Map(rows.map((r) => [r.key, issueLead(r.content, "daily", gone)]));
  const replacements = rows.flatMap((r) => {
    const lead = leads.get(r.key);
    return lead?.itemId && lead.leadParagraph === null && (r.content.leadItemId || writtenLeadId(r.content, "daily"))
      ? [{ key: r.key, item_id: lead.itemId }] : [];
  });
  if (!replacements.length) return leads;
  const paragraphs = await sql<{ key: string; summary: string | null }[]>`
    SELECT r.key, (SELECT i->>'summary' FROM jsonb_path_query(r.content, '$.sections[*].items[*]') i
      WHERE i->>'itemId' = wanted.item_id LIMIT 1) AS summary
    FROM reports r JOIN jsonb_to_recordset(${sql.json(replacements)}) AS wanted(key text, item_id text) ON wanted.key = r.key
    WHERE r.kind = 'daily'`;
  for (const p of paragraphs) leads.get(p.key)!.leadParagraph = p.summary;
  return leads;
}

/**
 * A weekly's or monthly's overview: the one written for it, else what it carries, naming the first three
 * of its lead, highlights and entries still public. `gone` must cover every entry.
 */
function periodOverview(content: StoredContent, kind: "weekly" | "monthly", gone: Set<string>): string | null {
  const changed = entriesOf(content, "periodic").some((e) => e.itemId && gone.has(e.itemId));
  if (!changed && typeof content.overview === "string" && content.overview) return content.overview;
  const shown = leadCandidates(content, "periodic").filter((e) => !e.itemId || !gone.has(String(e.itemId)));
  if (!shown.length) return null;
  return `${kind === "weekly" ? "本周" : "本月"} ${shown.length} ${REPORTS.entry.measure}${REPORTS.entry.noun}，最受关注的是：${shown.slice(0, 3).map((e) => e.title).join("；")}。`;
}

function periodOverviewEn(content: StoredContent, kind: "weekly" | "monthly", gone: Set<string>, avail?: Map<string, Availability>): string | null {
  const changed = entriesOf(content, "periodic").some((e) => e.itemId && gone.has(e.itemId));
  if (!changed && typeof content.overviewEn === "string" && content.overviewEn) return content.overviewEn;
  const shown = leadCandidates(content, "periodic").filter((e) => !e.itemId || !gone.has(String(e.itemId)));
  if (!shown.length) return null;
  const titles = shown.slice(0, 3).map((e) => e.titleEn || (e.itemId ? avail?.get(e.itemId)?.titleEn : null) || e.title);
  return `${kind === "weekly" ? "This week" : "This month"}: ${shown.length} key stories, led by ${titles.join("; ")}.`;
}

/** A weekly or monthly's own headline; the composer's "<site name> 周报 · 2026-W38" names the issue, not its news. */
function periodicHeadline(content: StoredContent): string | null {
  const text = String(content.headline ?? content.title ?? "");
  const issueName = text.startsWith(`${SITE.name} `) && /^[周月]报 · /.test(text.slice(SITE.name.length + 1));
  return text && !issueName ? text : null;
}

/** Check only the first possible lead of each report; advance reports whose candidate was withdrawn. */
export async function unavailableHeadlineIds(rows: Array<{ content: StoredContent }>, kind: "daily" | "periodic"): Promise<Set<string>> {
  const reports = rows.map((r) => leadCandidates(r.content, kind)).filter((items) => items.length > 0);
  const gone = new Set<string>();
  const checked = new Set<string>();
  while (true) {
    const candidates = reports.map((items) => items.find((i) => !i.itemId || !gone.has(i.itemId))?.itemId)
      .filter((id): id is string => !!id && !checked.has(id));
    if (!candidates.length) return gone;
    for (const id of await unavailableIds(candidates)) gone.add(id);
    for (const id of candidates) checked.add(id);
  }
}

/** Ids among the cited items that are no longer public, from an availability read. */
const goneIn = (avail: Map<string, Availability>) => new Set([...avail].filter(([, a]) => !a.available).map(([id]) => id));

/** Items absent from this database (older than the imported window) stay cited as they were published. */
const stillPublic = (raw: StoredCitation, avail: Map<string, Availability>) => !raw.itemId || (avail.get(raw.itemId)?.available ?? true);

function simplifyCitationView(item: ReportCitation): ReportCitation {
  return {
    ...item,
    title: toSimplifiedZh(item.title),
    summary: toSimplifiedZhNullable(item.summary),
    ...(item.related ? { related: item.related.map((rel) => ({ ...rel, title: toSimplifiedZh(rel.title) })) } : {}),
  };
}

/** Frozen citation fields, with current source metadata and a public summary only if none was saved. */
function citationMetadata(raw: StoredCitation, a: Availability | undefined) {
  return {
    summary: raw.summary ?? a?.summary ?? null,
    summaryEn: raw.summaryEn ?? a?.summaryEn ?? null,
    sourceName: String(a?.sourceName ?? raw.sourceName ?? raw.source?.name ?? ""),
    sourceUrl: String(raw.sourceUrl ?? raw.links?.original ?? ""),
    publishedAt: a?.publishedAt?.toISOString() ?? (raw.publishedAt ? new Date(raw.publishedAt).toISOString() : null),
  };
}

/** An introduction cannot keep quoting an unavailable entry after that entry leaves its section. */
function sectionSummary(section: NonNullable<StoredContent["themes"]>[number], avail: Map<string, Availability>): string | null {
  if ((section.storyRefs ?? []).some((e) => !stillPublic(e, avail))) return null;
  return typeof section.summary === "string" && section.summary ? section.summary : null;
}

function sectionSummaryEn(section: NonNullable<StoredContent["themes"]>[number], avail: Map<string, Availability>): string | null {
  if ((section.storyRefs ?? []).some((e) => !stillPublic(e, avail))) return null;
  return typeof section.summaryEn === "string" && section.summaryEn ? section.summaryEn : null;
}

function citationFrom(raw: StoredCitation, avail: Map<string, Availability>): ReportCitation {
  const id = raw.itemId ?? null;
  const a = id ? avail.get(id) : undefined;
  if (!stillPublic(raw, avail)) {
    // Withdrawn since: the reader sees a marked title; the summary and links are not sent at all.
    return {
      itemId: id, title: String(raw.title ?? ""), titleEn: raw.titleEn ?? null,
      summary: null, summaryEn: null, sourceName: "", sourceUrl: "", sourceIconUrl: null,
      firstParty: false, publishedAt: null, available: false,
    };
  }
  const iconSrcSet = a?.sourceIcon ? proxiedImageSet(a.sourceIcon, "avatar") : null;
  const metadata = citationMetadata(raw, a);
  const titleEn = raw.titleEn ?? a?.titleEn ?? (!isChineseSource({ language: a?.language, title: a?.originalTitle ?? raw.title, url: metadata.sourceUrl }) ? a?.originalTitle ?? null : null);
  return {
    itemId: id,
    title: String(raw.title ?? ""),
    titleEn,
    summary: metadata.summary,
    summaryEn: metadata.summaryEn,
    sourceLanguage: detectSourceLanguage({ language: a?.language, title: a?.originalTitle ?? raw.title, url: metadata.sourceUrl }),
    sourceName: publicSourceName(metadata.sourceName),
    sourceUrl: metadata.sourceUrl,
    sourceIconUrl: a?.sourceIcon ? proxiedImage(a.sourceIcon, "avatar") : null,
    ...(iconSrcSet ? { sourceIconSrcSet: iconSrcSet } : {}),
    firstParty: a?.firstParty ?? false,
    publishedAt: metadata.publishedAt,
    available: true,
    image: a?.image ?? null,
  };
}

/**
 * How many sources an issue cites: those of its entries still public and of what is listed under them, as
 * the database has them, else as the issue recorded them.
 */
function citedSources(content: StoredContent, kind: "daily" | "periodic", avail: Map<string, Availability>): number {
  const cited = entriesOf(content, kind).filter((e) => stillPublic(e, avail)).flatMap((e) => [e, ...(e.related ?? [])]);
  return new Set(cited.filter((e) => stillPublic(e, avail)).map((e) => (e.itemId ? avail.get(e.itemId)?.sourceId : undefined) ?? e.sourceId).filter(Boolean)).size;
}

/** How many of the event's other developments a daily entry lists under it. */
const LISTED_DEVELOPMENTS = 4;

/**
 * A cited entry with what a daily entry composed by rule adds: how many other sources reported the
 * event, the event's other developments listed under it (the first few, titles only), and the earlier
 * daily it follows.
 */
function entryCitation(raw: StoredCitation, avail: Map<string, Availability>): ReportCitation {
  const citation = citationFrom(raw, avail);
  if (!citation.available) return citation;
  const related: ReportCitation[] = (raw.related ?? []).slice(0, LISTED_DEVELOPMENTS).map((r) => ({ ...citationFrom(r, avail), summary: null }));
  const storyId = raw.itemId ? avail.get(raw.itemId)?.storyId : null;
  return {
    ...citation,
    ...(Number(raw.sources) > 1 ? { otherSources: Number(raw.sources) - 1, ...(storyId ? { storyId } : {}) } : {}),
    ...(related.length ? { related } : {}),
    ...(typeof raw.followUp === "string" ? { followUp: raw.followUp } : {}),
  };
}

const bigrams = (text: string) => {
  const chars = [...text.toLowerCase().replace(/[\s\p{P}]/gu, "")];
  return new Set(chars.slice(1).map((ch, i) => chars[i] + ch));
};

/**
 * The item a daily's front page leads with. Without an editors' lead it is the first highlight (else
 * the first story), as the page sets it. The editors' lead is written about one of the items, so it is
 * the item whose title shares most of the lead's character pairs, if most of them are shared; a lead
 * that matches no item clearly has none.
 */
export function leadItemOf<T extends { title: string; itemId: string | null; available?: boolean }>(leadTitle: string | undefined, highlights: T[], all: T[]): T | undefined {
  if (!leadTitle) return highlights.find((c) => c.available) ?? all.find((c) => c.available);
  const want = bigrams(leadTitle);
  if (want.size === 0) return undefined;
  let best: { c: T; share: number } | undefined;
  for (const c of all) {
    const have = bigrams(c.title);
    const share = [...want].filter((b) => have.has(b)).length / want.size;
    if (!best || share > best.share) best = { c, share };
  }
  return best && best.share >= 0.5 ? best.c : undefined;
}

/**
 * A picture for the front page's lead item: its own first sizeable image, else one from another public
 * report of the same event (first-hand first). Items shown as summaries only lend no pictures.
 */
async function leadCover(itemId: string): Promise<{ url: string; srcSet?: string; width: number | null; height: number | null } | null> {
  const [row] = await sql<{ m: { url: string; width?: number; height?: number } }[]>`
    SELECT img.m
    FROM publications p JOIN articles a ON a.id = p.article_id
    JOIN sources s ON s.id = p.source_id
    CROSS JOIN LATERAL (
      SELECT m FROM jsonb_array_elements(coalesce(a.media, '[]'::jsonb)) m
      WHERE m->>'kind' = 'image' AND coalesce((m->>'width')::numeric, 800) >= 480 LIMIT 1
    ) img
    WHERE (p.article_id = ${itemId} OR p.story_id = (SELECT story_id FROM publications WHERE article_id = ${itemId}))
      AND ${listedCondition(new Date())} AND ${FULL_BODY_CONDITION}
    ORDER BY (p.article_id = ${itemId}) DESC, p.first_party DESC, coalesce(p.score, 0) DESC, p.article_id
    LIMIT 1`;
  if (!row) return null;
  const url = proxiedImage(row.m.url, "full");
  if (!url) return null;
  const srcSet = proxiedImageSet(row.m.url, "hero");
  return { url, ...(srcSet ? { srcSet } : {}), width: typeof row.m.width === "number" ? row.m.width : null, height: typeof row.m.height === "number" ? row.m.height : null };
}

function readingMinutes(text: string): number {
  return Math.max(1, Math.round([...text].length / 450));
}

async function neighbors(kind: ReportKind, key: string): Promise<{ prev: string | null; next: string | null }> {
  const [row] = await sql<{ prev: string | null; next: string | null }[]>`
    SELECT (SELECT key FROM reports WHERE kind = ${kind} AND key < ${key} ORDER BY key DESC LIMIT 1) AS prev,
      (SELECT key FROM reports WHERE kind = ${kind} AND key > ${key} ORDER BY key ASC LIMIT 1) AS next`;
  return { prev: row?.prev ?? null, next: row?.next ?? null };
}

/** Whether each report an issue cites is still public: its entries, what is listed under them, its flashes. */
function issueAvailability(c: StoredContent): Promise<Map<string, Availability>> {
  const entries: StoredCitation[] = [
    ...(c.sections ?? []).flatMap((s) => s.items ?? []),
    ...(c.flashes ?? []),
    ...(c.themes ?? []).flatMap((t) => t.storyRefs ?? []),
    ...(c.picks ?? []),
  ];
  const rawItems = [...entries, ...entries.flatMap((e) => e.related ?? [])];
  return availability([...new Set(rawItems.map((i) => i.itemId).filter(Boolean))]);
}

/**
 * An issue's citations as its page shows them, and the one it leads with: the item it names (an issue composed
 * by rule records it), or the one standing in for it once withdrawn (issueLead); an earlier daily's written
 * lead matched by title; without a lead of its own, its first highlight still public, else its first entry.
 */
function issueAsShown(kind: ReportKind, c: StoredContent, avail: Map<string, Availability>) {
  const cite = (raw: StoredCitation) => entryCitation(raw, avail);
  const sections: ReportDetail["sections"] = kind === "daily"
    ? (c.sections ?? []).map((s) => ({ label: String(s.label), labelEn: s.labelEn ?? sectionEnOf(toSimplifiedZh(String(s.label))), summary: null, summaryEn: null, items: (s.items ?? []).map(cite) }))
    : (c.themes ?? []).map((t) => ({ label: String(t.heading), labelEn: t.headingEn ?? sectionEnOf(toSimplifiedZh(String(t.heading))), summary: sectionSummary(t, avail), summaryEn: sectionSummaryEn(t, avail), items: (t.storyRefs ?? []).map(cite) }));
  const all = sections.flatMap((s) => s.items);
  // A thin daily's highlights also name the reports it was filled with (picks), which never lead it.
  const highlightable = [...all, ...(c.picks ?? []).map(cite)];
  const highlightIds: string[] = c.highlights ?? [];
  const highlights = highlightIds.length
    ? highlightIds.map((id) => highlightable.find((x: ReportCitation) => x.itemId === id)).filter((x): x is ReportCitation => !!x)
    : all.slice(0, 3);
  const flashes: ReportCitation[] = (c.flashes ?? []).map(cite);
  const gone = goneIn(avail);
  const hasCitedLead = !!c.leadItemId || !!writtenLeadId(c, kind === "daily" ? "daily" : "periodic");
  const named = hasCitedLead ? issueLead(c, kind === "daily" ? "daily" : "periodic", gone) : null;
  const leadItem = hasCitedLead
    ? all.find((x) => x.itemId === named?.itemId)
    : kind === "daily" ? leadItemOf(c.lead?.title, highlights, all) : (highlights.find((x) => x.available) ?? all.find((x) => x.available));
  const leadItemId = (kind === "daily" || c.leadItemId) && leadItem?.available ? leadItem.itemId : null;
  return { sections, all, highlights, flashes, gone, hasCitedLead, named, leadItem, leadItemId };
}

export async function loadReport(kind: ReportKind, key: string): Promise<ReportDetail | null> {
  // Its number counts every issue of the kind up to it, as the index numbers them (reportIndexRows).
  const [r] = await sql<(Pick<ReportRow, "content" | "generated_at"> & { issue_number: number })[]>`
    SELECT r.content, r.generated_at, (SELECT count(*)::int FROM reports earlier WHERE earlier.kind = r.kind AND earlier.key <= r.key) AS issue_number
    FROM reports r WHERE r.kind = ${kind} AND r.key = ${key}`;
  if (!r) return null;
  const c = r.content;
  const avail = await issueAvailability(c);
  const { sections, all, highlights, flashes, gone, hasCitedLead, named, leadItem, leadItemId } = issueAsShown(kind, c, avail);
  const text = [c.lead?.leadParagraph ?? "", c.overview ?? "", ...all.flatMap((i: ReportCitation) => [`${i.title}${i.summary ?? ""}`, ...(i.related ?? []).map((r) => r.title)])].join("");
  const overview = kind === "daily" ? c.overview ?? null : periodOverview(c, kind, gone);
  const overviewEn = kind === "daily" ? c.overviewEn ?? null : periodOverviewEn(c, kind, gone, avail);
  // An earlier weekly's or monthly's picture is captioned with the item it comes from.
  const [{ prev, next }, picture] = await Promise.all([neighbors(kind, key), leadItem?.itemId && leadItem.available ? leadCover(leadItem.itemId) : null]);
  const cover = picture && leadItem ? {
    ...picture,
    caption: kind === "daily" || c.leadItemId ? null : toSimplifiedZh(leadItem.title),
    ...(kind === "daily" || c.leadItemId ? {} : leadItem.titleEn ? { captionEn: leadItem.titleEn } : {}),
  } : null;
  const headline = kind === "daily" ? null : periodicHeadline(c);
  const lead = hasCitedLead
    ? (named ? { title: named.title, leadParagraph: (kind === "daily" ? named.leadParagraph : overview) ?? "" } : null)
    : kind === "daily" ? (c.lead ? { title: c.lead.title, leadParagraph: c.lead.leadParagraph } : null)
      : c.lead ? { title: c.lead.title, leadParagraph: overview ?? "" } : (headline ? { title: headline, leadParagraph: overview ?? "" } : null);
  const leadTitleEn = hasCitedLead
    ? (named ? (named.titleEn ?? leadItem?.titleEn ?? null) : null)
    : kind === "daily"
      ? (c.lead?.titleEn ?? leadItem?.titleEn ?? null)
      : (c.lead?.titleEn ?? c.headlineEn ?? leadItem?.titleEn ?? null);
  const leadParagraphEn = hasCitedLead
    ? (named ? (kind === "daily" ? (named.leadParagraphEn ?? leadItem?.summaryEn ?? null) : overviewEn) : null)
    : kind === "daily"
      ? (c.lead?.leadParagraphEn ?? leadItem?.summaryEn ?? null)
      : (overviewEn ?? null);
  const title = kind === "daily" ? `${withSubject("日报")} · ${key}`
    : String((hasCitedLead && c.title === headline ? named?.title : c.title) ?? (kind === "weekly" ? `${SITE.name} 周报 · ${key}` : `${SITE.name} 月报 · ${key}`));
  const titleEn = kind === "daily" ? `${SITE.name} Daily · ${key}`
    : String((hasCitedLead && c.title === headline ? (named?.titleEn ?? leadItem?.titleEn) : c.titleEn) ?? (kind === "weekly" ? `${SITE.name} Weekly · ${key}` : `${SITE.name} Monthly · ${key}`));
  const shownLead = lead ? { title: toSimplifiedZh(lead.title), leadParagraph: toSimplifiedZh(lead.leadParagraph) } : null;
  const shownOverview = toSimplifiedZhNullable(overview);
  const shownSections = sections.map((s) => ({
    ...s,
    label: toSimplifiedZh(s.label),
    summary: toSimplifiedZhNullable(s.summary),
    items: s.items.map(simplifyCitationView),
  }));
  const shownHighlights = highlights.map(simplifyCitationView);
  const shownFlashes = flashes.map(simplifyCitationView);
  return {
    kind,
    key,
    issueNumber: r.issue_number,
    title: toSimplifiedZh(title),
    titleEn,
    generatedAt: r.generated_at.toISOString(),
    lead: shownLead,
    leadTitleEn,
    leadParagraphEn,
    leadItemId,
    overview: shownOverview,
    overviewEn,
    highlights: shownHighlights,
    sections: shownSections,
    flashes: shownFlashes,
    cover,
    metrics: {
      ...c.metrics,
      ...(c.metrics?.firstPartyEvents !== undefined ? { firstPartyEvents: all.filter((i) => i.firstParty).length } : {}),
      ...(c.metrics?.sourcesCount !== undefined ? { sourcesCount: citedSources(c, kind === "daily" ? "daily" : "periodic", avail) } : {}),
    },
    readingMinutes: readingMinutes(text),
    prev,
    next,
    // The texts the issue's page draws: its lead, overview and each section's summary and stories.
    mentions: await mentionsIn([shownLead?.leadParagraph, shownOverview, ...shownSections.flatMap((s) => [s.summary, ...s.items.map((i) => i.summary)])]),
  };
}

/**
 * The first daily whose page lists an article, as an entry, a flash, a development listed under an entry
 * still public or one of the highlights a thin issue was filled with, while the article itself is (an issue
 * strikes through what it no longer lists); `lead`: that issue leads with it. Both as the issue's page shows
 * them (issueAsShown).
 */
export async function firstDaily(itemId: string): Promise<{ key: string; lead: boolean } | null> {
  // Every daily citing it anywhere, oldest first. strict: in lax mode `.**` reaches every array member a second time.
  const issues = await sql<{ key: string; content: StoredContent }[]>`
    SELECT key, content FROM reports
    WHERE kind = 'daily' AND jsonb_path_exists(content, 'strict $.**.itemId ? (@ == $id)', jsonb_build_object('id', ${itemId}::text))
    ORDER BY key`;
  for (const { key, content } of issues) {
    const shown = issueAsShown("daily", content, await issueAvailability(content));
    const listed = [...shown.all.flatMap((e) => [e, ...(e.related ?? [])]), ...shown.flashes, ...shown.highlights];
    if (listed.some((c) => c.itemId === itemId && c.available)) return { key, lead: shown.leadItemId === itemId };
  }
  return null;
}

/**
 * The newest 400 issues of a kind with their withdrawn headline candidates. Every archive, navigation
 * and feed of that kind reads this; after one minute readers wait for its replacement so an expired
 * index cannot reintroduce a withdrawn headline into downstream caches.
 */
const INDEX_LIMIT = 400;
const indexes = new Map<ReportKind, Cached<{ rows: Awaited<ReturnType<typeof reportIndexRows>>; gone: Set<string> }>>();
export function reportIndex(kind: ReportKind) {
  let entry = indexes.get(kind);
  if (!entry) {
    entry = cached(async () => {
      const rows = await reportIndexRows(kind, INDEX_LIMIT);
      return { rows, gone: await unavailableHeadlineIds(rows, kind === "daily" ? "daily" : "periodic") };
    }, { freshMs: 60_000, maxStaleMs: 60_000 });
    indexes.set(kind, entry);
  }
  return entry.get();
}

export async function listReports(kind: ReportKind, limit = INDEX_LIMIT): Promise<ReportIndexEntry[]> {
  const index = await reportIndex(kind);
  const rows = index.rows.slice(0, limit);
  const shape = kind === "daily" ? "daily" : "periodic";
  const gone = index.gone;
  return rows.map((r) => {
    const lead = issueLead(r.content, shape, gone);
    return {
      key: r.key,
      issueNumber: r.issue_number,
      title: toSimplifiedZhNullable(lead?.title ?? null),
      titleEn: lead?.titleEn ?? null,
      count: entriesOf(r.content, shape).length,
    };
  });
}

// v1

const attribution = (url: string) => ({ name: SITE.name, url });

export async function v1Dailies(limit: number) {
  const index = await reportIndex("daily");
  const rows = index.rows.slice(0, limit);
  const gone = index.gone;
  const leads = await dailyLeads(rows, gone);
  const items = rows.map((r) => {
    const url = dailyUrl(r.key);
    const lead = leads.get(r.key);
    return {
      date: r.key,
      generatedAt: r.generated_at.toISOString(),
      leadTitle: toSimplifiedZhNullable(lead?.title ?? null),
      leadParagraph: toSimplifiedZhNullable(lead?.leadParagraph ?? null),
      links: { aihot: url },
      attribution: attribution(url),
    };
  });
  return { schemaVersion: 1 as const, count: items.length, items };
}

/**
 * What a daily entry adds for readers of the Agent answer, keyed by the entry's link: other sources,
 * the event's other developments (title and link on this site), and the earlier daily it follows.
 */
export interface DailyNote {
  otherSources: number;
  related: Array<{ title: string; link: string }>;
  followUp: string | null;
}

/** The v1 daily (its fields are only ever added to) and the notes the Agent answer adds to it. */
export async function dailyWithNotes(date: string | "latest") {
  const [r] = date === "latest"
    ? await sql<ReportRow[]>`SELECT kind, key, window_start, window_end, content, generated_at FROM reports WHERE kind = 'daily' ORDER BY key DESC LIMIT 1`
    : await sql<ReportRow[]>`SELECT kind, key, window_start, window_end, content, generated_at FROM reports WHERE kind = 'daily' AND key = ${date}`;
  if (!r) return null;
  const c = r.content;
  const items = (c.sections ?? []).flatMap((s) => s.items ?? []);
  const raw = [...items, ...(c.flashes ?? [])];
  const picks = c.picks ?? [];
  const avail = await availability([...new Set([...raw, ...raw.flatMap((i) => i.related ?? []), ...picks].map((i) => i.itemId).filter(Boolean))] as string[]);
  const ok = (i: StoredCitation) => !i.itemId || (avail.get(i.itemId)?.available ?? true);
  const metadata = (i: StoredCitation) => citationMetadata(i, avail.get(i.itemId));
  const links = (i: StoredCitation) => ({ aihot: i.itemId ? itemUrl(i.itemId) : null, original: metadata(i).sourceUrl });
  const url = dailyUrl(r.key);
  const lead = c.lead || c.leadItemId ? issueLead(c, "daily", goneIn(avail)) : null;
  // 今日看点 as the page lists them after the lead: the entries its highlights name and the reports a thin
  // issue was filled with (picks), else its first entries; withdrawn ones are left out, as everywhere in v1.
  const named: string[] = c.highlights?.length ? c.highlights : items.slice(0, 3).map((i) => i.itemId);
  const highlights = named.map((id) => [...items, ...picks].find((i) => i.itemId === id))
    .filter((i): i is StoredCitation => !!i && i.itemId !== lead?.itemId).slice(0, 3).filter(ok);
  const notes = new Map<string, DailyNote>();
  for (const i of raw.filter(ok)) {
    const related = (i.related ?? []).filter((x) => x.itemId && ok(x)).map((x) => ({ title: toSimplifiedZh(String(x.title)), link: itemUrl(x.itemId) }));
    const otherSources = Number(i.sources) > 1 ? Number(i.sources) - 1 : 0;
    if (otherSources || related.length || i.followUp) notes.set(links(i).aihot ?? links(i).original, { otherSources, related, followUp: i.followUp ?? null });
  }
  const body = {
    schemaVersion: 1 as const,
    report: {
      date: r.key,
      generatedAt: r.generated_at.toISOString(),
      windowStart: r.window_start.toISOString(),
      windowEnd: r.window_end.toISOString(),
      links: { aihot: url },
      attribution: attribution(url),
      lead: lead ? { title: toSimplifiedZh(lead.title), leadParagraph: toSimplifiedZh(lead.leadParagraph ?? "") } : null,
      sections: (c.sections ?? []).map((s) => ({
        label: toSimplifiedZh(String(s.label)),
        items: (s.items ?? []).filter(ok).map((i) => ({
          title: toSimplifiedZh(String(i.title)),
          summary: toSimplifiedZh(String(metadata(i).summary ?? "")),
          source: { name: metadata(i).sourceName },
          links: links(i),
          attribution: attribution(i.itemId ? itemUrl(i.itemId) : url),
        })),
      })),
      flashes: (c.flashes ?? []).filter(ok).map((i) => ({
        title: toSimplifiedZh(String(i.title)),
        source: { name: metadata(i).sourceName },
        links: links(i),
        publishedAt: metadata(i).publishedAt ?? r.generated_at.toISOString(),
        attribution: attribution(i.itemId ? itemUrl(i.itemId) : url),
      })),
      highlights: highlights.map((i) => ({
        title: toSimplifiedZh(String(i.title)),
        summary: toSimplifiedZh(String(metadata(i).summary ?? "")),
        source: { name: metadata(i).sourceName },
        links: links(i),
        attribution: attribution(i.itemId ? itemUrl(i.itemId) : url),
      })),
    },
  };
  return { body, notes };
}

export async function v1Daily(date: string | "latest") {
  return (await dailyWithNotes(date))?.body ?? null;
}

export interface FeedIssue {
  key: string;
  generatedAt: Date;
  headline: string | null;
  headlineEn?: string | null;
  /** A daily's lead paragraph; a weekly's or monthly's overview. */
  leadParagraph: string | null;
  leadParagraphEn?: string | null;
  sections: Array<{ label: string; labelEn?: string | null; items: Array<{ title: string; titleEn?: string | null; link: string }> }>;
}

/**
 * The newest issues of a kind for its RSS feed: headline, lead paragraph (a weekly's or monthly's
 * overview) and each section's entry titles with their links on this site, withdrawn ones left out.
 */
export async function feedIssues(kind: ReportKind, limit: number): Promise<FeedIssue[]> {
  const rows = kind === "daily"
    ? await sql<{ key: string; generated_at: Date; content: StoredContent }[]>`
      SELECT key, generated_at, jsonb_build_object(
        'lead', content->'lead', 'leadItemId', content->'leadItemId', 'highlights', content->'highlights',
        'sections', (SELECT coalesce(jsonb_agg(jsonb_build_object('label', s->'label', 'labelEn', s->'labelEn', 'items',
          (SELECT coalesce(jsonb_agg(jsonb_build_object('itemId', i->'itemId', 'title', i->'title', 'titleEn', i->'titleEn', 'summaryEn', i->'summaryEn') ORDER BY ord), '[]'::jsonb)
           FROM jsonb_array_elements(coalesce(s->'items', '[]'::jsonb)) WITH ORDINALITY AS e(i, ord))) ORDER BY sord), '[]'::jsonb)
          FROM jsonb_array_elements(coalesce(content->'sections', '[]'::jsonb)) WITH ORDINALITY AS x(s, sord))) AS content
      FROM reports WHERE kind = 'daily' ORDER BY key DESC LIMIT ${limit}`
    : await sql<{ key: string; generated_at: Date; content: StoredContent }[]>`
      SELECT key, generated_at, jsonb_build_object(
        'headline', content->'headline', 'headlineEn', content->'headlineEn', 'title', content->'title', 'titleEn', content->'titleEn',
        'overview', content->'overview', 'overviewEn', content->'overviewEn',
        'leadItemId', content->'leadItemId', 'highlights', content->'highlights',
        'themes', (SELECT coalesce(jsonb_agg(jsonb_build_object('heading', t->'heading', 'headingEn', t->'headingEn', 'storyRefs',
          (SELECT coalesce(jsonb_agg(jsonb_build_object('itemId', i->'itemId', 'title', i->'title', 'titleEn', i->'titleEn') ORDER BY ord), '[]'::jsonb)
           FROM jsonb_array_elements(coalesce(t->'storyRefs', '[]'::jsonb)) WITH ORDINALITY AS e(i, ord))) ORDER BY tord), '[]'::jsonb)
          FROM jsonb_array_elements(coalesce(content->'themes', '[]'::jsonb)) WITH ORDINALITY AS x(t, tord))) AS content
      FROM reports WHERE kind = ${kind} ORDER BY key DESC LIMIT ${limit}`;
  const shape = kind === "daily" ? "daily" : "periodic";
  const allIds = [...new Set(rows.flatMap((r) => entriesOf(r.content, shape).map((i) => i.itemId)).filter(Boolean))];
  const gone = await unavailableIds(allIds);
  const enRows = allIds.length
    ? await sql<{ id: string; title_en: string | null; summary_en: string | null }[]>`
      SELECT p.article_id AS id, p.title_en, p.summary_en FROM publications p WHERE p.article_id = ANY(${allIds}::text[])`
    : [];
  const enById = new Map(enRows.map((e) => [e.id, e]));
  const leads = kind === "daily" ? await dailyLeads(rows, gone) : null;
  return rows.map((r) => {
    const lead = leads ? leads.get(r.key) : issueLead(r.content, shape, gone);
    const leadEn = lead?.itemId ? enById.get(lead.itemId) : undefined;
    const content = r.content;
    const groups: Array<{ label: unknown; labelEn?: unknown; items?: StoredCitation[] }> = kind === "daily"
      ? (content.sections ?? []).map((s) => ({ label: s.label, labelEn: s.labelEn, items: s.items }))
      : (content.themes ?? []).map((t) => ({ label: t.heading, labelEn: t.headingEn, items: t.storyRefs }));
    return {
      key: r.key,
      generatedAt: r.generated_at,
      headline: toSimplifiedZhNullable(lead?.title ?? null),
      headlineEn: lead?.titleEn ?? leadEn?.title_en ?? null,
      leadParagraph: toSimplifiedZhNullable(kind === "daily" ? lead?.leadParagraph ?? null : periodOverview(content, kind, gone)),
      leadParagraphEn: kind === "daily"
        ? (lead?.leadParagraphEn ?? leadEn?.summary_en ?? null)
        : periodOverviewEn(content, kind, gone),
      sections: groups.map((g) => ({
        label: toSimplifiedZh(String(g.label)),
        labelEn: typeof g.labelEn === "string" && g.labelEn ? g.labelEn : sectionEnOf(toSimplifiedZh(String(g.label))),
        items: (g.items ?? []).filter((i) => i.itemId && !gone.has(i.itemId)).map((i) => ({
          title: toSimplifiedZh(String(i.title)),
          titleEn: i.titleEn ?? enById.get(i.itemId)?.title_en ?? null,
          link: itemUrl(i.itemId),
        })),
      })).filter((s) => s.items.length > 0),
    };
  });
}

// v1 weeklies and monthlies

export type PeriodKind = "weekly" | "monthly";

/** A weekly's or monthly's own key and calendar days: { week, periodStart, periodEnd } or { month, … }. */
function periodOf(kind: PeriodKind, key: string) {
  const range = kind === "weekly" ? isoWeekRange(key) : monthRange(key);
  return { ...(kind === "weekly" ? { week: key } : { month: key }), periodStart: range?.start ?? null, periodEnd: range?.end ?? null };
}

/** Whether a weekly or monthly key is a real ISO week (2026-W39) or calendar month (2026-09). */
export function isPeriodKey(kind: PeriodKind, key: string): boolean {
  return (kind === "weekly" ? isoWeekRange(key) : monthRange(key)) !== null;
}

/** The v1 index of weeklies or monthlies, newest first: key, days, headline and link. */
export async function v1Periods(kind: PeriodKind, limit: number) {
  const index = await reportIndex(kind);
  const items = index.rows.slice(0, limit).map((r) => {
    const url = periodUrl(kind, r.key);
    return {
      ...periodOf(kind, r.key),
      generatedAt: r.generated_at.toISOString(),
      headline: toSimplifiedZhNullable(issueLead(r.content, "periodic", index.gone)?.title ?? null),
      links: { aihot: url },
      attribution: attribution(url),
    };
  });
  return { schemaVersion: 1 as const, count: items.length, items };
}

/**
 * A weekly or monthly in v1: its headline, overview and sections, each with its introduction and the
 * items it carries in order. Withdrawn items are left out; source names are as stored, like the daily's.
 */
export async function v1Period(kind: PeriodKind, key: string | "latest") {
  const [r] = key === "latest"
    ? await sql<ReportRow[]>`SELECT kind, key, window_start, window_end, content, generated_at FROM reports WHERE kind = ${kind} ORDER BY key DESC LIMIT 1`
    : await sql<ReportRow[]>`SELECT kind, key, window_start, window_end, content, generated_at FROM reports WHERE kind = ${kind} AND key = ${key}`;
  if (!r) return null;
  const c = r.content;
  const raw: StoredCitation[] = (c.themes ?? []).flatMap((t) => t.storyRefs ?? []);
  const avail = await availability([...new Set(raw.map((i) => i.itemId).filter(Boolean))] as string[]);
  const ok = (i: StoredCitation) => !i.itemId || (avail.get(i.itemId)?.available ?? true);
  const gone = goneIn(avail);
  const url = periodUrl(kind, r.key);
  return {
    schemaVersion: 1 as const,
    report: {
      ...periodOf(kind, r.key),
      generatedAt: r.generated_at.toISOString(),
      windowStart: r.window_start.toISOString(),
      windowEnd: r.window_end.toISOString(),
      links: { aihot: url },
      attribution: attribution(url),
      headline: toSimplifiedZhNullable(issueLead(c, "periodic", gone)?.title ?? null),
      overview: toSimplifiedZhNullable(periodOverview(c, kind, gone)),
      sections: (c.themes ?? []).map((t) => ({
        label: toSimplifiedZh(String(t.heading)),
        summary: toSimplifiedZhNullable(sectionSummary(t, avail)),
        items: (t.storyRefs ?? []).filter(ok).map((i) => {
          const metadata = citationMetadata(i, avail.get(i.itemId));
          return {
            title: toSimplifiedZh(String(i.title)),
            summary: toSimplifiedZh(String(metadata.summary ?? "")),
            source: { name: metadata.sourceName },
            links: { aihot: i.itemId ? itemUrl(i.itemId) : null, original: metadata.sourceUrl },
            publishedAt: metadata.publishedAt,
            attribution: attribution(i.itemId ? itemUrl(i.itemId) : url),
          };
        }),
      })).filter((s: { items: unknown[] }) => s.items.length > 0),
    },
  };
}

export { siteUrl };

export function reportNavigation(kind: ReportKind, index: ReportIndexEntry[], key: string): ReportNavigationEntry[] {
  const at = index.findIndex((e) => e.key === key);
  return index.map((entry, n) => ({
    key: entry.key,
    issueNumber: entry.issueNumber,
    ...(kind !== "daily" || entry.key.slice(0, 7) === key.slice(0, 7) || n < 3 || Math.abs(n - at) <= 1
      ? { title: entry.title, ...(entry.titleEn ? { titleEn: entry.titleEn } : {}) }
      : {}),
  }));
}

export async function loadReportNavigation(kind: ReportKind, key: string) {
  return reportNavigation(kind, await listReports(kind), key);
}

export async function loadReportMonth(kind: ReportKind, month: string) {
  return (await listReports(kind)).filter((e) => e.key.startsWith(month)).map(({ key, issueNumber, title, titleEn }) => ({
    key,
    issueNumber,
    title,
    ...(titleEn ? { titleEn } : {}),
  }));
}
