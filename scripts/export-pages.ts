// Publish the site's actual server-rendered reader pages as a static snapshot.
// The only source is the anonymous, local GAMEHOT web service; secrets and admin routes stay there.
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import path from "node:path";
import { parseArgs } from "node:util";
import { load } from "cheerio";
import { beijingDate, beijingStamp } from "../packages/contracts/src/time.ts";
import { CATEGORIES } from "../industry/taxonomy.ts";
import type { V1ItemsResult } from "../packages/backend/src/publication/v1.ts";

type Item = V1ItemsResult["items"][number];
type Timeline = { cards: Array<{ item: { id: string }; anchorAt: string }>; dayCounts: Record<string, number> };
type PoolItem = Pick<Item, "id" | "title" | "summary" | "reason" | "category" | "source" | "score" | "selected" | "publishedAt"> & { timelineAt: string };
type Pool = { pageCount: number; items: PoolItem[] };

const { values } = parseArgs({ options: {
  source: { type: "string", default: "http://127.0.0.1:3000" },
  url: { type: "string" },
  output: { type: "string" },
} });
if (!values.url || !values.output) throw new Error("Use --url <published HTTPS URL> --output <empty directory> [--source <local site URL>]");
const source = new URL(values.source);
const site = new URL(values.url);
if (source.protocol !== "http:" || source.username || source.password || source.search || source.hash) throw new Error("Expected a local HTTP source");
if (site.protocol !== "https:" || site.username || site.password || site.search || site.hash) throw new Error("Expected a published HTTPS URL");
site.pathname = site.pathname.replace(/\/?$/, "/");
const output = path.resolve(values.output);
await mkdir(output, { recursive: true });
if ((await readdir(output)).length > 0) throw new Error("The output directory must be empty");

