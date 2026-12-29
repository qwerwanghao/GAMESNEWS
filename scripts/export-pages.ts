// Publish the site's actual server-rendered reader pages as a static snapshot.
// The only source is the anonymous, local GAMESNEWS web service; secrets and admin routes stay there.
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import path from "node:path";
import { parseArgs } from "node:util";
import { fetchPagesTransfer, retryPagesTransfer } from "./pages-retry.ts";
import { gunzipSync, gzipSync } from "node:zlib";
import { load } from "cheerio";
import { mediaIdentity } from "./pages-media.ts";
import { resolvePagesCname } from "./pages-domain.ts";
import { cfBeaconScript, parseCfWebAnalyticsToken, restoreVerificationMetaForm } from "./pages-seo.ts";
import { BLOCK, LIMITS, SnapshotFileReservations, allocatedFileBytes, directoriesOf, type DimensionKey } from "./pages-budget.ts";
import { SITE, siteCopy } from "@gamesnews/site";
import { PAGES_MODULES } from "@gamesnews/site/modules/pages";
import { toSimplifiedZh } from "../packages/backend/src/lib/zh-simplified.ts";
import { isChineseText, type SiteLang } from "../packages/contracts/src/locale.ts";
import { beijingDate, beijingStamp } from "../packages/contracts/src/time.ts";
import { isChannelKey } from "../packages/contracts/src/taxonomy.ts";
import { CATEGORIES, localizeTag } from "../industry/taxonomy.ts";
import { renderHotStrip } from "../deploy/pages/hot-renderer.bundle.mjs";
import { renderTimelineSection, renderTimelineSlot } from "../deploy/pages/timeline-renderer.bundle.mjs";
import { renderReportArchive } from "../deploy/pages/archive-renderer.bundle.mjs";
import { SITE_ROOT_META } from "../deploy/pages/site-root.ts";
import type { GroupReportsResponse, HotResponse, ReportDetail, ReportKind, ReportLatestPage, ReportNavigationResponse, SiteStats, StoryDetail, TimelineResponse } from "../packages/contracts/src/site.ts";
import type { V1ItemsResult } from "../packages/backend/src/publication/v1.ts";

type Item = V1ItemsResult["items"][number];
type Timeline = TimelineResponse;
type PoolItem = Pick<Item, "id" | "title" | "originalTitle" | "summary" | "reason" | "category" | "source" | "score" | "selected" | "publishedAt"> & {
  titleEn?: string | null;
  summaryEn?: string | null;
  reasonEn?: string | null;
  sourceLanguage?: "zh" | "en" | "other";
  timelineAt: string;
  tags: string[];
  channel: "news" | "x";
  image?: unknown;
  group?: Timeline["cards"][number]["group"];
};
type Pool = { pageCount: number; items: PoolItem[] };

const { values } = parseArgs({ options: {
  source: { type: "string", default: "http://127.0.0.1:3000" },
  url: { type: "string" },
  cname: { type: "string" },
  output: { type: "string" },
  "max-snapshot-bytes": { type: "string" },
  "max-media-bytes": { type: "string" },
  // Optional directory outside --output where hashed media files are written instead of /snapshot/media/.
  "external-media-dir": { type: "string" },
  // Previous published checkout: reads .pages-asset-history.json so already-published media can stay up to the hard cap.
  previous: { type: "string" },
} });
if (!values.url || !values.output) throw new Error("Use --url <published HTTPS URL> --output <empty directory> [--source <local site URL>]");
const parseByteLimit = (raw: string | undefined, fallback: number, name: string) => {
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > fallback) throw new Error(`Invalid ${name}: ${raw}`);
  return parsed;
};
const source = new URL(values.source);
const site = new URL(values.url);
if (source.protocol !== "http:" || source.username || source.password || source.search || source.hash) throw new Error("Expected a local HTTP source");
if (site.protocol !== "https:" || site.username || site.password || site.search || site.hash) throw new Error("Expected a published HTTPS URL");
site.pathname = site.pathname.replace(/\/?$/, "/");
const cname = resolvePagesCname(site, values.cname);
const output = path.resolve(values.output);
await mkdir(output, { recursive: true });
if ((await readdir(output)).length > 0) throw new Error("The output directory must be empty");
// Leave room for recently retired assets below GitHub Pages' 1 GB site limit.
const maxSnapshotBytes = parseByteLimit(values["max-snapshot-bytes"], LIMITS.totalBytes, "--max-snapshot-bytes");
// The windowed media layer keeps old renditions for cached pages, so the live copy stays small.
const maxMediaBytes = parseByteLimit(values["max-media-bytes"], LIMITS.mediaBytes, "--max-media-bytes");
const outputSizes = new Map<string, number>();
const fileReservations = new SnapshotFileReservations(outputSizes, LIMITS.totalRoutes);
const outputDirectories = new Set<string>();
const dimensionUsage = new Map<DimensionKey, { files: number; allocated: number; directories: Set<string> }>();
let outputBytes = 0;
let outputAllocated = BLOCK;

