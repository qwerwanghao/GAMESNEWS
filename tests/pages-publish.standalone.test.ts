import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { load } from "cheerio";
import { chromium } from "@playwright/test";
import { SITE_ROOT_META } from "../deploy/pages/site-root.ts";

const published = "https://example.invalid/gamehot/";
const proxy = (id: string, exp = "2000000000", mode = "card") => `/api/img-proxy?u=${encodeURIComponent(`https://images.example/${id}.png`)}&mode=${mode}&exp=${exp}&sig=${exp}`;
const documentHtml = (body = "") => `<html><head><meta charset="utf-8"><link rel="stylesheet" href="/assets/site.css"></head><body><main id="main"><div><div class="pb-6">${body}<div class="transition-opacity"></div></div></div></main></body></html>`;

async function exportFixture(options: { home?: string; htmlByPath?: Record<string, string>; ogPages?: string[]; reportPage?: string; pool?: unknown[]; firstParty?: unknown[]; feeds?: Record<string, string>; timeline?: unknown; stats?: unknown; group?: unknown; report?: unknown; json?: Record<string, unknown>; fail?: string[]; expired?: string[]; unending?: string; budget?: number; mediaBudget?: number; padding?: number } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), "gamehot-pages-media-"));
  const output = path.join(directory, "snapshot");
  const requested: string[] = [];
  const images = new Map<string, Buffer>();
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url!, "http://127.0.0.1");
      if (url.pathname === "/api/img-proxy") {
        const id = new URL(url.searchParams.get("u")!).pathname.slice(1, -4);
        requested.push(url.pathname + url.search);
        if (options.fail?.includes(id) || options.expired?.includes(url.searchParams.get("exp") ?? "")) { response.writeHead(502).end("missing image"); return; }
        if (options.unending === id) { response.writeHead(200, { "content-type": "image/png" }); response.write(Buffer.alloc(1_010_000)); return; }
        if (!images.has(id)) images.set(id, await sharp({ create: { width: 90, height: 60, channels: 3, background: { r: Number(id.replace(/\D/g, "")) % 255 || 1, g: 100, b: 150 } } }).png().toBuffer());
        response.writeHead(200, { "content-type": "image/png" }).end(Buffer.concat([images.get(id)!, Buffer.alloc(options.padding ?? 0)])); return;
      }
      if (url.pathname === "/assets/site.css") { response.writeHead(200, { "content-type": "text/css" }).end("main { display: block; }"); return; }
      const ogPage = url.pathname.match(/^\/og\/pages\/([a-z0-9-]+)\.png$/)?.[1];
      if (ogPage && options.ogPages?.includes(ogPage)) {
        response.writeHead(200, { "content-type": "image/png" }).end(await sharp({ create: { width: 12, height: 8, channels: 3, background: "blue" } }).png().toBuffer()); return;
      }
      if (/^\/(?:og\/site\.png|favicon.ico|icon.png|apple-icon.png)$/.test(url.pathname)) {
        response.writeHead(200, { "content-type": "image/png" }).end(await sharp({ create: { width: 8, height: 8, channels: 3, background: "red" } }).png().toBuffer()); return;
      }
      if (url.pathname.startsWith("/api/")) {
        const known = options.json?.[url.pathname];
        if (known !== undefined) {
          response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(known)); return;
        }
        const data = url.pathname === "/api/v1/items" ? { schemaVersion: 1, items: [] }
          : url.pathname === "/api/site/timeline" ? options.timeline ?? { cards: [], nextCursor: null, dayCounts: {}, filters: { category: null, channel: null, tag: null } }
          : url.pathname === "/api/site/pool" ? { pageCount: 1, items: (url.searchParams.get("channel") === "firstParty" ? options.firstParty ?? options.pool : options.pool) ?? [] }
          : url.pathname === "/api/site/hot" ? { entries: [] }
          : url.pathname === "/api/site/stats" ? options.stats ?? { latest: [], sampleSources: [] }
          : url.pathname.startsWith("/api/site/groups/") ? options.group ?? { reports: [] }
          : url.pathname.includes("/navigation/") ? { items: [] }
          : url.pathname.startsWith("/api/site/reports/") ? { report: options.report ?? null, index: [] }
          : {};
        response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(data)); return;
      }
      if (url.pathname.startsWith("/feed")) {
        const feed = options.feeds?.[url.pathname];
        if (feed) response.writeHead(200, { "content-type": "application/rss+xml" }).end(feed);
        else response.writeHead(404).end();
        return;
      }
      const routeBody = options.htmlByPath?.[url.pathname + url.search] ?? options.htmlByPath?.[url.pathname]
        ?? (url.pathname === "/" && !url.search ? options.home ?? "" : url.pathname === "/daily" ? options.reportPage ?? "" : "");
      response.writeHead(200, { "content-type": "text/html" }).end(documentHtml(routeBody));
    } catch (error) { response.writeHead(500).end(String(error)); }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const source = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const args: string[] = [];
  const budgets = { maxSnapshotBytes: options.budget, maxMediaBytes: options.mediaBudget };
  if (Object.values(budgets).some((value) => value !== undefined)) {
    // Exercise the real exporter against small media and snapshot limits.
    const hook = path.join(directory, "budget-hook.mjs");
    await writeFile(hook, `import { registerHooks } from 'node:module';
const budgets = ${JSON.stringify(budgets)};
registerHooks({ load(url, context, nextLoad) {
  const result = nextLoad(url, context);
  if (!url.endsWith('/scripts/export-pages.ts')) return result;
  const source = String(result.source).replace(/const (maxSnapshotBytes|maxMediaBytes) = [^;]+;/g,
    (line, name) => budgets[name] === undefined ? line : 'const ' + name + ' = ' + budgets[name] + ';');
  return { ...result, source };
} });`);
    args.push("--import", pathToFileURL(hook).href);
  }
  const child = spawn(process.execPath, [...args, "scripts/export-pages.ts", "--source", source, "--url", published, "--output", output], { stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; }); child.stderr.on("data", (chunk) => { stderr += chunk; });
  const status = await new Promise<number | null>((resolve, reject) => { child.on("error", reject); child.on("close", resolve); });
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return { output, requested, source, status, stdout, stderr, cleanup: () => rm(directory, { recursive: true, force: true }) };
}

