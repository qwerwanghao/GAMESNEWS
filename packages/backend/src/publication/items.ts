// Public read layer, item level. Every exit (site API, v1, RSS, MCP, sitemap) reads
// items through these columns and views; which rows are public is decided by scope.ts.
import { CATEGORY_KEYS, toPublicApiCategory, type CategoryKey, type ChannelKey, type PlatformKey, type PublicApiCategoryKey, type SectionKey } from "@aihot/contracts/taxonomy";
import { HARDWARE_EXCLUDE_PATTERN, HARDWARE_TITLE_PATTERN, isHardwareReport } from "@aihot/industry/discovery";
import { isHardwarePlatformKey, platformHostPattern, platformRules } from "@aihot/industry/platforms";
import { isSectionKey, sectionRule } from "@aihot/industry/sections";
import { STORY_INDEX_MIN_REPORTS, type FeedItemSummary, type ItemSummary, type MediaView, type XPostView } from "@aihot/contracts/site";
import { POLICY } from "@aihot/site";
import { sql, type Db } from "../db.ts";
import { isChineseText } from "../lib/text.ts";
import { isEmptyOrLinkOnly, withXArticle } from "../content/posts.ts";
import { proxiedImage, proxiedImageSet } from "../media/imgproxy.ts";
import type { StoredMedia } from "../media/stored.ts";
import { sourceOwnsPost } from "../sources/account.ts";
import { displayTags, publicSourceName } from "./rules.ts";
import { foldableSelectionCondition, seatedCondition, storyReportCondition } from "./scope.ts";
import { imageView, type ImageSource } from "./images.ts";

export interface ItemRow {
  id: string;
  title: string;
  original_title: string | null;
  summary: string | null;
  reason: string | null;
  category: string | null;
  tags: string[];
  score: number | null;
  selected: boolean;
  channel: "news" | "x";
  url: string;
  published_at: Date | null;
  discovered_at: Date;
  timeline_at: Date;
  /** Holds its fact's selected seat (publish.ts settleSeats). */
  seat: boolean;
  visibility: string;
  body_mode: "full" | "summary";
  indexable: boolean;
  fact_id: number | null;
  source_name: string;
  /** Participation mode of the source now (editorial, hot_signal, isolated). */
  source_mode: string;
  x_post: Record<string, any> | null;
  /** Saved long article, projected only where the publication allows full text; lists leave out its page HTML. */
  x_article: { title?: string; text?: string; html?: string | null } | null;
  /** Current source icon only when that account is this post's author. */
  author_avatar_url?: string | null;
  author: string | null;
  language: string | null;
  story_public_id: string | null;
  story_title: string | null;
  zh_text: string | null;
  /** Chinese translation of the post an X post quotes. */
  quoted_zh: string | null;
  card_image?: ImageSource | null;
}

/** A licence restriction applies at read time, even while the worker rebuilds the projection. */
export const FULL_BODY_CONDITION = sql`p.body_mode = 'full' AND s.site_fulltext`;

/** Columns every item listing selects. Internal judgement details never leave this layer. */
export const ITEM_COLUMNS = sql`
  p.article_id AS id, p.title, p.original_title, p.summary, p.reason, p.category, p.tags, p.score,
  p.selected, p.seat, p.channel, p.url, p.published_at, p.discovered_at, p.timeline_at, p.visibility,
  CASE WHEN ${FULL_BODY_CONDITION} THEN 'full' ELSE 'summary' END AS body_mode,
  p.indexable, p.fact_id, s.name AS source_name, s.participation_mode AS source_mode,
  a.x_post, CASE WHEN ${FULL_BODY_CONDITION} THEN a.x_article - 'html' END AS x_article, a.author, a.language, a.card_image,
  CASE WHEN s.kind = 'x_search' AND ${sourceOwnsPost(sql`s.config`, sql`a.x_post->>'handle'`)} THEN s.icon_url END AS author_avatar_url,
  st.public_id::text AS story_public_id, st.title AS story_title,
  CASE WHEN p.channel = 'x' THEN tr.body_text END AS zh_text, qt.text_zh AS quoted_zh`;

/** Public API listings never render article bodies, X media or story metadata. */
export type ApiItemRow = Pick<ItemRow, "id" | "title" | "original_title" | "summary" | "source_name" | "url" | "published_at" | "discovered_at" | "category" | "score" | "selected" | "reason">;
/** `selected` is the machine meaning: the report holds its fact's selected seat (scope.ts seatedCondition). */
export const API_ITEM_COLUMNS = sql`
  p.article_id AS id, p.title, p.original_title, p.summary, s.name AS source_name, p.url,
  p.published_at, p.discovered_at, p.category, p.score, (p.selected AND p.seat) AS selected, p.reason`;