function dimensionOf(file: string): DimensionKey | undefined {
  if (file.startsWith("groups/")) return "groups";
  if (file.startsWith("topics/")) return "topics";
  if (file.startsWith("story/")) return "stories";
  if (/^(daily|weekly|monthly|report-data)\//.test(file)) return "reports";
  const filter = file.match(/^filtered\/(?:all|selected)\/([^/]+)\//)?.[1];
  if (filter) return filter === "first-party" ? "firstParty" : "categories";
}

function checkRouteCapacity(routes: Iterable<string>) {
  const counts = new Map<string, number>();
  let total = 0;
  for (const route of routes) {
    total++;
    const dimension = dimensionOf(`${route}index.html`);
    const key = route.startsWith("items/") ? "items" : dimension;
    if (!key) continue;
    const count = (counts.get(key) ?? 0) + 1;
    const limit = key === "items" ? LIMITS.liveItems * 2 : LIMITS.dimensions[key as DimensionKey].routes;
    if (count > limit) throw new Error(`Pages route ceiling exceeded for ${key} (${count}/${limit})`);
    counts.set(key, count);
  }
  if (total > LIMITS.totalRoutes) throw new Error(`Pages route ceiling exceeded (${total}/${LIMITS.totalRoutes})`);
}

const origin = source.origin;
const categories: ReadonlySet<string> = new Set(CATEGORIES.map((c) => c.key));
const idPattern = /^[a-zA-Z0-9_-]{1,80}$/;
const topicPattern = /^[a-zA-Z0-9_-]{1,80}$/;
const backRoutes: Record<string, string> = Object.assign(
  {
    "精选": "", "全部": "all/", "热点": "hot/", "日报": "daily/", "全部主题": "topics/", "我的": "more/",
    Featured: "", All: "all/", Hot: "hot/", Daily: "daily/", "All Topics": "topics/", More: "more/",
  },
  ...PAGES_MODULES.map((module) => module.backRoutes ?? {}),
);
const publicUrl = (part = "") => new URL(part, site).href;
const mediaBase = process.env.MEDIA_BASE_URL ? new URL(process.env.MEDIA_BASE_URL) : site;
if (mediaBase.protocol !== "https:" || mediaBase.username || mediaBase.password || mediaBase.search || mediaBase.hash) {
  throw new Error("MEDIA_BASE_URL must be an HTTPS URL without credentials, query or fragment");
}
mediaBase.pathname = mediaBase.pathname.replace(/\/?$/, "/");
const mediaUrl = (file: string) => new URL(file, mediaBase).href;
const externalMediaDir = values["external-media-dir"] ? path.resolve(values["external-media-dir"]) : null;
if (externalMediaDir !== null) {
  if (mediaBase.href === site.href) {
    throw new Error("--external-media-dir requires MEDIA_BASE_URL to be a distinct HTTPS URL from --url");
  }
  const rel = path.relative(output, externalMediaDir);
  if (rel === "" || !rel.startsWith("..")) {
    throw new Error("--external-media-dir must be outside --output");
  }
}
const rawIndexNowKey = process.env.INDEXNOW_KEY ?? "";
const indexNowKey = rawIndexNowKey === "" ? null : rawIndexNowKey;
if (indexNowKey !== null && !/^[0-9a-f]{32}$/.test(indexNowKey)) {
  throw new Error("INDEXNOW_KEY must be 32 lowercase hexadecimal characters");
}
const cfAnalyticsToken = parseCfWebAnalyticsToken(process.env.CF_WEB_ANALYTICS_TOKEN);
const previousRoot = values.previous ? await realpath(values.previous) : null;
async function readPrevious(file: string) {
  if (!previousRoot) throw new Error("Previous Pages snapshot unavailable");
  const expected = path.resolve(previousRoot, file);
  if (!expected.startsWith(previousRoot + path.sep) || await realpath(expected) !== expected) {
    throw new Error(`Unsafe previous Pages path: ${file}`);
  }
  return readFile(expected);
}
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
class DetailUnavailableError extends Error {
  readonly redirectTo: string | null;
  constructor(message: string, redirectTo: string | null = null) {
    super(message);
    this.redirectTo = redirectTo;
  }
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
function detailHtml(route: string): Promise<string> {
  return retryPagesTransfer(route, () => readDetailHtml(route));
}
async function readDetailHtml(route: string): Promise<string> {
  const target = routeUrl(route);
  if (target.origin !== origin) throw new Error(`Invalid local route: ${route}`);
  const response = await fetchPagesTransfer(target, { redirect: "manual", signal: AbortSignal.timeout(20_000) });
  if (response.status === 404 || response.status === 410) {
    throw new DetailUnavailableError(`${target.pathname}: HTTP ${response.status}`);
  }
  if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get("location");
    const redirected = location ? asLocal(new URL(location, target).href) : null;
    const dest = redirected ? destination(redirected) : null;
    if (dest !== null) throw new DetailUnavailableError(`${target.pathname}: HTTP ${response.status} -> ${dest}`, dest);
    throw new Error(`${target.pathname}: unexpected HTTP ${response.status} redirect${location ? ` to ${location}` : ""}`);
  }
  if (!response.ok) throw new Error(`${target.pathname}: HTTP ${response.status}`);
  if (!response.headers.get("content-type")?.includes("text/html")) throw new Error(`${route}: expected HTML`);
  const content = await response.text();
  if (!content.includes('id="main"')) throw new Error(`${route}: no reader page`);
  return content;
}
const verificationMetaNames = new Set([...Object.keys(SITE.siteVerification), "baidu-site-verification", "msvalidate.01", "google-site-verification"]);
async function emit(file: string, content: string | Uint8Array, reservation = file) {
  if (typeof content === "string" && file.endsWith(".html")) content = restoreVerificationMetaForm(content, verificationMetaNames);
  const destination = path.join(output, file);
  if (path.relative(output, destination).startsWith("..")) throw new Error("Unsafe output path");
  if (typeof content === "string" && [origin, "http://localhost:3000", "http://127.0.0.1:3000"].some((address) => content.includes(address))) {
    throw new Error(`${file}: local service address in public output`);
  }
  const size = typeof content === "string" ? Buffer.byteLength(content) : content.byteLength;
  const previous = outputSizes.get(file);
  const files = outputSizes.size + Number(previous === undefined);
  const directories = directoriesOf(file);
  const fileDelta = allocatedFileBytes(size) - allocatedFileBytes(previous ?? 0);
  const updated = outputAllocated + fileDelta + directories.filter((dir) => !outputDirectories.has(dir)).length * BLOCK;
  if (files > LIMITS.totalRoutes || !fileReservations.fits(file, reservation) || updated > maxSnapshotBytes) {
    throw new Error(`Snapshot exceeds its publishing budget (${files} files, ${updated} allocated bytes); the previous site remains published`);
  }
  const dimension = dimensionOf(file);
  if (dimension) {
    const usage = dimensionUsage.get(dimension) ?? { files: 0, allocated: 0, directories: new Set<string>() };
    const cap = LIMITS.dimensions[dimension];
    const nextFiles = usage.files + Number(previous === undefined);
    const nextBytes = usage.allocated + fileDelta + directories.filter((dir) => !usage.directories.has(dir)).length * BLOCK;
    if (nextFiles > cap.routes || nextBytes > cap.bytes) {
      throw new Error(`Pages ${dimension} ceiling exceeded (${nextFiles}/${cap.routes} files, ${nextBytes}/${cap.bytes} allocated bytes)`);
    }
    directories.forEach((dir) => usage.directories.add(dir));
    dimensionUsage.set(dimension, { files: nextFiles, allocated: nextBytes, directories: usage.directories });
  }
  outputBytes += size - (previous ?? 0);
  outputAllocated = updated;
  directories.forEach((dir) => outputDirectories.add(dir));
  outputSizes.set(file, size);
  fileReservations.writtenFile(reservation);
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(destination, content);
}

let omittedPageAssets = 0;
async function emitPageAsset(file: string, content: Uint8Array): Promise<boolean> {
  if (!fileReservations.fits(file)) {
    omittedPageAssets++;
    return false;
  }
  await emit(file, content);
  return true;
}

/** A stable static path for a reader URL, or null for a route the snapshot cannot serve. */
function destination(url: URL): string | null {
  const pathname = url.pathname.replace(/\/+$/, "") || "/";
  if (pathname === "/" || pathname === "/all") {
    const filters = new URLSearchParams();
    const category = url.searchParams.get("category");
    const channel = url.searchParams.get("channel");
    if (isChannelKey(channel) && channel !== "all") filters.set("channel", channel);
    if (category && categories.has(category)) filters.set("category", category);
    const q = url.searchParams.get("q")?.trim();
    const tag = url.searchParams.get("tag")?.trim();
    const scope = pathname === "/" ? "selected" : "all";
    const page = scope === "all" ? Math.min(Number.parseInt(url.searchParams.get("page") ?? "1", 10) || 1, 50) : 1;
    // The snapshot index handles conjunctions without pre-exporting every combination.
    if (q || tag || filters.size > 1 || channel === "news" || channel === "x") {
      if (q) filters.set("q", q);
      if (tag) filters.set("tag", tag);
      if (scope === "selected") filters.set("scope", scope);
      if (page > 1) filters.set("page", String(page));
      return `search/?${filters}`;
    }
    const filter = filters.has("category") ? category : filters.has("channel") ? "first-party" : null;
    const base = filter ? `filtered/${scope}/${filter}/` : scope === "all" ? "all/" : "";
    return page > 1 ? `${base}page/${page}/` : base;
  }

  for (const module of PAGES_MODULES) {
    const result = module.destination(url, pathname);
    if (result !== null) return result;
  }
  if (["/hot", "/daily", "/daily/archive", "/weekly", "/monthly", "/topics", "/starred", "/about", "/terms", "/privacy", "/changelog", "/more"].includes(pathname)) return `${pathname.slice(1)}/`;
  const topicPage = pathname.match(/^\/topics\/([a-zA-Z0-9_-]+)\/page\/(\d+)$/);
  if (topicPage && topicPattern.test(topicPage[1]!)) {
    const page = Number(topicPage[2]);
    if (Number.isSafeInteger(page) && page >= 1) return `topics/${topicPage[1]}/${page > 1 ? `page/${page}/` : ""}`;
  }
  const itemOriginal = pathname.match(/^\/items\/([a-zA-Z0-9_-]+)\/original$/);
  if (itemOriginal && idPattern.test(itemOriginal[1]!)) return `items/${itemOriginal[1]!}/original/`;
  const detail = pathname.match(/^\/(items|story|topics|daily|weekly|monthly)\/([a-zA-Z0-9_-]+)$/);
  if (!detail || !topicPattern.test(detail[2]!)) return null;
  if (detail[1] === "items" && !idPattern.test(detail[2]!)) return null;
  return `${detail[1]}/${detail[2]}/`;
}
function inputFor(outputRoute: string): string {
  const moduleRoute = moduleRoutes.get(outputRoute);
  if (moduleRoute) return moduleRoute;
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
function withLangZh(inputRoute: string): string {
  const target = routeUrl(inputRoute);
  target.searchParams.set("lang", "zh");
  return `${target.pathname}${target.search}`;
}
async function batches<T>(values: T[], task: (value: T) => Promise<void>, size = 6) {
  for (let i = 0; i < values.length; i += size) await Promise.all(values.slice(i, i + size).map(task));
}

// The API caps a page at 40 even if a higher limit is requested. Follow its
// cursors so new stories do not displace everything after the first page.
async function readTimeline(query: URLSearchParams, limit = LIMITS.liveItems): Promise<Timeline> {
  query.set("limit", "40");
  const first = await get(`/api/site/timeline?${query}`).then((r) => r.json() as Promise<Timeline>);
  const seen = new Set(first.cards.map((card) => card.key));
  const seenCursors = new Set<string>();
  while (first.nextCursor && first.cards.length < limit) {
    const cursor = first.nextCursor;
    if (seenCursors.has(cursor)) throw new Error("Timeline returned a repeated cursor");
    seenCursors.add(cursor);
    query.set("cursor", cursor);
    const next = await get(`/api/site/timeline?${query}`).then((r) => r.json() as Promise<Timeline>);
    for (const card of next.cards) if (!seen.has(card.key)) { seen.add(card.key); first.cards.push(card); }
    Object.assign(first.dayCounts, next.dayCounts);
    first.nextCursor = next.nextCursor;
  }
  return first;
}

const [selected, all, timeline, pool, firstPartyPool, hot, stats, snapshots] = await Promise.all([
  get("/api/v1/items?mode=selected&window=7d&limit=100").then((r) => r.json() as Promise<V1ItemsResult>),
  get("/api/v1/items?mode=all&window=7d&limit=100").then((r) => r.json() as Promise<V1ItemsResult>),
  readTimeline(new URLSearchParams()),
  get("/api/site/pool").then((r) => r.json() as Promise<Pool>),
  get("/api/site/pool?channel=firstParty").then((r) => r.json() as Promise<Pool>),
  get("/api/site/hot").then((r) => r.json() as Promise<HotResponse>).catch(() => null),
  get("/api/site/stats").then((r) => r.json() as Promise<SiteStats>).catch(() => null),
  Promise.all(PAGES_MODULES.map((module) => module.read(get))),
]);
if (selected.schemaVersion !== 1 || all.schemaVersion !== 1 || !Array.isArray(timeline.cards)) throw new Error("Unexpected publication data");
const items = new Map<string, Item>();
for (const item of [...all.items, ...selected.items]) if (idPattern.test(item.id)) items.set(item.id, item);
const poolItems = new Map<string, PoolItem>();
for (const item of pool.items) if (idPattern.test(item.id)) poolItems.set(item.id, item);
// The upstream pool exposes at most 50 pages. Capture every page it exposes (including first-party pool pages).
const furtherPoolPages = Array.from({ length: Math.max(0, Math.min(pool.pageCount, 50) - 1) }, (_value, i) => i + 2);
const furtherFirstPartyPages = Array.from({ length: Math.max(0, Math.min(firstPartyPool.pageCount, 50) - 1) }, (_value, i) => i + 2);
const furtherPools: Pool[] = [];
const furtherFirstPartyPools: Pool[] = [];
await Promise.all([
  batches(furtherPoolPages, async (page) => {
    furtherPools[page - 2] = await get(`/api/site/pool?page=${page}`).then((r) => r.json() as Promise<Pool>);
  }),
  batches(furtherFirstPartyPages, async (page) => {
    furtherFirstPartyPools[page - 2] = await get(`/api/site/pool?channel=firstParty&page=${page}`).then((r) => r.json() as Promise<Pool>);
  }),
]);
for (const result of furtherPools) {
  for (const item of result.items) if (idPattern.test(item.id)) poolItems.set(item.id, item);
}
const firstPartyPoolItems = new Map<string, PoolItem>();
for (const result of [firstPartyPool, ...furtherFirstPartyPools]) {
  for (const item of result.items) if (idPattern.test(item.id)) firstPartyPoolItems.set(item.id, item);
}
const firstPartyIds = new Set(firstPartyPoolItems.keys());
const firstPartyPage1Ids = new Set(firstPartyPool.items.filter((item) => idPattern.test(item.id)).map((item) => item.id));
// Include first-party representatives folded behind media articles in the unfiltered pool while
// respecting the live window so mature sites stay within the L1 detail page budget.
const poolTimestamps = [...poolItems.values()].map((item) => Date.parse(item.timelineAt)).filter(Number.isFinite);
const oldestPoolMs = poolItems.size >= LIMITS.liveItems && poolTimestamps.length
  ? Math.min(...poolTimestamps)
  : Number.NEGATIVE_INFINITY;
const firstPartyOnlyItems = new Map<string, PoolItem>();
for (const [id, item] of firstPartyPoolItems) {
  if (poolItems.has(id)) continue;
  const ts = Date.parse(item.timelineAt);
  if (firstPartyPage1Ids.has(id) || !Number.isFinite(ts) || ts >= oldestPoolMs) {
    firstPartyOnlyItems.set(id, item);
  }
}
const moduleRoutes = new Map(snapshots.flatMap(({ routes }) => Object.entries(routes)));
const moduleFiles = new Map<string, string>();
for (const snapshot of snapshots) {
  for (const [file, content] of Object.entries(snapshot.files ?? {})) {
    const normalized = file.replace(/^\/+/, "");
    if (!/^[a-z0-9][a-z0-9/_.-]*$/i.test(normalized) || normalized.split("/").some((part) => !part || part === "." || part === "..")) {
      throw new Error(`Unsafe module Pages file path: ${file}`);
    }
    moduleFiles.set(normalized, content);
  }
}
// Keep compressed SSR responses between passes. Parsing a page only materializes that page.
const pages = new Map<string, Uint8Array>();
let stagedBytes = 0;
function stagePage(route: string, markup: string) {
  const compressed = gzipSync(markup, { level: 1 });
  stagedBytes += compressed.length - (pages.get(route)?.length ?? 0);
  if (stagedBytes > LIMITS.stagedHtmlBytes) throw new Error("Pages staged HTML memory ceiling exceeded");
  pages.set(route, compressed);
}
function pageMarkup(route: string) {
  const compressed = pages.get(route);
  return compressed ? gunzipSync(compressed).toString("utf8") : undefined;
}
const primary = ["", "all/", "hot/", "daily/", "daily/archive/", "weekly/", "monthly/", "topics/", "starred/", "about/", "terms/", "privacy/", "changelog/", "more/", ...moduleRoutes.keys()];
for (const section of ["selected", "all"]) {
  primary.push(`filtered/${section}/first-party/`);
  for (const category of categories) primary.push(`filtered/${section}/${category}/`);
}
// L1 keeps only page 1 of every filter dimension; deeper filtering is served by the local search
// page, so one crowded category can never multiply the snapshot.
for (const page of furtherPoolPages) primary.push(`all/page/${page}/`);
checkRouteCapacity(primary);
await batches(primary, async (route) => { stagePage(route, await html(inputFor(route))); });

// The original home loads more while scrolling. Render those same cards with the
// original components so the static edition also shows the later pages.
// L1 is fixed: the newest 2,000 reports. Older items outside the live window are dropped from the
// static snapshot, so a reader scrolling the snapshot never reaches past the same window the live site keeps.
const LIVE_ITEMS = LIMITS.liveItems;
const timelines = new Map<string, Timeline>([["", timeline]]);
const groupRequests = new Map<string, string>();
const groupReports = new Map<string, GroupReportsResponse>();
const selectedFilters = primary.filter((route) => route.startsWith("filtered/selected/"));
await batches(selectedFilters, async (route) => {
  const query = routeUrl(inputFor(route)).searchParams;
  timelines.set(route, await readTimeline(query, 40));
});
// A grouped event keeps its first report's anchor, but its chosen representative
// can be a genuinely newer selected report. Show that representative on its own
// publication day rather than placing today's report under yesterday's heading.
for (const [route, current] of timelines) {
  current.cards = current.cards.map((card) => {
    const published = card.item.publishedAt;
    if (!card.group || !published || !Number.isFinite(Date.parse(published)) ||
        Date.parse(published) <= Date.parse(card.anchorAt) || beijingDate(published) === beijingDate(card.anchorAt)) return card;
    return { ...card, anchorAt: published };
  }).sort((a, b) => Date.parse(b.anchorAt) - Date.parse(a.anchorAt)).slice(0, LIVE_ITEMS);
  // A filter page is a page-1 view: its newest 40 cards are enough, and its deeper cards stay in
  // the search page rather than being rendered (and re-rendered) for every dimension.
  if (route !== "") current.cards = current.cards.slice(0, 40);
  current.dayCounts = {};
  for (const card of current.cards) {
    const day = beijingDate(card.anchorAt);
    current.dayCounts[day] = (current.dayCounts[day] ?? 0) + 1;
  }
}
const GROUP_TOGGLE_TEXT = /^(?:另外\s*\d+\s*家也报道了|\d+\s*篇报道|\d+\s+more\s+sources?|\d+\s+reports?)$/i;
function findGroupToggles(root: ReturnType<typeof load>, scope?: ReturnType<ReturnType<typeof load>>) {
  const container = scope ?? root("body");
  const marked = container.find("button[data-group-toggle]");
  return marked.length ? marked : container.find("button[aria-expanded]").filter((_i, el) => GROUP_TOGGLE_TEXT.test(root(el).text().trim()));
}
function injectTimeline($: ReturnType<typeof load>, currentTimeline: Timeline, route: string, lang: SiteLang) {
  const first = $("section[aria-label]").filter((_i, el) => /^\d{4}-\d{2}-\d{2}$/.test($(el).attr("aria-label") ?? "")).first();
  if (!first.length) return false;
  first.before('<span data-snapshot-timeline-anchor=""></span>');
  $("section[aria-label]").filter((_i, el) => /^\d{4}-\d{2}-\d{2}$/.test($(el).attr("aria-label") ?? "")).remove();
  const groups = new Map<string, Timeline["cards"]>();
  for (const card of currentTimeline.cards) {
    const day = beijingDate(card.anchorAt);
    const group = groups.get(day) ?? [];
    group.push(card);
    groups.set(day, group);
  }
  let pictured = 0;
  let groupIndex = 0;
  for (const [day, cards] of groups) {
    const wrapped = load(renderTimelineSection(day, beijingDate(Date.now()), currentTimeline.dayCounts[day] ?? cards.length, groupIndex === 0, lang));
    const section = wrapped("section").first();
    for (const card of cards) {
      const isPictured = !(card.item.channel === "x" && !!card.item.x) && !!card.item.image;
      const imagePriority = isPictured ? (pictured === 0 ? "high" : pictured < 3 ? "eager" : undefined) : undefined;
      if (isPictured) pictured++;
      const rendered = load(renderTimelineSlot(card, currentTimeline.filters, imagePriority, lang));
      const slot = rendered("li[data-card-key]").first();
      if (card.group?.memberIds?.length) slot.attr("data-snapshot-member-ids", JSON.stringify(card.group.memberIds.filter((id) => idPattern.test(id))));
      if (card.group && idPattern.test(card.group.factId) && (card.group.additionalSourceCount > 0 || card.group.reportCount > 1)) {
        const query = routeUrl(inputFor(route)).searchParams;
        const target = `/api/site/groups/${encodeURIComponent(card.group.factId)}/reports${query.size ? `?${query}` : ""}`;
        const groupKey = createHash("sha256").update(target).digest("hex").slice(0, 20);
        groupRequests.set(groupKey, target);
        findGroupToggles(rendered, slot).attr("data-snapshot-group", groupKey).removeAttr("aria-haspopup");
      }
      if (slot.length) section.find("ol").first().append(rendered.html(slot));
    }
    $("[data-snapshot-timeline-anchor]").before(wrapped.html(section));
    groupIndex++;
  }
  $("[data-snapshot-timeline-anchor]").remove();
  return true;
}
function injectPoolGroups($: ReturnType<typeof load>, route: string, allowNewRequests = true) {
  let changed = false;
  const query = routeUrl(inputFor(route)).searchParams;
  query.delete("page");
  $("article[data-item-id]").each((_i, el) => {
    const article = $(el);
    const id = article.attr("data-item-id") ?? "";
    const group = route === "filtered/all/first-party/"
      ? (firstPartyPoolItems.get(id)?.group ?? poolItems.get(id)?.group)
      : (poolItems.get(id)?.group ?? firstPartyPoolItems.get(id)?.group);
    if (!group || !idPattern.test(group.factId) || (group.additionalSourceCount <= 0 && group.reportCount <= 1)) return;
    const toggle = findGroupToggles($, article);
    if (!toggle.length) return;
    const target = `/api/site/groups/${encodeURIComponent(group.factId)}/reports${query.size ? `?${query}` : ""}`;
    const groupKey = createHash("sha256").update(target).digest("hex").slice(0, 20);
    if (!groupRequests.has(groupKey) && (!allowNewRequests || groupRequests.size >= LIMITS.dimensions.groups.routes)) return;
    groupRequests.set(groupKey, target);
    toggle.attr("data-snapshot-group", groupKey).removeAttr("aria-haspopup");
    changed = true;
  });
  return changed;
}
function injectHotStrip($: ReturnType<typeof load>, entries: NonNullable<HotResponse>["entries"], lang: SiteLang) {
  if (!entries.length || entries.length >= 3 || $("#hot-topics").length) return false;
  const strip = renderHotStrip(entries.map((entry) => ({
    rank: entry.rank, title: entry.story.title, titleEn: entry.story.titleEn ?? null, heat: entry.heat, trend: entry.trend,
    storyPublicId: entry.story.publicId, itemId: null,
    participants: entry.participants, participantCount: entry.participantCount,
  })), lang);
  const firstDay = $("section[aria-label]").filter((_i, el) => /^\d{4}-\d{2}-\d{2}$/.test($(el).attr("aria-label") ?? "")).first();
  if (firstDay.length) firstDay.parent().before(strip);
  else $("main .pb-6").first().append(strip);
  return true;
}
for (const [route, currentTimeline] of timelines) {
  const $ = load(pageMarkup(route)!);
  if (injectTimeline($, currentTimeline, route, "en")) stagePage(route, $.html());
}
for (const route of [...pages.keys()].filter((r) => r === "all/" || r.startsWith("all/page/") || r.startsWith("filtered/all/"))) {
  const markup = pageMarkup(route);
  if (!markup) continue;
  const $ = load(markup);
  if (injectPoolGroups($, route, true)) stagePage(route, $.html());
}
if (groupRequests.size > LIMITS.dimensions.groups.routes) throw new Error("Pages groups route ceiling exceeded");
await batches([...groupRequests], async ([key, target]) => {
  try {
    const result = await get(target).then((r) => r.json() as Promise<GroupReportsResponse>);
    if (Array.isArray(result.reports)) groupReports.set(key, result);
  } catch { /* Keep the source count if the report group is temporarily unavailable. */ }
});

// AIHOT hides the strip until it has three stories. A new GAMESNEWS can have fewer;
// use the same component and the real public ranking instead of hiding those stories.
if (hot?.entries.length && hot.entries.length < 3) {
  for (const route of ["", ...selectedFilters]) {
    const $ = load(pageMarkup(route)!);
    if (injectHotStrip($, hot.entries, "en")) stagePage(route, $.html());
  }
}

const feedTitles: Record<string, string> = {
  "feed.xml": "Featured",
  "feed/all.xml": "All News",
  "feed/daily.xml": "Daily",
  "feed/weekly.xml": "Weekly",
  "feed/monthly.xml": "Monthly",
  "feed/zh.xml": "精选 (中文)",
  "feed/zh/all.xml": "全部动态 (中文)",
  "feed/zh/daily.xml": "日报 (中文)",
  "feed/zh/weekly.xml": "周报 (中文)",
  "feed/zh/monthly.xml": "月报 (中文)",
};
const feedDocuments = new Map<string, ReturnType<typeof load>>();
// RSS emits absolute URLs against SITE_URL, which may be a different host or path from --source.
const feedBases = new Set([`${origin}/`, "http://localhost:3000/", "http://127.0.0.1:3000/", site.href]);
await batches(Object.keys(feedTitles), async (feedPath) => {
  try {
    const $ = load(await (await get(`/${feedPath}`)).text(), { xml: true });
    if (!$('rss > channel').length) return;
    const self = new URL($('channel > atom\\:link[rel="self"]').attr("href") ?? `/${feedPath}`, origin);
    if (!/^https?:$/.test(self.protocol) || self.username || self.password || self.search || self.hash || !self.pathname.endsWith(`/${feedPath}`)) return;
    feedBases.add(self.href.slice(0, -feedPath.length));
    feedDocuments.set(feedPath, $);
  } catch { /* Unavailable feeds are omitted from the snapshot and its links. */ }
});
const orderedFeedBases = [...feedBases].sort((a, b) => b.length - a.length);
function feedSourceUrl(raw: string): URL | null {
  try {
    const href = new URL(raw, origin).href;
    const base = orderedFeedBases.find((candidate) => href.startsWith(candidate));
    if (base && raw.trim()) return new URL(`${origin}/${href.slice(base.length)}`);
  } catch { /* Ignore invalid URLs. */ }
  return null;
}
const isFeedPath = (pathname: string) => /^\/feed(?:\.xml$|\/)/.test(pathname);

// Export linked public detail pages. Feed entries can outlast the HTML lists that originally linked to them.
const pending = new Set<string>();
const addDetail = (dest: string | null) => {
  if (dest && /^(?:items\/[^/?]+(?:\/original)?|(?:story|daily|weekly|monthly)\/[^/?]+|topics\/[^/?]+(?:\/page\/\d+)?)\/$/.test(dest) && !pages.has(dest)) pending.add(dest);
};
for (const $ of feedDocuments.values()) {
  $("item > link").each((_i, el) => {
    const local = feedSourceUrl($(el).text().trim());
    if (local) addDetail(destination(local));
  });
}
const addLinks = (markup: string) => {
  const $ = load(markup);
  $("a[href]").each((_i, el) => {
    const local = asLocal($(el).attr("href") ?? "");
    if (!local) return;
    const dest = destination(local);
    addDetail(dest);
  });
};
for (const route of [...pages.keys()].sort()) addLinks(pageMarkup(route)!);
for (const item of items.values()) pending.add(`items/${item.id}/`);
for (const item of poolItems.values()) pending.add(`items/${item.id}/`);
for (const item of firstPartyOnlyItems.values()) pending.add(`items/${item.id}/`);
for (const item of stats?.latest ?? []) if (idPattern.test(item.id)) pending.add(`items/${item.id}/`);
for (const group of groupReports.values()) for (const report of group.reports) if (idPattern.test(report.id)) pending.add(`items/${report.id}/`);
const failed = new Set<string>();
const detailRedirects = new Map<string, string>();
while (pending.size) {
  const batch = [...pending].sort().filter((route) => !pages.has(route) && !failed.has(route));
  pending.clear();
  checkRouteCapacity([...pages.keys(), ...batch]);
  if (!batch.length) break;
  const detailFailures: string[] = [];
  await batches(batch, async (route) => {
    const inputRoute = inputFor(route);
    try {
      const markup = await detailHtml(inputRoute);
      stagePage(route, markup);
      addLinks(markup);
    } catch (error) {
      if (error instanceof DetailUnavailableError) {
        failed.add(route);
        if (error.redirectTo) {
          detailRedirects.set(route, error.redirectTo);
          addDetail(error.redirectTo);
        }
      } else {
        const reason = error instanceof Error ? error.message : String(error);
        detailFailures.push(`${inputRoute} (${reason})`);
      }
    }
  });
  if (detailFailures.length) {
    throw new Error(`Aborting snapshot export after upstream detail failure(s):\n  ${detailFailures.join("\n  ")}`);
  }
}
function resolveExportedDest(dest: string): string {
  let current = dest;
  const seen = new Set<string>();
  while (detailRedirects.has(current) && !seen.has(current)) {
    seen.add(current);
    current = detailRedirects.get(current)!;
  }
  return current;
}

for (const [feedPath, $] of feedDocuments) {
  const rewriteReference = (raw: string) => {
    const local = feedSourceUrl(raw.trim());
    if (!local) return raw;
    const dest = destination(local);
    return dest !== null && pages.has(dest) ? publicUrl(dest) + local.hash : null;
  };
  $("channel > link, item > link").each((_i, el) => {
    const link = $(el);
    const target = rewriteReference(link.text());
    if (target) link.text(target);
    else link.remove();
  });
  $('channel > atom\\:link[rel="self"]').attr("href", publicUrl(feedPath));
  const generator = $("channel > generator");
  generator.text(generator.text().replace(/\s+\(https?:\/\/[^)]+\)$/, ""));
  if (feedPath === "feed.xml" || feedPath === "feed/zh.xml") {
    const description = $("channel > description");
    description.text(description.text()
      .replace(/；需要阅读器内全文可改订 \/feed\/(?:zh\/)?full\.xml。$/, "。")
      .replace(/;\s*switch to \/feed\/(?:zh\/)?full\.xml[^.]*\./i, "."));
  }
  $("item > description").each((_i, el) => {
    const description = $(el);
    const fragment = load(description.text(), {}, false);
    fragment("a[href]").each((_j, anchor) => {
      const link = fragment(anchor);
      const raw = link.attr("href")!;
      const target = rewriteReference(raw);
      if (!target) link.replaceWith(link.contents());
      else if (target !== raw) {
        link.attr("href", target);
        if (link.text() === raw) link.text(target);
      }
    });
    description.text(fragment.html());
  });
  await emit(feedPath, $.xml());
}

// The static event pages need the same public report metadata that powers their
// filters, ordering and heat chart in the live reader.
const stories = new Map<string, StoryDetail>();
await batches([...pages.keys()].filter((route) => /^story\/[a-zA-Z0-9_-]+\/$/.test(route)), async (route) => {
  try {
    const id = route.split("/")[1]!;
    const story = await get(`/api/site/stories/${encodeURIComponent(id)}`).then((r) => r.json() as Promise<StoryDetail>);
    if (Array.isArray(story.timeline) && Array.isArray(story.developments) && Array.isArray(story.heat)) stories.set(route, story);
  } catch { /* Keep the text and links when optional interactive data is unavailable. */ }
});

// The original report's drawings need its issue number and archive, not a live API.
// Gather only publicly exported editions; a calendar dot must never lead to a missing page.
type ReportVisual = { kind: ReportKind; key: string; issueNumber: number; index: ReportLatestPage["index"] };
const reportVisuals = new Map<string, ReportVisual>();
const reportRoutes = [...pages.keys()].filter((route) => {
  if (!/^(daily|weekly|monthly)\/(?:[0-9W-]+\/)?$/.test(route)) return false;
  const markup = pageMarkup(route)!;
  return markup.includes('id="report-start"') && markup.includes("<canvas");
});
await batches(reportRoutes, async (route) => {
  const [kindPart, key] = route.split("/");
  const kind = kindPart as ReportKind;
  try {
    let report: ReportDetail | null;
    let index: ReportLatestPage["index"];
    if (key) {
      [report, index] = await Promise.all([
        get(`/api/site/reports/${kind}/${key}`).then((r) => r.json() as Promise<ReportDetail>),
        get(`/api/site/reports/${kind}/navigation/${key}`).then((r) => r.json() as Promise<ReportNavigationResponse>).then((data) => data.items),
      ]);
    } else {
      const latest = await get(`/api/site/reports/${kind}/latest-page`).then((r) => r.json() as Promise<ReportLatestPage>);
      ({ report, index } = latest);
    }
    if (report && /^[0-9W-]+$/.test(report.key)) reportVisuals.set(route, {
      kind, key: report.key, issueNumber: report.issueNumber,
      index: index.filter((item) => item.key === report!.key || pages.has(`${kind}/${item.key}/`)),
    });
  } catch { /* Textual report remains usable if its optional drawings cannot load. */ }
});

// Use the exact compiled CSS from the running site, including its desktop and phone layouts.
const homeDocument = load(pageMarkup("")!);
const styleHref = homeDocument('link[rel="stylesheet"]').first().attr("href");
if (!styleHref || !/^\/assets\/[a-zA-Z0-9_.-]+\.css$/.test(styleHref)) throw new Error("Original site stylesheet not found");
await emit(styleHref.slice(1), new Uint8Array(await (await get(styleHref)).arrayBuffer()));
// Newspaper mastheads use external SVG <use> references. Copy the original assets
// and keep the fragment when converting them to the Pages subdirectory.
const vectorRoutes = new Set<string>();
for (const route of pages.keys()) {
  const $ = load(pageMarkup(route)!);
  $("use[href]").each((_i, el) => {
    const local = asLocal($(el).attr("href") ?? "");
    if (local && /^\/assets\/[a-zA-Z0-9_.-]+\.svg$/.test(local.pathname)) vectorRoutes.add(local.pathname);
  });
}
const vectors = new Set<string>();
await batches([...vectorRoutes], async (route) => {
  let bytes: Uint8Array;
  try { bytes = new Uint8Array(await (await get(route)).arrayBuffer()); }
  catch { return; /* An optional illustration must not stop news publication. */ }
  if (bytes.length > 1_000_000) return;
  await emit(route.slice(1), bytes);
  vectors.add(route);
});
const shareImage = await (await get("/og/site.png")).arrayBuffer();
await emit("og/site.png", new Uint8Array(shareImage));
const clientSource = await readFile(new URL("../deploy/pages/static.js", import.meta.url), "utf8");
const clientHash = createHash("sha256").update(clientSource).digest("hex").slice(0, 12);
const clientPath = `assets/snapshot-${clientHash}.js`;
await emit(clientPath, clientSource);
const swSource = await readFile(new URL("../deploy/pages/sw.js", import.meta.url), "utf8");
await emit("sw.js", swSource);
// The shared brand config contains the development default URL, even though the
// illustration does not use it. Keep the published bundle entirely public-facing.
const riverSource = (await readFile(new URL("../deploy/pages/river.bundle.js", import.meta.url), "utf8"))
  .replaceAll("http://localhost:3000", publicUrl().replace(/\/$/, ""));
const riverPath = `assets/river-${createHash("sha256").update(riverSource).digest("hex").slice(0, 12)}.js`;
await emit(riverPath, riverSource);
const reportSource = (await readFile(new URL("../deploy/pages/report.bundle.js", import.meta.url), "utf8"))
  .replaceAll("http://localhost:3000", publicUrl().replace(/\/$/, ""));
const reportPath = `assets/report-${createHash("sha256").update(reportSource).digest("hex").slice(0, 12)}.js`;
await emit(reportPath, reportSource);
const storySource = (await readFile(new URL("../deploy/pages/story.bundle.js", import.meta.url), "utf8"))
  .replaceAll("http://localhost:3000", publicUrl().replace(/\/$/, ""));
const storyPath = `assets/story-${createHash("sha256").update(storySource).digest("hex").slice(0, 12)}.js`;
await emit(storyPath, storySource);
for (const route of [...reportVisuals.keys()].sort()) {
  const visual = reportVisuals.get(route)!;
  await emit(`report-data/${visual.kind}-${visual.key}.json`, JSON.stringify(visual));
}
function exportGroupReportMeta(report: GroupReportsResponse["reports"][number]) {
  if (!idPattern.test(report.id)) return null;
  const external = original(report.originalUrl);
  const available = pages.has(`items/${report.id}/`);
  if (!available && !external) return null;
  const pooled = poolItems.get(report.id) ?? firstPartyPoolItems.get(report.id);
  const category = report.category ?? pooled?.category ?? null;
  const channel = report.channel ?? pooled?.channel;
  const tags = report.tags ?? pooled?.tags;
  const firstParty = typeof report.firstParty === "boolean" ? report.firstParty : firstPartyIds.has(report.id);
  return {
    id: report.id,
    source: report.source.name,
    external,
    available,
    ...(category ? { category } : {}),
    ...(channel ? { channel } : {}),
    firstParty,
    ...(tags?.length ? { tags } : {}),
  };
}
for (const [key, group] of groupReports) {
  await emit(`groups/${key}.json`, JSON.stringify({ reports: group.reports.flatMap((report) => {
    const meta = exportGroupReportMeta(report);
    if (!meta) return [];
    const { external, ...fields } = meta;
    return [{
      ...fields,
      title: report.title,
      ...(report.titleEn ? { titleEn: report.titleEn } : {}),
      ...(report.sourceLanguage ? { sourceLanguage: report.sourceLanguage } : {}),
      original: external,
    }];
  }) }));
}
const extraCss = await readFile(new URL("../deploy/pages/static.css", import.meta.url), "utf8");
const cssHash = createHash("sha256").update(extraCss).digest("hex").slice(0, 12);
const extraCssPath = `assets/snapshot-${cssHash}.css`;
await emit(extraCssPath, extraCss);
// Move repeated line icons out of HTML while keeping the original SVG's sizing and ARIA.
const iconShapes = new Map<string, string>();
function useIcons($: ReturnType<typeof load>) {
  $("svg[viewBox='0 0 24 24']").each((_i, node) => {
    const svg = $(node);
    if (!svg.children().length || svg.children().toArray().some((shape) => !/^(?:circle|ellipse|line|path|polygon|polyline|rect)$/.test(shape.tagName))) return;
    const shape = svg.html()?.trim();
    if (!shape || shape.length < 80 || /(?:id|style|href|class|on[a-z]+)=|url\(/i.test(shape)) return;
    const key = `icon-${createHash("sha256").update(shape).digest("hex").slice(0, 20)}`;
    iconShapes.set(key, shape);
    svg.html(`<use href="__GAMESNEWS_ICON_SPRITE__#${key}"></use>`);
  });
}
function replaceKnownIcons($: ReturnType<typeof load>, spriteHref: string) {
  if (!iconShapes.size) return;
  $("svg[viewBox='0 0 24 24']").each((_i, node) => {
    const svg = $(node);
    if (!svg.children().length || svg.children().toArray().some((shape) => !/^(?:circle|ellipse|line|path|polygon|polyline|rect)$/.test(shape.tagName))) return;
    const shape = svg.html()?.trim();
    if (!shape || shape.length < 80 || /(?:id|style|href|class|on[a-z]+)=|url\(/i.test(shape)) return;
    const key = `icon-${createHash("sha256").update(shape).digest("hex").slice(0, 20)}`;
    if (iconShapes.has(key)) svg.html(`<use href="${spriteHref}#${key}"></use>`);
  });
}
for (const route of pages.keys()) {
  const $ = load(pageMarkup(route)!);
  useIcons($);
  stagePage(route, $.html());
}
const spriteContent = '<svg xmlns="http://www.w3.org/2000/svg">' + [...iconShapes].sort(([a], [b]) => a.localeCompare(b))
  .map(([key, shape]) => `<g id="${key}">${shape}</g>`).join("") + "</svg>";
const spritePath = `assets/icons-${createHash("sha256").update(spriteContent).digest("hex").slice(0, 20)}.svg`;
if (iconShapes.size) await emit(spritePath, spriteContent);

// Required HTML and data are rendered after media remapping. Reserve their exact file slots now.
const homeTimelineBucket = "assets/timeline/home/";
const firstChunkSize = 15;
function homeTimelineParts($: ReturnType<typeof load>, rootScope?: ReturnType<ReturnType<typeof load>>) {
  const scope = rootScope ?? $("main");
  const sections = scope.find("section[aria-label]").filter((_i, el) => /^\d{4}-\d{2}-\d{2}$/.test($(el).attr("aria-label") ?? ""));
  let seen = 0;
  const parts = sections.toArray().map((el) => {
    const section = $(el);
    const slots = section.find("li[data-card-key]").toArray();
    const removed = slots.slice(Math.max(0, firstChunkSize - seen));
    seen += slots.length;
    return { section, day: section.attr("aria-label")!, removed };
  });
  return { root: sections.first().parent(), parts };
}
const homeChunkSlots = homeTimelineParts(load(pageMarkup("")!)).parts
  .filter(({ removed }) => removed.length).map(({ day }) => homeTimelineBucket + day);
const isExcludedSitemapRoute = (route: string) =>
  route.startsWith("filtered/") ||
  route.startsWith("all/page/") ||
  route.startsWith("search/") ||
  route.startsWith("starred/") ||
  route.startsWith("more/") ||
  /^topics\/[^/]+\/page\//.test(route) ||
  /^items\/[^/]+\/original\/$/.test(route);
const zhRoute = (route: string) => `zh/${route}`;
const hasIndexBlock = ($: ReturnType<typeof load>, agent: "robots" | "googlebot") =>
  $(`meta[name="${agent}"]`).toArray().some((el) => /\b(?:noindex|none)\b/i.test($(el).attr("content") ?? ""));
const noindex = ($: ReturnType<typeof load>) => hasIndexBlock($, "robots");
const bilingualCandidates = new Set([...pages.keys()].filter((route) =>
  !isExcludedSitemapRoute(route) && !noindex(load(pageMarkup(route)!))));
fileReservations.reserve([
  ...[...pages.keys()].map((route) => `${route}index.html`),
  ...moduleFiles.keys(),
  "about-data.json", "search-index.json", "search-feed.json", "search/index.html", ".nojekyll",
  "robots.txt", "sitemap.xml", ...(cname ? ["CNAME"] : []),
  ...(indexNowKey !== null ? [`${indexNowKey}.txt`] : []),
  ...homeChunkSlots, ...(homeChunkSlots.length ? [homeTimelineBucket + "index"] : []),
]);
// Probe the actual localized response before optional assets can consume its slot.
const stagedZh = new Map<string, Uint8Array | null>();
await batches([...bilingualCandidates], async (route) => {
  let raw: string;
  try {
    raw = await detailHtml(withLangZh(inputFor(route)));
  } catch (error) {
    if (!(error instanceof DetailUnavailableError)) throw error;
    stagedZh.set(route, null);
    return;
  }
  const bytes = gzipSync(raw, { level: 1 });
  stagedBytes += bytes.length;
  if (stagedBytes > LIMITS.stagedHtmlBytes) throw new Error("Pages staged bilingual HTML memory ceiling exceeded");
  stagedZh.set(route, bytes);
  const $ = load(raw);
  if (/^zh(?:-|$)/i.test($("html").attr("lang") ?? "") && !noindex($) && $("main#main").html()) {
    fileReservations.reserve([`${zhRoute(route)}index.html`]);
  }
});
const optionalFileSlots = fileReservations.available;
for (const asset of ["/favicon.ico", "/icon.png", "/apple-icon.png"]) {
  let bytes: Uint8Array;
  try { bytes = new Uint8Array(await (await get(asset)).arrayBuffer()); }
  catch { continue; /* An optional icon can be absent. */ }
  await emitPageAsset(asset.slice(1), bytes);
}
const ogPageCardName = (raw: string | undefined): string | null => {
  const parsed = raw ? URL.parse(raw, origin) : null;
  const match = parsed?.pathname.match(/^\/og\/pages\/([a-z0-9-]+)\.png$/);
  return match ? match[1]! : null;
};
const ogPageNames = new Set<string>();
for (const route of pages.keys()) {
  const $ = load(pageMarkup(route)!);
  const name = ogPageCardName($('meta[property="og:image"]').attr("content"));
  if (name) ogPageNames.add(name);
}
const exportedOgPages = new Set<string>();
for (const name of [...ogPageNames].sort()) {
  let bytes: Uint8Array;
  try {
    const response = await get(`/og/pages/${name}.png`);
    if (!response.headers.get("content-type")?.toLowerCase().startsWith("image/png")) continue;
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch { continue; /* Missing share cards fall back to og/site.png. */ }
  if (await emitPageAsset(`og/pages/${name}.png`, bytes)) exportedOgPages.add(name);
}
// Cache the original site's public image proxies so the static reader never points visitors back to
// the private server. Collection covers every snapshot surface, not only initial HTML: emitted JSON
// (search index, groups, report data) and the search/starred fallback card markup use the same map.
const mediaRoutes = new Map<string, Set<string>>();
const primaryMedia = new Set<string>();
const previousMedia = new Set<string>();
if (values.previous) {
  try {
    const history = JSON.parse((await readPrevious(".pages-asset-history.json")).toString("utf8"));
    if (Array.isArray(history.current)) {
      for (const file of history.current) if (typeof file === "string" && /^media\/[a-f0-9]+\.[a-z]+$/.test(file)) previousMedia.add(file);
    }
  } catch { /* A missing or malformed manifest leaves only the new-media admission limit. */ }
}
const collectMedia = (raw: string | null | undefined, primary = true) => {
  const local = raw ? asLocal(raw) : null;
  if (local && /^\/(?:api\/img-proxy|media\/)/.test(local.pathname)) {
    const identity = mediaIdentity(local);
    const routes = mediaRoutes.get(identity) ?? new Set<string>();
    routes.add(local.pathname + local.search);
    mediaRoutes.set(identity, routes);
    if (primary) primaryMedia.add(identity);
  }
};
const srcsetCandidates = (value: string) => value.split(",").flatMap((part) => {
  const match = part.trim().match(/^(\S+)(?:\s+(\d+w|(?:\d+(?:\.\d+)?|\.\d+)x))?$/);
  return match ? [{ url: match[1]!, descriptor: match[2] ?? "" }] : [];
});
const withinWidth = (descriptor: string, maxWidth?: number) => {
  if (!maxWidth) return true;
  const match = descriptor.match(/^(\d+)w$/);
  return !match || Number(match[1]) <= maxWidth;
};
const collectSrcset = (value: string, maxWidth?: number) => {
  const all = srcsetCandidates(value);
  const kept = all.filter((c) => withinWidth(c.descriptor, maxWidth));
  const selected = kept.length ? kept : all.filter((c) => /^\d+w$/.test(c.descriptor)).sort((a, b) => Number.parseInt(a.descriptor, 10) - Number.parseInt(b.descriptor, 10)).slice(0, 1);
  for (const candidate of selected) collectMedia(candidate.url, false);
};
const collectMediaTree = (value: unknown, maxWidth?: number, depth = 0, key = "") => {
  if (!value || depth > 8) return;
  if (typeof value === "string") {
    if (key.toLowerCase() === "srcset") collectSrcset(value, maxWidth);
    else collectMedia(value);
    return;
  }
  if (typeof value !== "object") return;
  for (const [name, child] of Object.entries(value)) collectMediaTree(child, maxWidth, depth + 1, name);
};
const JSON_LD_URL_KEYS = new Set(["url", "@id", "item", "mainEntityOfPage"]);
const JSON_LD_ASSET_KEYS = new Set(["logo", "image", "contentUrl"]);
const ROOT_ENTITY_HASHES = new Set(["#organization", "#website", "#dataset"]);

function hasLdType(node: Record<string, unknown>, target: string): boolean {
  const type = node["@type"];
  return type === target || (Array.isArray(type) && type.includes(target));
}

function isLocalOrigin(parsed: URL): boolean {
  return parsed.origin === origin || ((parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") && parsed.port === "3000");
}

function localRelativePath(parsed: URL): string {
  const baseNoSlash = site.pathname.slice(0, -1);
  if (site.pathname !== "/" && parsed.pathname.startsWith(site.pathname)) {
    return parsed.pathname.slice(site.pathname.length);
  }
  if (baseNoSlash && parsed.pathname === baseNoSlash) return "";
  return parsed.pathname.slice(1);
}

function localProxyOrMediaUrl(raw: string): URL | null {
  const isRelative = raw.startsWith("/") && !raw.startsWith("//");
  const parsed = isRelative ? URL.parse(raw, origin) : URL.parse(raw);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return null;
  if (!isRelative && !isLocalOrigin(parsed) && parsed.origin !== site.origin) return null;
  const rel = (isRelative ? parsed.pathname.slice(1) : localRelativePath(parsed)).replace(/^\/+/, "");
  return /^(?:api\/img-proxy|media\/)/.test(rel) ? new URL(`/${rel}${parsed.search}`, origin) : null;
}

const collectJsonLdMedia = (rawLd: string) => {
  let parsed: unknown;
  try { parsed = JSON.parse(rawLd); }
  catch { return; }
  const walk = (value: unknown, key?: string, parentNode?: Record<string, unknown>): void => {
    if (typeof value === "string") {
      if (key && (JSON_LD_ASSET_KEYS.has(key) || (key === "url" && parentNode && hasLdType(parentNode, "ImageObject")))) {
        const proxyLocal = localProxyOrMediaUrl(value);
        if (proxyLocal) collectMedia(proxyLocal.pathname + proxyLocal.search, true);
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const entry of value) walk(entry, key, parentNode);
      return;
    }
    if (value && typeof value === "object") {
      const node = value as Record<string, unknown>;
      for (const [k, v] of Object.entries(node)) walk(v, k, node);
    }
  };
  walk(parsed);
};

for (const route of [...pages.keys()].sort()) {
  const $ = load(pageMarkup(route)!);
  $("img[src], video[poster]").each((_i, el) => { collectMedia($(el).attr("src")); collectMedia($(el).attr("poster")); });
  $("img[srcset], source[srcset]").each((_i, el) => { collectSrcset($(el).attr("srcset") ?? ""); });
  $('head script[type="application/ld+json"]').each((_i, el) => { collectJsonLdMedia($(el).html() ?? ""); });
}
// The pool, module and hot JSON surfaces ship in the snapshot or feed its client-side
// redraws; their images are part of the export even when no server page rendered them.
for (const item of poolItems.values()) collectMediaTree(item.image, 720);
for (const item of firstPartyOnlyItems.values()) collectMediaTree(item.image, 720);
const parsedModuleJson = new Map<string, unknown>();
for (const [file, content] of moduleFiles) {
  if (!file.startsWith("data/") || !file.endsWith(".json")) continue;
  try {
    const parsed = JSON.parse(content) as unknown;
    parsedModuleJson.set(file, parsed);
    collectMediaTree(parsed, 1200);
  } catch { /* Non-JSON or malformed content will still be checked by emit(). */ }
}
for (const snapshot of snapshots) {
  for (const { image, maxWidth } of snapshot.media) collectMediaTree(image, maxWidth);
}
for (const entry of hot?.entries ?? []) { collectMediaTree(entry.image, 1200); collectMediaTree((entry as unknown as { cover?: unknown }).cover, 1200); }
for (const key of [...groupReports.keys()].sort()) {
  for (const report of groupReports.get(key)!.reports) collectMediaTree(report.image, 336);
}
if (stats) for (const entry of stats.latest) collectMediaTree((entry as unknown as { image?: unknown }).image, 720);
const media = new Map<string, string>();
const mediaFailures: string[] = [];
let mediaFailureCount = 0;
async function fetchMedia(routes: Set<string>) {
  let bytes: Uint8Array | undefined;
  let type: string | undefined;
  let reason = "download failed";
  // Prefer the latest expiry, then try any other captured signature if it is rejected.
  const candidates = [...routes].sort((a, b) => Number(routeUrl(b).searchParams.get("exp") ?? 0) - Number(routeUrl(a).searchParams.get("exp") ?? 0));
  for (const route of candidates) {
    try {
      const response = await get(route);
      type = response.headers.get("content-type")?.split(";")[0];
      const reader = response.body?.getReader();
      if (!reader) throw new Error("empty image response");
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > 1_000_000) { await reader.cancel(); throw new Error(`too large (over 1000000 bytes)`); }
        chunks.push(part.value);
      }
      bytes = Buffer.concat(chunks, size);
      break;
    } catch (error) { reason = error instanceof Error ? error.message : "download failed"; }
  }
  if (!bytes) return { reason };
  const extensions: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/avif": "avif", "image/gif": "gif" };
  if (!type || !extensions[type]) return { reason: `unsupported content type ${type ?? "none"}` };
  const file = `media/${createHash("sha256").update(bytes).digest("hex")}.${extensions[type]}`;
  return { file, bytes };
}
// Admit files in priority order even if downloads within a batch complete out of order.
const orderedMedia = [...mediaRoutes].sort(([a], [b]) => Number(primaryMedia.has(b)) - Number(primaryMedia.has(a)));
let mediaBytes = externalMediaDir !== null ? 0 : BLOCK;
let omittedMedia = 0;
let omittedMediaFiles = 0;
const externalMediaFiles = new Set<string>();
let externalMediaBytes = 0;
let externalMediaAllocated = 0;
for (let i = 0; i < orderedMedia.length; i += 6) {
  const batch = orderedMedia.slice(i, i + 6);
  const downloads = await Promise.all(batch.map(async ([identity, routes]) => ({ identity, ...await fetchMedia(routes) })));
  for (const { identity, file, bytes, reason } of downloads) {
    if (!file || !bytes) {
      mediaFailureCount++;
      if (mediaFailures.length < 20) mediaFailures.push(`${identity} (${reason})`);
      continue;
    }
    if (externalMediaDir !== null) {
      if (!externalMediaFiles.has(file)) {
        const destination = path.join(externalMediaDir, file);
        if (path.relative(externalMediaDir, destination).startsWith("..")) {
          throw new Error(`Unsafe external media path: ${file}`);
        }
        await mkdir(path.dirname(destination), { recursive: true });
        await writeFile(destination, bytes);
        externalMediaFiles.add(file);
        externalMediaBytes += bytes.byteLength;
        externalMediaAllocated += allocatedFileBytes(bytes.byteLength);
      }
    } else if (!outputSizes.has(file)) {
      if (!fileReservations.fits(file)) {
        omittedMediaFiles++;
        continue;
      }
      // Reserve a band for existing/primary images. Optional new variants only enter below
      // the low watermark; incumbents can stay until the hard cap.
      const ceiling = primaryMedia.has(identity) || previousMedia.has(file) ? maxMediaBytes : Math.floor(maxMediaBytes * 0.9);
      if (mediaBytes + allocatedFileBytes(bytes.length) > ceiling) {
        omittedMedia++;
        continue;
      }
      await emit(file, bytes);
      mediaBytes += allocatedFileBytes(bytes.length);
    }
    media.set(identity, file);
  }
}
/** One saved snapshot asset for a proxy URL, or null when the download did not succeed. */
const mediaFile = (raw: string): string | null => {
  const local = asLocal(raw);
  return local ? media.get(mediaIdentity(local)) ?? null : null;
};
const externalMedia = (raw: string): string | null => {
  const safe = original(raw);
  if (!safe) return null;
  const url = new URL(safe);
  if (url.protocol !== "https:") return null;
  if (url.pathname === "/api/img-proxy" || [...url.searchParams.keys()].some((key) => /^(?:sig|signature|exp|expires|x-amz-.+|x-goog-.+)$/i.test(key))) return null;
  return safe;
};
const rewriteSrcset = (value: string, maxWidth?: number) => {
  const all = srcsetCandidates(value);
  const kept = all.filter((c) => withinWidth(c.descriptor, maxWidth));
  const selected = kept.length ? kept : all.filter((c) => /^\d+w$/.test(c.descriptor)).sort((a, b) => Number.parseInt(a.descriptor, 10) - Number.parseInt(b.descriptor, 10)).slice(0, 1);
  return selected.flatMap(({ url, descriptor }) => {
    const file = mediaFile(url);
    const rewritten = file ? mediaUrl(file) : !asLocal(url) ? externalMedia(url) : null;
    return rewritten ? [`${rewritten}${descriptor ? ` ${descriptor}` : ""}`] : [];
  }).join(", ");
};
function rewriteMediaTree(value: unknown, maxWidth?: number, key = ""): unknown {
  if (typeof value === "string") {
    if (key.toLowerCase() === "srcset") return rewriteSrcset(value, maxWidth) || null;
    const local = asLocal(value);
    if (local && /^\/(?:api\/img-proxy|media\/)/.test(local.pathname)) {
      const file = mediaFile(value);
      return file ? mediaUrl(file) : null;
    }
    if (/^(?:url|src|poster|fullUrl|sourceUrl)$/i.test(key) && !local) return externalMedia(value);
    return value;
  }
  if (Array.isArray(value)) return value.map((entry) => rewriteMediaTree(entry, maxWidth));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, rewriteMediaTree(entry, maxWidth, name)]));
  return value;
}
/** The search/starred card's image view, resolved to public snapshot assets when they exist. */
function mediaImage(source: unknown): { url: string; width?: number; height?: number; alt?: string } | null {
  if (!source || typeof source !== "object") return null;
  const view = source as { url?: unknown; srcSet?: unknown; width?: unknown; height?: unknown; alt?: unknown };
  const url = typeof view.url === "string" ? view.url : null;
  if (!url) return null;
  const file = mediaFile(url);
  if (!file) return null;
  const candidates = typeof view.srcSet === "string" ? rewriteSrcset(view.srcSet, 720) : "";
  return {
    url: mediaUrl(file),
    ...(candidates ? { srcSet: candidates } : {}),
    ...(typeof view.width === "number" ? { width: view.width } : {}),
    ...(typeof view.height === "number" ? { height: view.height } : {}),
    ...(typeof view.alt === "string" && view.alt.trim() ? { alt: view.alt.trim() } : {}),
  };
}
function rewriteCatalogImage(raw: unknown, maxWidth: number): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rewritten = rewriteMediaTree(raw, maxWidth) as Record<string, unknown>;
  const url = typeof rewritten.url === "string" && rewritten.url ? rewritten.url : null;
  if (!url) return null;
  const out: Record<string, unknown> = { url };
  if (typeof rewritten.srcSet === "string" && rewritten.srcSet) out.srcSet = rewritten.srcSet;
  if (typeof rewritten.width === "number" && Number.isFinite(rewritten.width)) out.width = rewritten.width;
  if (typeof rewritten.height === "number" && Number.isFinite(rewritten.height)) out.height = rewritten.height;
  if (typeof rewritten.alt === "string" && rewritten.alt.trim()) out.alt = rewritten.alt.trim();
  if (typeof rewritten.sourceUrl === "string" && rewritten.sourceUrl) {
    const safeSource = externalMedia(rewritten.sourceUrl);
    if (safeSource) out.sourceUrl = safeSource;
  }
  return out;
}
function rewriteModuleDataTree(value: unknown, maxWidth: number, key = ""): unknown {
  if (key === "image") return rewriteCatalogImage(value, maxWidth);
  if (key === "storeUrl") return typeof value === "string" ? original(value) : value;
  if (typeof value === "string") {
    const local = asLocal(value);
    if (local && /^\/(?:api\/img-proxy|media\/)/.test(local.pathname)) {
      const file = mediaFile(value);
      return file ? mediaUrl(file) : null;
    }
    return value;
  }
  if (Array.isArray(value)) return value.map((entry) => rewriteModuleDataTree(entry, maxWidth));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, rewriteModuleDataTree(entry, maxWidth, name)]));
  }
  return value;
}
await emit("about-data.json", JSON.stringify({
  sources: stats?.sampleSources ?? [],
  latest: (stats?.latest ?? []).filter((item) => idPattern.test(item.id) && pages.has(`items/${item.id}/`)).map((item) => rewriteMediaTree(item, 720)),
}));
for (const [file, content] of moduleFiles) {
  const parsed = parsedModuleJson.get(file);
  if (parsed !== undefined) {
    await emit(file, JSON.stringify(rewriteModuleDataTree(parsed, 1200)));
  } else {
    await emit(file, content);
  }
}
const indexEntries = [
  ...[...poolItems.values()].map((item) => ({ item, firstPartyOnly: false })),
  ...[...firstPartyOnlyItems.values()].map((item) => ({ item, firstPartyOnly: true })),
].sort((a, b) => {
  const ta = Date.parse(a.item.timelineAt);
  const tb = Date.parse(b.item.timelineAt);
  return Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb ? tb - ta : 0;
});
const index = indexEntries.map(({ item, firstPartyOnly }) => {
  const v1 = items.get(item.id);
  const detail = pageMarkup(`items/${item.id}/`);
  let sourceLink = v1?.links.original ?? "";
  if (!sourceLink && detail) {
    const $ = load(detail);
    sourceLink = $("main a[data-original-link][href]").first().attr("href")?.trim()
      || $("main a[href]").filter((_i, el) => {
        const text = $(el).text().trim();
        return ["打开原文", "在 X 查看原推", "Open original", "Read original", "View on X"].includes(text);
      }).first().attr("href")?.trim()
      || "";
  }
  const tags = item.tags;
  const image = mediaImage(item.image);
  const titleEn = item.titleEn ?? (!isChineseText(item.originalTitle) ? item.originalTitle : null);
  const originalTitle = item.originalTitle?.trim() || "";
  const includeOriginalTitle = originalTitle && originalTitle !== item.title.trim() && originalTitle !== (titleEn?.trim() || "");
  const rawSources = [originalTitle, item.source.name];
  const aliasParts = rawSources.map((v) => (v ? toSimplifiedZh(v) : "")).filter((s, i) => s && s !== rawSources[i]);
  const searchAlias = [...new Set(aliasParts)].join(" ");
  return {
    id: item.id,
    title: item.title,
    ...(titleEn ? { titleEn } : {}),
    ...(includeOriginalTitle ? { originalTitle } : {}),
    ...(searchAlias ? { searchAlias } : {}),
    summary: item.summary,
    ...(item.summaryEn ? { summaryEn: item.summaryEn } : {}),
    reason: item.reason,
    ...(item.reasonEn ? { reasonEn: item.reasonEn } : {}),
    ...(item.sourceLanguage ? { sourceLanguage: item.sourceLanguage } : {}),
    category: item.category,
    tags,
    tagsEn: tags.map((tag) => localizeTag(tag, "en")),
    source: item.source.name, score: item.score, selected: item.selected, channel: item.channel, firstParty: firstPartyIds.has(item.id),
    ...(firstPartyOnly ? { firstPartyOnly: true } : {}),
    time: beijingStamp(item.publishedAt ?? item.timelineAt), day: beijingDate(item.timelineAt), original: original(sourceLink),
    image,
    available: pages.has(`items/${item.id}/`),
  };
}).filter((item) => item.available || item.original);
await emit("search-index.json", JSON.stringify(index));

