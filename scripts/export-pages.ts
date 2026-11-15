// Export the reader site from anonymous v1 responses. The publisher copies only this output to Pages.
import { cp, mkdir, readdir, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import path from "node:path";
import { parseArgs } from "node:util";
import { SITE, EDITION_TIMES } from "../site/site.ts";
import { CATEGORIES } from "../industry/taxonomy.ts";
import { isValidDate } from "../packages/contracts/src/time.ts";
import type { V1ItemsResult } from "../packages/backend/src/publication/v1.ts";
import type { v1Dailies, v1Daily } from "../packages/backend/src/publication/reports.ts";
import type { v1HotTopics } from "../packages/backend/src/publication/stories.ts";

const { values } = parseArgs({ options: {
  source: { type: "string", default: "http://127.0.0.1:3000" },
  url: { type: "string" },
  output: { type: "string" },
} });
if (!values.url || !values.output) throw new Error("Use --url <published HTTPS URL> --output <empty directory> [--source <local site URL>]");
const source = new URL(values.source);
const site = new URL(values.url);
if (source.protocol !== "http:" || source.username || source.password) throw new Error("Expected a local HTTP source");
if (site.protocol !== "https:" || site.username || site.password || site.search || site.hash) throw new Error("Expected a published HTTPS URL");
site.pathname = site.pathname.replace(/\/?$/, "/");
const output = path.resolve(values.output);
await mkdir(output, { recursive: true });
if ((await readdir(output)).length > 0) throw new Error("The output directory must be empty");

type FeedItem = V1ItemsResult["items"][number];
type HotResponse = Awaited<ReturnType<typeof v1HotTopics>>;
type DailyIndex = Awaited<ReturnType<typeof v1Dailies>>;
type DailyResponse = NonNullable<Awaited<ReturnType<typeof v1Daily>>>;
type ReportEntry = Pick<FeedItem, "title" | "summary" | "source"> & { links: Pick<FeedItem["links"], "original"> };
type Report = Omit<DailyResponse["report"], "sections" | "flashes"> & {
  sections: Array<{ label: string; items: ReportEntry[] }>;
  flashes: Array<Omit<ReportEntry, "summary">>;
};

async function readPublic<T extends { schemaVersion: 1 }>(route: string): Promise<T> {
  const res = await fetch(new URL(`/api/v1/${route}`, source), {
    redirect: "error", signal: AbortSignal.timeout(12_000), headers: { Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`${route}: HTTP ${res.status}`);
  const body = await res.json() as T;
  if (body.schemaVersion !== 1) throw new Error(`${route}: unexpected API version`);
  return body;
}

const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (value: string) => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/[&<>"']/g, (c) => entities[c]);
const href = (part = "") => esc(new URL(part, site).href);
const stamp = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", dateStyle: "medium", timeStyle: "short" });
const dateOf = (item: FeedItem) => item.publishedAt ?? item.discoveredAt;
const idOf = (item: FeedItem) => `item-${encodeURIComponent(item.id)}`;
const categories = new Map<string, string>(CATEGORIES.map((c) => [c.key, "feedLabel" in c ? c.feedLabel : c.label]));
const paragraph = (value: string | null) => value ? `<p>${esc(value)}</p>` : "";
const empty = (message: string) => `<p class="empty">${esc(message)}</p>`;

function original(url: string): string | null {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
    if ((u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password &&
        host.includes(".") && !isIP(host) && !/\.(?:localhost|local|internal|lan|home\.arpa)$/i.test(host) &&
        host !== source.hostname && u.origin !== site.origin) return u.href;
  } catch { /* A missing source link leaves the title readable. */ }
  return null;
}

function storyTitle(title: string, url: string) {
  const target = original(url);
  return target ? `<a href="${esc(target)}" target="_blank" rel="noopener noreferrer">${esc(title)}</a>` : esc(title);
}

const nav = [
  { route: "", label: "精选" },
  { route: "all/", label: "全部动态" },
  { route: "hot/", label: "热点榜" },
  { route: "daily/", label: "日报" },
];

function page(route: string, active: string, heading: string, lead: string, content: string, indexFilter = false) {
  const title = route === "" ? SITE.homeTitle : `${heading} · ${SITE.name}`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="${esc(lead)}">
  <title>${esc(title)}</title>
  <link rel="canonical" href="${href(route)}">
  <link rel="icon" href="${href("logo.svg")}" type="image/svg+xml">
  <link rel="alternate" href="${href("feed.xml")}" type="application/rss+xml" title="${esc(SITE.name)} 精选">
  <link rel="stylesheet" href="${href("site.css")}">
  ${indexFilter ? `<script src="${href("filter.js")}" defer></script>` : ""}
</head>
<body>
  <a href="#main" class="skip">跳到正文</a>
  <div class="layout">
    <header class="sidebar">
      <a class="brand" href="${href()}"><img width="36" height="36" src="${href("logo.svg")}" alt=""><span>${esc(SITE.name)}</span></a>
      <nav aria-label="站点导航">${nav.map((entry) => `<a href="${href(entry.route)}"${entry.route === active ? ' aria-current="page"' : ""}>${entry.label}</a>`).join("")}<a href="${href("feed.xml")}">RSS</a></nav>
    </header>
    <main id="main">
      <header class="masthead"><h1>${esc(heading)}</h1><p>${esc(lead)}</p></header>
      ${content}
      <footer>新闻摘要由 ${esc(SITE.name)} 整理。原文请查看各信源。<a href="${href("feed.xml")}">订阅 RSS</a></footer>
    </main>
  </div>
</body>
</html>\n`;
}

function feed(items: FeedItem[]) {
  if (!items.length) return empty("这个时间范围内暂无新闻。");
  const populated = new Set(items.map((item) => item.category));
  return `<div class="filters" data-filters hidden>
    <label>搜索<input type="search" placeholder="搜索标题、摘要或来源" data-query></label>
    <label>类别<select data-category><option value="">全部</option>${[...categories].filter(([key]) => populated.has(key)).map(([key, label]) => `<option value="${esc(key)}">${esc(label)}</option>`).join("")}</select></label>
  </div>
  <p class="empty" data-empty hidden>没有匹配的新闻。试试其它关键词。</p>
  <div class="cards">${items.map((item) => {
    const date = dateOf(item);
    return `<article id="${esc(idOf(item))}" class="card" data-item="${esc(item.category ?? "")}">
      <div class="metadata"><span class="category">${esc(categories.get(item.category ?? "") ?? "资讯")}</span><span>${esc(item.source.name)}</span><time datetime="${esc(date)}">${stamp.format(new Date(date))}</time></div>
      <h2>${storyTitle(item.title, item.links.original)}</h2>
      ${paragraph(item.summary)}
    </article>`;
  }).join("\n")}</div>`;
}

function hotList(items: HotResponse["items"]) {
  if (!items.length) return empty("热点榜尚在更新。");
  return `<ol class="cards ranking">${items.map((item) => `<li class="card">
    <span class="rank" aria-hidden="true">${item.rank}</span>
    <div><h2>${storyTitle(item.title, item.links.original)}</h2><div class="metadata"><span>${esc(item.source.name)}</span><span>${item.sourceCount} 个信源</span><time datetime="${esc(item.latestAt)}">${stamp.format(new Date(item.latestAt))}</time></div></div>
  </li>`).join("\n")}</ol>`;
}

function reportBody(report: Report) {
  const row = (item: Report["sections"][number]["items"][number] | Report["flashes"][number]) => `<article class="card">
    <div class="metadata"><span>${esc(item.source.name)}</span></div><h3>${storyTitle(item.title, item.links.original)}</h3>
    ${"summary" in item ? paragraph(item.summary) : ""}
  </article>`;
  return [
    report.lead ? `<article class="card lead"><h2>${esc(report.lead.title)}</h2>${paragraph(report.lead.leadParagraph)}</article>` : "",
    ...report.sections.filter((section) => section.items.length).map((section) => `<section class="issue-group"><h2>${esc(section.label)}</h2><div class="cards">${section.items.map(row).join("")}</div></section>`),
    report.flashes.length ? `<section class="issue-group"><h2>快讯</h2><div class="cards">${report.flashes.map(row).join("")}</div></section>` : "",
  ].join("") || empty("本期暂无条目。");
}

function rss(items: FeedItem[]) {
  const rows = items.slice(0, 40).map((item) => `<item>
  <title>${esc(item.title)}</title><link>${href(`#${idOf(item)}`)}</link>
  <guid isPermaLink="false">${esc(`${SITE.name}:${item.id}`)}</guid>
  <pubDate>${new Date(dateOf(item)).toUTCString()}</pubDate>
  <description>${esc(item.summary ?? "")}</description>
</item>`);
  return `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>
<title>${esc(SITE.name)} 精选</title><link>${href()}</link><description>${esc(SITE.description)}</description><language>zh-CN</language>
<atom:link href="${href("feed.xml")}" rel="self" type="application/rss+xml"/>
${rows.join("\n")}
</channel></rss>\n`;
}

async function emit(file: string, content: string) {
  const destination = path.join(output, file);
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(destination, content);
}

const [selected, all, hot, daily] = await Promise.all([
  readPublic<V1ItemsResult>("items?mode=selected&window=7d&limit=100"),
  readPublic<V1ItemsResult>("items?mode=all&window=7d&limit=100"),
  readPublic<HotResponse>("hot-topics"),
  readPublic<DailyIndex>("dailies?limit=30"),
]);
const dates = daily.items.map((item) => item.date);
if (!dates.every(isValidDate)) throw new Error("The daily index contains an invalid date");
const archive = daily.items.length ? `<div class="cards">${daily.items.map((item) => `<article class="card"><div class="metadata"><time datetime="${item.date}">${item.date}</time></div><h2><a href="${href(`daily/${item.date}/`)}">${esc(item.leadTitle ?? `游戏日报 · ${item.date}`)}</a></h2>${paragraph(item.leadParagraph)}</article>`).join("")}</div>` : empty(`首期日报出刊后会在这里更新。出刊时间为每天北京时间 ${EDITION_TIMES.daily}。`);

await Promise.all([
  emit("index.html", page("", "", "精选", SITE.description, feed(selected.items), selected.items.length > 0)),
  emit("all/index.html", page("all/", "all/", "全部动态", "最近七天收录的游戏动态，按时间排序，最多显示 100 条。", feed(all.items), all.items.length > 0)),
  emit("hot/index.html", page("hot/", "hot/", "热点榜", "同一事件的报道按热度汇总。", hotList(hot.items))),
  emit("daily/index.html", page("daily/", "daily/", "游戏日报", "最近 30 期日报，日期采用北京时间。", archive)),
  emit("feed.xml", rss(selected.items)),
  emit(".nojekyll", ""),
  cp(new URL("../site/brand/logo.svg", import.meta.url), path.join(output, "logo.svg")),
  cp(new URL("../deploy/pages/site.css", import.meta.url), path.join(output, "site.css")),
  cp(new URL("../deploy/pages/filter.js", import.meta.url), path.join(output, "filter.js")),
]);

for (let i = 0; i < dates.length; i += 5) {
  await Promise.all(dates.slice(i, i + 5).map(async (date) => {
    const { report } = await readPublic<{ schemaVersion: 1; report: Report }>(`dailies/${date}`);
    if (report.date !== date) throw new Error(`The API returned the wrong edition for ${date}`);
    const route = `daily/${date}/`;
    await emit(`${route}index.html`, page(route, "daily/", `游戏日报 · ${date}`, "当天的游戏资讯精选。", reportBody(report)));
  }));
}
console.log(`Exported ${selected.items.length} selected items, ${all.items.length} updates, ${hot.items.length} hot topics and ${dates.length} dailies.`);