export const API_ITEM_FROM = sql`FROM publications p JOIN sources s ON s.id = p.source_id`;

/** A translation of an older revision is left out: the original changed after it (the worker translates it again). */
export const ITEM_FROM = sql`
  FROM publications p
  JOIN sources s ON s.id = p.source_id
  JOIN articles a ON a.id = p.article_id
  LEFT JOIN stories st ON st.id = p.story_id AND st.merged_into IS NULL
  LEFT JOIN translations tr ON tr.article_id = p.article_id AND tr.lang = 'zh' AND tr.revision >= a.revision
  LEFT JOIN quote_translations qt ON p.channel = 'x' AND qt.tweet_id = substring(a.x_post->'quoted'->>'url' from '/status/([0-9]+)')`;

export function channelCondition(channel: ChannelKey | null | undefined) {
  if (!channel || channel === "all") return sql``;
  if (channel === "firstParty") return sql`AND p.source_id IN (SELECT id FROM sources WHERE tier = 'T1')`;
  return sql`AND p.channel = ${channel}`;
}

/** The website's filter: one of its own categories. */
export function categoryCondition(category: CategoryKey | null | undefined) {
  if (!category) return sql``;
  return sql`AND p.category = ${category}`;
}

/** The public API's, RSS's and MCP's filter: every category the site publishes as this one (PUBLIC_CATEGORIES). */
export function publicCategoryCondition(category: PublicApiCategoryKey | null | undefined) {
  if (!category) return sql``;
  return sql`AND p.category IN ${sql(CATEGORY_KEYS.filter((k) => toPublicApiCategory(k) === category))}`;
}

export function tagCondition(tag: string | null | undefined) {
  if (!tag) return sql``;
  if (tag === "游戏硬件") return sql`AND (p.tags @> ${[tag]}::text[] OR (p.title ~* ${HARDWARE_TITLE_PATTERN} AND p.title !~* ${HARDWARE_EXCLUDE_PATTERN}))`;
  return sql`AND p.tags @> ${[tag]}::text[]`;
}

type Cond = ReturnType<typeof sql>;

function orSql(parts: Cond[]): Cond {
  return parts.length ? parts.reduce<Cond>((acc, part) => sql`${acc} OR (${part})`, sql`FALSE`) : sql`FALSE`;
}

/** The website's one-level section filter: mutually exclusive buckets over editorial categories. */
export function sectionCondition(section: SectionKey | null | undefined) {
  if (!section || !isSectionKey(section)) return sql``;
  return sql`AND p.category IN ${sql([...sectionRule(section).categories])}`;
}

/** 按平台找：组是子平台的并集；标签、标题和原文域名任一命中即可，排他词与硬件栏目作用域一并判断。 */
export function platformCondition(platform: PlatformKey | null | undefined) {
  if (!platform) return sql``;
  const parts = platformRules(platform).map((rule): Cond => {
    const any: Cond[] = [];
    if (rule.tags?.length) any.push(sql`p.tags && ${[...rule.tags]}::text[]`);
    if (rule.title) any.push(sql`p.title ~* ${rule.title}`);
    if (rule.hosts?.length) any.push(sql`p.url ~* ${platformHostPattern(rule.hosts)}`);
    let cond = orSql(any);
    if (rule.excludeTitle) cond = sql`(${cond}) AND p.title !~* ${rule.excludeTitle}`;
    if (rule.scopeExcludeTitle) {
      const rescue: Cond[] = [];
      if (rule.scopeRescueTitle) {
        rescue.push(
          rule.scopeRescueExcludeTitle
            ? sql`(p.title ~* ${rule.scopeRescueTitle} AND p.title !~* ${rule.scopeRescueExcludeTitle})`
            : sql`p.title ~* ${rule.scopeRescueTitle}`,
        );
      }
      if (rule.scopeRescueSummary) {
        rescue.push(
          rule.scopeRescueExcludeSummary
            ? sql`(p.summary IS NOT NULL AND p.summary ~* ${rule.scopeRescueSummary} AND p.summary !~* ${rule.scopeRescueExcludeSummary})`
            : sql`(p.summary IS NOT NULL AND p.summary ~* ${rule.scopeRescueSummary})`,
        );
      }
      const notScopedOut = rescue.length
        ? sql`(p.title !~* ${rule.scopeExcludeTitle} OR ${orSql(rescue)})`
        : sql`p.title !~* ${rule.scopeExcludeTitle}`;
      cond = sql`(${cond}) AND ${notScopedOut}`;
    }
    return cond;
  });
  const matchedPlatform = orSql(parts);
  if (!isHardwarePlatformKey(platform)) return sql`AND (${matchedPlatform})`;
  return sql`AND p.category IN ${sql([...sectionRule("platform").categories])} AND (${matchedPlatform})`;
}