const bootInit = `(function(){try{var p=new URLSearchParams(location.search).get('lang');var f=document.documentElement.getAttribute('data-snapshot-locale');var l=f||(p==='zh'||p==='en'?p:(localStorage.getItem('gamesnews-lang')==='zh'?'zh':'en'));if(f||p==='zh'||p==='en')try{localStorage.setItem('gamesnews-lang',l)}catch(e){}document.documentElement.setAttribute('data-lang',l);document.documentElement.lang=l==='zh'?'zh-CN':'en';var m=localStorage.getItem('gamesnews-theme')||'system';var d=m==='dark'||(m==='system'&&matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.setAttribute('data-theme',d?'dark':'light');document.documentElement.setAttribute('data-font',localStorage.getItem('gamesnews-font')==='browser'?'browser':'system')}catch(e){}})();`;
const localeRedirect = `(function(){var p=new URL(location.href),l=p.searchParams.get('lang'),f=document.documentElement.dataset.snapshotLocale;if(l!=='zh'&&l!=='en')return;var a=document.querySelector('link[hreflang="'+(l==='zh'?'zh-CN':'en')+'"]');if(!a)return;var u=new URL(a.href);p.searchParams.delete('lang');u.search=p.search;u.hash=p.hash;if(l===f)history.replaceState(null,'',u.href);else location.replace(u.href)})();`;
const zhSwapInit = `(function(){try{if(document.documentElement.getAttribute('data-lang')!=='zh')return;var m=document.getElementById('main'),zh=document.getElementById('snapshot-lang-zh');if(!m||!zh)return;var en=document.createElement('template');en.id='snapshot-lang-en';en.setAttribute('data-title',document.title);en.innerHTML=m.innerHTML;m.after(en);m.innerHTML=zh.innerHTML;var t=zh.getAttribute('data-title');if(t)document.title=t;zh.remove()}catch(e){}})();`;
const escapeAttr = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const speculationRules = JSON.stringify({
  prefetch: [{
    where: {
      and: [
        { href_matches: `${site.pathname}*` },
        { not: { href_matches: `${site.pathname}feed*` } },
        { not: { href_matches: `${site.pathname}search/*` } },
        { not: { href_matches: `${site.pathname}media/*` } },
        { not: { href_matches: `${site.pathname}assets/*` } },
        { not: { href_matches: `${site.pathname}report-data/*` } },
        { not: { href_matches: `${site.pathname}groups/*` } },
        { not: { href_matches: `${site.pathname}*.json` } },
        { not: { href_matches: `${site.pathname}*.xml` } },
        { not: { selector_matches: "[download], [target=_blank]" } },
      ],
    },
    eagerness: "moderate",
  }],
});