const origin = source.origin;
const categories: ReadonlySet<string> = new Set(CATEGORIES.map((c) => c.key));
const idPattern = /^[a-zA-Z0-9_-]{1,80}$/;
const topicPattern = /^[a-zA-Z0-9_-]{1,80}$/;
const publicUrl = (part = "") => new URL(part, site).href;
const routeUrl = (route: string) => new URL(route, origin);
const asLocal = (raw: string) => {
  try {
    const parsed = new URL(raw, origin);
    if (parsed.origin === origin || (parsed.hostname === "localhost" && parsed.port === "3000")) return parsed;
  } catch { /* Invalid addresses are ignored. */ }
  return null;
};
function original(raw: string): string | null {
  try {
    const url = new URL(raw);
    const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
    if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password &&
        host.includes(".") && !isIP(host) && !/\.(?:localhost|local|internal|lan|home\.arpa)$/i.test(host) &&
        host !== source.hostname && url.origin !== site.origin) return url.href;
  } catch { /* Missing source URLs remain unlinked. */ }
  return null;
}
async function get(route: string): Promise<Response> {
  const target = routeUrl(route);
  if (target.origin !== origin) throw new Error(`Invalid local route: ${route}`);
  const response = await fetch(target, { redirect: "error", signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`${target.pathname}: HTTP ${response.status}`);
  return response;
}
async function html(route: string): Promise<string> {
  const response = await get(route);
  if (!response.headers.get("content-type")?.includes("text/html")) throw new Error(`${route}: expected HTML`);
  const content = await response.text();
  if (!content.includes('id="main"')) throw new Error(`${route}: no reader page`);
  return content;
}
async function emit(file: string, content: string | Uint8Array) {
  const destination = path.join(output, file);
  if (path.relative(output, destination).startsWith("..")) throw new Error("Unsafe output path");
  if (typeof content === "string" && [origin, "http://localhost:3000", "http://127.0.0.1:3000"].some((address) => content.includes(address))) {
    throw new Error(`${file}: local service address in public output`);
  }
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(destination, content);
}

/** A stable static path for a reader URL, or null for a route the snapshot cannot serve. */
function destination(url: URL): string | null {
  const pathname = url.pathname.replace(/\/+$/, "") || "/";
  if (pathname === "/" || pathname === "/all") {
    const q = url.searchParams.get("q")?.trim();
    const tag = url.searchParams.get("tag")?.trim();
    if (q || tag) return `search/?q=${encodeURIComponent(q || tag || "")}`;
    const category = url.searchParams.get("category");
    const channel = url.searchParams.get("channel");
    const section = pathname === "/" ? "selected" : "all";
    let base = pathname === "/" ? "" : "all/";
    if (category && categories.has(category)) base = `filtered/${section}/${category}/`;
    else if (channel === "firstParty") base = `filtered/${section}/first-party/`;
    const page = Number(url.searchParams.get("page") ?? 1);
    if (pathname === "/all" && Number.isInteger(page) && page > 1 && page <= 5) base += `page/${page}/`;
    return base;
  }
  if (["/hot", "/daily", "/daily/archive", "/weekly", "/monthly", "/topics", "/starred", "/about", "/terms", "/privacy", "/changelog", "/more"].includes(pathname)) return `${pathname.slice(1)}/`;
  const detail = pathname.match(/^\/(items|story|topics|daily|weekly|monthly)\/([a-zA-Z0-9_-]+)$/);
  if (!detail || !topicPattern.test(detail[2]!)) return null;
  if (detail[1] === "items" && !idPattern.test(detail[2]!)) return null;
  return `${detail[1]}/${detail[2]}/`;
}
function inputFor(outputRoute: string): string {
  const bits = outputRoute.replace(/\/$/, "").split("/");
  if (bits[0] === "filtered") {
    const section = bits[1] === "selected" ? "/" : "/all";
    const query = new URLSearchParams();
    if (bits[2] === "first-party") query.set("channel", "firstParty");
    else query.set("category", bits[2]!);
    if (bits[3] === "page") query.set("page", bits[4]!);
    return `${section}?${query}`;
  }
  if (bits[0] === "all" && bits[1] === "page") return `/all?page=${bits[2]}`;
  return outputRoute ? `/${outputRoute.replace(/\/$/, "")}` : "/";
}
async function batches<T>(values: T[], task: (value: T) => Promise<void>, size = 6) {
  for (let i = 0; i < values.length; i += size) await Promise.all(values.slice(i, i + size).map(task));
}

const [selected, all, timeline, pool] = await Promise.all([
  get("/api/v1/items?mode=selected&window=7d&limit=100").then((r) => r.json() as Promise<V1ItemsResult>),
  get("/api/v1/items?mode=all&window=7d&limit=100").then((r) => r.json() as Promise<V1ItemsResult>),
  get("/api/site/timeline?limit=100").then((r) => r.json() as Promise<Timeline>),
  get("/api/site/pool").then((r) => r.json() as Promise<Pool>),
]);
if (selected.schemaVersion !== 1 || all.schemaVersion !== 1 || !Array.isArray(timeline.cards)) throw new Error("Unexpected publication data");
const items = new Map<string, Item>();
for (const item of [...all.items, ...selected.items]) if (idPattern.test(item.id)) items.set(item.id, item);
const poolItems = new Map<string, PoolItem>();
for (const item of pool.items) if (idPattern.test(item.id)) poolItems.set(item.id, item);
const furtherPoolPages = Array.from({ length: Math.max(0, Math.min(pool.pageCount, 5) - 1) }, (_value, i) => i + 2);
const furtherPools = await Promise.all(furtherPoolPages.map((page) => get(`/api/site/pool?page=${page}`).then((r) => r.json() as Promise<Pool>)));
for (const result of furtherPools) {
  for (const item of result.items) if (idPattern.test(item.id)) poolItems.set(item.id, item);
}

const pages = new Map<string, string>();
const primary = ["", "all/", "hot/", "daily/", "daily/archive/", "weekly/", "monthly/", "topics/", "starred/", "about/", "terms/", "privacy/", "changelog/", "more/"];
for (const section of ["selected", "all"]) {
  primary.push(`filtered/${section}/first-party/`);
  for (const category of categories) primary.push(`filtered/${section}/${category}/`);
}
for (let page = 2; page <= Math.min(pool.pageCount, 5); page++) primary.push(`all/page/${page}/`);
await batches(primary, async (route) => { pages.set(route, await html(inputFor(route))); });

// The original home automatically loads more as the reader scrolls. Collect those same cards from
// its category views, then put them into the original day groups so the static page has the full feed.
const templates = new Map<string, { slot: string; section: string }>();
for (const [route, markup] of [...pages].sort(([a], [b]) => a.localeCompare(b))) {
  if (route !== "" && !route.startsWith("filtered/selected/")) continue;
  const $ = load(markup);
  $("article[data-item-id]").each((_index, element) => {
    const article = $(element);
    const id = article.attr("data-item-id");
    const slot = article.closest("li[data-card-key]");
    const section = article.closest("section[aria-label]");
    if (id && slot.length && /^\d{4}-\d{2}-\d{2}$/.test(section.attr("aria-label") ?? "")) {
      templates.set(id, { slot: $.html(slot), section: $.html(section) });
    }
  });
}
const timelines = new Map<string, Timeline>([["", timeline]]);
const selectedFilters = primary.filter((route) => route.startsWith("filtered/selected/"));
await batches(selectedFilters, async (route) => {
  const query = routeUrl(inputFor(route)).searchParams;
  query.set("limit", "100");
  timelines.set(route, await get(`/api/site/timeline?${query}`).then((r) => r.json() as Promise<Timeline>));
});
for (const [route, currentTimeline] of timelines) {
  const $ = load(pages.get(route)!);
  const first = $("section[aria-label]").filter((_i, el) => /^\d{4}-\d{2}-\d{2}$/.test($(el).attr("aria-label") ?? "")).first();
  if (first.length) {
    first.before('<span data-snapshot-timeline-anchor=""></span>');
    $("section[aria-label]").filter((_i, el) => /^\d{4}-\d{2}-\d{2}$/.test($(el).attr("aria-label") ?? "")).remove();
    const groups = new Map<string, { section: string; slots: string[] }>();
    for (const card of currentTimeline.cards) {
      const template = templates.get(card.item.id);
      if (!template) continue;
      const day = beijingDate(card.anchorAt);
      const group = groups.get(day) ?? { section: template.section, slots: [] };
      group.slots.push(template.slot);
      groups.set(day, group);
    }
    let groupIndex = 0;
    for (const [day, group] of groups) {
      const wrapped = load(group.section);
      const section = wrapped("section").first();
      section.find("ol").first().empty().append(group.slots.join(""));
      section.children("div").first().find(".num").text(String(currentTimeline.dayCounts[day] ?? group.slots.length));
      if (groupIndex > 0) section.children("div").first().find("button[aria-pressed]").filter((_i, el) => wrapped(el).text().includes("只看未读")).remove();
      $("[data-snapshot-timeline-anchor]").before(wrapped.html(section));
      groupIndex++;
    }
    $("[data-snapshot-timeline-anchor]").remove();
    pages.set(route, $.html());
  }
}

// Export linked public detail pages. Bound the amount of work on each half-hourly refresh.
const pending = new Set<string>();
const addLinks = (markup: string) => {
  const $ = load(markup);
  $("a[href]").each((_i, el) => {
    const local = asLocal($(el).attr("href") ?? "");
    if (!local) return;
    const dest = destination(local);
    if (dest && /^(?:items|story|topics|daily|weekly|monthly)\/[^/?]+\/$/.test(dest) && !pages.has(dest)) pending.add(dest);
    if (dest && /^filtered\/all\/[^/]+\/page\/[2-5]\/$/.test(dest) && !pages.has(dest)) pending.add(dest);
  });
};
for (const [, markup] of [...pages].sort(([a], [b]) => a.localeCompare(b))) addLinks(markup);
for (const item of items.values()) pending.add(`items/${item.id}/`);
const failed = new Set<string>();
while (pending.size) {
  const batch = [...pending].sort().filter((route) => !pages.has(route) && !failed.has(route)).slice(0, 250 - pages.size);
  pending.clear();
  if (!batch.length) break;
  await batches(batch, async (route) => {
    try {
      const markup = await html(inputFor(route));
      pages.set(route, markup);
      addLinks(markup);
    } catch {
      failed.add(route);
    }
  });
}

// Use the exact compiled CSS from the running site, including its desktop and phone layouts.
const homeDocument = load(pages.get("")!);
const styleHref = homeDocument('link[rel="stylesheet"]').first().attr("href");
if (!styleHref || !/^\/assets\/[a-zA-Z0-9_.-]+\.css$/.test(styleHref)) throw new Error("Original site stylesheet not found");
await emit(styleHref.slice(1), new Uint8Array(await (await get(styleHref)).arrayBuffer()));
for (const asset of ["/favicon.ico", "/icon.png", "/apple-icon.png"]) {
  try { await emit(asset.slice(1), new Uint8Array(await (await get(asset)).arrayBuffer())); } catch { /* An optional icon can be absent. */ }
}
const shareImage = await (await get("/og/site.png")).arrayBuffer();
await emit("og/site.png", new Uint8Array(shareImage));
// Cache a bounded set of the original site's public image proxies so the static reader never
// points visitors back to the private server. Responsive variants fall back to the saved image.
const mediaRoutes = new Set<string>();
for (const [, markup] of [...pages].sort(([a], [b]) => a.localeCompare(b))) {
  const $ = load(markup);
  $("img[src]").each((_i, el) => {
    const local = asLocal($(el).attr("src") ?? "");
    if (local && /^\/(?:api\/img-proxy|media\/)/.test(local.pathname)) mediaRoutes.add(local.pathname + local.search);
  });
}
const media = new Map<string, string>();
await batches([...mediaRoutes].slice(0, 40), async (route) => {
  try {
    const response = await get(route);
    const type = response.headers.get("content-type")?.split(";")[0];
    const extensions: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/avif": "avif", "image/gif": "gif" };
    if (!type || !extensions[type]) return;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > 1_000_000) return;
    const file = `media/${createHash("sha256").update(route).digest("hex").slice(0, 20)}.${extensions[type]}`;
    await emit(file, bytes);
    media.set(route, file);
  } catch { /* A missing optional image must not stop news publication. */ }
});
const clientSource = await readFile(new URL("../deploy/pages/static.js", import.meta.url), "utf8");
const clientHash = createHash("sha256").update(clientSource).digest("hex").slice(0, 12);
const clientPath = `assets/snapshot-${clientHash}.js`;
await emit(clientPath, clientSource);
const extraCss = await readFile(new URL("../deploy/pages/static.css", import.meta.url), "utf8");
const cssHash = createHash("sha256").update(extraCss).digest("hex").slice(0, 12);
const extraCssPath = `assets/snapshot-${cssHash}.css`;
await emit(extraCssPath, extraCss);
const index = [...poolItems.values()].map((item) => {
  const v1 = items.get(item.id);
  const detail = pages.get(`items/${item.id}/`);
  let sourceLink = v1?.links.original ?? "";
  if (!sourceLink && detail) {
    const $ = load(detail);
    sourceLink = $("main a[href]").filter((_i, el) => $(el).text().trim() === "打开原文").first().attr("href") ?? "";
  }
  return {
    id: item.id, title: item.title, summary: item.summary, reason: item.reason, category: item.category,
    source: item.source.name, score: item.score, selected: item.selected,
    time: beijingStamp(item.publishedAt ?? item.timelineAt), original: original(sourceLink),
    available: pages.has(`items/${item.id}/`),
  };
}).filter((item) => item.available || item.original);
await emit("search-index.json", JSON.stringify(index));