test("Pages preserves combined filters, scope and page on desktop and mobile", async () => {
  const combined = "/all?channel=firstParty&category=game-releases&section=releases&platform=steam";
  const params = new URL(combined, published).searchParams;
  const date = "2026-11-20T10:00:00Z";
  const row = (id: string, extra = {}) => ({ id, title: `Steam 游戏 ${id}`, category: "game-releases", tags: ["Steam", "游戏发售"],
    publishedAt: date, timelineAt: date, source: { name: "信源" }, selected: true, channel: "news", ...extra });
  const matching = Array.from({ length: 41 }, (_, i) => row(`game${i + 1}`, { selected: i === 0 }));
  const excluded = [row("review", { category: "opinion" }), row("mobile", { title: "安卓游戏", tags: ["手游"] })];
  const fixture = await exportFixture({
    home: `<a href="${combined}&amp;page=2">组合第二页</a><a href="${combined.slice(4)}">精选组合</a>`,
    htmlByPath: {
      "/all": '<h1>全部动态</h1><nav aria-label="筛选"><a href="/all">全部</a><a href="/all?section=releases">新作发售</a><a href="/all?channel=firstParty">官方公告</a></nav><nav aria-label="按平台找全部动态"><a href="/all?platform=pc" data-platform-group="pc">PC</a><div data-platform-children="pc" hidden><a href="/all?platform=steam">Steam</a></div></nav><form role="search"><input id="site-search" name="q"></form><button type="button" aria-label="筛选">筛选</button>',
      "/all?platform=steam": '<button type="button" aria-label="筛选">筛选</button>',
    },
    pool: [...matching, ...excluded, row("unofficial")],
    firstParty: [...matching, ...excluded],
  });
  try {
    assert.equal(fixture.status, 0, fixture.stderr);
    const $ = load(await readFile(path.join(fixture.output, "index.html"), "utf8"));
    const lookup = Object.fromEntries($("main a").toArray().map((a) => [$(a).text(), $(a).attr("href")]));
    const second = new URL(lookup["组合第二页"]!);
    assert.equal(second.pathname, "/gamehot/search/");
    assert.deepEqual(Object.fromEntries(second.searchParams), { ...Object.fromEntries(params), page: "2" });
    const featured = new URL(lookup["精选组合"]!);
    assert.deepEqual(Object.fromEntries(featured.searchParams), { ...Object.fromEntries(params), scope: "selected" });

    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(4000);
      await page.route("https://example.invalid/gamehot/**", async (route) => {
        const local = new URL(route.request().url()).pathname.slice("/gamehot/".length);
        const file = path.join(fixture.output, local.endsWith("/") || !local ? `${local}index.html` : local);
        const body = await readFile(file).catch(() => null);
        if (!body) { await route.fulfill({ status: 404 }); return; }
        const contentType = file.endsWith(".html") ? "text/html" : file.endsWith(".js") ? "text/javascript" : file.endsWith(".json") ? "application/json" : "text/css";
        await route.fulfill({ contentType, body });
      });
      await page.goto(second.href);
      await page.locator('article[data-item-id="game41"]').waitFor();
      assert.deepEqual(await page.locator("article[data-item-id]").evaluateAll((rows) => rows.map((r) => r.getAttribute("data-item-id"))), ["game41"]);
      const previous = page.getByRole("link", { name: "上一页" });
      assert.deepEqual(Object.fromEntries(new URL((await previous.getAttribute("href"))!).searchParams), Object.fromEntries(params));
      await previous.click();
      await page.locator('article[data-item-id="game1"]').waitFor();
      assert.equal(await page.locator("article[data-item-id]").count(), 40);
      const platform = page.getByRole("link", { name: "PC", exact: true });
      assert.deepEqual(Object.fromEntries(new URL((await platform.getAttribute("href"))!).searchParams), { ...Object.fromEntries(params), platform: "pc" });
      await page.locator("#site-search").fill("game1");
      assert.deepEqual(Object.fromEntries(new URL(page.url()).searchParams), { ...Object.fromEntries(params), q: "game1" });
      assert.deepEqual(Object.fromEntries(new URL((await platform.getAttribute("href"))!).searchParams), { ...Object.fromEntries(params), q: "game1", platform: "pc" });
      await page.goto(featured.href);
      await page.locator('article[data-item-id="game1"]').waitFor();
      assert.equal(await page.locator("article[data-item-id]").count(), 1);
      await page.goto(`${published}search/?q=game&platform=steam`);
      await page.getByRole("link", { name: "下一页" }).waitFor();
      await page.locator("#site-search").fill("");
      const next = new URL((await page.getByRole("link", { name: "下一页" }).getAttribute("href"))!);
      assert.deepEqual(Object.fromEntries(next.searchParams), { platform: "steam", page: "2" });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${published}filtered/all/p-steam/`);
      await page.getByRole("button", { name: "筛选" }).click();
      const official = page.getByRole("dialog").getByRole("link", { name: "官方公告" });
      assert.deepEqual(Object.fromEntries(new URL((await official.getAttribute("href"))!).searchParams), { channel: "firstParty", platform: "steam" });
    } finally { await browser.close(); }
  } finally { await fixture.cleanup(); }
});

test("Pages exports linked topic archives and retains their navigation under the project base", async () => {
  const fixture = await exportFixture({ htmlByPath: {
    "/topics": '<a href="/topics/steam">Steam</a>',
    "/topics/steam": '<a href="/topics/steam/page/2#news">下一页</a>',
    "/topics/steam/page/2": '<h1 id="news">专题第二页</h1><a href="/topics/steam">第一页</a><a href="/topics/steam/page/3">下一页</a>',
    "/topics/steam/page/3": '<h1>专题第三页</h1>',
  } });
  try {
    assert.equal(fixture.status, 0, fixture.stderr);
    const $first = load(await readFile(path.join(fixture.output, "topics/steam/index.html"), "utf8"));
    assert.equal($first("main a").attr("href"), `${published}topics/steam/page/2/#news`);
    const $second = load(await readFile(path.join(fixture.output, "topics/steam/page/2/index.html"), "utf8"));
    assert.equal($second("h1").text(), "专题第二页");
    assert.deepEqual($second("main a").toArray().map((a) => $second(a).attr("href")), [`${published}topics/steam/`, `${published}topics/steam/page/3/`]);
    assert.match(await readFile(path.join(fixture.output, "topics/steam/page/3/index.html"), "utf8"), /专题第三页/);
  } finally { await fixture.cleanup(); }
});

test("Pages publishes and advertises available RSS with project URLs and unchanged external entries", async () => {
  const canonical = "https://reader.example/reader/";
  const external = "https://news.example/daily/2026-11-20?a=1&amp;b=2";
  const issueKeys = { daily: "2026-11-20", weekly: "2026-W47", monthly: "2026-11" };
  const kinds = Object.entries(issueKeys);
  const feeder = (self: string, home: string, issue: string) => `<?xml version="1.0" encoding="UTF-8"?>
  <rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel><title>GAMEHOT</title><link>${canonical}${home}</link>
    <atom:link href="${canonical}${self}" rel="self" type="application/rss+xml"/><generator>GAMEHOT (${canonical}agent)</generator><item>
    <title>报表</title><link>${canonical}${issue}</link><guid isPermaLink="false">issue</guid>
    <description><![CDATA[<p><a href="${external}">原文</a> <a href="${canonical}${issue}">${canonical}${issue}</a></p>]]></description></item>
  </channel></rss>`;
  const home = ['feed.xml', 'feed/all.xml', 'feed/full.xml', ...kinds.map(([kind]) => `feed/${kind}.xml`)].map((feed) =>
    `<link rel="alternate" type="application/rss+xml" href="/${feed}"><a href="/${feed}">${feed}</a>`).join("");
  const fixture = await exportFixture({ home, feeds: Object.fromEntries([
    ["/feed.xml", feeder("feed.xml", "", "daily/2026-11-20")],
    ...kinds.map(([kind, key]) => [`/feed/${kind}.xml`, feeder(`feed/${kind}.xml`, kind, `${kind}/${key}`)]),
  ]) });
  try {
    assert.equal(fixture.status, 0, fixture.stderr);
    const $ = load(await readFile(path.join(fixture.output, "index.html"), "utf8"));
    const available = ["feed.xml", ...kinds.map(([kind]) => `feed/${kind}.xml`)].map((feed) => `${published}${feed}`);
    assert.deepEqual($("link[type='application/rss+xml']").toArray().map((el) => $(el).attr("href")), available);
    assert.deepEqual($("main a[href]").toArray().map((el) => $(el).attr("href")), available);
    for (const [kind, key] of kinds) {
      const raw = await readFile(path.join(fixture.output, `feed/${kind}.xml`), "utf8");
      const xml = load(raw, { xml: true });
      assert.equal(xml("channel > link").text(), `${published}${kind}/`);
      assert.equal(xml("atom\\:link").attr("href"), `${published}feed/${kind}.xml`);
      assert.equal(xml("item > link").text(), `${published}${kind}/${key}/`);
      const description = load(xml("item > description").text());
      assert.deepEqual(description("a").toArray().map((a) => description(a).attr("href")), [external.replace("&amp;", "&"), `${published}${kind}/${key}/`]);
      assert.doesNotMatch(raw, /reader\.example|\/agent/);
      await readFile(path.join(fixture.output, `${kind}/${key}/index.html`), "utf8");
    }
    await assert.rejects(readFile(path.join(fixture.output, "feed/all.xml")), { code: "ENOENT" });
    await assert.rejects(readFile(path.join(fixture.output, "feed/full.xml")), { code: "ENOENT" });
  } finally { await fixture.cleanup(); }
});