function transformDocument($: ReturnType<typeof load>, route: string, lang: SiteLang, injectScripts: boolean) {
  const reportVisual = reportVisuals.get(route);
  const itemId = route.match(/^items\/([a-zA-Z0-9_-]+)(?:\/original)?\/$/)?.[1];
  if (route === "about/") {
    const canvas = $("canvas[data-about-river]").first().length ? $("canvas[data-about-river]").first() : $('section[aria-labelledby="how"] canvas').first();
    const river = canvas.parent();
    if (canvas.length && river.length) {
      canvas.next("div").remove();
      canvas.replaceWith('<div data-snapshot-river="" class="absolute inset-0"></div>');
      const latestLinks = $("a[data-about-latest]");
      (latestLinks.length ? latestLinks : $('section[aria-labelledby="how"] a').filter((_i, el) => ["最近精选", "Latest featured"].includes($(el).find("span").first().text().trim()))).attr("data-snapshot-latest", "");
      if (injectScripts) $("head").append(`<script defer src="${publicUrl(riverPath)}"></script>`);
    }
    const subscriptions = $("[data-about-subscriptions]").length ? $("[data-about-subscriptions]") : $("p").filter((_i, el) => ["也可以用 RSS、API、MCP 订阅", "Also available via RSS, API, and MCP"].includes($(el).text().trim()));
    if (feedDocuments.size) subscriptions.text(lang === "zh" ? "也可以用 RSS 订阅" : "Also available via RSS");
    else subscriptions.remove();
    const copyright = $("[data-about-copyright]").length
      ? $("[data-about-copyright]")
      : $("p").filter((_i, el) => /原文版权归各来源所有|Copyright belongs to/i.test($(el).text()) && $(el).find('a[href="/feedback"]').length > 0);
    copyright.text(lang === "zh"
      ? `${SITE.name} 是聚合摘要和阅读索引，原文版权归各来源所有。`
      : `${SITE.name} is an editorial digest and reading index. Copyright in original reporting remains with each source.`);
  }
  if (reportVisual) {
    const halftone = $("[data-report-halftone]").first().length
      ? $("[data-report-halftone]").first()
      : $("header canvas").filter((_i, el) => $(el).parent().is("span")).first().parent();
    const dots = $("[data-report-dots]").first().length
      ? $("[data-report-dots]").first()
      : $("header canvas").filter((_i, el) => $(el).parent().is("div")).first().parent();
    if (halftone.length) halftone.attr("data-snapshot-halftone", "");
    if (dots.length) dots.attr("data-snapshot-dots", "");
    if (injectScripts && (halftone.length || dots.length)) {
      $("body").attr("data-snapshot-report", `report-data/${reportVisual.kind}-${reportVisual.key}.json`);
      $("head").append(`<script defer src="${publicUrl(reportPath)}"></script>`);
    }
    if (reportVisual.kind === "daily") {
      // In the live app, closed months load their rows after a click. Pre-render
      // those rows so the native details controls work without a live server.
      const months = new Map(reportVisual.index.map((entry) => [entry.key.slice(0, 7), entry.key]));
      for (const key of months.values()) {
        const rendered = load(renderReportArchive("daily", reportVisual.index, key, lang));
        const open = rendered("details[open]").first();
        const title = open.children("summary").text().trim();
        const target = $('nav[aria-label="Daily history"] details, nav[aria-label="日报历史"] details')
          .filter((_i, el) => $(el).children("summary").text().trim() === title).first();
        const rows = open.children("ul").first();
        if (target.length && rows.length && !target.children("ul").length) target.append(rendered.html(rows));
      }
    }
  }
  const itemSourceLink = itemId
    ? (original($("main a[data-original-link][href]").first().attr("href") ?? "")
      ?? original(items.get(itemId)?.links.original ?? ""))
    : null;
  if (itemId && route === `items/${itemId}/` && !pages.has(`items/${itemId}/original/`)) {
    const langNav = $('nav[aria-label="Article language"], nav[aria-label="正文语言"]');
    const originalTab = langNav.find("a[href]").filter((_i, el) => asLocal($(el).attr("href") ?? "")?.pathname === `/items/${itemId}/original`);
    if (originalTab.length) {
      const notice = $("[data-item-incomplete-translation]").length
        ? $("[data-item-incomplete-translation]")
        : $("p").filter((_i, el) => {
            const text = $(el).text().trim();
            return text === "译文尚不完整，完整内容请切换到原文。" || text.startsWith("Translation is incomplete.");
          });
      if (itemSourceLink) {
        originalTab.attr({ href: itemSourceLink, target: "_blank", rel: "noopener noreferrer" });
        if (notice.length) {
          if (lang === "zh") {
            notice.empty().append("译文尚不完整，完整内容请前往")
              .append($("<a></a>").attr({ href: itemSourceLink, target: "_blank", rel: "noopener noreferrer", class: "underline" }).text("原文链接"))
              .append("查看。");
          } else {
            notice.empty().append("Translation is incomplete. View the ")
              .append($("<a></a>").attr({ href: itemSourceLink, target: "_blank", rel: "noopener noreferrer", class: "underline" }).text("original article"))
              .append(" for the full text.");
          }
        }
      } else {
        langNav.remove();
        if (notice.length) notice.text(lang === "zh" ? "译文尚不完整。" : "Translation is incomplete.");
      }
    }
  }
  // PhoneBar's original back control is a button, so record its destination
  // before the live application's event handlers are removed.
  const phoneBack = $("header[data-phone-bar] button[data-phone-back]").first().length
    ? $("header[data-phone-bar] button[data-phone-back]").first()
    : $("header[data-phone-bar] > div > div").first().children("button").first();
  const backLabel = phoneBack.text().trim();
  if (Object.hasOwn(backRoutes, backLabel)) phoneBack.attr("data-snapshot-back", backRoutes[backLabel]!);
  if (route.startsWith("story/")) {
    const story = stories.get(route);
    const navTargets: Record<string, string> = {
      "事件概览": "event-overview", "报道时间线": "event-reports", "热度走势": "event-heat",
      Overview: "event-overview", Coverage: "event-reports", Heat: "event-heat",
    };
    $('[aria-label="Story navigation"] [role="tab"], [aria-label="事件内容导航"] [role="tab"]').each((_i, el) => {
      const button = $(el);
      const tabKey = button.attr("data-tab-key");
      const target = (tabKey && Object.values(navTargets).includes(tabKey) ? tabKey : null)
        ?? Object.entries(navTargets).find(([label]) => button.text().trim().startsWith(label))?.[1];
      if (target) button.attr("data-story-nav", target);
    });
    if (story) {
      const reports = new Map(story.timeline.map((report) => [report.id, report]));
      let mapped = 0;
      $("#event-reports li").each((_i, el) => {
        const row = $(el);
        const href = asLocal(row.find("a[href]").first().attr("href") ?? "");
        const id = href?.pathname.match(/^\/items\/([a-zA-Z0-9_-]+)\/?$/)?.[1];
        const report = id ? reports.get(id) : undefined;
        if (!report) return;
        mapped++;
        row.attr({ "data-story-report": report.id, "data-story-official": String(report.source.firstParty), "data-story-selected": String(report.selected), "data-story-at": report.publishedAt });
        row.parent("ol").parent("div").attr("data-story-day", beijingDate(report.publishedAt));
      });
      const showOfficialBtn = $("button[data-story-show-official]").length
        ? $("button[data-story-show-official]")
        : $("button").filter((_i, el) => ["在时间线筛选全部官方报道", "Filter all official sources in coverage timeline"].includes($(el).text().trim()));
      if (mapped === story.timeline.length) {
        const filters: Record<string, string> = {
          "全部报道": "all", "官方一手": "official", "精选报道": "selected",
          All: "all", Official: "official", Featured: "selected",
        };
        $('[aria-label="Filter reports"] [role="tab"], [aria-label="报道筛选"] [role="tab"]').each((_i, el) => {
          const button = $(el);
          const tabKey = button.attr("data-tab-key");
          const filter = (tabKey && Object.values(filters).includes(tabKey) ? tabKey : null)
            ?? Object.entries(filters).find(([label]) => button.text().trim().startsWith(label))?.[1];
          if (filter) button.attr("data-story-filter", filter);
        });
        showOfficialBtn.attr("data-story-show-official", "");
      } else {
        $('[aria-label="Filter reports"], [aria-label="报道筛选"], select[aria-label="Sort coverage timeline"], select[aria-label="报道时间线排序"]').remove();
        showOfficialBtn.remove();
      }
      const developments = new Map(story.developments.map((entry) => [entry.representative.id, entry]));
      const developmentList = $("ol[data-story-developments]").first();
      const developmentSection = developmentList.length
        ? developmentList.closest("section")
        : $('select[aria-label="Sort developments"], select[aria-label="事件进展排序"]').closest("section");
      let mappedDevelopments = 0;
      (developmentList.length ? developmentList.children("li") : developmentSection.find("ol > li")).each((_i, el) => {
        const row = $(el);
        const href = asLocal(row.find("a[href]").first().attr("href") ?? "");
        const id = href?.pathname.match(/^\/items\/([a-zA-Z0-9_-]+)\/?$/)?.[1];
        const entry = id ? developments.get(id) : undefined;
        if (entry) { row.attr("data-story-development-at", entry.firstReportAt); mappedDevelopments++; }
      });
      if (developmentSection.length && mappedDevelopments !== story.developments.length) {
        developmentSection.find('select[aria-label="Sort developments"], select[aria-label="事件进展排序"]').remove();
      }
      const heat = $("[data-story-heat-chart]").first().length ? $("[data-story-heat-chart]").first() : $("#event-heat > div").last();
      if (heat.length) {
        heat.attr("data-snapshot-story-heat", JSON.stringify(story.heat));
        if (injectScripts) $("head").append(`<script defer src="${publicUrl(storyPath)}"></script>`);
      }
    } else {
      $('[aria-label="Filter reports"], [aria-label="报道筛选"], select[aria-label="Sort coverage timeline"], select[aria-label="报道时间线排序"], select[aria-label="Sort developments"], select[aria-label="事件进展排序"]').remove();
      ($("button[data-story-show-official]").length
        ? $("button[data-story-show-official]")
        : $("button").filter((_i, el) => ["在时间线筛选全部官方报道", "Filter all official sources in coverage timeline"].includes($(el).text().trim()))).remove();
    }
  }
  if (route === "changelog/") {
    if (!$("[data-changelog-kind]").length) {
      $("main section[id^='d-'] > ol > li").each((_i, el) => {
        const row = $(el);
        const kind = row.children("div").first().children("span").eq(1).text().trim();
        const kindMap: Record<string, string> = {
          "更新": "更新", Update: "更新",
          "优化": "优化", Improvement: "优化",
          "修复": "修复", Fix: "修复",
          "公告": "公告", Notice: "公告",
          "下线": "下线", Removed: "下线",
        };
        if (Object.hasOwn(kindMap, kind)) row.attr("data-changelog-kind", kindMap[kind]!);
      });
    }
    if (!$("[data-changelog-filter]").length) {
      $("main h2").filter((_i, el) => ["按类型看", "Filter by type"].includes($(el).text().trim())).closest("section").find("button[aria-pressed]").each((_i, el) => {
        const button = $(el);
        const text = button.find("span.flex-1").first().text().trim();
        const filterMap: Record<string, string> = {
          All: "全部", "全部": "全部",
          Update: "更新", "更新": "更新",
          Improvement: "优化", "优化": "优化",
          Fix: "修复", "修复": "修复",
          Notice: "公告", "公告": "公告",
          Removed: "下线", "下线": "下线",
        };
        button.attr("data-changelog-filter", filterMap[text] ?? text);
      });
    }
    // Feedback is not offered on the static site; remove its whole card.
    const feedbackCard = $("[data-changelog-feedback]").length
      ? $("[data-changelog-feedback]")
      : $("main h2").filter((_i, el) => ["有想法或遇到问题", "Ideas or feedback?"].includes($(el).text().trim())).closest("section");
    feedbackCard.remove();
  }
  $("a[href]").each((_i, el) => {
    const link = $(el);
    const raw = link.attr("href") ?? "";
    if (raw.startsWith("#") || raw.startsWith("mailto:")) return;
    const feed = raw.includes(".xml") ? feedSourceUrl(raw) : null;
    if (feed && isFeedPath(feed.pathname)) {
      const feedPath = feed.pathname.slice(1);
      if (feedDocuments.has(feedPath)) link.attr("href", publicUrl(feedPath));
      else link.removeAttr("href");
      return;
    }
    const local = asLocal(raw);
    if (!local) {
      const safe = original(raw);
      if (safe) link.attr({ href: safe, target: "_blank", rel: "noopener noreferrer" });
      else link.removeAttr("href");
      return;
    }
    const rawDest = destination(local);
    const dest = rawDest !== null ? resolveExportedDest(rawDest) : null;
    if (dest !== null && (dest.startsWith("search/") || pages.has(dest))) {
      link.attr("href", publicUrl(dest) + (local.hash || ""));
      return;
    }
    const deepFilter = dest?.match(/^filtered\/(all|selected)\/([^/]+)\/page\/(\d+)\/$/);
    if (deepFilter) {
      const params = new URLSearchParams();
      if (deepFilter[1] === "selected") params.set("scope", "selected");
      params.set("page", deepFilter[3]!);
      const key = deepFilter[2]!;
      if (key === "first-party") params.set("channel", "firstParty");
      else params.set("category", key);
      link.attr("href", publicUrl(`search/?${params}`));
      return;
    }
    const topicPage = dest?.match(/^topics\/([^/]+)\/page\/\d+\/$/);
    if (topicPage && pages.has(`topics/${topicPage[1]}/`)) {
      link.attr("href", publicUrl(`topics/${topicPage[1]}/`));
      return;
    }
    const missingId = local.pathname.match(/^\/items\/([a-zA-Z0-9_-]+)$/)?.[1];
    const fallback = missingId ? original(items.get(missingId)?.links.original ?? "") : null;
    if (fallback) link.attr({ href: fallback, target: "_blank", rel: "noopener noreferrer" });
    else if (/^\/(?:feedback|agent|admin)/.test(local.pathname)) {
      if ((route === "privacy/" || route === "terms/") && link.closest(".prose").length > 0) {
        link.replaceWith(link.text());
        return;
      }
      const row = link.closest("li");
      if (row.length && row.text().trim() === link.text().trim()) row.remove();
      else link.remove();
    }
    else link.removeAttr("href");
  });
  $("form[role=search]").attr({ action: publicUrl("search/"), method: "get" });
  $("button[title='More actions'], button[aria-label='More actions'], button[title='更多操作'], button[aria-label='更多操作'], button[aria-label='Import'], button[aria-label='导入文件'], button[data-starred-io]").remove();
  $("button").filter((_i, el) => ["Import", "Export", "导入", "导入文件", "导出"].includes($(el).text().trim())).remove();
  // Keep a real expansion control only when its public group was captured successfully.
  findGroupToggles($).each((_i, el) => {
    const button = $(el);
    if (groupReports.has(button.attr("data-snapshot-group") ?? "")) return;
    const label = $("<span></span>").attr("class", button.attr("class") ?? "").html(button.html() ?? "");
    label.find("svg").remove();
    button.replaceWith(label);
  });
  $("img[src], video[poster]").each((_i, el) => {
    const node = $(el);
    const attribute = node.is("video") ? "poster" : "src";
    const raw = node.attr(attribute);
    const local = raw ? asLocal(raw) : null;
    if (local) {
      const file = media.get(mediaIdentity(local));
      if (file) node.attr(attribute, mediaUrl(file));
      else { node.removeAttr(attribute); if (attribute === "src") node.attr("hidden", ""); }
    } else if (raw && !externalMedia(raw)) {
      node.removeAttr(attribute); if (attribute === "src") node.attr("hidden", "");
    } else if (raw && attribute === "src") {
      node.attr({ referrerpolicy: "no-referrer", onerror: "this.hidden=true" });
    }
  });
  $("img").attr("referrerpolicy", "no-referrer");
  $("img[srcset], source[srcset]").each((_i, el) => {
    const node = $(el);
    const rewritten = rewriteSrcset(node.attr("srcset") ?? "");
    if (rewritten) node.attr("srcset", rewritten); else node.removeAttr("srcset");
  });
  // Without React event handlers, image lightbox buttons would be inert; replace them with
  // links to the exported image (or non-interactive thumbnails when the image was not saved).
  $("button[data-media-zoom], button[aria-label^='Enlarge image'], button[aria-label^='View image'], button[aria-label^='查看大图'], button[aria-label^='查看图片']").each((_i, el) => {
    const button = $(el);
    const img = button.find("img").first();
    const href = img.length && img.attr("hidden") === undefined ? (img.attr("src") ?? "") : "";
    const classes = (button.attr("class") ?? "").replace(/\bcursor-zoom-in\b/g, "").replace(/\s+/g, " ").trim();
    if (href) {
      const anchor = $("<a></a>").attr({
        href,
        target: "_blank",
        rel: "noopener noreferrer",
        ...(button.attr("aria-label") ? { "aria-label": button.attr("aria-label")! } : {}),
        ...(classes ? { class: classes } : {}),
      }).html(button.html() ?? "");
      button.replaceWith(anchor);
    } else {
      const span = $("<span></span>").attr({
        ...(classes ? { class: classes } : {}),
      }).html(button.html() ?? "");
      button.replaceWith(span);
    }
  });
  $("picture").each((_i, el) => {
    const picture = $(el);
    const avif = picture.children('source[type="image/avif"]');
    if (!avif.length) return;
    const imgSet = picture.children("img").first().attr("srcset") ?? "";
    const avifSet = avif.attr("srcset") ?? "";
    if (!avifSet || (imgSet && avifSet === imgSet)) avif.remove();
  });
  $("use[href]").each((_i, el) => {
    const use = $(el);
    if (use.attr("href")?.startsWith(publicUrl(spritePath) + "#")) return;
    const local = asLocal(use.attr("href") ?? "");
    if (local && vectors.has(local.pathname)) use.attr("href", publicUrl(local.pathname.slice(1)) + local.hash);
    else if (local) use.removeAttr("href");
  });
  if (route === "hot/") {
    // A small source set can yield few corroborated hot stories. Keep that
    // ranking honest, and show fresh single-source items in a separate list.
    const heatLabel = lang === "zh"
      ? (hot?.windowHours ? `近 ${hot.windowHours} 小时热度` : "近期热度")
      : (hot?.windowHours ? `PAST ${hot.windowHours}H HEAT` : "RECENT HEAT");
    const hotStatusLabel = $("[data-hot-status-label]").length
      ? $("[data-hot-status-label]")
      : $("header").find("div").filter((_i, el) => $(el).children().length > 0 && ["LIVE HEAT", "实时热度"].includes($(el).text().trim()));
    hotStatusLabel.contents().each((_i, el) => {
      if (el.type === "text") {
        el.data = el.data.replace(/LIVE HEAT|实时热度/, heatLabel);
      }
    });
    const recent = pool.items.filter((item) => idPattern.test(item.id) && pages.has(`items/${item.id}/`) && Number.isFinite(Date.parse(item.publishedAt ?? item.timelineAt)))
      .sort((a, b) => Date.parse(b.publishedAt ?? b.timelineAt) - Date.parse(a.publishedAt ?? a.timelineAt)).slice(0, 4);
    if (recent.length) {
      const section = lang === "zh"
        ? $('<section class="snapshot-hot-recent" aria-label="最新游戏动态"><div class="snapshot-hot-recent-heading"><div><h2>最新游戏动态</h2><p>单条报道，按发布时间排序 · 北京时间</p></div><a>查看全部</a></div><ol></ol></section>')
        : $('<section class="snapshot-hot-recent" aria-label="Latest Gaming Updates"><div class="snapshot-hot-recent-heading"><div><h2>Latest Gaming Updates</h2><p>Single-source reports, newest first · Beijing Time</p></div><a>View all</a></div><ol></ol></section>');
      section.find("a").attr("href", publicUrl("all/"));
      for (const item of recent) {
        const row = $('<li><span class="snapshot-hot-recent-time"></span><a class="snapshot-hot-recent-title"></a><span class="snapshot-hot-recent-source"></span></li>');
        row.find(".snapshot-hot-recent-time").text(beijingStamp(item.publishedAt ?? item.timelineAt, lang));
        const itemTitle = lang === "en"
          ? (item.titleEn?.trim() || (!isChineseText(item.originalTitle) ? item.originalTitle?.trim() : "") || item.title)
          : item.title;
        row.find(".snapshot-hot-recent-title").attr("href", publicUrl(`items/${item.id}/`)).text(itemTitle);
        row.find(".snapshot-hot-recent-source").text(item.source.name);
        section.find("ol").append(row);
      }
      const rank = $('section[aria-label="Top 3 trending"], section[aria-label="热度前三"]').first();
      if (rank.length) rank.before(section); else $("#hot-method").before(section);
    }
  }
}