function mediaView(m: StoredMedia, mode: "card" | "thumb" | "full" = "thumb", responsive = false): MediaView | null {
  const url = proxiedImage(m.url, mode);
  if (!url) return null;
  const srcSet = responsive ? proxiedImageSet(m.poster ?? m.url, mode === "full" ? "body" : "card") : null;
  return {
    kind: m.kind === "video" ? "video" : "image",
    url,
    ...(responsive && mode !== "full" ? { fullUrl: proxiedImage(m.url, "full")! } : {}),
    ...(srcSet ? { srcSet } : {}),
    width: typeof m.width === "number" ? m.width : null,
    height: typeof m.height === "number" ? m.height : null,
    alt: m.alt ?? null,
    poster: m.poster ? proxiedImage(m.poster, mode === "card" ? "card" : "thumb") : null,
  };
}

export function xView(row: Pick<ItemRow, "x_post" | "zh_text"> & Partial<Pick<ItemRow, "quoted_zh" | "author_avatar_url" | "x_article">>, compact = false, responsive = compact): XPostView | null {
  const x = withXArticle(row.x_post, row.x_article ?? null);
  if (!x) return null;
  const quoted = x.quoted && typeof x.quoted === "object"
    ? {
      authorName: String(x.quoted.authorName ?? ""), handle: String(x.quoted.handle ?? ""), text: String(x.quoted.text ?? ""), url: String(x.quoted.url ?? ""),
      translation: !isEmptyOrLinkOnly(String(x.quoted.text ?? "")) && row.quoted_zh && row.quoted_zh.trim() !== String(x.quoted.text ?? "").trim() ? row.quoted_zh : null,
    }
    : null;
  const media = ((x.media ?? []) as StoredMedia[])
    .map((raw) => ({ raw, view: mediaView(raw, compact || !responsive ? "thumb" : "full", responsive) }))
    .filter((entry): entry is { raw: StoredMedia; view: MediaView } => entry.view !== null);
  const avatarUrl = row.author_avatar_url ?? x.avatarUrl;
  const avatarSrcSet = responsive ? proxiedImageSet(avatarUrl, "avatar") : null;
  return {
    authorName: String(x.authorName ?? x.handle ?? ""),
    handle: String(x.handle ?? ""),
    avatarUrl: proxiedImage(avatarUrl, "avatar"),
    ...(avatarSrcSet ? { avatarSrcSet } : {}),
    text: String(x.text ?? ""),
    // Stored X translations cover the post alone. Never label that introduction as the whole long article.
    translation: !row.x_article?.text && !isEmptyOrLinkOnly(String(x.text ?? "")) && row.zh_text && row.zh_text.trim() !== String(x.text ?? "").trim() ? row.zh_text : null,
    quoted,
    article: !!row.x_article?.text,
    // A multi-image list grid is 112 CSS px wide; one image can be 240 px. Keep 3x pixels for both.
    // Detail retains full media for the lightbox; srcSet bounds the displayed image.
    media: media.map(({ raw, view }) => compact && media.length > 1 ? mediaView(raw, "card", responsive)! : view),
  };
}

/**
 * Whether pages show an X post's own text and media. A site that counts them as full text shows them
 * only where the source allows full text, as it does an article's body.
 */
export function showsPost(row: { channel: string; body_mode: string }): boolean {
  return row.channel === "x" && (!POLICY.xPostIsFullText || row.body_mode === "full");
}

/** A page's own text shorter than this is one standard post's worth (280 characters) or less. */
export const THIN_PAGE_CHARS = 300;

/**
 * A thin article page, over ITEM_FROM: its own text, as the page shows it (the post with its long article
 * where pages show posts, else the full text), runs under THIN_PAGE_CHARS, so the page says no more than its
 * summary (about 150 characters) already does. Google is asked not to index such a page (googlebot noindex)
 * and the sitemap leaves it out, so Google's fetches go to events, reports and full articles. Every other
 * engine indexes it as `indexable` says, and change notifications keep it. A page an editor marked for
 * indexing is never thin. Counted on the article itself, never its translation, so a translation arriving
 * later does not flip the decision.
 */
export function thinPageCondition() {
  const post = POLICY.xPostIsFullText ? sql`p.channel = 'x' AND ${FULL_BODY_CONDITION}` : sql`p.channel = 'x'`;
  return sql`(p.seo_indexed_at IS NULL AND CASE
    WHEN ${post} THEN char_length(CASE WHEN a.x_post IS NULL THEN coalesce(a.body_text, '') ELSE coalesce(a.x_post->>'text', '') END)
      + CASE WHEN ${FULL_BODY_CONDITION} THEN char_length(coalesce(a.x_article->>'text', '')) ELSE 0 END
    WHEN ${FULL_BODY_CONDITION} AND a.body_html IS NOT NULL THEN char_length(coalesce(a.body_text, ''))
    ELSE 0 END < ${THIN_PAGE_CHARS})`;
}