test("Pages exports at most five Steam pages and rewrites pagination links", async () => {
  const fixture = await exportFixture({ home: '<a href="/freebies/steam?page=5">Steam 第五页</a>',
    json: { "/api/site/offers": { steamLows: Array.from({ length: 101 }, (_, i) => ({ appid: i + 1 })) } } });
  try {
    assert.equal(fixture.status, 0, fixture.stderr);
    const steam = path.join(fixture.output, "freebies", "steam");
    assert.deepEqual((await readdir(path.join(steam, "page"))).sort(), ["2", "3", "4", "5"]);
    for (const page of [2, 3, 4, 5]) await readFile(path.join(steam, "page", String(page), "index.html"));
    const $ = load(await readFile(path.join(fixture.output, "index.html"), "utf8"));
    assert.equal($("a").filter((_, a) => $(a).text() === "Steam 第五页").attr("href"), `${published}freebies/steam/page/5/`);
  } finally { await fixture.cleanup(); }
});

test("Pages exports dedicated og/pages share cards and rewrites /all?q game links to static search", async () => {
  const pageWithOg = (name: string, query?: string) =>
    `<meta property="og:image" content="http://127.0.0.1:3000/og/pages/${name}.png">`
    + `<meta name="twitter:image" content="http://127.0.0.1:3000/og/pages/${name}.png">`
    + (query ? `<a href="/all?q=${encodeURIComponent(query)}">站内动态</a>` : "");
  const fixture = await exportFixture({
    ogPages: ["freebies", "rankings", "picks"],
    home: '<meta property="og:image" content="http://127.0.0.1:3000/og/site.png"><meta name="twitter:image" content="http://127.0.0.1:3000/og/site.png">',
    htmlByPath: {
      "/freebies": pageWithOg("freebies", "免费游戏"),
      "/rankings": pageWithOg("rankings", "天国 拯救 2"),
      "/picks": pageWithOg("picks", "双人成行"),
      "/picks/tga-game-of-the-year": pageWithOg("picks", "光与影") + '<a href="/picks/tga-game-of-the-year/2025">2025</a><a href="/picks/tga-game-of-the-year/2014">2014</a>',
      "/picks/tga-game-of-the-year/2024": pageWithOg("picks", "宇宙机器人"),
      "/about": pageWithOg("missing"),
    },
  });
  try {
    assert.equal(fixture.status, 0, fixture.stderr);
    for (const name of ["freebies", "rankings", "picks"]) {
      const bytes = await readFile(path.join(fixture.output, "og", "pages", `${name}.png`));
      assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
      const $ = load(await readFile(path.join(fixture.output, name, "index.html"), "utf8"));
      assert.equal($('meta[property="og:image"]').attr("content"), `${published}og/pages/${name}.png`);
      assert.equal($('meta[name="twitter:image"]').attr("content"), `${published}og/pages/${name}.png`);
    }
    for (const year of ["2025", "2024", "2014"]) {
      await readFile(path.join(fixture.output, "picks", "tga-game-of-the-year", year, "index.html"), "utf8");
    }
    const $tga = load(await readFile(path.join(fixture.output, "picks", "tga-game-of-the-year", "index.html"), "utf8"));
    assert.equal($tga("a").filter((_, a) => $tga(a).text() === "2025").attr("href"), `${published}picks/tga-game-of-the-year/2025/`);
    assert.equal($tga("a").filter((_, a) => $tga(a).text() === "2014").attr("href"), `${published}picks/tga-game-of-the-year/2014/`);
    const $tga2024 = load(await readFile(path.join(fixture.output, "picks", "tga-game-of-the-year", "2024", "index.html"), "utf8"));
    assert.equal($tga2024('meta[property="og:image"]').attr("content"), `${published}og/pages/picks.png`);
    assert.equal($tga2024('meta[name="twitter:image"]').attr("content"), `${published}og/pages/picks.png`);
    const $rankings = load(await readFile(path.join(fixture.output, "rankings", "index.html"), "utf8"));
    assert.equal($rankings("a").filter((_, a) => $rankings(a).text() === "站内动态").attr("href"), `${published}search/?${new URLSearchParams({ q: "天国 拯救 2" })}`);
    const $about = load(await readFile(path.join(fixture.output, "about", "index.html"), "utf8"));
    assert.equal($about('meta[property="og:image"]').attr("content"), `${published}og/site.png`);
    assert.equal(await readFile(path.join(fixture.output, "og", "pages", "missing.png")).catch(() => null), null);
  } finally { await fixture.cleanup(); }
});

test("Pages saves every referenced image beyond forty instead of hiding later news", async () => {
  const fixture = await exportFixture({ home: Array.from({ length: 45 }, (_, i) => `<img src="${proxy(String(i + 1)).replaceAll("&", "&amp;")}" alt="news ${i + 1}">`).join("") });
  try {
    assert.equal(fixture.status, 0, fixture.stderr);
    assert.equal((await readdir(path.join(fixture.output, "media"))).length, 45);
    const $ = load(await readFile(path.join(fixture.output, "index.html"), "utf8"));
    assert.equal($("img[src^='https://example.invalid/gamehot/media/']:not([hidden])").length, 45);
  } finally { await fixture.cleanup(); }
});

test("Pages reuses one stable public asset for the same image under different daily signatures", async () => {
  const first = await exportFixture({ home: `<img src="${proxy("1")}"><img src="${proxy("1", "2100000000")}">` });
  const second = await exportFixture({ home: `<img src="${proxy("1", "2200000000")}">` });
  try {
    assert.equal(first.status, 0, first.stderr); assert.equal(second.status, 0, second.stderr);
    assert.equal(first.requested.length, 1, "one download per original/rendition, not per signature");
    const firstFiles = await readdir(path.join(first.output, "media"));
    assert.equal(firstFiles.length, 1);
    assert.deepEqual(await readdir(path.join(second.output, "media")), firstFiles, "daily signing must not churn immutable asset URLs");
    const $ = load(await readFile(path.join(first.output, "index.html"), "utf8"));
    assert.equal($("img").eq(0).attr("src"), $("img").eq(1).attr("src"));
  } finally { await first.cleanup(); await second.cleanup(); }
});