const localizedMetadata = [
  'meta[name="description"]', 'meta[property="og:title"]', 'meta[property="og:description"]',
  'meta[property="og:locale"]', 'meta[name="twitter:title"]', 'meta[name="twitter:description"]',
];
const zhMetadata = new Map<string, Map<string, string>>();
const zhJsonLd = new Map<string, string[]>();
const chromePool = new Map<string, string>();
const internChrome = (html: string): string => {
  const cached = chromePool.get(html);
  if (cached !== undefined) return cached;
  chromePool.set(html, html);
  return html;
};
const zhChrome = new Map<string, { asides: string[]; navs: string[]; backToTopLabel?: string }>();
const zhGoogleIndexBlocked = new Set<string>();
const enGoogleIndexBlocked = new Set<string>();
async function fetchZhFragment(route: string): Promise<{ mainHtml: string; title: string } | null> {
  try {
    const staged = stagedZh.get(route);
    if (staged === null) return null;
    const raw = staged ? gunzipSync(staged).toString("utf8") : await detailHtml(withLangZh(inputFor(route)));
    if (staged) { stagedBytes -= staged.length; stagedZh.delete(route); }
    const $zh = load(raw);
    const ldScripts = $zh('head script[type="application/ld+json"]')
      .toArray()
      .map((el) => ($zh(el).html() ?? "").trim())
      .filter(Boolean);
    $zh("script, link[rel=modulepreload], link[rel=manifest], meta[name=gamesnews-release], main meta, main link[rel=canonical]").remove();
    const currentTimeline = timelines.get(route);
    if (currentTimeline) injectTimeline($zh, currentTimeline, route, "zh");
    if (route === "all/" || route.startsWith("all/page/") || route.startsWith("filtered/all/")) {
      injectPoolGroups($zh, route, false);
    }
    if (hot?.entries.length && hot.entries.length < 3 && (route === "" || selectedFilters.includes(route))) {
      injectHotStrip($zh, hot.entries, "zh");
    }
    transformDocument($zh, route, "zh", false);
    replaceKnownIcons($zh, publicUrl(spritePath));
    const mainHtml = $zh("main#main").html() ?? "";
    const title = $zh("title").first().text().trim() || SITE.homeTitle;
    if (mainHtml && bilingualCandidates.has(route) && /^zh(?:-|$)/i.test($zh("html").attr("lang") ?? "") && !noindex($zh)) {
      const meta = new Map<string, string>();
      for (const selector of localizedMetadata) {
        const value = $zh(selector).first().attr("content")?.trim();
        if (value) meta.set(selector, value);
      }
      zhMetadata.set(route, meta);
      if (ldScripts.length) zhJsonLd.set(route, ldScripts);
      const asides = $zh("aside")
        .filter((_i, el) => $zh(el).parents("body").length > 0 && !$zh(el).closest("main").length)
        .toArray()
        .map((el) => internChrome($zh.html(el)));
      const navs = $zh("nav")
        .filter((_i, el) => $zh(el).parents("body").length > 0 && !$zh(el).closest("main, aside").length)
        .toArray()
        .map((el) => internChrome($zh.html(el)));
      const backToTopLabel = $zh("button[data-back-to-top]").first().attr("aria-label")?.trim() || undefined;
      if (asides.length || navs.length || backToTopLabel) {
        zhChrome.set(route, { asides, navs, backToTopLabel });
      }
      if (hasIndexBlock($zh, "googlebot")) zhGoogleIndexBlocked.add(route);
    }
    return mainHtml ? { mainHtml, title } : null;
  } catch (error) {
    if (bilingualCandidates.has(route)) throw error;
    return null;
  }
}

