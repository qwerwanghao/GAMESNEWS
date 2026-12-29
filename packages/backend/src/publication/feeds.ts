// RSS feeds. GUID = article id (isPermaLink=false), <link> = the site's page, pubDate = source
// publication time (none when it is unknown). Summary feeds never carry content:encoded; full feeds
// inline bodies only for sources that explicitly allow redistribution. Titles come from the site's
// name and categories.
import { DEFAULT_LANG, isChineseSource, pickLocalized, type SiteLang } from "@gamesnews/contracts/locale";
import { feedCategoryLabel, PUBLIC_API_CATEGORY_KEYS, toPublicApiCategory, type PublicApiCategoryKey } from "@gamesnews/contracts/taxonomy";
import { EDITION_TIMES, EDITION_WHEN, FEED_COPY, REPORTS, SITE, subjectAfter } from "@gamesnews/site";
import { config } from "../config.ts";
import { sql } from "../db.ts";
import { escapeXml, isChineseText, stripTags } from "../lib/text.ts";
import { toSimplifiedZh, toSimplifiedZhHtml, toSimplifiedZhNullable } from "../lib/zh-simplified.ts";
import { proxyBodyImages } from "../media/imgproxy.ts";
import { withCover, type Cover } from "../content/cover.ts";
import { feedIssues, type FeedIssue, type ReportKind } from "./reports.ts";
import { textToHtml } from "../content/sanitize.ts";
import { X_ARTICLE_LINK, xArticleBody } from "../content/posts.ts";
import { publicCategoryCondition, exportTranslation, FULL_BODY_CONDITION, xView, type ItemRow } from "./items.ts";
import { publicSourceName } from "./rules.ts";
import { SELECTION } from "@gamesnews/industry/selection";
import { browsedCondition, seatedCondition } from "./scope.ts";
import { dailyUrl, itemUrl, periodUrl, siteUrl } from "./links.ts";

interface FeedMeta {
  id: string;
  path: string;
  title: string;
  description: string;
  homePath: string;
  pollHintMinutes: number;
  edgeCacheSeconds: number;
}

const CACHE = { edgeCacheSeconds: 300 };

/** What the all feed leaves out: what the site names (FEED_COPY), then what the engine always leaves out. */
const LEFT_OUT = [...FEED_COPY.allLeavesOut, "未审内容", "低相关条目", `${SELECTION.browseFloor} 分以下条目`, "已合并重复条目"];

const FEEDS_ZH: FeedMeta[] = [
  { id: "selected", path: "/feed/zh.xml", title: `${SITE.name} — 精选`, description: `最新 50 条 ${SITE.name} 精选摘要，保留标题、站内阅读与原文入口；需要阅读器内全文可改订 /feed/zh/full.xml。`, homePath: "/", pollHintMinutes: 30, ...CACHE },
  { id: "selected-full", path: "/feed/zh/full.xml", title: `${SITE.name} — 精选全文`, description: "与精选摘要相同的最新 50 条；仅对明确允许再分发的来源内联正文，其余仍提供摘要和阅读入口。", homePath: "/", pollHintMinutes: 30, ...CACHE },
  { id: "all", path: "/feed/zh/all.xml", title: `${SITE.name} — ${subjectAfter("全部", "动态")}`, description: `最近 7 天公开动态，按真实发布时间倒序；不含${LEFT_OUT.slice(0, -1).join("、")}和${LEFT_OUT.at(-1)}。`, homePath: "/all", pollHintMinutes: 30, ...CACHE },
  { id: "daily", path: "/feed/zh/daily.xml", title: `${SITE.name} 日报`, description: `${SITE.name} ${EDITION_WHEN.daily}（北京时间）发布的精编日报，保留最近 30 期。`, homePath: "/daily", pollHintMinutes: 30, ...CACHE },
  { id: "weekly", path: "/feed/zh/weekly.xml", title: `${SITE.name} 周报`, description: `${SITE.name} ${EDITION_WHEN.weekly}（北京时间）发布的周报：从上周每天的日报里选出的${REPORTS.entry.noun}，按栏目分好，附总述；保留最近 12 期。`, homePath: "/weekly", pollHintMinutes: 180, ...CACHE },
  { id: "monthly", path: "/feed/zh/monthly.xml", title: `${SITE.name} 月报`, description: `${SITE.name} ${EDITION_WHEN.monthly}（北京时间）发布的月报：从上个月每天的日报里选出的${REPORTS.entry.noun}，按栏目分好，附总述；保留最近 12 期。`, homePath: "/monthly", pollHintMinutes: 360, ...CACHE },
];