test("Pages prefers a working signature over an expired duplicate regardless of order", async () => {
  const fixture = await exportFixture({ home: `<img src="${proxy("14", "2200000000")}"><img src="${proxy("14", "1000000000")}">`, expired: ["1000000000"] });
  try {
    assert.equal(fixture.status, 0, fixture.stderr);
    const $ = load(await readFile(path.join(fixture.output, "index.html"), "utf8"));
    assert.match($("img").eq(0).attr("src") ?? "", /^https:\/\/example\.invalid\/gamehot\/media\//);
    assert.equal($("img").eq(0).attr("src"), $("img").eq(1).attr("src"));
  } finally { await fixture.cleanup(); }
});

test("Pages removes private and expired proxy URLs from about data", async () => {
  const stats = { sampleSources: [], latest: [{ id: "x1", image: { url: proxy("15"), srcSet: `${proxy("16")} 720w` } }] };
  const fixture = await exportFixture({ stats, fail: ["16"] });
  try {
    assert.equal(fixture.status, 0, fixture.stderr);
    const data = JSON.parse(await readFile(path.join(fixture.output, "about-data.json"), "utf8"));
    assert.match(data.latest[0].image.url, /^https:\/\/example\.invalid\/gamehot\/media\//);
    assert.equal(data.latest[0].image.srcSet, null);
    assert.ok(!JSON.stringify(data).includes("img-proxy"));
  } finally { await fixture.cleanup(); }
});

test("Pages omits external signed proxies and private image references from HTML and JSON", async () => {
  const stale = "https://public.example/api/img-proxy?u=foo&exp=1&sig=old";
  const privateUrl = "http://192.168.1.10/media/old.png";
  const fixture = await exportFixture({ home: `<img src="${stale}" srcset="${stale} 2x"><video poster="${privateUrl}"></video>`, stats: { sampleSources: [], latest: [{ id: "x2", image: { url: stale, fullUrl: stale, sourceUrl: privateUrl, srcSet: `${privateUrl} 720w` } }] } });
  try {
    assert.equal(fixture.status, 0, fixture.stderr);
    const html = await readFile(path.join(fixture.output, "index.html"), "utf8");
    const data = await readFile(path.join(fixture.output, "about-data.json"), "utf8");
    for (const text of [html, data]) { assert.ok(!text.includes("sig=old")); assert.ok(!text.includes("192.168.1.10")); }
  } finally { await fixture.cleanup(); }
});

test("Pages aborts immediately when an image exceeds the snapshot budget", async () => {
  const fixture = await exportFixture({ home: Array.from({ length: 7 }, (_, i) => `<img src="${proxy(String(i + 70))}">`).join(""), budget: 1000, padding: 2000 });
  try {
    assert.notEqual(fixture.status, 0);
    assert.match(fixture.stderr, /Snapshot exceeds its publishing budget/);
    assert.ok(fixture.requested.length > 0 && fixture.requested.length <= 6, `later media batch must not run: ${fixture.requested.length} downloads`);
  } finally { await fixture.cleanup(); }
});

test("Pages keeps reader pages and primary images when responsive variants exhaust the media budget", async () => {
  const fixture = await exportFixture({
    home: `<img src="${proxy("70")}" srcset="${proxy("71")} 720w"><a href="/items/example">报道</a>`,
    htmlByPath: { "/items/example": `<img src="${proxy("72")}"><img src="${proxy("70")}">` },
    mediaBudget: 5000,
    padding: 2000,
  });
  try {
    assert.equal(fixture.status, 0, fixture.stderr);
    assert.match(fixture.stderr, /Omitted 1 image rendition/);
    assert.equal((await readdir(path.join(fixture.output, "media"))).length, 2);
    const home = load(await readFile(path.join(fixture.output, "index.html"), "utf8"));
    const detail = load(await readFile(path.join(fixture.output, "items", "example", "index.html"), "utf8"));
    assert.equal(home('a').attr("href"), `${published}items/example/`);
    assert.equal(home("img").attr("srcset"), undefined);
    for (const src of [home("img").attr("src"), detail("img").first().attr("src")]) {
      assert.ok(src && src.startsWith(`${published}media/`));
      assert.ok((await readFile(path.join(fixture.output, new URL(src).pathname.replace("/gamehot/", "")))).length > 0);
    }
    assert.equal(detail("img").last().attr("src"), home("img").attr("src"));
    assert.ok((await readFile(path.join(fixture.output, "search-index.json"), "utf8")).length > 0);
  } finally { await fixture.cleanup(); }
});

test("Pages reports and omits images larger than the per-image limit", async () => {
  const fixture = await exportFixture({ home: `<img src="${proxy("88")}"><video poster="${proxy("88")}"></video>`, padding: 1_000_000 });
  try {
    assert.equal(fixture.status, 0, fixture.stderr);
    assert.match(fixture.stderr, /too large/);
    const $ = load(await readFile(path.join(fixture.output, "index.html"), "utf8"));
    assert.equal($("img").attr("src"), undefined);
    assert.notEqual($("img").attr("hidden"), undefined);
    assert.equal($("video").attr("poster"), undefined);
  } finally { await fixture.cleanup(); }
});

test("Pages stops reading an oversized image before the response ends", async () => {
  const fixture = await exportFixture({ home: `<img src="${proxy("89")}">`, unending: "89" });
  try {
    assert.equal(fixture.status, 0, fixture.stderr);
    assert.match(fixture.stderr, /too large/);
  } finally { await fixture.cleanup(); }
});

test("Pages saves and rewrites responsive candidates and video posters", async () => {
  const item = { id: "responsive1", title: "测试", summary: "", reason: null, category: "game-releases", source: { name: "源" }, score: 5, selected: false, publishedAt: new Date().toISOString(), timelineAt: new Date().toISOString(), tags: [], image: { url: proxy("51"), srcSet: `${proxy("52")} 720w, ${proxy("53")} 2x` } };
  const fixture = await exportFixture({ home: `<picture><source srcset="${proxy("54")} 720w, ${proxy("55")} 2x"><img src="${proxy("51")}" srcset="${proxy("52")} 720w, ${proxy("99")} 2x"></picture><video poster="${proxy("56")}"></video>`, pool: [item], fail: ["99"] });
  try {
    assert.equal(fixture.status, 0, fixture.stderr);
    const $ = load(await readFile(path.join(fixture.output, "index.html"), "utf8"));
    assert.match($("source").attr("srcset") ?? "", /^https:\/\/example\.invalid\/gamehot\/media\/[^ ]+ 720w, https:\/\/example\.invalid\/gamehot\/media\/[^ ]+ 2x$/);
    assert.match($("img").attr("srcset") ?? "", /^https:\/\/example\.invalid\/gamehot\/media\/[^ ]+ 720w$/);
    assert.match($("video").attr("poster") ?? "", /^https:\/\/example\.invalid\/gamehot\/media\//);
    const rows = JSON.parse(await readFile(path.join(fixture.output, "search-index.json"), "utf8"));
    assert.match(rows[0].image.srcSet, /^https:\/\/example\.invalid\/gamehot\/media\/[^ ]+ 720w, https:\/\/example\.invalid\/gamehot\/media\/[^ ]+ 2x$/);
    assert.match(fixture.stderr, /99\.png|99%2Epng/);
    assert.match(fixture.stderr, /Media not saved \(1\):/, "only the deliberately missing candidate fails");
    assert.equal(fixture.requested.length, 7, "each individual candidate is fetched once");
  } finally { await fixture.cleanup(); }
});

test("Pages report JSON stores navigation metadata only without report media references", async () => {
  const report = { key: "2026-11-16", issueNumber: 1, cover: { url: proxy("61"), srcSet: `${proxy("62")} 720w, ${proxy("63")} 2x` }, highlights: [{ image: { url: proxy("64") } }], sections: [] };
  const fixture = await exportFixture({ reportPage: '<div id="report-start"><canvas></canvas></div>', report, fail: ["64", "63"] });
  try {
    assert.equal(fixture.status, 0, fixture.stderr);
    const text = await readFile(path.join(fixture.output, "report-data/daily-2026-11-16.json"), "utf8");
    const data = JSON.parse(text);
    assert.deepEqual(data, { kind: "daily", key: "2026-11-16", issueNumber: 1, index: [] });
    assert.ok(!text.includes("img-proxy"));
    assert.ok(!fixture.requested.some((route) => decodeURIComponent(route).includes("61.png") || decodeURIComponent(route).includes("64.png")));
  } finally { await fixture.cleanup(); }
});

test("Pages exports images referenced only by exported JSON and reports download failures", async () => {
  const image = (id: string) => ({ url: proxy(id), srcSet: `${proxy(id, "2000000000", "thumb")} 720w, ${proxy(id)} 336w`, width: 90, height: 60, alt: `图 ${id}`, sourceUrl: "https://images.example/" });
  const poolItem = (id: string, photo: string) => ({ id, title: `${id} 标题`, summary: "", reason: null, category: "game-releases", source: { name: "测试源" }, score: 5, selected: false, publishedAt: new Date().toISOString(), timelineAt: new Date().toISOString(), tags: [], image: image(photo) });
  const fixture = await exportFixture({
    pool: [poolItem("a1b2c3d4e5f6g7h8i9j0", "41"), poolItem("z9y8x7w6v5u4t3s2r1q0", "42")],
    json: {
      "/api/site/offers": { freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, free: [{ store: "epic", storeName: "Epic", title: "免费游戏", url: "https://store.example/", originalPrice: 1099, currency: "USD", startsAt: null, endsAt: null, image: image("43") }], steam: [] },
      "/api/site/hot": { entries: [{ rank: 1, story: { publicId: "story-1", title: "热点事件" }, image: image("44"), heat: 9, trend: "new", trendPct: null, badges: [], participantCount: 2, sourceCount: 2, sourceNames: [], participants: [], spark: [], summary: null, latest: null, cover: { url: proxy("45") } }] },
    },
    fail: ["45"],
  });
  try {
    assert.equal(fixture.status, 0, fixture.stderr);
    assert.ok(fixture.requested.some((route) => decodeURIComponent(route).includes("images.example/41.png")), "pool item image downloaded");
    assert.ok(fixture.requested.some((route) => decodeURIComponent(route).includes("images.example/43.png")), "offer image downloaded");
    assert.ok(fixture.requested.some((route) => decodeURIComponent(route).includes("images.example/44.png")), "hot entry image downloaded");
    const searchIndex = JSON.parse(await readFile(path.join(fixture.output, "search-index.json"), "utf8")) as Array<{ image?: { url: string } }>;
    assert.equal(searchIndex.filter((row) => row.image?.url?.startsWith(published)).length, 2, "search rows carry public media paths");
    assert.ok(fixture.stderr.includes("45"), "download failures are reported");
  } finally { await fixture.cleanup(); }
});

test("Pages emits sw.js, injects LCP preload links, and strips redundant AVIF sources", async () => {
  const sameUrl = proxy("71");
  const dupImg = proxy("72");
  const avifImg = proxy("73");
  const lcpAvif = proxy("75", "2000000000", "card-avif");
  const lcpFallback = proxy("74");
  const fixture = await exportFixture({
    home: [
      `<picture class="contents"><source type="image/avif" srcset="${lcpAvif} 336w" sizes="160px"><img src="${lcpFallback}" srcset="${lcpFallback} 336w" sizes="160px" fetchpriority="high" loading="eager"></picture>`,
      `<picture class="contents"><source type="image/avif" srcset="${avifImg} 336w"><img src="${dupImg}" srcset="${dupImg} 336w"></picture>`,
      `<picture class="contents"><source type="image/avif" srcset="${sameUrl} 336w"><img src="${sameUrl}" srcset="${sameUrl} 336w"></picture>`,
    ].join(""),
  });
  try {
    assert.equal(fixture.status, 0, fixture.stderr);
    const sw = await readFile(path.join(fixture.output, "sw.js"), "utf8");
    assert.match(sw, /gamehot-immutable-v1/);
    const $ = load(await readFile(path.join(fixture.output, "index.html"), "utf8"));
    const rulesEl = $('head script[type="speculationrules"]');
    assert.equal(rulesEl.length, 1);
    const rules = JSON.parse(rulesEl.text()) as { prefetch: Array<{ eagerness: string; where: { and: unknown[] } }> };
    assert.equal(rules.prefetch[0]?.eagerness, "moderate");
    assert.deepEqual(rules.prefetch[0]?.where.and, [
      { href_matches: "/gamehot/*" },
      { not: { href_matches: "/gamehot/feed*" } },
      { not: { href_matches: "/gamehot/search/*" } },
      { not: { href_matches: "/gamehot/media/*" } },
      { not: { href_matches: "/gamehot/assets/*" } },
      { not: { href_matches: "/gamehot/report-data/*" } },
      { not: { href_matches: "/gamehot/groups/*" } },
      { not: { href_matches: "/gamehot/*.json" } },
      { not: { href_matches: "/gamehot/*.xml" } },
      { not: { selector_matches: "[download], [target=_blank]" } },
    ]);
    const preload = $('head link[rel="preload"][as="image"]');
    assert.equal(preload.length, 1);
    assert.equal(preload.attr("type"), "image/avif");
    assert.equal(preload.attr("imagesizes"), "160px");
    assert.match(preload.attr("imagesrcset") ?? "", /^https:\/\/example\.invalid\/gamehot\/media\/.+ 336w$/);
    const pictures = $("picture");
    assert.equal(pictures.eq(0).children('source[type="image/avif"]').length, 1);
    assert.equal(pictures.eq(1).children('source[type="image/avif"]').length, 1);
    assert.equal(pictures.eq(2).children('source[type="image/avif"]').length, 0, "duplicate AVIF source matching img srcset is stripped");
  } finally { await fixture.cleanup(); }
});
// No Docker service, Git repository, network, or production credentials are used.
test("Pages search and saved cards show current snapshot images, never stale private URLs", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(3000);
    const imageUrl = `${published}media/12345678901234567890.png`;
    const item = { id: "item1", title: "搜索测试", available: true, image: { url: imageUrl, alt: "封面" } };
    const html = `<meta charset="utf-8"><meta name="${SITE_ROOT_META}" content="${published}"><body data-snapshot-view="search"><main id="main"><div><div class="pb-6"><input id="site-search"><p data-search-status></p><div data-search-results></div></div></div></main></body>`;
    const image = await sharp({ create: { width: 90, height: 60, channels: 3, background: "red" } }).png().toBuffer();
    await page.route("https://example.invalid/**", async (route) => {
      if (route.request().url().endsWith("search-index.json")) await route.fulfill({ json: [item] });
      else if (route.request().url().endsWith("search-feed.json")) await route.fulfill({ json: { cards: {}, days: {} } });
      else if (route.request().url() === imageUrl) await route.fulfill({ contentType: "image/png", body: image });
      else await route.fulfill({ contentType: "text/html", body: html });
    });
    await page.goto(`${published}search/?q=搜索`);
    await page.addScriptTag({ path: "deploy/pages/static.js" });
    await page.locator("article img").waitFor();
    assert.equal(await page.locator("article img").getAttribute("src"), imageUrl);
    await page.waitForFunction(() => (document.querySelector("article img") as HTMLImageElement)?.naturalWidth === 90);
    await page.evaluate(() => localStorage.setItem("gamehot.saved.v1", JSON.stringify({ item1: { id: "item1", title: "旧收藏", image: { url: "http://192.168.1.10/api/img-proxy?exp=1" } }, gone: { id: "gone", title: "已过期", image: { url: "http://192.168.1.10/media/a.png" } } })));
    await page.goto(`${published}starred/`);
    await page.evaluate(() => { document.body.dataset.snapshotView = "starred"; });
    await page.addScriptTag({ path: "deploy/pages/static.js" });
    await page.locator("article").first().waitFor();
    assert.equal(await page.locator('article[data-item-id="item1"] img').getAttribute("src"), imageUrl);
    assert.equal(await page.locator('article[data-item-id="gone"] img').count(), 0);
  } finally { await browser.close(); }
});

test("Pages hot page names the window the ranking was computed over, and the snapshot scripts agree on the site root", async () => {
  const fixture = await exportFixture({
    // The live header's label sits in its own element next to a decorative dot, above the heading.
    htmlByPath: { "/hot": '<header><div><div class="flex"><span aria-hidden="true"></span>实时热度</div><h1>热点榜</h1><p>过去 24 小时</p></div></header><section id="hot-method"></section>' },
    json: { "/api/site/hot": { entries: [], windowHours: 24 } },
  });
  try {
    assert.equal(fixture.status, 0, fixture.stderr);
    const hot = await readFile(path.join(fixture.output, "hot/index.html"), "utf8");
    assert.ok(hot.includes("近 24 小时热度") && !hot.includes("实时热度"), "the snapshot does not call a windowed ranking real time");
    const $ = load(await readFile(path.join(fixture.output, "index.html"), "utf8"));
    assert.equal($(`meta[name="${SITE_ROOT_META}"]`).attr("content"), published);
    const client = new URL($("script[src*='assets/snapshot-'][src$='.js']").attr("src")!).pathname.replace("/gamehot/", "");
    const script = await readFile(path.join(fixture.output, client), "utf8");
    assert.ok(script.includes(`meta[name="${SITE_ROOT_META}"]`), "static.js reads the site root the exporter writes");
  } finally { await fixture.cleanup(); }
});

test("Pages publishes the repository README on every replacement of the snapshot", () => {
  const script = String.raw`
set -euo pipefail
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
mkdir -p "$fixture/project/deploy/pages" "$fixture/bin" "$fixture/published"
cp deploy/pages/publish.sh "$fixture/project/deploy/pages/publish.sh"
printf 'old output README\n' > "$fixture/published/README.md"
printf 'obsolete\n' > "$fixture/published/obsolete.html"

cat > "$fixture/bin/docker" <<'DOCKER'
#!/usr/bin/env bash
set -euo pipefail
for arg in "$@"; do
  if [[ $arg == type=bind,source=*,target=/snapshot ]]; then
    snapshot=${"$"}{arg#type=bind,source=}
    snapshot=${"$"}{snapshot%,target=/snapshot}
    printf 'new site\n' > "$snapshot/index.html"
    exit 0
  fi
done
exit 1
DOCKER
cat > "$fixture/bin/git" <<'GIT'
#!/usr/bin/env bash
set -euo pipefail
if [[ $1 == clone ]]; then
  checkout=${"$"}{!#}
  mkdir -p "$checkout"
  cp -a "$PUBLISHED/." "$checkout/"
  exit 0
fi
[[ $1 == -C ]]
checkout=$2
shift 2
case $1 in
  rm) rm -rf "$checkout"; mkdir "$checkout" ;;
  add) ;;
  diff) exit 1 ;;
  -c) ;;
  push) rm -rf "$PUBLISHED"; mkdir "$PUBLISHED"; cp -a "$checkout/." "$PUBLISHED/" ;;
  *) exit 1 ;;
esac
GIT
cat > "$fixture/bin/python3" <<'PYTHON'
#!/usr/bin/env bash
# Asset retention is outside this test; the fixture contains no assets.
exit 0
PYTHON
chmod +x "$fixture/bin/docker" "$fixture/bin/git" "$fixture/bin/python3"
export PATH="$fixture/bin:$PATH" PUBLISHED="$fixture/published"
export GAMEHOT_PAGES_REPO=example/test GAMEHOT_PAGES_URL=https://example.invalid/
export GAMEHOT_PAGES_KEY=unused GAMEHOT_PAGES_KNOWN_HOSTS=unused GAMEHOT_PAGES_AUTHOR_EMAIL=test@example.invalid

for version in first second; do
  printf '%s README from source\n' "$version" > "$fixture/project/deploy/pages/output-README.md"
  bash "$fixture/project/deploy/pages/publish.sh"
  if ! cmp -s "$fixture/project/deploy/pages/output-README.md" "$fixture/published/README.md"; then
    printf 'published README does not match source (%s publication)\n' "$version" >&2
    exit 1
  fi
  test -s "$fixture/published/index.html"
  test ! -e "$fixture/published/obsolete.html"
done
`;
  const result = spawnSync(process.env.PAGES_TEST_BASH ?? "bash", ["-c", script], { encoding: "utf8" });
  assert.equal(result.status, 0, `${result.error ?? ""}\n${result.stdout}\n${result.stderr}`);
});

test("Pages blobless clone retains recently retired assets and removes expired ones on real git push", { skip: spawnSync("python3", ["--version"]).error ? "python3 is required" : false }, async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "gamehot-blobless-publish-"));
  try {
    const remote = path.join(fixture, "remote.git");
    const seed = path.join(fixture, "seed");
    const clone = path.join(fixture, "checkout");
    const snapshot = path.join(fixture, "snapshot");
    const now = Math.floor(Date.now() / 1000);
    execFileSync("git", ["init", "--bare", "--initial-branch=main", remote]);
    execFileSync("git", ["-C", remote, "config", "uploadpack.allowFilter", "true"]);
    execFileSync("git", ["-C", remote, "config", "uploadpack.allowAnySHA1InWant", "true"]);
    execFileSync("git", ["clone", "--quiet", `file://${remote}`, seed]);
    execFileSync("git", ["-C", seed, "config", "user.name", "Test"]);
    execFileSync("git", ["-C", seed, "config", "user.email", "test@example.invalid"]);
    await mkdir(path.join(seed, "media"), { recursive: true });
    await mkdir(path.join(seed, "assets"), { recursive: true });
    await writeFile(path.join(seed, "obsolete.html"), "old page\n");
    await writeFile(path.join(seed, "media/kept.webp"), "kept-bytes");
    await writeFile(path.join(seed, "media/recent.webp"), "recent-bytes");
    await writeFile(path.join(seed, "media/recent-2.webp"), "recent-2-bytes");
    await writeFile(path.join(seed, "assets/expired.js"), "expired-bytes");
    await writeFile(path.join(seed, ".pages-asset-history.json"), JSON.stringify({
      current: ["assets/expired.js", "media/kept.webp", "media/recent-2.webp", "media/recent.webp"],
      retired: { "media/recent.webp": now - 300, "media/recent-2.webp": now - 300, "assets/expired.js": now - 8000 },
    }));
    execFileSync("git", ["-C", seed, "add", "--all"]);
    execFileSync("git", ["-C", seed, "commit", "--quiet", "-m", "Initial snapshot"]);
    execFileSync("git", ["-C", seed, "push", "--quiet", "origin", "HEAD:refs/heads/main"]);

    await mkdir(path.join(snapshot, "media"), { recursive: true });
    await writeFile(path.join(snapshot, "index.html"), "new page\n");
    await writeFile(path.join(snapshot, "media/kept.webp"), "kept-bytes");
    await writeFile(path.join(snapshot, "media/fresh.webp"), "fresh-bytes");

    execFileSync("git", ["clone", "--quiet", "--depth=2", "--filter=blob:none", "--no-checkout", "--single-branch", "--branch", "main", `file://${remote}`, clone]);
    assert.equal(execFileSync("git", ["-C", clone, "ls-files"], { encoding: "utf8" }).trim(), "");
    const retainRun = spawnSync("python3", ["deploy/pages/retain-assets.py", snapshot, clone], {
      encoding: "utf8",
      env: { ...process.env, GIT_TRACE: "1" },
    });
    assert.equal(retainRun.status, 0, retainRun.stderr);
    const fetchCount = retainRun.stderr.split("\n").filter((line) => line.includes("built-in: git fetch")).length;
    assert.equal(fetchCount, 2, `Expected batched promisor fetches (1 history + 1 batch for retired blobs), got ${fetchCount}`);
    execFileSync("git", ["-C", clone, "rm", "-qr", "--cached", "--ignore-unmatch", "--", "."]);
    for (const entry of await readdir(clone)) {
      if (entry !== ".git") await rm(path.join(clone, entry), { recursive: true, force: true });
    }
    execFileSync("cp", ["-a", `${snapshot}/.`, `${clone}/`]);
    execFileSync("git", ["-C", clone, "add", "--all"]);
    execFileSync("git", ["-C", clone, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--quiet", "-m", "Update snapshot"]);
    const pushRun = spawnSync("git", ["-C", clone, "push", "--no-thin", "--quiet", "origin", "HEAD:refs/heads/main"], {
      encoding: "utf8",
      env: { ...process.env, GIT_TRACE: "1" },
    });
    assert.equal(pushRun.status, 0, pushRun.stderr);
    const pushFetchCount = pushRun.stderr.split("\n").filter((line) => line.includes("built-in: git fetch")).length;
    assert.equal(pushFetchCount, 0, `Expected git push --no-thin to fetch 0 promisor blobs, got ${pushFetchCount}`);

    const verify = path.join(fixture, "verify");
    execFileSync("git", ["clone", "--quiet", `file://${remote}`, verify]);
    assert.equal(await readFile(path.join(verify, "index.html"), "utf8"), "new page\n");
    assert.equal(await readFile(path.join(verify, "media/kept.webp"), "utf8"), "kept-bytes");
    assert.equal(await readFile(path.join(verify, "media/fresh.webp"), "utf8"), "fresh-bytes");
    assert.equal(await readFile(path.join(verify, "media/recent.webp"), "utf8"), "recent-bytes");
    assert.equal(await readFile(path.join(verify, "media/recent-2.webp"), "utf8"), "recent-2-bytes");
    assert.equal(await readFile(path.join(verify, "obsolete.html"), "utf8").catch(() => null), null);
    assert.equal(await readFile(path.join(verify, "assets/expired.js"), "utf8").catch(() => null), null);
    const history = JSON.parse(await readFile(path.join(verify, ".pages-asset-history.json"), "utf8")) as { current: string[]; retired: Record<string, number> };
    assert.deepEqual(history.current, ["media/fresh.webp", "media/kept.webp"]);
    assert.deepEqual(Object.keys(history.retired).sort(), ["media/recent-2.webp", "media/recent.webp"]);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("Pages retains X post original URL via data-original-link when absent from /api/v1/items", async () => {
  const date = "2026-11-20T10:00:00Z";
  const fixture = await exportFixture({
    pool: [
      { id: "xpost1", title: "Steam 新作官宣", summary: "", reason: null, category: "game-releases", source: { name: "Valve" }, score: 5, selected: false, publishedAt: date, timelineAt: date, tags: [], channel: "x" },
      { id: "xpost2", title: "X 原推文本链接", summary: "", reason: null, category: "game-releases", source: { name: "PlayStation" }, score: 5, selected: false, publishedAt: date, timelineAt: date, tags: [], channel: "x" },
    ],
    htmlByPath: {
      "/items/xpost1": '<a href="https://news.example/other">无关链接</a><a href="https://store.steampowered.com/news/app/12345" data-original-link="">查看原推文</a>',
      "/items/xpost2": '<a href="https://x.com/PlayStation/status/999">在 X 查看原推</a>',
    },
  });
  try {
    assert.equal(fixture.status, 0, fixture.stderr);
    const searchIndex = JSON.parse(await readFile(path.join(fixture.output, "search-index.json"), "utf8")) as Array<{ id: string; original: string | null; platforms: string[] }>;
    const byId = new Map(searchIndex.map((entry) => [entry.id, entry]));
    assert.equal(byId.get("xpost1")?.original, "https://store.steampowered.com/news/app/12345");
    assert.ok(byId.get("xpost1")?.platforms.includes("steam"));
    assert.ok(byId.get("xpost1")?.platforms.includes("pc"));
    assert.equal(byId.get("xpost2")?.original, "https://x.com/PlayStation/status/999");
  } finally { await fixture.cleanup(); }
});

test("Pages rejects dangerous URL protocols in static search and starred cards", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(3000);
    const entries = [
      { id: "badjs", title: "测试 JS", available: false, original: "javascript:alert(1)" },
      { id: "baddata", title: "测试 Data", available: false, original: "data:text/html,hi" },
      { id: "badvbs", title: "测试 VBS", available: false, original: "vbscript:msgbox(1)" },
      { id: "goodhttps", title: "测试 HTTPS", available: false, original: "https://news.example/ok" },
    ];
    const html = `<meta charset="utf-8"><meta name="${SITE_ROOT_META}" content="${published}"><body data-snapshot-view="search"><main id="main"><div><div class="pb-6"><input id="site-search"><p data-search-status></p><div data-search-results></div></div></div></main></body>`;
    await page.route("https://example.invalid/**", async (route) => {
      if (route.request().url().endsWith("search-index.json")) await route.fulfill({ json: entries });
      else if (route.request().url().endsWith("search-feed.json")) await route.fulfill({ json: { cards: {}, days: {} } });
      else await route.fulfill({ contentType: "text/html", body: html });
    });
    await page.goto(`${published}search/?q=测试`);
    await page.addScriptTag({ path: "deploy/pages/static.js" });
    await page.locator('article[data-item-id="goodhttps"]').waitFor();
    for (const id of ["badjs", "baddata", "badvbs"]) {
      const link = page.locator(`article[data-item-id="${id}"] h2 a`);
      assert.equal(await link.getAttribute("href"), published);
      assert.equal(await link.getAttribute("target"), null);
    }
    const goodLink = page.locator('article[data-item-id="goodhttps"] h2 a');
    assert.equal(await goodLink.getAttribute("href"), "https://news.example/ok");
    assert.equal(await goodLink.getAttribute("target"), "_blank");

    await page.evaluate(() => {
      localStorage.setItem("gamehot.saved.v1", JSON.stringify({
        badjs: { id: "badjs", title: "JS 收藏", original: "javascript:alert(2)" },
        good: { id: "good", title: "正常收藏", original: "https://news.example/saved" },
      }));
    });
    await page.goto(`${published}starred/`);
    await page.evaluate(() => { document.body.dataset.snapshotView = "starred"; });
    await page.addScriptTag({ path: "deploy/pages/static.js" });
    await page.locator('article[data-item-id="good"]').waitFor();
    assert.equal(await page.locator('article[data-item-id="badjs"] h2 a').getAttribute("href"), published);
    assert.equal(await page.locator('article[data-item-id="badjs"] h2 a').getAttribute("target"), null);
    assert.equal(await page.locator('article[data-item-id="good"] h2 a').getAttribute("href"), "https://news.example/saved");
  } finally { await browser.close(); }
});

test("Pages preserves PhoneBar on /starred/ across render and unstar, and caps localStorage growth", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(3000);
    const html = `<meta charset="utf-8"><meta name="${SITE_ROOT_META}" content="${published}"><body><main id="main"><div><div class="pb-12"><header data-phone-bar=""><div><div><button type="button" data-snapshot-back="more/">我的</button></div><div><span>收藏</span></div><div></div></div></header><header><h1>收藏</h1></header><p>占位</p></div></div></main></body>`;
    await page.route("https://example.invalid/**", async (route) => {
      if (route.request().url().endsWith("search-index.json")) await route.fulfill({ json: [] });
      else await route.fulfill({ contentType: "text/html", body: html });
    });
    await page.goto(`${published}starred/`);
    await page.evaluate(() => {
      document.body.dataset.snapshotView = "starred";
      localStorage.setItem("gamehot.saved.v1", JSON.stringify({
        s1: { id: "s1", title: "第一条收藏", original: "https://news.example/1" },
        s2: { id: "s2", title: "第二条收藏", original: "https://news.example/2" },
      }));
    });
    await page.addScriptTag({ path: "deploy/pages/static.js" });
    await page.locator('article[data-item-id="s1"]').waitFor();
    assert.equal(await page.locator('header[data-phone-bar] button[data-snapshot-back="more/"]').count(), 1);

    await page.locator('article[data-item-id="s1"] button[aria-label="取消收藏"]').click();
    await page.waitForFunction(() => document.querySelectorAll("article[data-item-id]").length === 1);
    assert.equal(await page.locator('header[data-phone-bar] button[data-snapshot-back="more/"]').count(), 1);
    assert.equal(await page.locator('article[data-item-id="s2"]').count(), 1);

    await page.evaluate((base) => {
      localStorage.setItem("gamehot.read.v1", JSON.stringify(Array.from({ length: 5000 }, (_, i) => `r${i}`)));
      const savedSeed: Record<string, { id: string; title: string }> = {};
      for (let i = 0; i < 500; i++) savedSeed[`k${i}`] = { id: `k${i}`, title: `收藏 ${i}` };
      localStorage.setItem("gamehot.saved.v1", JSON.stringify(savedSeed));

      const readBox = document.createElement("article");
      readBox.dataset.itemId = "new-read";
      const readLink = document.createElement("a");
      readLink.href = `${base}items/new-read/`;
      readLink.textContent = "已读链接";
      readLink.addEventListener("click", (e) => e.preventDefault());
      readBox.append(readLink);

      const starBox = document.createElement("article");
      starBox.dataset.itemId = "new-star";
      const starBtn = document.createElement("button");
      starBtn.type = "button";
      starBtn.setAttribute("aria-label", "收藏");
      starBtn.textContent = "收藏";
      starBox.append(starBtn);
      document.body.append(readBox, starBox);
    }, published);
    await page.locator('article[data-item-id="new-read"] a').click();
    await page.locator('article[data-item-id="new-star"] button').click();
    await page.waitForFunction(() => {
      const saved = JSON.parse(localStorage.getItem("gamehot.saved.v1") || "{}");
      return Boolean(saved["new-star"]);
    });
    const caps = await page.evaluate(() => ({
      read: JSON.parse(localStorage.getItem("gamehot.read.v1") || "[]") as string[],
      savedKeys: Object.keys(JSON.parse(localStorage.getItem("gamehot.saved.v1") || "{}")),
    }));
    assert.equal(caps.read.length, 5000);
    assert.equal(caps.read[0], "r1");
    assert.equal(caps.read.at(-1), "new-read");
    assert.equal(caps.savedKeys.length, 500);
    assert.ok(!caps.savedKeys.includes("k0"));
    assert.ok(caps.savedKeys.includes("new-star"));
  } finally { await browser.close(); }
});