type JsonLdNormalizeOptions = {
  lang: SiteLang;
  pairedRoutes?: ReadonlySet<string>;
  knownRoutes?: ReadonlySet<string>;
  isOrganization?: boolean;
};

function isExportedStaticAsset(rel: string): boolean {
  return rel === "icon.png" || rel.startsWith("og/") || rel.startsWith("media/") || rel.startsWith("assets/") || feedDocuments.has(rel);
}

function normalizeJsonLdAssetUrl(raw: string): string | null {
  const proxyLocal = localProxyOrMediaUrl(raw);
  if (proxyLocal) {
    const saved = media.get(mediaIdentity(proxyLocal)) ?? null;
    return saved ? mediaUrl(saved) : null;
  }
  const parsed = URL.parse(raw);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return raw;
  if (!isLocalOrigin(parsed)) return raw;
  const rel = localRelativePath(parsed).replace(/^\/+/, "");
  if (!isExportedStaticAsset(rel)) return raw;
  const target = new URL(rel, site);
  target.search = parsed.search;
  target.hash = parsed.hash;
  return target.href;
}

function isUnexportedLocalDistribution(entry: unknown): boolean {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
  const node = entry as Record<string, unknown>;
  if (!hasLdType(node, "DataDownload") || typeof node.contentUrl !== "string") return false;
  const parsed = URL.parse(node.contentUrl);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return false;
  if (!isLocalOrigin(parsed)) return false;
  const rel = localRelativePath(parsed).replace(/^\/+/, "");
  return !isExportedStaticAsset(rel);
}

function shouldOmitListItemUrl(raw: string, opts: Omit<JsonLdNormalizeOptions, "isOrganization">): boolean {
  const isRelative = raw.startsWith("/") && !raw.startsWith("//");
  if (isRelative) return false;
  const parsed = URL.parse(raw);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return false;
  if (!isLocalOrigin(parsed)) return false;
  const normalized = localRelativePath(parsed).replace(/^\/+/, "");
  const route = normalized === "" ? "" : normalized.replace(/\/?$/, "/");
  return route !== "" && !opts.knownRoutes?.has(route);
}

function normalizeJsonLdUrl(raw: string, opts: JsonLdNormalizeOptions): string {
  const isRelative = raw.startsWith("/") && !raw.startsWith("//");
  const parsed = isRelative ? URL.parse(raw, site.origin) : URL.parse(raw);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return raw;
  const localOrigin = !isRelative && isLocalOrigin(parsed);
  let rel: string | null = null;
  if (parsed.origin === site.origin) {
    const baseNoSlash = site.pathname.slice(0, -1);
    if (parsed.pathname.startsWith(site.pathname)) rel = parsed.pathname.slice(site.pathname.length);
    else if (baseNoSlash && parsed.pathname === baseNoSlash) rel = "";
    else if (isRelative) rel = parsed.pathname.slice(1);
  } else if (localOrigin) {
    rel = localRelativePath(parsed);
  }
  if (rel === null) return raw;
  const normalized = rel.replace(/^\/+/, "");
  const route = normalized === "" ? "" : normalized.replace(/\/?$/, "/");
  if (route === "" && (ROOT_ENTITY_HASHES.has(parsed.hash) || opts.isOrganization)) {
    return new URL(parsed.hash, site).href;
  }
  if (opts.lang === "zh") {
    if (opts.pairedRoutes?.has(route)) {
      const target = new URL(zhRoute(route), site);
      target.search = parsed.search;
      target.hash = parsed.hash;
      return target.href;
    }
    if (localOrigin && (route === "" || opts.knownRoutes?.has(route))) {
      const target = new URL(route, site);
      target.search = parsed.search;
      target.hash = parsed.hash;
      return target.href;
    }
    return raw;
  }
  if (route !== "" && !opts.knownRoutes?.has(route)) return raw;
  const target = new URL(route, site);
  target.search = parsed.search;
  target.hash = parsed.hash;
  return target.href;
}