/**
 * The article's own event (`st`, over ITEM_FROM) gathers STORY_INDEX_MIN_REPORTS public reports or more, so the
 * event page stands for them in search. As with a thin page, Google is asked not to index the article
 * (googlebot noindex) and the sitemap leaves it out; every other engine indexes it as `indexable` says, and
 * change notifications keep it. A page an editor marked for indexing stays. The reports are counted as the
 * event page counts them; inside the count, `p` and `s` are the event's reports, not the article.
 */
export function eventPageCondition(now: Date) {
  return sql`(p.seo_indexed_at IS NULL AND st.id IS NOT NULL AND (
    SELECT count(DISTINCT p.article_id) FROM facts f JOIN fact_articles fa ON fa.fact_id = f.id
    JOIN publications p ON p.article_id = fa.article_id JOIN sources s ON s.id = p.source_id
    WHERE f.story_id = st.id AND ${storyReportCondition(now)}) >= ${STORY_INDEX_MIN_REPORTS})`;
}

/** The shared public article; its X post is added as each answer shows it. */
export function toItemSummary(row: ItemRow): ItemSummary {
  return {
    id: row.id,
    title: row.title,
    originalTitle: row.original_title,
    summary: row.summary,
    reason: row.selected ? row.reason : null,
    source: { name: publicSourceName(row.source_name) },
    links: { original: row.url },
    publishedAt: row.published_at?.toISOString() ?? null,
    discoveredAt: row.discovered_at.toISOString(),
    timelineAt: row.timeline_at.toISOString(),
    category: (row.category as CategoryKey | null) ?? null,
    // A hardware report is not an esports story, even when the model tagged it as one.
    tags: isHardwareReport(row.title, row.tags) ? displayTags(row.tags).filter((t) => t !== "电竞") : displayTags(row.tags),
    score: row.score === null ? null : Math.round(Number(row.score)),
    selected: row.selected,
    channel: row.channel,
    story: row.story_public_id ? { publicId: row.story_public_id, title: row.story_title ?? "" } : null,
    image: imageView(row.card_image, row.url),
  };
}

/** Project the shared public article into the exact fields a site card renders. */
export function toFeedItemSummary(row: ItemRow): FeedItemSummary {
  const item = toItemSummary(row);
  const x = showsPost(row) ? xView(row, true) : null;
  return {
    id: item.id, title: item.title, summary: item.summary ?? (x?.text || null), reason: item.reason,
    source: item.source, publishedAt: item.publishedAt, timelineAt: item.timelineAt,
    category: item.category, tags: item.tags, score: item.score, selected: item.selected, channel: item.channel,
    image: item.image,
    x: x ? {
      authorName: x.authorName, handle: x.handle, avatarUrl: x.avatarUrl,
      ...(x.avatarSrcSet ? { avatarSrcSet: x.avatarSrcSet } : {}), media: x.media, article: x.article,
      quoted: x.quoted ? { authorName: x.quoted.authorName, handle: x.quoted.handle, text: x.quoted.text, translation: x.quoted.translation } : null,
    } : null,
  };
}

/**
 * Every exit uses the same language decision as writing and translation.
 */
export function isChineseBody(a: { language?: string | null; body_text?: string | null }): boolean {
  return isChineseText(a.body_text ?? "", a.language);
}

/** The complete Chinese translation an export (Markdown, full RSS) carries; a page also shows a partial one. */
export function exportTranslation(a: { language?: string | null; body_text?: string | null; tr_html?: string | null; tr_complete?: boolean | null }): string | null {
  return !isChineseBody(a) && a.tr_html && a.tr_complete ? a.tr_html : null;
}

/**
 * For listed rows that are selected but yield their fact's seat: the report holding it, by row id.
 * (The home timeline folds these into reading groups; flat lists say which report stands for them.)
 */
export async function seatHolders(rows: ItemRow[], now: Date, db: Db = sql): Promise<Map<string, { id: string; title: string }>> {
  const yielding = rows.filter((r) => r.selected && !r.seat && r.fact_id !== null);
  if (!yielding.length) return new Map();
  const holders = await db<{ fact_id: number; id: string; title: string }[]>`
    SELECT p.fact_id, p.article_id AS id, p.title FROM publications p
    WHERE p.fact_id IN ${db([...new Set(yielding.map((r) => r.fact_id!))])} AND ${seatedCondition(now)} AND ${foldableSelectionCondition()}`;
  const byFact = new Map(holders.map((h) => [Number(h.fact_id), { id: h.id, title: h.title }]));
  return new Map(yielding.flatMap((r) => (byFact.has(Number(r.fact_id)) ? [[r.id, byFact.get(Number(r.fact_id))!] as const] : [])));
}