test("Pages toggles BackToTop, restores modal focus with aria-labelledby, and aligns mobile filter parity", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(3000);
    const html = `<meta charset="utf-8"><meta name="${SITE_ROOT_META}" content="${published}"><body data-snapshot-view="search"><main id="main"><div><div class="pb-6">
      <nav aria-label="筛选"><a href="${published}all/">全部</a><a href="${published}filtered/all/s-releases/">新作发售</a></nav>
      <nav aria-label="按平台找全部动态">
        <a href="${published}filtered/all/p-pc/" data-platform-group="pc">PC</a>
        <div data-platform-children="pc" hidden>
          <a href="${published}filtered/all/p-steam/" class="text-ink-3">Steam</a>
          <a href="${published}filtered/all/p-epic/" class="text-ink-3">Epic</a>
        </div>
      </nav>
      <input id="site-search"><p data-search-status></p><div data-search-results></div>
      <button type="button" aria-label="筛选（已选）">筛选</button>
      <div style="height: 3000px"></div>
    </div></div></main><button type="button" aria-label="回到顶部" class="pointer-events-none translate-y-2 opacity-0">顶</button></body>`;
    await page.route("https://example.invalid/**", async (route) => {
      if (route.request().url().endsWith("search-index.json")) await route.fulfill({ json: [] });
      else if (route.request().url().endsWith("search-feed.json")) await route.fulfill({ json: { cards: {}, days: {} } });
      else await route.fulfill({ contentType: "text/html", body: html });
    });
    await page.goto(`${published}search/?section=releases&platform=steam`);
    await page.addScriptTag({ path: "deploy/pages/static.js" });

    const topButton = page.getByRole("button", { name: "回到顶部" });
    assert.ok((await topButton.getAttribute("class"))?.includes("opacity-0"));
    await page.evaluate(() => window.scrollTo(0, 1200));
    await page.waitForFunction(() => document.querySelector('button[aria-label="回到顶部"]')?.classList.contains("opacity-100"));
    const shownClass = (await topButton.getAttribute("class")) ?? "";
    assert.ok(shownClass.includes("translate-y-0") && !shownClass.includes("pointer-events-none") && !shownClass.includes("opacity-0"));
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForFunction(() => document.querySelector('button[aria-label="回到顶部"]')?.classList.contains("opacity-0"));

    const epicClass = (await page.locator('[data-platform-children="pc"] a', { hasText: "Epic" }).getAttribute("class")) ?? "";
    assert.ok(epicClass.includes("text-ink-3") && !epicClass.includes("bg-well") && !epicClass.includes("text-ink-2"));

    const filterTrigger = page.getByRole("button", { name: "筛选（已选）" });
    await filterTrigger.focus();
    await filterTrigger.click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    const labelledBy = await dialog.getAttribute("aria-labelledby");
    assert.ok(labelledBy);
    assert.equal(await page.locator(`#${labelledBy}`).textContent(), "筛选");
    assert.ok(await dialog.evaluate((el) => el.contains(document.activeElement)));
    assert.equal(await dialog.getByRole("link", { name: "新作发售" }).getAttribute("aria-current"), "true");
    assert.equal(await dialog.getByRole("link", { name: "不限" }).count(), 1);
    for (const label of ["PC", "主机", "PlayStation", "Xbox", "手游", "掌机", "Switch", "VR"]) {
      assert.equal(await dialog.getByRole("link", { name: label, exact: true }).count(), 1);
    }
    assert.equal(await dialog.getByRole("link", { name: "Steam", exact: true }).getAttribute("aria-current"), "page");

    await page.keyboard.press("Escape");
    assert.equal(await dialog.count(), 0);
    assert.equal(await filterTrigger.evaluate((el) => el === document.activeElement), true);

    await filterTrigger.click();
    await dialog.waitFor();
    await dialog.getByRole("button", { name: "关闭" }).click();
    assert.equal(await dialog.count(), 0);
    assert.equal(await filterTrigger.evaluate((el) => el === document.activeElement), true);
  } finally { await browser.close(); }
});