const FEEDS_EN: FeedMeta[] = [
  { id: "selected", path: "/feed.xml", title: `${SITE.name} — Top Picks`, description: `Latest 50 curated gaming stories from ${SITE.name} with links to the site and original sources; subscribe to /feed/full.xml for full text where licensed.`, homePath: "/", pollHintMinutes: 30, ...CACHE },
  { id: "selected-full", path: "/feed/full.xml", title: `${SITE.name} — Top Picks (Full Text)`, description: "Same latest 50 curated stories with inline full text for sources that explicitly allow redistribution.", homePath: "/", pollHintMinutes: 30, ...CACHE },
  { id: "all", path: "/feed/all.xml", title: `${SITE.name} — All Gaming News`, description: "Public gaming updates from the past 7 days in chronological order, excluding off-topic, low-relevance, and merged duplicate items.", homePath: "/all", pollHintMinutes: 30, ...CACHE },
  { id: "daily", path: "/feed/daily.xml", title: `${SITE.name} Daily Digest`, description: `Curated daily gaming digest published at ${EDITION_TIMES.daily} UTC+8, keeping the latest 30 issues.`, homePath: "/daily", pollHintMinutes: 30, ...CACHE },
  { id: "weekly", path: "/feed/weekly.xml", title: `${SITE.name} Weekly Roundup`, description: `Weekly gaming roundup published Mondays at ${EDITION_TIMES.weekly} UTC+8 from the past week's daily digests, keeping the latest 12 issues.`, homePath: "/weekly", pollHintMinutes: 180, ...CACHE },
  { id: "monthly", path: "/feed/monthly.xml", title: `${SITE.name} Monthly Recap`, description: `Monthly gaming recap published on the 1st at ${EDITION_TIMES.monthly} UTC+8, keeping the latest 12 issues.`, homePath: "/monthly", pollHintMinutes: 360, ...CACHE },
];

/** A feed by its id; a category feed shares the poll hint and caching of the feed it narrows. */
export function feedMeta(id: ItemFeedKind | ReportKind, lang: SiteLang = DEFAULT_LANG): FeedMeta {
  const list = lang === "zh" ? FEEDS_ZH : FEEDS_EN;
  return list.find((f) => f.id === id)!;
}

export function feedCacheControl(id: ItemFeedKind | ReportKind): string {
  const m = feedMeta(id);
  return `public, max-age=${m.edgeCacheSeconds}, s-maxage=${m.edgeCacheSeconds}, must-revalidate`;
}

/** RSS <author> needs an address: a no-reply one on the site's own domain. */
const AUTHOR = `noreply@${new URL(config.siteUrl).hostname}`;

function cdata(s: string): string {
  return `<![CDATA[${s.replace(/]]>/g, "]]]]><![CDATA[>").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")}]]>`;
}

function rfc822(d: Date): string {
  return d.toUTCString();
}

function channel(
  meta: { title: string; description: string; homePath: string; selfPath: string; ttl: number; lang: SiteLang },
  items: string[],
): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>${escapeXml(meta.title)}</title>
    <link>${escapeXml(siteUrl(meta.homePath))}</link>
    <description>${escapeXml(meta.description)}</description>
    <language>${meta.lang === "en" ? "en" : "zh-CN"}</language>
    <atom:link href="${escapeXml(siteUrl(meta.selfPath))}" rel="self" type="application/rss+xml" />
    <ttl>${meta.ttl}</ttl>
    <generator>${escapeXml(`${SITE.name} (${siteUrl("/agent")})`)}</generator>
${items.join("\n")}
  </channel>
