// Page metadata from one place: title template, canonical address, OG images, robots; and list addresses,
// with the feed filters they carry. The site's name and wording come from site/site.ts;
//; its address from SITE_URL.
import type { MetaDescriptor } from "react-router";
import { DEFAULT_LANG, pickLocalized, type SiteLang } from "@gamesnews/contracts/locale";
import { reportDateLabel, reportName, type ReportDetail, type StoryDetail, type TimelineFilters } from "@gamesnews/contracts/site";
import { isCategoryKey, isChannelKey } from "@gamesnews/contracts/taxonomy";
import { SITE, SITE_EN, siteCopy, subjectAfter, withSubject } from "@gamesnews/site";

/**
 * The site's address: SITE_URL while rendering on the server (what crawlers and share previews read),
 * the page's own origin in the browser.
 */
export function siteUrl(): string {
  if (typeof window !== "undefined") return window.location.origin;
  return (process.env.SITE_URL || SITE.defaultUrl).replace(/\/+$/, "");
}

function stripLangParam(path: string): string {
  const [pathname, search] = path.split("?");
  if (!search) return path;
  const sp = new URLSearchParams(search);
  sp.delete("lang");
  const qs = sp.toString();
  return qs ? `${pathname}?${qs}` : pathname || "/";
}

export interface PageMetaInput {
  lang?: SiteLang;
  title?: string | null;
  /** Use `title` verbatim as the document title (no " · <site>" suffix). */
  rawTitle?: boolean;
  description?: string | null;
  path: string;
  /** Optional in-site Markdown representation for machine readers. */
  markdown?: string;
  image?: string | null;
  noindex?: boolean;
  /** Only Google is asked not to index the page; other engines index it unless `noindex`. */
  googleNoindex?: boolean;
  nofollow?: boolean;
  type?: "website" | "article";
  jsonLd?: Record<string, unknown> | Array<Record<string, unknown>>;
}

/**
 * A list's address from the parameters it applied (unset ones left out): a page's own address (canonical,
 * og:url), and the api list it reads. Tracking and unknown parameters (`?from=timeline`, `utm_*`) never
 * become part of it. The page caches keep one copy across such parameters, so the address in that copy
 * must not depend on them either.
 */
export function listPath(path: string, params: Record<string, string | number | null | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") sp.set(k, String(v));
  const qs = sp.toString();
  return qs ? `${path}?${qs}` : path;
}

/** The feed filters an address asks for; an unknown channel or category means none. */
export function readFilters(params: URLSearchParams): TimelineFilters {
  const channel = params.get("channel") ?? "all";
  const category = params.get("category");
  return {
    channel: isChannelKey(channel) ? channel : "all",
    category: category && isCategoryKey(category) ? category : null,
    tag: params.get("tag")?.trim() || null,
  };
}

/** Feed filters as list address parameters: the default channel and unset filters are left out. */
export function filterParams(f: TimelineFilters) {
  return { channel: f.channel === "all" ? null : f.channel, category: f.category, tag: f.tag };
}

/** Filter combinations are browsing views; the unfiltered feed and its archive pages remain indexable. */
export function hasFeedFilters(filters: TimelineFilters | undefined): boolean {
  return !!filters && (filters.channel !== "all" || !!filters.category || !!filters.tag);
}

/** "Title · Site". */
export function titled(title: string, lang: SiteLang = DEFAULT_LANG): string {
  return `${title} · ${siteCopy(lang).name}`;
}

export function pageMeta(input: PageMetaInput): MetaDescriptor[] {
  const lang = input.lang ?? DEFAULT_LANG;
  const copy = siteCopy(lang);
  const base = siteUrl();
  const title = input.title ? (input.rawTitle ? input.title : titled(input.title, lang)) : copy.homeTitle;
  const description = input.description ?? copy.description;
  const canonicalPath = stripLangParam(input.path);
  const url = `${base}${canonicalPath}`;
  const image = input.image ? (input.image.startsWith("http") ? input.image : `${base}${input.image}`) : `${base}/og/site.png`;
  const tags: MetaDescriptor[] = [
    { title },
    { name: "description", content: description },
    { tagName: "link", rel: "canonical", href: url },
    { property: "og:site_name", content: copy.name },
    { property: "og:type", content: input.type ?? "website" },
    { property: "og:title", content: input.title ?? copy.homeTitle },
    { property: "og:description", content: description },
    { property: "og:url", content: url },
    { property: "og:image", content: image },
    { property: "og:image:width", content: "1200" },
    { property: "og:image:height", content: "630" },
    { property: "og:locale", content: lang === "zh" ? "zh_CN" : "en_US" },
    { name: "twitter:card", content: "summary_large_image" },
    { name: "twitter:title", content: input.title ?? copy.homeTitle },
    { name: "twitter:description", content: description },
    { name: "twitter:image", content: image },
  ];
  if (input.markdown) tags.push({ tagName: "link", rel: "alternate", type: "text/markdown", href: `${base}${input.markdown}` });
  if (input.noindex) tags.push({ name: "robots", content: input.nofollow ? "noindex, nofollow" : "noindex, follow" });
  else {
    // Search results and Discover may show an indexable page's picture large, as they do for news sites.
    tags.push({ name: "robots", content: "max-image-preview:large" });
    if (input.googleNoindex) tags.push({ name: "googlebot", content: "noindex" });
  }
  if (input.jsonLd) tags.push({ "script:ld+json": input.jsonLd });
  return tags;
}