test("retain-assets.py recovers from corrupt history and rejects boolean timestamps", { skip: spawnSync("python3", ["--version"]).error ? "python3 is required" : false }, async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "gamehot-retain-recover-"));
  try {
    const corruptCheckout = path.join(fixture, "corrupt-checkout");
    const corruptSnapshot = path.join(fixture, "corrupt-snapshot");
    await mkdir(path.join(corruptCheckout, "media"), { recursive: true });
    await mkdir(path.join(corruptSnapshot, "media"), { recursive: true });
    await writeFile(path.join(corruptCheckout, "media/kept.webp"), "kept-bytes");
    await writeFile(path.join(corruptCheckout, ".pages-asset-history.json"), "{broken");
    const corruptRun = spawnSync("python3", ["deploy/pages/retain-assets.py", corruptSnapshot, corruptCheckout], { encoding: "utf8" });
    assert.equal(corruptRun.status, 0, corruptRun.stderr);
    assert.match(corruptRun.stderr, /Warning:/);
    assert.equal(await readFile(path.join(corruptSnapshot, "media/kept.webp"), "utf8"), "kept-bytes");
    const corruptHistory = JSON.parse(await readFile(path.join(corruptSnapshot, ".pages-asset-history.json"), "utf8")) as { current: string[]; retired: Record<string, number> };
    assert.deepEqual(Object.keys(corruptHistory.retired), ["media/kept.webp"]);

    const boolCheckout = path.join(fixture, "bool-checkout");
    const boolSnapshot = path.join(fixture, "bool-snapshot");
    await mkdir(path.join(boolCheckout, "media"), { recursive: true });
    await mkdir(path.join(boolSnapshot, "media"), { recursive: true });
    await writeFile(path.join(boolCheckout, "media/t.webp"), "true-bytes");
    await writeFile(path.join(boolCheckout, "media/f.webp"), "false-bytes");
    await writeFile(path.join(boolCheckout, ".pages-asset-history.json"), JSON.stringify({ current: [], retired: { "media/t.webp": true, "media/f.webp": false } }));
    const boolRun = spawnSync("python3", ["deploy/pages/retain-assets.py", boolSnapshot, boolCheckout], { encoding: "utf8" });
    assert.equal(boolRun.status, 0, boolRun.stderr);
    assert.equal(await readFile(path.join(boolSnapshot, "media/t.webp"), "utf8"), "true-bytes");
    assert.equal(await readFile(path.join(boolSnapshot, "media/f.webp"), "utf8"), "false-bytes");
    const boolHistory = JSON.parse(await readFile(path.join(boolSnapshot, ".pages-asset-history.json"), "utf8")) as { retired: Record<string, unknown> };
    assert.equal(typeof boolHistory.retired["media/t.webp"], "number");
    assert.equal(typeof boolHistory.retired["media/f.webp"], "number");
    assert.ok((boolHistory.retired["media/t.webp"] as number) > 1_000_000_000);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});