function normalizeJsonLd(raw: string, opts: Omit<JsonLdNormalizeOptions, "isOrganization">): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const isAssetKey = (key: string | undefined, parentNode?: Record<string, unknown>) =>
    Boolean(key && (JSON_LD_ASSET_KEYS.has(key) || (key === "url" && parentNode && hasLdType(parentNode, "ImageObject"))));
  const rewrite = (value: unknown, key?: string, parentNode?: Record<string, unknown>): unknown => {
    if (typeof value === "string") {
      if (isAssetKey(key, parentNode)) return normalizeJsonLdAssetUrl(value);
      return key && JSON_LD_URL_KEYS.has(key)
        ? normalizeJsonLdUrl(value, { ...opts, isOrganization: parentNode ? hasLdType(parentNode, "Organization") : false })
        : value;
    }
    if (Array.isArray(value)) {
      const items = key === "distribution" && parentNode && hasLdType(parentNode, "Dataset")
        ? value.filter((entry) => !isUnexportedLocalDistribution(entry))
        : value;
      const rewritten = items.map((entry) => rewrite(entry, key, parentNode));
      return isAssetKey(key, parentNode) ? rewritten.filter((entry) => entry !== null) : rewritten;
    }
    if (value && typeof value === "object") {
      const node = value as Record<string, unknown>;
      const isListItem = hasLdType(node, "ListItem");
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node)) {
        if (isListItem && k === "item" && typeof v === "string" && shouldOmitListItemUrl(v, opts)) continue;
        const childIsAsset = isAssetKey(k, node);
        const rewritten = rewrite(v, k, node);
        if (childIsAsset && (rewritten === null || (Array.isArray(rewritten) && rewritten.length === 0))) continue;
        out[k] = rewritten;
      }
      if (hasLdType(node, "ImageObject") && Object.prototype.hasOwnProperty.call(node, "url") && !Object.prototype.hasOwnProperty.call(out, "url")) {
        return null;
      }
      return out;
    }
    return value;
  };
  const result = rewrite(parsed);
  if (result === null) return null;
  return JSON.stringify(result)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

const indexableRoutes = new Set<string>();
const knownRoutes = new Set(pages.keys());