export function organizationLd(lang: SiteLang = DEFAULT_LANG) {
  const base = siteUrl();
  const copy = siteCopy(lang);
  const founder = copy.organization.founder;
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": `${base}/#organization`,
    name: copy.organization.name,
    url: base,
    logo: `${base}/icon.png`,
    ...(founder ? {
      founder: {
        "@type": "Person",
        name: founder.name,
        ...(founder.alternateName ? { alternateName: founder.alternateName } : {}),
        ...(founder.jobTitle ? { jobTitle: founder.jobTitle } : {}),
        ...(founder.description ? { description: founder.description } : {}),
        ...(founder.sameAs?.length ? { sameAs: founder.sameAs } : {}),
      },
    } : {}),
  };
}

export function breadcrumbLd(items: Array<{ name: string; path: string }>) {
  const base = siteUrl();
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((it, i) => ({ "@type": "ListItem", position: i + 1, name: it.name, item: `${base}${it.path}` })),
  };
}

const orgRef = () => ({ "@id": `${siteUrl()}/#organization` });

/**
 * The site as an article's author and publisher, spelled out: the id alone resolves only where the full
 * Organization node is on the same page (the home and about pages), so an article page would name no one.
 */
function siteOrganization(lang: SiteLang = DEFAULT_LANG) {
  const base = siteUrl();
  const copy = siteCopy(lang);
  return { "@type": "Organization", "@id": `${base}/#organization`, name: copy.organization.name, url: base, logo: { "@type": "ImageObject", url: `${base}/icon.png` } };
}

/**
 * The home page's machine description: the site, and the site as a dataset with its feeds and API.
 * Model-written content never names a person as its author.
 */
export function siteLd(lang: SiteLang = DEFAULT_LANG) {
  const base = siteUrl();
  const copy = siteCopy(lang);
  return [
    organizationLd(lang),
    {
      "@context": "https://schema.org",
      "@type": "WebSite",
      "@id": `${base}/#website`,
      name: copy.name,
      url: base,
      description: copy.description,
      inLanguage: copy.locale,
      publisher: orgRef(),
    },
    {
      "@context": "https://schema.org",
      "@type": "Dataset",
      "@id": `${base}/#dataset`,
      name: `${copy.name} — ${withSubject(lang === "zh" ? "行业动态数据集" : "industry news dataset", lang)}`,
      description: lang === "zh"
        ? `${subjectAfter("持续更新的中文", "行业动态", "zh")}：每条附中文摘要、评分与原文出处，${subjectAfter("另有每日精选与", "日报", "zh")}，可通过 RSS 与公开 API 获取。`
        : `${copy.description} Includes editorial summaries, scores, source links, and daily/weekly/monthly editions via RSS and public API.`,
      url: base,
      inLanguage: copy.locale,
      isAccessibleForFree: true,
      ...(copy.since ? { temporalCoverage: `${copy.since}/..` } : {}),
      keywords: copy.keywords,
      creator: orgRef(),
      publisher: orgRef(),
      distribution: [
        { "@type": "DataDownload", name: lang === "zh" ? "精选 RSS" : "Featured RSS (EN)", encodingFormat: "application/rss+xml", contentUrl: `${base}/feed.xml` },
        { "@type": "DataDownload", name: lang === "zh" ? "精选 RSS (中文)" : "Featured RSS (ZH)", encodingFormat: "application/rss+xml", contentUrl: `${base}/feed/zh.xml` },
        { "@type": "DataDownload", name: lang === "zh" ? "全部动态 RSS" : "All News RSS", encodingFormat: "application/rss+xml", contentUrl: `${base}/feed/all.xml` },
        { "@type": "DataDownload", name: `${withSubject(reportName("daily", lang), lang)} RSS`, encodingFormat: "application/rss+xml", contentUrl: `${base}/feed/daily.xml` },
        { "@type": "DataDownload", name: `${withSubject(reportName("weekly", lang), lang)} RSS`, encodingFormat: "application/rss+xml", contentUrl: `${base}/feed/weekly.xml` },
        { "@type": "DataDownload", name: `${withSubject(reportName("monthly", lang), lang)} RSS`, encodingFormat: "application/rss+xml", contentUrl: `${base}/feed/monthly.xml` },
        { "@type": "DataDownload", name: lang === "zh" ? "公开 API v1" : "Public API v1", encodingFormat: "application/json", contentUrl: `${base}/api/v1/items` },
        { "@type": "DataDownload", name: "OpenAPI", encodingFormat: "application/json", contentUrl: `${base}/openapi-v1.json` },
      ],
    },
  ];
}