const themeInit = `(function(){try{var m=localStorage.getItem('gamehot-theme')||'system';var d=m==='dark'||(m==='system'&&matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.setAttribute('data-theme',d?'dark':'light')}catch(e){}})();`;
for (const [route, markup] of [...pages].sort(([a], [b]) => a.localeCompare(b))) {
  const $ = load(markup);
  $("script, link[rel=modulepreload], link[rel=manifest], meta[name=aihot-release]").remove();
  $("html").attr("lang", "zh-CN");
  $("head").prepend(`<script>${themeInit}</script>`);
  $("head").append(`<meta name="gamehot-site-root" content="${publicUrl()}"><link rel="stylesheet" href="${publicUrl(extraCssPath)}"><script defer src="${publicUrl(clientPath)}"></script>`);
  $('link[rel="stylesheet"]').each((_i, el) => {
    const link = $(el);
    if (link.attr("href") === styleHref) link.attr("href", publicUrl(styleHref.slice(1)));
  });
  $('link[rel="canonical"]').attr("href", publicUrl(route));
  $('meta[property="og:url"]').attr("content", publicUrl(route));
  $('meta[property="og:image"], meta[name="twitter:image"]').attr("content", publicUrl("og/site.png"));
  const itemId = route.match(/^items\/([a-zA-Z0-9_-]+)\/$/)?.[1];
  if (itemId) $("body").attr("data-snapshot-item", itemId);
  if (route === "starred/") $("body").attr("data-snapshot-view", "starred");
  $("a[href]").each((_i, el) => {
    const link = $(el);
    const raw = link.attr("href") ?? "";
    if (raw.startsWith("#") || raw.startsWith("mailto:")) return;
    const local = asLocal(raw);
    if (!local) {
      const safe = original(raw);
      if (safe) link.attr({ href: safe, target: "_blank", rel: "noopener noreferrer" });
      else link.removeAttr("href");
      return;
    }
    const dest = destination(local);
    if (["/feed.xml", "/feed/all.xml"].includes(local.pathname)) {
      link.attr("href", publicUrl(local.pathname.slice(1)));
      return;
    }
    if (dest !== null && (dest.startsWith("search/") || pages.has(dest))) {
      link.attr("href", publicUrl(dest) + (local.hash || ""));
      return;
    }
    const missingId = local.pathname.match(/^\/items\/([a-zA-Z0-9_-]+)$/)?.[1];
    const fallback = missingId ? original(items.get(missingId)?.links.original ?? "") : null;
    if (fallback) link.attr({ href: fallback, target: "_blank", rel: "noopener noreferrer" });
    else if (/^\/(?:feedback|agent|admin)/.test(local.pathname)) link.remove();
    else link.removeAttr("href");
  });
  $("form[role=search]").attr({ action: publicUrl("search/"), method: "get" });
  $("button[title='更多操作'], button[aria-label='更多操作'], button[aria-label='导入文件']").remove();
  // The live server loads grouped reports on demand. A static snapshot can show their count, but
  // must not present an inactive expansion button that looks like it can fetch more reports.
  $("button[aria-expanded]").filter((_i, el) => /^(?:另外\s*\d+\s*家也报道了|\d+\s*篇报道)/.test($(el).text().trim())).each((_i, el) => {
    const button = $(el);
    const label = $("<span></span>").attr("class", button.attr("class") ?? "").html(button.html() ?? "");
    label.find("svg").remove();
    button.replaceWith(label);
  });
  $("img[src], source[srcset]").each((_i, el) => {
    const node = $(el);
    const raw = node.attr("src");
    const local = raw ? asLocal(raw) : null;
    if (local) {
      const file = media.get(local.pathname + local.search);
      if (file) node.attr("src", publicUrl(file));
      else node.attr("hidden", "").removeAttr("src");
    } else if (raw && !original(raw)) {
      node.attr("hidden", "").removeAttr("src");
    }
    node.removeAttr("srcset");
  });
  $("link[href]").each((_i, el) => {
    const link = $(el);
    const raw = link.attr("href") ?? "";
    if (["/favicon.ico", "/icon.png", "/apple-icon.png", "/feed.xml"].includes(raw)) link.attr("href", publicUrl(raw.slice(1)));
  });
  await emit(`${route}index.html`, $.html());
}
// The search page shares the original list shell and is populated locally from public snapshot data.
{
  const $ = load(await readFile(path.join(output, "all/index.html"), "utf8"));
  $("body").attr("data-snapshot-view", "search");
  $("title").text("搜索 · GAMEHOT");
  $('link[rel="canonical"]').attr("href", publicUrl("search/"));
  await emit("search/index.html", $.html());
}
for (const feedPath of ["feed.xml", "feed/all.xml"]) {
  try {
    const feed = await (await get(`/${feedPath}`)).text();
    await emit(feedPath, feed.replaceAll("http://localhost:3000/", publicUrl()));
  } catch { /* The reader pages remain usable if an optional feed is unavailable. */ }
}
await emit(".nojekyll", "");
console.log(`Exported ${pages.size} original reader pages, ${timeline.cards.length} selected cards and ${index.length} searchable items (${failed.size} unavailable detail pages).`);