await batches([...pages.keys()].sort(), async (route) => {
  const $ = load(pageMarkup(route)!.replaceAll("__GAMESNEWS_ICON_SPRITE__", publicUrl(spritePath)));
  $('script:not([type="application/ld+json"]), main script[type="application/ld+json"], link[rel=modulepreload], link[rel=manifest], meta[name=gamesnews-release]').remove();
  $("html").attr({ lang: "en", "data-lang": "en" });
  $("head").prepend(`<script>${bootInit}</script>`);
  $("head").append(`<meta name="${SITE_ROOT_META}" content="${publicUrl()}"><link rel="stylesheet" href="${publicUrl(extraCssPath)}"><script defer src="${publicUrl(clientPath)}"></script>${cfAnalyticsToken ? cfBeaconScript(cfAnalyticsToken) : ""}<script type="speculationrules">${speculationRules}</script>`);
  if (mediaBase.href !== site.href) $("head").append($("<meta>").attr({ name: "snapshot-media-root", content: mediaBase.href }));
  if (route === "") {
    const verificationTags: Array<[string, string | undefined]> = [
      ["baidu-site-verification", process.env.BAIDU_SITE_VERIFICATION?.trim()],
      ["msvalidate.01", process.env.BING_SITE_VERIFICATION?.trim()],
      ["google-site-verification", process.env.GOOGLE_SITE_VERIFICATION?.trim()],
    ];
    for (const [name, content] of verificationTags) {
      if (content && !$(`meta[name="${name}"]`).length) {
        $("head").append($("<meta>").attr({ name, content }));
      }
    }
  }
  $('link[rel="stylesheet"]').each((_i, el) => {
    const link = $(el);
    if (link.attr("href") === styleHref) link.attr("href", publicUrl(styleHref.slice(1)));
  });
  $('link[rel="canonical"]').attr("href", publicUrl(route));
  $('meta[property="og:url"]').attr("content", publicUrl(route));
  const ogPageName = ogPageCardName($('meta[property="og:image"]').attr("content"));
  const pageOgImage = ogPageName && exportedOgPages.has(ogPageName) ? publicUrl(`og/pages/${ogPageName}.png`) : publicUrl("og/site.png");
  $('meta[property="og:image"], meta[name="twitter:image"]').attr("content", pageOgImage);
  const itemId = route.match(/^items\/([a-zA-Z0-9_-]+)(?:\/original)?\/$/)?.[1];
  if (itemId) $("body").attr("data-snapshot-item", itemId);
  if (route === "starred/") $("body").attr("data-snapshot-view", "starred");
  if (route === "changelog/") $("body").attr("data-snapshot-changelog", "");
  transformDocument($, route, "en", true);
  const lcp = $('img[fetchpriority="high"]:not([hidden])').first();
  if (lcp.length) {
    const avif = lcp.closest("picture").children('source[type="image/avif"][srcset]').first();
    const preload = $('<link rel="preload" as="image" fetchpriority="high">');
    if (avif.length) {
      preload.attr({ type: "image/avif", imagesrcset: avif.attr("srcset")! });
      const sizes = avif.attr("sizes") || lcp.attr("sizes");
      if (sizes) preload.attr("imagesizes", sizes);
      $("head").append(preload);
    } else if (lcp.attr("srcset")) {
      preload.attr("imagesrcset", lcp.attr("srcset")!);
      if (lcp.attr("sizes")) preload.attr("imagesizes", lcp.attr("sizes")!);
      $("head").append(preload);
    } else if (lcp.attr("src")) {
      preload.attr("href", lcp.attr("src")!);
      $("head").append(preload);
    }
  }
  $("link[href]").each((_i, el) => {
    const link = $(el);
    const raw = link.attr("href") ?? "";
    if (["/favicon.ico", "/icon.png", "/apple-icon.png"].includes(raw)) link.attr("href", publicUrl(raw.slice(1)));
    if (link.attr("type") !== "application/rss+xml") return;
    const feedPath = feedSourceUrl(raw)?.pathname.slice(1);
    if (feedPath && feedDocuments.has(feedPath)) link.attr("href", publicUrl(feedPath));
    else link.remove();
  });
  const reportKind = route.match(/^(daily|weekly|monthly)\//)?.[1];
  const alternate = reportKind ? `feed/${reportKind}.xml` : route === "all/" ? "feed/all.xml" : "feed.xml";
  const zhAlternate = reportKind ? `feed/zh/${reportKind}.xml` : route === "all/" ? "feed/zh/all.xml" : "feed/zh.xml";
  for (const feedPath of [alternate, zhAlternate]) {
    if (feedDocuments.has(feedPath) && !$(`link[type="application/rss+xml"][href="${publicUrl(feedPath)}"]`).length) {
      $("head").append($("<link>").attr({ rel: "alternate", type: "application/rss+xml", title: `${SITE.name} — ${feedTitles[feedPath]}`, href: publicUrl(feedPath) }));
    }
  }
  const zh = await fetchZhFragment(route);
  if (zh && $("main#main").length) {
    $("main#main").after(`<template id="snapshot-lang-zh" data-title="${escapeAttr(zh.title)}">${zh.mainHtml}</template><script>${zhSwapInit}</script>`);
  }
  const hasNoindex = noindex($);
  if (!isExcludedSitemapRoute(route) && !hasNoindex) {
    indexableRoutes.add(route);
    if (hasIndexBlock($, "googlebot")) enGoogleIndexBlocked.add(route);
  }
  $('head script[type="application/ld+json"]').each((_i, el) => {
    const script = $(el);
    const normalized = normalizeJsonLd(script.html() ?? "", { lang: "en", knownRoutes });
    if (normalized) script.replaceWith(`<script type="application/ld+json">${normalized}</script>`);
    else script.remove();
  });
  await emit(`${route}index.html`, $.html());
});
// Keep the first screen small while letting the static selected feed load later cards as the
// reader scrolls. Each day's remaining cards live in a stable per-day file, so a half-hourly
// publish rewrites only the days that changed instead of every content-addressed chunk.
{
  const file = "index.html";
  const $ = load(await readFile(path.join(output, file), "utf8"));
  const { root, parts } = homeTimelineParts($, $("main"));
  const dayHtmlEn = new Map<string, string>();
  const dayHtmlZh = new Map<string, string>();
  for (const { section, day, removed } of parts) {
    if (removed.length) {
      const fragment = section.clone();
      fragment.find("li[data-card-key]").remove();
      const list = fragment.find("ol").first();
      for (const slot of removed) list.append($.html(slot));
      dayHtmlEn.set(day, $.html(fragment));
      removed.forEach((slot) => $(slot).remove());
    }
    if (!section.find("li[data-card-key]").length) section.remove();
  }
  const zhTpl = $("#snapshot-lang-zh");
  const zhTitle = zhTpl.attr("data-title") ?? "";
  let $zhRoot: ReturnType<typeof load> | null = null;
  if (zhTpl.length) {
    $zhRoot = load(`<div id="__zh_root">${zhTpl.html() ?? ""}</div>`, {}, false);
    const zhTimeline = homeTimelineParts($zhRoot, $zhRoot("#__zh_root"));
    for (const { section, day, removed } of zhTimeline.parts) {
      if (removed.length) {
        const fragment = section.clone();
        fragment.find("li[data-card-key]").remove();
        const list = fragment.find("ol").first();
        for (const slot of removed) list.append($zhRoot.html(slot));
        dayHtmlZh.set(day, $zhRoot.html(fragment));
        removed.forEach((slot) => $zhRoot!(slot).remove());
      }
      if (!section.find("li[data-card-key]").length) section.remove();
    }
    if (dayHtmlZh.size && zhTimeline.root.length) {
      // Filled once indexPath is known below.
    }
  }
  if (dayHtmlEn.size) {
    const chunkIndex: Array<{ day: string; path: string }> = [];
    for (const [day, markup] of dayHtmlEn) {
      const zhMarkup = dayHtmlZh.get(day);
      const content = JSON.stringify({ en: [markup], ...(zhMarkup ? { zh: [zhMarkup] } : {}) });
      const hash = createHash("sha256").update(content).digest("hex").slice(0, 20);
      const chunkPath = `${homeTimelineBucket}${day}-${hash}.json`;
      await emit(chunkPath, content, homeTimelineBucket + day);
      chunkIndex.push({ day, path: chunkPath });
    }
    const indexContent = JSON.stringify(chunkIndex);
    const indexHash = createHash("sha256").update(indexContent).digest("hex").slice(0, 20);
    const indexPath = `${homeTimelineBucket}index-${indexHash}.json`;
    await emit(indexPath, indexContent, homeTimelineBucket + "index");
    const loader = $('<div class="snapshot-feed-loader" data-snapshot-feed=""><button type="button" data-snapshot-more="">Load more</button><span role="status" aria-live="polite"></span></div>');
    loader.attr("data-snapshot-day-index", indexPath);
    root.append(loader);
    if ($zhRoot && zhTpl.length) {
      const zhRoot = homeTimelineParts($zhRoot, $zhRoot("#__zh_root")).root;
      if (zhRoot.length) {
        const zhLoader = $('<div class="snapshot-feed-loader" data-snapshot-feed=""><button type="button" data-snapshot-more="">加载更多</button><span role="status" aria-live="polite"></span></div>');
        zhLoader.attr("data-snapshot-day-index", indexPath);
        zhRoot.append(zhLoader);
      }
      zhTpl.replaceWith(`<template id="snapshot-lang-zh" data-title="${escapeAttr(zhTitle)}">${$zhRoot("#__zh_root").html() ?? ""}</template>`);
    }
    await emit(file, $.html());
  }
}
// A quiet selection day must not look like a frozen site. When there are no
// selected stories today, show a clearly labelled sample of today's public
// ordinary reports using the original all-news cards and without changing scores.
const today = beijingDate(Date.now());
function appendTodayFallback(
  $target: ReturnType<typeof load>,
  targetScope: ReturnType<ReturnType<typeof load>>,
  $source: ReturnType<typeof load>,
  sourceScope: ReturnType<ReturnType<typeof load>>,
  allRoute: string,
  lang: SiteLang,
): boolean {
  const day = sourceScope.find(`section[aria-label="${today}"]`).first();
  if (!day.length) return false;
  const list = day.find("ol").first();
  const candidates = list.children("li").toArray().flatMap((el) => {
    const id = $source(el).find("article[data-item-id]").first().attr("data-item-id") ?? "";
    const item = poolItems.get(id) ?? firstPartyPoolItems.get(id);
    return item && !item.selected && pages.has(`items/${id}/`) ? [{ el, item }] : [];
  }).sort((a, b) => Date.parse(b.item.publishedAt ?? b.item.timelineAt) - Date.parse(a.item.publishedAt ?? a.item.timelineAt)).slice(0, 3);
  const count = candidates.length;
  list.empty();
  for (const candidate of candidates) list.append(candidate.el);
  if (!count) return false;
  day.children("div").first().find(".num").text(String(count));
  const heading = lang === "zh"
    ? '<div class="snapshot-today-fallback"><div class="snapshot-today-heading"><p>今日暂无新增精选事件，以下为今日最新动态</p><a>查看全部</a></div></div>'
    : '<div class="snapshot-today-fallback"><div class="snapshot-today-heading"><p>No new featured stories today — here are today\'s latest updates</p><a>View all</a></div></div>';
  const wrapper = $target(heading);
  wrapper.find("a").attr("href", publicUrl(allRoute));
  wrapper.append($source.html(day));
  const first = targetScope.find("section[aria-label]").filter((_i, el) => /^\d{4}-\d{2}-\d{2}$/.test($target(el).attr("aria-label") ?? "")).first();
  if (first.length) first.before(wrapper);
  else {
    const feedPage = targetScope.find("[data-feed-page]").first();
    (feedPage.length ? feedPage : targetScope.find("div.pb-6").first()).append(wrapper);
  }
  return true;
}
for (const route of ["", ...selectedFilters]) {
  const current = timelines.get(route);
  if (!current || current.cards.some((card) => beijingDate(card.anchorAt) === today)) continue;
  const allRoute = route ? route.replace("filtered/selected/", "filtered/all/") : "all/";
  const sourcePage = load(await readFile(path.join(output, allRoute, "index.html"), "utf8"));
  const $ = load(await readFile(path.join(output, route, "index.html"), "utf8"));
  const updatedEn = appendTodayFallback($, $("main"), sourcePage, sourcePage("main"), allRoute, "en");
  let updatedZh = false;
  const zhTpl = $("#snapshot-lang-zh");
  const sourceZhTpl = sourcePage("#snapshot-lang-zh");
  if (zhTpl.length && sourceZhTpl.length) {
    const $zhDest = load(`<div id="__zh_root">${zhTpl.html() ?? ""}</div>`, {}, false);
    const $zhSrc = load(`<div id="__zh_root">${sourceZhTpl.html() ?? ""}</div>`, {}, false);
    updatedZh = appendTodayFallback($zhDest, $zhDest("#__zh_root"), $zhSrc, $zhSrc("#__zh_root"), allRoute, "zh");
    if (updatedZh) {
      zhTpl.replaceWith(`<template id="snapshot-lang-zh" data-title="${escapeAttr(zhTpl.attr("data-title") ?? "")}">${$zhDest("#__zh_root").html() ?? ""}</template>`);
    }
  }
  if (updatedEn || updatedZh) await emit(`${route}index.html`, $.html());
}
// Reuse the already-sanitized, original list rows and day headers in local search.
// This keeps search visually consistent with the site's own cards and time rail.
type SearchFeedGroupReport = { id: string; source: string; category?: string; channel?: string; firstParty: boolean; tags?: string[] };
const searchFeed: { cards: Record<string, { html: string; htmlZh?: string }>; days: Record<string, { en: string; zh?: string }>; groups: Record<string, SearchFeedGroupReport[]> } = { cards: {}, days: {}, groups: {} };
const searchFeedGroupKeys = new Set<string>();
for (const route of ["all/", ...furtherPoolPages.map((page) => `all/page/${page}/`), "filtered/all/first-party/"]) {
  const $ = load(await readFile(path.join(output, route, "index.html"), "utf8"));
  $("main section[aria-label]").each((_i, el) => {
    const section = $(el);
    const day = section.attr("aria-label") ?? "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return;
    const header = section.children("div").first();
    if (header.length) {
      const entry = searchFeed.days[day] ?? { en: "" };
      if (!entry.en) entry.en = $.html(header);
      searchFeed.days[day] = entry;
    }
    section.find("article[data-item-id]").each((_j, article) => {
      const item = $(article);
      const id = item.attr("data-item-id") ?? "";
      const slot = item.closest("li");
      if (idPattern.test(id) && slot.length) {
        const entry = searchFeed.cards[id] ?? { html: "" };
        if (!entry.html) {
          entry.html = $.html(slot);
          item.find("button[data-snapshot-group]").each((_k, btn) => {
            const key = $(btn).attr("data-snapshot-group");
            if (key) searchFeedGroupKeys.add(key);
          });
        }
        searchFeed.cards[id] = entry;
      }
    });
  });
  const zhTpl = $("#snapshot-lang-zh");
  if (zhTpl.length) {
    const $zh = load(`<div id="__zh_root">${zhTpl.html() ?? ""}</div>`, {}, false);
    $zh("#__zh_root section[aria-label]").each((_i, el) => {
      const section = $zh(el);
      const day = section.attr("aria-label") ?? "";
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return;
      const header = section.children("div").first();
      if (header.length) {
        const entry = searchFeed.days[day] ?? { en: $zh.html(header) };
        if (!entry.zh) entry.zh = $zh.html(header);
        searchFeed.days[day] = entry;
      }
      section.find("article[data-item-id]").each((_j, article) => {
        const item = $zh(article);
        const id = item.attr("data-item-id") ?? "";
        const slot = item.closest("li");
        if (idPattern.test(id) && slot.length) {
          const entry = searchFeed.cards[id] ?? { html: "" };
          if (!entry.htmlZh) {
            entry.htmlZh = $zh.html(slot);
            item.find("button[data-snapshot-group]").each((_k, btn) => {
              const key = $zh(btn).attr("data-snapshot-group");
              if (key) searchFeedGroupKeys.add(key);
            });
          }
          searchFeed.cards[id] = entry;
        }
      });
    });
  }
}
for (const key of searchFeedGroupKeys) {
  const group = groupReports.get(key);
  if (!group) continue;
  searchFeed.groups[key] = group.reports.flatMap((report) => {
    const meta = exportGroupReportMeta(report);
    if (!meta) return [];
    const { external: _external, available: _available, ...fields } = meta;
    return [fields];
  });
}
await emit("search-feed.json", JSON.stringify(searchFeed));

// The search page shares the original list shell and is populated locally from public snapshot data.
{
  const $ = load(await readFile(path.join(output, "all/index.html"), "utf8"));
  $('script[type="application/ld+json"]').remove();
  const enCopy = siteCopy("en");
  const searchTitle = `Search · ${enCopy.name}`;
  const searchDescription = `Search archived gaming news, categories, and tags in the ${enCopy.name} static snapshot.`;
  const searchUrl = publicUrl("search/");
  const searchImage = publicUrl("og/site.png");
  const upsertHead = (selector: string, tag: string, attrs: Record<string, string>) => {
    const existing = $(selector);
    if (existing.length) existing.attr(attrs);
    else $("head").append($(`<${tag}>`).attr(attrs));
  };
  $("body").attr("data-snapshot-view", "search");
  if ($("title").length) $("title").text(searchTitle);
  else $("head").append($("<title></title>").text(searchTitle));
  upsertHead('link[rel="canonical"]', "link", { rel: "canonical", href: searchUrl });
  upsertHead('meta[name="description"]', "meta", { name: "description", content: searchDescription });
  upsertHead('meta[name="robots"]', "meta", { name: "robots", content: "noindex" });
  upsertHead('meta[property="og:title"]', "meta", { property: "og:title", content: searchTitle });
  upsertHead('meta[property="og:description"]', "meta", { property: "og:description", content: searchDescription });
  upsertHead('meta[property="og:url"]', "meta", { property: "og:url", content: searchUrl });
  upsertHead('meta[property="og:image"]', "meta", { property: "og:image", content: searchImage });
  upsertHead('meta[name="twitter:title"]', "meta", { name: "twitter:title", content: searchTitle });
  upsertHead('meta[name="twitter:description"]', "meta", { name: "twitter:description", content: searchDescription });
  upsertHead('meta[name="twitter:image"]', "meta", { name: "twitter:image", content: searchImage });
  const list = $("main [data-feed-list]").first().length ? $("main [data-feed-list]").first() : $("main > div > div.pb-6 > div.transition-opacity").first();
  list.empty().attr("data-search-results", "");
  list.before('<p data-search-status="" role="status" class="snapshot-search-status">Loading…</p>');
  const feedPage = $("main [data-feed-page]").first();
  (feedPage.length ? feedPage.children("nav[data-feed-pagination], nav[aria-label='Pagination'], nav[aria-label='分页']") : $("main > div > div.pb-6 > nav[aria-label='Pagination'], main > div > div.pb-6 > nav[aria-label='分页']")).remove();
  const zhTpl = $("#snapshot-lang-zh");
  if (zhTpl.length) {
    const $zh = load(`<div id="__zh_root">${zhTpl.html() ?? ""}</div>`, {}, false);
    const zhList = $zh("[data-feed-list]").first().length ? $zh("[data-feed-list]").first() : $zh("#__zh_root > div > div.pb-6 > div.transition-opacity").first();
    zhList.empty().attr("data-search-results", "");
    zhList.before('<p data-search-status="" role="status" class="snapshot-search-status">正在加载…</p>');
    const zhFeedPage = $zh("[data-feed-page]").first();
    (zhFeedPage.length ? zhFeedPage.children("nav[data-feed-pagination], nav[aria-label='Pagination'], nav[aria-label='分页']") : $zh("#__zh_root > div > div.pb-6 > nav[aria-label='Pagination'], #__zh_root > div > div.pb-6 > nav[aria-label='分页']")).remove();
    zhTpl.replaceWith(`<template id="snapshot-lang-zh" data-title="${escapeAttr(`搜索 · ${SITE.name}`)}">${$zh("#__zh_root").html() ?? ""}</template>`);
  }
  await emit("search/index.html", $.html());
}
// The completed document includes the timeline and fallback patches above. Split each
// verified language pair here, so both URLs ship the same features as the original reader.
const pairedRoutes = new Set([...indexableRoutes].filter((route) => zhMetadata.has(route)));
for (const route of bilingualCandidates) {
  if (!pairedRoutes.has(route)) fileReservations.writtenFile(`${zhRoute(route)}index.html`);
}

function setPageLocale($: ReturnType<typeof load>, route: string, lang: SiteLang) {
  const chinese = lang === "zh";
  const enUrl = publicUrl(route);
  const zhUrl = publicUrl(zhRoute(route));
  const pageUrl = chinese ? zhUrl : enUrl;
  $("html").attr({ lang: chinese ? "zh-CN" : "en", "data-lang": lang, "data-snapshot-locale": lang });
  $('link[rel="canonical"], link[hreflang]').remove();
  for (const [code, href] of [["en", enUrl], ["zh-CN", zhUrl], ["x-default", enUrl]] as const) {
    $("head").append($("<link>").attr({ rel: "alternate", hreflang: code, href }));
  }
  $("head").append($("<link>").attr({ rel: "canonical", href: pageUrl }));
  $('meta[property="og:url"]').attr("content", pageUrl);
  $("head").append(`<script>${localeRedirect}</script>`);
  if (chinese) {
    if (zhGoogleIndexBlocked.has(route) && !hasIndexBlock($, "googlebot")) {
      $("head").append($("<meta>").attr({ name: "googlebot", content: "noindex" }));
    }
    const translation = $("#snapshot-lang-zh");
    $("title").first().text(translation.attr("data-title")!);
    $("main#main").html(translation.html()!);
    if (translation.next("script").text() === zhSwapInit) translation.next("script").remove();
    translation.remove();
    const chrome = zhChrome.get(route);
    if (chrome) {
      const enAsides = $("aside").filter((_i, el) => $(el).parents("body").length > 0 && !$(el).closest("main").length);
      if (chrome.asides.length > 0 && enAsides.length === chrome.asides.length) {
        enAsides.each((i, el) => {
          $(el).replaceWith(chrome.asides[i]!);
        });
      }
      const enNavs = $("nav").filter((_i, el) => $(el).parents("body").length > 0 && !$(el).closest("main, aside").length);
      if (chrome.navs.length > 0 && enNavs.length === chrome.navs.length) {
        enNavs.each((i, el) => {
          $(el).replaceWith(chrome.navs[i]!);
        });
      }
      if (chrome.backToTopLabel) {
        $("button[data-back-to-top]").attr("aria-label", chrome.backToTopLabel);
      }
    }
    for (const selector of localizedMetadata) {
      $(selector).remove();
      const content = zhMetadata.get(route)?.get(selector);
      if (!content) continue;
      const key = selector.startsWith("meta[property") ? "property" : "name";
      const name = selector.split('"')[1]!;
      $("head").append($("<meta>").attr({ [key]: name, content }));
    }
    $('head script[type="application/ld+json"]').remove();
    for (const ld of zhJsonLd.get(route) ?? []) {
      const localized = normalizeJsonLd(ld, { lang: "zh", pairedRoutes, knownRoutes });
      if (!localized) continue;
      $("head").append(`<script type="application/ld+json">${localized}</script>`);
    }
    const root = publicUrl();
    $("a[href], form[action]").each((_i, el) => {
      const node = $(el);
      const attr = el.name === "a" ? "href" : "action";
      const raw = node.attr(attr);
      if (!raw?.startsWith(root)) return;
      const url = new URL(raw);
      const destination = url.pathname.slice(site.pathname.length);
      if (pairedRoutes.has(destination)) url.pathname = site.pathname + zhRoute(destination);
      else if (destination === "search/" && attr === "action") {
        if (!node.find('input[name="lang"]').length) node.append('<input type="hidden" name="lang" value="zh">');
      } else if (destination === "search/" || pages.has(destination)) url.searchParams.set("lang", "zh");
      node.attr(attr, url.href);
    });
  }
  const template = $("#snapshot-lang-zh");
  if (template.next("script").text() === zhSwapInit) template.next("script").remove();
  template.remove();
  $('a[href="#main"]').text(chinese ? "跳到正文" : "Skip to main content");
  $('[data-lang-switch="pill"]').each((_i, el) => {
    const group = $(el);
    group.attr({ "aria-label": chinese ? "语言" : "Language", role: "navigation" });
    group.children('[aria-hidden="true"]').attr("style", `transform:translateX(${chinese ? 100 : 0}%)`);
    group.find("button[data-lang-choice]").each((_j, button) => {
      const control = $(button);
      const choice = control.attr("data-lang-choice");
      if (choice !== "en" && choice !== "zh") return;
      const active = choice === lang;
      const link = $("<a>").attr({
        href: choice === "zh" ? zhUrl : enUrl, lang: choice === "zh" ? "zh-CN" : "en",
        hreflang: choice === "zh" ? "zh-CN" : "en",
        "aria-label": choice === "zh" ? "中文" : "English",
        "data-lang-choice": choice,
      }).html(control.html() ?? "");
      link.attr("class", (control.attr("class") ?? "").replace(/\b(?:text-ink(?:-4)?|hover:text-ink-2)\b/g, "").trim());
      link.addClass(active ? "text-ink" : "text-ink-4 hover:text-ink-2");
      if (active) link.attr("aria-current", "page");
      control.replaceWith(link);
    });
  });
  $('button[data-lang-switch="compact"]').each((_i, el) => {
    const button = $(el);
    const prompt = chinese ? "切换到 English" : "Switch to 中文";
    button.replaceWith($("<a>").attr({ href: chinese ? enUrl : zhUrl, class: button.attr("class") ?? "",
      "aria-label": prompt, title: prompt }).text(chinese ? "中" : "EN"));
  });
}

await batches([...pairedRoutes].sort(), async (route) => {
  const file = `${route}index.html`;
  const html = await readFile(path.join(output, file), "utf8");
  const en = load(html);
  const zh = load(html);
  setPageLocale(en, route, "en");
  setPageLocale(zh, route, "zh");
  // Write EN first to reclaim the inline translation's allocation before writing ZH.
  await emit(file, en.html());
  await emit(`${zhRoute(route)}index.html`, zh.html());
});

for (const [feedPath, $] of feedDocuments) {
  if (feedPath !== "feed/zh.xml" && !feedPath.startsWith("feed/zh/")) continue;
  const localize = (raw: string) => {
    if (!raw.startsWith(publicUrl())) return raw;
    const url = new URL(raw);
    const route = url.pathname.slice(site.pathname.length);
    if (!pairedRoutes.has(route)) return raw;
    url.pathname = site.pathname + zhRoute(route);
    return url.href;
  };
  $("channel > link, item > link").each((_i, el) => {
    const link = $(el);
    link.text(localize(link.text()));
  });
  $("item > description").each((_i, el) => {
    const description = $(el);
    const fragment = load(description.text(), {}, false);
    fragment("a[href]").each((_j, anchor) => {
      const link = fragment(anchor);
      const href = link.attr("href")!;
      const localized = localize(href);
      link.attr("href", localized);
      if (link.text() === href) link.text(localized);
    });
    description.text(fragment.html());
  });
  await emit(feedPath, $.xml());
}
const escapeXml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
const sitemapRoutes = [...indexableRoutes]
  .sort((a, b) => (a === "" ? -1 : b === "" ? 1 : a < b ? -1 : a > b ? 1 : 0))
  .flatMap((route) => [
    ...(!enGoogleIndexBlocked.has(route) ? [route] : []),
    ...(pairedRoutes.has(route) && !enGoogleIndexBlocked.has(route) && !zhGoogleIndexBlocked.has(route) ? [zhRoute(route)] : []),
  ]);
const sitemapXml =
  '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
  sitemapRoutes.map((route) => `<url><loc>${escapeXml(publicUrl(route))}</loc></url>`).join("\n") +
  (sitemapRoutes.length ? "\n" : "") +
  "</urlset>\n";
await emit("sitemap.xml", sitemapXml);
const robotsTxt = [
  "User-agent: *",
  "Allow: /",
  `Disallow: ${site.pathname}search/`,
  `Disallow: ${site.pathname}starred/`,
  `Disallow: ${site.pathname}filtered/`,
  `Disallow: ${site.pathname}groups/`,
  `Disallow: ${site.pathname}report-data/`,
  "",
  `Sitemap: ${publicUrl("sitemap.xml")}`,
  "",
].join("\n");
await emit("robots.txt", robotsTxt);
if (cname !== null) {
  await emit("CNAME", `${cname}\n`);
}
if (indexNowKey !== null) {
  await emit(`${indexNowKey}.txt`, `${indexNowKey}\n`);
}
await emit(".nojekyll", "");
fileReservations.verifyComplete();
if (mediaFailures.length) {
  console.warn(`Media not saved (${mediaFailureCount}, showing up to 20):`);
  for (const failure of mediaFailures.sort()) console.warn(`  ${failure}`);
}
if (omittedMedia) console.warn(`Omitted ${omittedMedia} image renditions to stay within the ${maxMediaBytes}-byte media budget.`);
if (omittedMediaFiles) console.warn(`Omitted ${omittedMediaFiles} image renditions to reserve required snapshot files.`);
const outputFiles = { readerPages: 0, readerData: 0, rss: 0, search: 0, timeline: 0, staticAssets: 0, pageAssets: 0, media: 0 };
for (const file of outputSizes.keys()) {
  if (file.startsWith("media/")) outputFiles.media++;
  else if (file.startsWith("og/pages/") || ["favicon.ico", "icon.png", "apple-icon.png"].includes(file)) outputFiles.pageAssets++;
  else if (file.startsWith(homeTimelineBucket)) outputFiles.timeline++;
  else if (/^feed(?:\.xml$|\/)/.test(file)) outputFiles.rss++;
  else if (file.startsWith("search")) outputFiles.search++;
  else if (file.endsWith(".html")) outputFiles.readerPages++;
  else if (file.endsWith(".json")) outputFiles.readerData++;
  else outputFiles.staticAssets++;
}
console.log("Pages budget " + JSON.stringify({
  files: outputSizes.size, bytes: outputBytes, stagedHtmlBytes: stagedBytes, allocated: outputAllocated, directories: outputDirectories.size + 1,
  mediaAllocated: mediaBytes, limits: { files: LIMITS.totalRoutes, allocated: maxSnapshotBytes, mediaAllocated: maxMediaBytes },
  ...(externalMediaDir !== null ? { externalMedia: { files: externalMediaFiles.size, bytes: externalMediaBytes, allocated: externalMediaAllocated } } : {}),
  fileBudget: { outputFiles, required: LIMITS.totalRoutes - optionalFileSlots, optionalSlots: optionalFileSlots,
    remaining: fileReservations.available, omittedPageAssets, omittedMediaFiles },
  dimensions: Object.fromEntries([...dimensionUsage].map(([key, { files, allocated }]) => [key, { files, allocated, limits: LIMITS.dimensions[key] }])),
}));
console.log(`Exported ${pages.size} original reader pages, ${timeline.cards.length} selected cards, ${index.length} searchable items, ${media.size} images (${failed.size} unavailable detail pages, ${mediaFailureCount} images not saved).`);