</rss>
`;
}

type FeedRow = Pick<ItemRow, "id" | "title" | "title_en" | "original_title" | "summary" | "summary_en" | "url" | "category" | "published_at" | "source_name"> &
  Partial<Pick<ItemRow, "channel" | "x_post" | "x_article" | "zh_text" | "quoted_zh" | "language"> & {
    syndicate: boolean; body_text: string | null; body_html: string | null; cover: Cover | null; tr_html: string | null; tr_complete: boolean | null;
  }>;

/** Readers keep feed items for days: body images in full RSS are signed for a week, not a day. */
const FEED_IMAGE_SECONDS = 7 * 86400;

const KANA_OR_HANGUL_RE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

function isChineseFragment(text: string, declaredLang?: string | null): boolean {
  const clean = text.trim();
  if (!clean || KANA_OR_HANGUL_RE.test(clean)) return false;
  return isChineseText(clean, declaredLang);
}

/**
 * The body a full feed carries: in Chinese for `"zh"` (translation when available), or the original
 * article/post text for `"en"` (falling back to available body/translation). Ends with an attribution line.
 */
export function fullContent(r: FeedRow, readerUrl: string, lang: SiteLang): string | null {
  let html: string | null = null;
  const x = r.channel === "x" ? xView({ x_post: r.x_post ?? null, x_article: r.x_article ?? null, zh_text: r.zh_text ?? null, quoted_zh: r.quoted_zh ?? null }) : null;
  if (x) {
    const article = r.x_article?.html;
    if (lang === "en") {
      html = article ? xArticleBody(String(r.x_post?.text ?? ""), article) : textToHtml(x.text);
      if (x.quoted?.text) {
        html += `<blockquote><p>Quoted @${escapeXml(x.quoted.handle)}:</p>${textToHtml(x.quoted.text)}${x.quoted.url ? `<p><a href="${escapeXml(x.quoted.url)}">${escapeXml(x.quoted.url)}</a></p>` : ""}</blockquote>`;
      }
    } else {
      if (article) {
        const tr = exportTranslation({ language: r.language, body_text: r.x_article?.text ?? "", tr_html: r.tr_html, tr_complete: r.tr_complete });
        if (tr) {
          html = toSimplifiedZhHtml(tr);
        } else {
          const leadWords = String(r.x_post?.text ?? "").replace(X_ARTICLE_LINK, "").trim();
          const leadLang = r.language === "ja" || r.language === "ko" ? r.language : null;
          const leadHtml = leadWords
            ? textToHtml(isChineseFragment(leadWords, leadLang) ? toSimplifiedZh(leadWords) : leadWords)
            : "";
          const articleProbe = r.x_article?.text?.trim() || stripTags(article);
          const articleHtml = isChineseFragment(articleProbe, r.language) ? toSimplifiedZhHtml(article) : article;
          html = leadHtml + articleHtml;
        }
      } else {
        html = x.translation
          ? textToHtml(x.translation)
          : textToHtml(isChineseFragment(x.text, r.language) ? toSimplifiedZh(x.text) : x.text);
      }
      if (x.quoted?.text) {
        const quotedText = x.quoted.translation ?? (isChineseFragment(x.quoted.text) ? toSimplifiedZh(x.quoted.text) : x.quoted.text);
        html += `<blockquote><p>引用 @${escapeXml(x.quoted.handle)}：</p>${textToHtml(quotedText)}${x.quoted.url ? `<p><a href="${escapeXml(x.quoted.url)}">${escapeXml(x.quoted.url)}</a></p>` : ""}</blockquote>`;
      }
    }
    for (const media of r.x_post?.media ?? []) {
      const url = String(media.url ?? "");
      if (!/^https?:\/\//i.test(url)) continue;
      html += media.kind === "video"
        ? `<p><a href="${escapeXml(url)}">${lang === "en" ? "Video" : "视频"}</a></p>`
        : `<p><img src="${escapeXml(url)}" alt="${escapeXml(String(media.alt ?? ""))}"></p>`;
    }
  } else if (r.body_html) {
    let bodyHtml: string;
    if (lang === "en") {
      bodyHtml = r.body_html;
    } else {
      const tr = exportTranslation(r);
      if (tr) {
        bodyHtml = toSimplifiedZhHtml(tr);
      } else {
        const probe = r.body_text?.trim() || stripTags(r.body_html);
        bodyHtml = isChineseFragment(probe, r.language) ? toSimplifiedZhHtml(r.body_html) : r.body_html;
      }
    }
    html = withCover(bodyHtml, r.cover, r.body_html);
  }
  if (!html) return null;
  const footer = lang === "en"
    ? `<p>— Curated by ${escapeXml(SITE.name)}. Full coverage at <a href="${readerUrl}">${readerUrl}</a></p>`
    : `<p>—— 本文由 ${escapeXml(SITE.name)} 聚合整理，完整版与${escapeXml(subjectAfter("更多", "动态"))}见 <a href="${readerUrl}">${readerUrl}</a></p>`;
  return `${proxyBodyImages(html, true, FEED_IMAGE_SECONDS)}${footer}`;
}

export function itemXml(r: FeedRow, includeContent: boolean, lang: SiteLang): string {
  const readerUrl = itemUrl(r.id);
  const enTitleFallback = !isChineseSource({ language: r.language, title: r.original_title ?? r.title, url: r.url })
    ? r.original_title
    : null;
  const title = lang === "en"
    ? pickLocalized(lang, r.title_en ?? enTitleFallback, r.title)
    : pickLocalized(lang, r.title_en ?? enTitleFallback, toSimplifiedZhNullable(r.title));
  const summary = lang === "en"
    ? pickLocalized(lang, r.summary_en, r.summary)
    : pickLocalized(lang, r.summary_en, toSimplifiedZhNullable(r.summary));
  const readOriginalLabel = lang === "en" ? "Read original" : "阅读原文";
  const description = `<p>${escapeXml(summary)}</p>\n<p>🔗 <a href="${escapeXml(r.url)}">${readOriginalLabel}</a></p>\n<p>via ${escapeXml(SITE.name)} · <a href="${readerUrl}">${readerUrl}</a></p>`;
  const publicCategory = toPublicApiCategory(r.category);
  const category = publicCategory ? `\n      <category>${escapeXml(feedCategoryLabel(publicCategory, lang))}</category>` : "";
  let content = "";
  if (includeContent && r.syndicate) {
    const html = fullContent(r, readerUrl, lang);
    if (html) content = `\n      <content:encoded>${cdata(html)}</content:encoded>`;
  }
  const pubDate = r.published_at ? `\n      <pubDate>${rfc822(r.published_at)}</pubDate>` : "";
  return `    <item>
      <title>${cdata(title)}</title>
      <link>${readerUrl}</link>
      <description>${cdata(description)}</description>${content}${category}${pubDate}
      <guid isPermaLink="false">${escapeXml(r.id)}</guid>
      <author>${escapeXml(AUTHOR)} (${escapeXml(publicSourceName(r.source_name))})</author>
    </item>`;
}

export type ItemFeedKind = "selected" | "selected-full" | "all";

// Items are the newest by their original publish time (the pubDate shown): 50 per feed; a category
// feed holds only its last 7 days (by original publish time).

export async function itemFeed(
  kind: ItemFeedKind,
  category: PublicApiCategoryKey | null,
  { now = new Date(), lang = DEFAULT_LANG, selfPath }: { now?: Date; lang?: SiteLang; selfPath?: string } = {},
): Promise<string> {
  const includeContent = kind === "selected-full";
  const syndicate = sql`p.syndicate AND s.syndicate_fulltext AND ${FULL_BODY_CONDITION}`;
  const scope = kind === "all"
    ? sql`${browsedCondition(now)} AND coalesce(p.published_at, p.discovered_at) > ${now}::timestamptz - interval '7 days'
        AND coalesce(p.published_at, p.discovered_at) <= ${now}`
    : sql`${seatedCondition(now)} ${publicCategoryCondition(category)}
        ${category ? sql`AND coalesce(p.published_at, p.discovered_at) >= ${new Date(now.getTime() - 7 * 86400_000)}` : sql``}`;
  const rows = await sql<FeedRow[]>`
    WITH page AS MATERIALIZED (
      SELECT p.article_id FROM publications p WHERE ${scope}
      ORDER BY coalesce(p.published_at, p.discovered_at) DESC, p.article_id DESC LIMIT 50
    )
    SELECT p.article_id AS id, p.title, p.title_en, p.original_title, p.summary, p.summary_en, p.url, p.category, p.published_at,
      s.name AS source_name, a.language
      ${includeContent ? sql`, p.channel, (${syndicate}) AS syndicate, a.x_post, a.x_article,
        CASE WHEN p.channel = 'x' THEN tr.body_text END AS zh_text, qt.text_zh AS quoted_zh,
        a.body_text, a.body_html, a.cover, tr.body_html AS tr_html, tr.complete AS tr_complete` : sql``}
    FROM page JOIN publications p ON p.article_id = page.article_id JOIN sources s ON s.id = p.source_id
    LEFT JOIN articles a ON a.id = p.article_id
    ${includeContent ? sql`LEFT JOIN translations tr ON tr.article_id = p.article_id AND tr.lang = 'zh' AND tr.revision >= a.revision
      LEFT JOIN quote_translations qt ON p.channel = 'x' AND qt.tweet_id = substring(a.x_post->'quoted'->>'url' from '/status/([0-9]+)')` : sql``}
    ORDER BY coalesce(p.published_at, p.discovered_at) DESC, p.article_id DESC`;
  const m = feedMeta(kind, lang);
  let meta = { title: m.title, description: m.description, homePath: m.homePath, selfPath: selfPath ?? m.path, ttl: m.pollHintMinutes, lang };
  if (category) {
    const label = feedCategoryLabel(category, lang);
    const defaultSelfPath = includeContent ? `/feed/full/category/${category}.xml` : `/feed/category/${category}.xml`;
    meta = lang === "en"
      ? {
        title: includeContent ? `${SITE.name} — ${label} (Full Text)` : `${SITE.name} — ${label}`,
        description: includeContent
          ? `${SITE.name} curated ${label} feed with inline full text where licensed.`
          : `${SITE.name} curated ${label} summaries by category.`,
        homePath: "/",
        selfPath: selfPath ?? defaultSelfPath,
        ttl: m.pollHintMinutes,
        lang,
      }
      : {
        title: includeContent ? `${SITE.name} — ${label}全文` : `${SITE.name} — ${label}`,
        description: includeContent
          ? `${SITE.name} 每日精选「${label}」分类全文源。仅对明确允许再分发的来源内联正文。`
          : `${SITE.name} 每日精选里「${label}」这一类的摘要，按分类订阅、不被全量精选刷屏。`,
        homePath: "/",
        selfPath: selfPath ?? defaultSelfPath,
        ttl: m.pollHintMinutes,
        lang,
      };
  }
  const items = rows.map((r) => itemXml(r, includeContent, lang));
  return channel(meta, items);
}

const ISSUE_NAME_ZH: Record<ReportKind, string> = { daily: "日报", weekly: "周报", monthly: "月报" };
const ISSUE_NAME_EN: Record<ReportKind, string> = { daily: "Daily Digest", weekly: "Weekly Roundup", monthly: "Monthly Recap" };
/** Issues each report feed keeps: a month of dailies, a quarter of weeklies, a year of monthlies. */
const ISSUES_KEPT: Record<ReportKind, number> = { daily: 30, weekly: 12, monthly: 12 };

/** One issue: its headline, its lead (a weekly's or monthly's overview) and its contents, each entry linking to its page. */
function issueXml(kind: ReportKind, r: FeedIssue, lang: SiteLang): string {
  const url = kind === "daily" ? dailyUrl(r.key) : periodUrl(kind, r.key);
  const name = `${SITE.name} ${lang === "en" ? ISSUE_NAME_EN[kind] : ISSUE_NAME_ZH[kind]}`;
  const headline = pickLocalized(lang, r.headlineEn, r.headline);
  const title = headline ? `${name} · ${r.key} — ${headline}` : `${name} · ${r.key}`;
  const leadText = pickLocalized(lang, r.leadParagraphEn, r.leadParagraph) || headline || "";
  const contents = r.sections.map((s) => {
    const label = pickLocalized(lang, s.labelEn, s.label);
    return `<p><strong>${escapeXml(label)}</strong></p>\n<ul>${s.items.map((i) => `<li><a href="${escapeXml(i.link)}">${escapeXml(pickLocalized(lang, i.titleEn, i.title))}</a></li>`).join("")}</ul>`;
  });
  const description = [`<p>${escapeXml(leadText)}</p>`, ...contents, `<p>via ${escapeXml(SITE.name)} · <a href="${url}">${url}</a></p>`].join("\n");
  return `    <item>
      <title>${cdata(title)}</title>
      <link>${url}</link>
      <description>${cdata(description)}</description>
      <pubDate>${rfc822(r.generatedAt)}</pubDate>
      <guid isPermaLink="false">${kind}-${escapeXml(r.key)}</guid>
      <author>${escapeXml(AUTHOR)} (${escapeXml(SITE.name)})</author>
    </item>`;
}

/** The daily, weekly or monthly feed: one item per issue, newest first. */
export async function reportFeed(kind: ReportKind, { lang = DEFAULT_LANG, selfPath }: { lang?: SiteLang; selfPath?: string } = {}): Promise<string> {
  const m = feedMeta(kind, lang);
  const meta = { title: m.title, description: m.description, homePath: m.homePath, selfPath: selfPath ?? m.path, ttl: m.pollHintMinutes, lang };
  const items = (await feedIssues(kind, ISSUES_KEPT[kind])).map((r) => issueXml(kind, r, lang));
  return channel(meta, items);
}

export function isFeedCategory(v: string): v is PublicApiCategoryKey {
  return (PUBLIC_API_CATEGORY_KEYS as readonly string[]).includes(v);
}