/**
 * A list's entries by their visible titles. No entry URLs: item pages are mostly noindex, and a
 * list item must point at an indexable page; the list itself is the signal.
 */
export function itemListLd(path: string, name: string, titles: string[], lang: SiteLang = DEFAULT_LANG) {
  const names = titles.slice(0, 30);
  return {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: `${siteCopy(lang).name} · ${name}`,
    url: `${siteUrl()}${stripLangParam(path)}`,
    numberOfItems: names.length,
    itemListElement: names.map((n, i) => ({ "@type": "ListItem", position: i + 1, name: n })),
  };
}

/** An item page: the site's reading of a third-party report, based on (not claiming) the original. */
export function articleLd(
  input: { path: string; headline: string; description?: string | null; publishedAt?: string | null; modifiedAt?: string | null; image?: string | null; basedOn?: string | null; section?: string[] },
  lang: SiteLang = DEFAULT_LANG,
) {
  const base = siteUrl();
  const url = `${base}${stripLangParam(input.path)}`;
  const description = input.description?.trim();
  const copy = siteCopy(lang);
  return {
    "@context": "https://schema.org",
    "@type": "NewsArticle",
    "@id": `${url}#article`,
    isPartOf: { "@id": `${base}/#website` },
    mainEntityOfPage: { "@type": "WebPage", "@id": url },
    url,
    headline: input.headline.slice(0, 110),
    ...(description ? { description: description.slice(0, 300) } : {}),
    inLanguage: copy.locale,
    ...(input.publishedAt ? { datePublished: input.publishedAt } : {}),
    ...(input.modifiedAt ? { dateModified: input.modifiedAt } : {}),
    ...(input.image ? { image: new URL(input.image, base).href } : {}),
    ...(input.section?.length ? { articleSection: input.section } : {}),
    isAccessibleForFree: true,
    author: siteOrganization(lang),
    publisher: siteOrganization(lang),
    ...(input.basedOn ? { isBasedOn: input.basedOn } : {}),
  };
}

/** An archive whose entries are indexable pages of their own (report issues). */
export function archiveLd(path: string, name: string, entries: Array<{ path: string; name: string }>) {
  const base = siteUrl();
  return {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name,
    url: `${base}${stripLangParam(path)}`,
    numberOfItems: entries.length,
    itemListOrder: "https://schema.org/ItemListOrderDescending",
    itemListElement: entries.map((e, i) => ({ "@type": "ListItem", position: i + 1, name: e.name, url: `${base}${e.path}` })),
  };
}

// Visible article copy may fall back to the source language. English search
// metadata instead falls back to the localized date/category when untranslated.
function reportSearchCopy(lang: SiteLang, en: string | null | undefined, zh: string | null | undefined): string {
  return lang === "en" ? (en?.trim() ?? "") : pickLocalized(lang, en, zh);
}

/** An issue's date and actual editorial lead, falling back only to a still-public visible highlight. */
export function reportTitle(report: ReportDetail, lang: SiteLang = DEFAULT_LANG): string {
  const entries = new Set(report.sections.flatMap((s) => s.items.map((i) => i.itemId)));
  const lead = reportSearchCopy(lang, report.lead?.titleEn, report.lead?.title)?.trim()
    || report.highlights
      .filter((item) => item.available && entries.has(item.itemId))
      .map((item) => reportSearchCopy(lang, item.titleEn, item.title)?.trim())
      .find((t): t is string => !!t);
  const sep = lang === "zh" ? "｜" : " | ";
  const colon = lang === "zh" ? "：" : ": ";
  const name = `${withSubject(reportName(report.kind, lang), lang)}${sep}${reportDateLabel(report.kind, report.key, lang)}`;
  return lead ? `${name}${colon}${lead}` : name;
}

/**
 * What an issue says, for search results.
 */
export function reportDescription(r: ReportDetail, lang: SiteLang = DEFAULT_LANG): string | null {
  const date = reportDateLabel(r.kind, r.key, lang);
  if (r.kind === "daily") {
    const leadTitle = reportSearchCopy(lang, r.lead?.titleEn, r.lead?.title);
    const hiTitles = r.highlights.filter((h) => h.available).map((h) => reportSearchCopy(lang, h.titleEn, h.title));
    const titles = [...new Set([leadTitle, ...hiTitles].map((t) => t?.trim()).filter((t): t is string => !!t))];
    if (titles.length) {
      let text = titles[0]!;
      const joiner = lang === "zh" ? "；" : "; ";
      for (const t of titles.slice(1)) {
        if (text.length + t.length > 120) break;
        text += `${joiner}${t}`;
      }
      const newsWord = lang === "zh" ? withSubject("新闻", "zh") : `${SITE_EN.subject} news`;
      const colon = lang === "zh" ? "：" : ": ";
      const end = /[。！？!?.]$/.test(text) ? "" : (lang === "zh" ? "。" : ".");
      return `${date} ${newsWord}${colon}${text}${end}`;
    }
  }
  const lead = reportSearchCopy(lang, r.lead?.leadParagraphEn, r.lead?.leadParagraph)
    || reportSearchCopy(lang, r.overviewEn, r.overview)?.slice(0, 150);
  if (!lead) return null;
  const prefix = lang === "zh" ? withSubject("资讯", "zh") : `${SITE_EN.subject} briefing`;
  return `${date} ${prefix}${lang === "zh" ? "：" : ": "}${lead}`;
}

/** One report issue: an editorial round-up by the site (no personal byline), sections as its sections. */
export function reportLd(r: ReportDetail, path: string, description: string, lang: SiteLang = DEFAULT_LANG) {
  return articleLd({
    path,
    headline: reportTitle(r, lang),
    description,
    publishedAt: r.generatedAt,
    image: `/og/reports/${r.kind}/${r.key}.png`,
    section: r.sections.map((s) => (lang === "en" ? s.labelEn || s.label : s.label)),
  }, lang);
}

/** The event page collects public reports; their publication times do not date the page itself. */
export function storyLd(story: StoryDetail, lang: SiteLang = DEFAULT_LANG) {
  const base = siteUrl();
  const url = `${base}/story/${story.publicId}`;
  const title = pickLocalized(lang, story.titleEn, story.title) ?? story.title;
  const description = pickLocalized(lang, story.digestEn, story.digest)
    ?? pickLocalized(lang, story.summaryEn, story.summary)
    ?? pickLocalized(lang, story.excerptEn?.text, story.excerpt?.text);
  const updated = [story.latestAt, story.digest ? story.digestUpdatedAt : null]
    .filter((at): at is string => !!at).sort((a, b) => Date.parse(b) - Date.parse(a))[0];
  const reports = [...story.timeline].sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  return {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    "@id": `${url}#collection`,
    url,
    name: title,
    ...(description ? { description } : {}),
    inLanguage: siteCopy(lang).locale,
    isPartOf: { "@id": `${base}/#website` },
    publisher: siteOrganization(lang),
    ...(updated ? { dateModified: updated } : {}),
    ...(reports.length ? {
      mainEntity: {
        "@type": "ItemList",
        name: lang === "zh" ? "报道时间线" : "Coverage timeline",
        itemListOrder: "https://schema.org/ItemListOrderDescending",
        numberOfItems: reports.length,
        itemListElement: reports.map((report, index) => ({
          "@type": "ListItem",
          position: index + 1,
          name: pickLocalized(lang, report.titleEn, report.title) ?? report.title,
        })),
      },
    } : {}),
  };
}

/** A topic page: the collection, when a report last reached it, and the lists its parts show. */
export function topicLd(
  input: {
    path: string;
    name: string;
    description: string;
    dateModified: string | null;
    lists: Array<{ name: string; entries: Array<{ title: string; href: string | null }> }>;
  },
  lang: SiteLang = DEFAULT_LANG,
) {
  const base = siteUrl();
  const url = `${base}${stripLangParam(input.path)}`;
  const lists = input.lists.filter((l) => l.entries.length > 0).map((l) => ({
    "@type": "ItemList",
    name: `${input.name} · ${l.name}`,
    numberOfItems: l.entries.length,
    itemListElement: l.entries.map((e, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: e.title,
      ...(e.href?.startsWith("/story/") ? { url: `${base}${e.href}` } : {}),
    })),
  }));
  return {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    "@id": `${url}#collection`,
    url,
    name: input.name,
    description: input.description,
    inLanguage: siteCopy(lang).locale,
    isPartOf: { "@id": `${base}/#website` },
    ...(input.dateModified ? { dateModified: input.dateModified } : {}),
    ...(lists.length > 0 ? { mainEntity: lists.length === 1 ? lists[0] : lists } : {}),
  };
}
