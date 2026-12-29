import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import sharp from "sharp";
import { load } from "cheerio";
import { chromium, expect, type Route } from "@playwright/test";
import { renderTimelineSection } from "../deploy/pages/timeline-renderer.bundle.mjs";
import { SITE_ROOT_META } from "../deploy/pages/site-root.ts";

const published = "https://example.invalid/gamesnews/";
const proxy = (id: string, exp = "2000000000", mode = "card") => `/api/img-proxy?u=${encodeURIComponent(`https://images.example/${id}.png`)}&mode=${mode}&exp=${exp}&sig=${exp}`;
const documentHtml = (body = "") => `<html><head><meta charset="utf-8"><title>GAMESNEWS</title><meta name="description" content="默认描述"><meta property="og:title" content="默认OG"><meta property="og:description" content="默认OG描述"><meta name="twitter:title" content="默认TW"><meta name="twitter:description" content="默认TW描述"><link rel="canonical" href="http://127.0.0.1:3000/"><link rel="stylesheet" href="/assets/site.css"></head><body><main id="main"><div><div data-feed-page="" class="pb-6">${body}<div data-feed-list="" class="transition-opacity"></div></div></div></main></body></html>`;

async function exportFixture(options: { home?: string; htmlByPath?: Record<string, string>; statusByPath?: Record<string, number | number[]>; redirects?: Record<string, string>; ogPages?: string[]; reportPage?: string; pool?: unknown[]; firstParty?: unknown[]; feeds?: Record<string, string>; timeline?: unknown; stats?: unknown; group?: unknown; report?: unknown; json?: Record<string, unknown>; fail?: string[]; expired?: string[]; unending?: string; budget?: number; fileLimit?: number; mediaBudget?: number; mediaBase?: string; padding?: number } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), "gamesnews-pages-media-"));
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
          : url.pathname === "/api/site/pool" ? (() => {
            const list = ((url.searchParams.get("channel") === "firstParty" ? options.firstParty ?? options.pool : options.pool) ?? []) as unknown[];
            const page = Math.max(1, Number(url.searchParams.get("page") ?? 1));
            return { pageCount: Math.max(1, Math.ceil(list.length / 40)), items: list.slice((page - 1) * 40, page * 40) };
          })()
          : url.pathname === "/api/site/hot" ? { entries: [] }
          : url.pathname === "/api/site/stats" ? options.stats ?? { latest: [], sampleSources: [] }
          : url.pathname.startsWith("/api/site/groups/") ? (() => {
            const factId = decodeURIComponent(url.pathname.split("/")[4] ?? "");
            const byFact = options.group && typeof options.group === "object" && !Array.isArray(options.group) && !("reports" in options.group)
              ? (options.group as Record<string, unknown>)[factId]
              : undefined;
            return byFact ?? options.group ?? { reports: [] };
          })()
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
      const redirectLocation = options.redirects?.[url.pathname + url.search] ?? options.redirects?.[url.pathname];
      if (redirectLocation) {
        response.writeHead(301, { location: redirectLocation }).end();
        return;
      }
      const statuses = options.statusByPath?.[url.pathname + url.search] ?? options.statusByPath?.[url.pathname];
      const forcedStatus = Array.isArray(statuses) ? statuses.shift() : statuses;
      if (forcedStatus !== undefined) {
        response.writeHead(forcedStatus, { "content-type": "text/plain" }).end(`HTTP ${forcedStatus}`);
        return;
      }
      const routeBody = options.htmlByPath?.[url.pathname + url.search] ?? options.htmlByPath?.[url.pathname]
        ?? (url.pathname === "/" && !url.search ? options.home ?? "" : url.pathname === "/daily" ? options.reportPage ?? "" : "");
      response.writeHead(200, { "content-type": "text/html" }).end(documentHtml(routeBody));
    } catch (error) { response.writeHead(500).end(String(error)); }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const source = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const cliArgs = ["scripts/export-pages.ts", "--source", source, "--url", published, "--output", output];
  if (options.budget !== undefined) cliArgs.push("--max-snapshot-bytes", String(options.budget));
  if (options.mediaBudget !== undefined) cliArgs.push("--max-media-bytes", String(options.mediaBudget));
  if (options.fileLimit !== undefined) {
    const preload = `import { LIMITS } from ${JSON.stringify(new URL("../scripts/pages-budget.ts", import.meta.url).href)}; LIMITS.totalRoutes = ${options.fileLimit};`;
    cliArgs.unshift("--import", `data:text/javascript,${encodeURIComponent(preload)}`);
  }
  const child = spawn(process.execPath, cliArgs, {
    env: { ...process.env, MEDIA_BASE_URL: options.mediaBase ?? "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "", stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; }); child.stderr.on("data", (chunk) => { stderr += chunk; });
  const status = await new Promise<number | null>((resolve, reject) => { child.on("error", reject); child.on("close", resolve); });
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return { output, requested, source, status, stdout, stderr, cleanup: () => rm(directory, { recursive: true, force: true }) };
}

test("Pages preserves combined filters, scope, pagination, and folded pool groups on desktop and mobile", async () => {
  const combined = "/all?channel=firstParty&category=releases";
  const params = new URL(combined, published).searchParams;
  const date = "2026-11-20T10:00:00Z";
  const row = (id: string, extra = {}) => ({ id, title: `Steam 游戏 ${id}`, category: "releases", tags: ["游戏发售", "Steam"],
    publishedAt: date, timelineAt: date, source: { name: "信源" }, selected: true, channel: "news", ...extra });
  const matching = Array.from({ length: 41 }, (_, i) => row(`game${i + 1}`, {
    selected: i === 0,
    ...(i === 0 ? { group: { factId: "fact-pool-1", additionalSourceCount: 3, reportCount: 4 } } : {}),
  }));
  const mediaSelected = row("media-selected", {
    title: "同事件媒体先发稿 media-selected",
    selected: true,
    group: { factId: "fact-folded-official", additionalSourceCount: 1, reportCount: 2 },
  });
  const officialFolded = row("official-folded", {
    title: "同事件官方声明稿 official-folded",
    selected: false,
    group: { factId: "fact-folded-official", additionalSourceCount: 1, reportCount: 2 },
  });
  const officialOnlyMediaGroup = row("game-only-media-sibling", {
    title: "仅媒体的群组官宣",
    selected: false,
    group: { factId: "fact-media-only", additionalSourceCount: 1, reportCount: 2 },
  });
  const excluded = [
    row("review", { category: "reviews", tags: ["评测实测"] }),
    row("mobile", { title: "安卓游戏更新", category: "updates", tags: ["版本更新", "手游"] }),
    row("hardware-item", { title: "GeForce RTX 5090 显卡", category: "hardware", tags: ["硬件新品"], selected: false }),
    row("wine-tech", { title: "Wine 11.23 发布", category: "industry", tags: ["行业动态"], selected: false }),
  ];
  const poolCard = (id: string, groupSources = 0) =>
    `<section aria-label="2026-11-20"><ol><li><article data-item-id="${id}"><a href="/items/${id}">游戏 ${id}</a>${groupSources > 0 ? `<div class="mt-2 hidden lg:block"><div><button type="button" data-group-toggle="" aria-expanded="false">另外 ${groupSources} 家也报道了</button></div></div>` : ""}</article></li></ol></section>`;
  const fixture = await exportFixture({
    home: `<a href="${combined}&amp;page=2">组合第二页</a><a href="${combined.slice(4)}">精选组合</a>`,
    htmlByPath: {
      "/all": `<h1>全部动态</h1><nav aria-label="筛选"><a href="/all">全部</a><a href="/all?category=releases">新作发售</a></nav><a href="/all?channel=firstParty" data-official-toggle="">只看官方</a><form role="search"><input id="site-search" name="q"></form><button type="button" aria-label="筛选">筛选</button><div data-feed-list="" class="transition-opacity">${poolCard("game1", 3)}${poolCard("game-only-media-sibling", 1)}</div>`,
      "/all?channel=firstParty": `<h1>全部动态</h1><nav aria-label="筛选"><a href="/all">全部</a><a href="/all?category=releases">新作发售</a></nav><a href="/all?channel=firstParty" data-official-toggle="">只看官方</a><form role="search"><input id="site-search" name="q"></form><button type="button" aria-label="筛选">筛选</button><div data-feed-list="" class="transition-opacity">${poolCard("official-folded", 1)}</div>`,
    },
    pool: [...matching, mediaSelected, officialOnlyMediaGroup, ...excluded, row("unofficial")],
    firstParty: [...matching, officialFolded, officialOnlyMediaGroup, ...excluded],
    group: {
      "fact-pool-1": { reports: [
        { id: "game1", title: "游戏 game1", source: { name: "信源" }, originalUrl: "https://example.org/1", category: "releases", channel: "news", firstParty: true },
        { id: "game-dup-official", title: "同事件官方跟进报道", source: { name: "另一官方" }, originalUrl: "https://example.org/2", category: "releases", channel: "news", firstParty: true },
        { id: "game-dup-media", title: "同事件非官方媒体报道", source: { name: "普通媒体" }, originalUrl: "https://example.org/3", category: "releases", channel: "news", firstParty: false },
        { id: "game-dup-other-cat", title: "同事件行业分析报道", source: { name: "行业观察" }, originalUrl: "https://example.org/4", category: "industry", channel: "news", firstParty: true },
      ] },
      "fact-media-only": { reports: [
        { id: "game-only-media-sibling", title: "仅媒体的群组官宣", source: { name: "信源" }, originalUrl: "https://example.org/5", category: "releases", channel: "news", firstParty: true },
        { id: "media-only-sib", title: "纯媒体跟进", source: { name: "纯媒体" }, originalUrl: "https://example.org/6", category: "releases", channel: "news", firstParty: false },
      ] },
      "fact-folded-official": { reports: [
        { id: "official-folded", title: "同事件官方声明稿", source: { name: "信源" }, originalUrl: "https://example.org/7", category: "releases", channel: "news", firstParty: true },
        { id: "media-selected", title: "同事件媒体先发稿", source: { name: "普通媒体" }, originalUrl: "https://example.org/8", category: "releases", channel: "news", firstParty: false },
      ] },
    },
  });
  try {
    assert.equal(fixture.status, 0, fixture.stderr);
    const $ = load(await readFile(path.join(fixture.output, "index.html"), "utf8"));
    const lookup = Object.fromEntries($("main a").toArray().map((a) => [$(a).text(), $(a).attr("href")]));
    const second = new URL(lookup["组合第二页"]!);
    assert.equal(second.pathname, "/gamesnews/search/");
    assert.deepEqual(Object.fromEntries(second.searchParams), { ...Object.fromEntries(params), page: "2" });
    const featured = new URL(lookup["精选组合"]!);
    assert.deepEqual(Object.fromEntries(featured.searchParams), { ...Object.fromEntries(params), scope: "selected" });

    const $all = load(await readFile(path.join(fixture.output, "all/index.html"), "utf8"));
    assert.ok($all('article[data-item-id="game1"] button[data-group-toggle]').attr("data-snapshot-group"), "pool card carries data-snapshot-group");

    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ serviceWorkers: "block" });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(4000);
      await page.route("https://example.invalid/gamesnews/**", async (route) => {
        const local = new URL(route.request().url()).pathname.slice("/gamesnews/".length);
        const file = path.join(fixture.output, local.endsWith("/") || !local ? `${local}index.html` : local);
        const body = await readFile(file).catch(() => null);
        if (!body) { await route.fulfill({ status: 404 }); return; }
        const contentType = file.endsWith(".html") ? "text/html" : file.endsWith(".js") ? "text/javascript" : file.endsWith(".json") ? "application/json" : "text/css";
        await route.fulfill({ contentType, body });
      });
      await page.goto(second.href);
      await page.locator('article[data-item-id="game41"]').waitFor();
      assert.deepEqual(
        await page.locator("article[data-item-id]").evaluateAll((rows) => rows.map((r) => r.getAttribute("data-item-id"))),
        ["game41", "game-only-media-sibling", "official-folded"],
      );
      assert.equal(await page.locator('article[data-item-id="game-only-media-sibling"] button[data-group-toggle]').count(), 0);
      assert.equal(await page.locator('article[data-item-id="media-selected"]').count(), 0);
      const previous = page.getByRole("link", { name: "Previous" });
      assert.deepEqual(Object.fromEntries(new URL((await previous.getAttribute("href"))!).searchParams), Object.fromEntries(params));
      await previous.click();
      await page.locator('article[data-item-id="game1"]').waitFor();
      assert.equal(await page.locator("article[data-item-id]").count(), 40);
      const game1Toggle = page.locator('article[data-item-id="game1"] button[data-group-toggle]');
      assert.equal((await game1Toggle.innerText()).trim(), "1 more source");
      await game1Toggle.click();
      await page.getByText("同事件官方跟进报道").waitFor();
      assert.equal(await page.getByText("同事件非官方媒体报道").count(), 0);
      assert.equal(await page.getByText("同事件行业分析报道").count(), 0);
      await page.locator("#site-search").fill("official-folded");
      await page.locator('article[data-item-id="official-folded"]').waitFor();
      assert.equal(await page.locator("article[data-item-id]").count(), 1);
      await page.locator("#site-search").fill("game1");
      assert.deepEqual(Object.fromEntries(new URL(page.url()).searchParams), { ...Object.fromEntries(params), q: "game1" });
      await page.goto(`${published}search/?category=releases&q=同事件`);
      await page.locator('article[data-item-id="media-selected"]').waitFor();
      assert.equal(await page.locator('article[data-item-id="official-folded"]').count(), 0);
      await page.goto(featured.href);
      await page.locator('article[data-item-id="game1"]').waitFor();
      assert.equal(await page.locator("article[data-item-id]").count(), 1);
      await page.goto(`${published}search/?q=game&category=releases`);
      await page.getByRole("link", { name: "Next" }).waitFor();
      await page.locator("#site-search").fill("");
      const next = new URL((await page.getByRole("link", { name: "Next" }).getAttribute("href"))!);
      assert.deepEqual(Object.fromEntries(next.searchParams), { category: "releases", page: "2" });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${published}filtered/all/releases/`);
      await page.getByRole("button", { name: "筛选" }).click();
      const official = page.getByRole("dialog").getByRole("link", { name: "Official only" });
      assert.equal(await official.getAttribute("href"), `${published}search/?category=releases&channel=firstParty`);
      await page.goto(`${published}all/`);
      await page.getByRole("button", { name: "筛选" }).click();
      const officialAll = page.getByRole("dialog").getByRole("link", { name: "Official only" });
      assert.equal(new URL((await officialAll.getAttribute("href"))!).pathname, "/gamesnews/filtered/all/first-party/");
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
    assert.equal($second("main h1").text(), "专题第二页");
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
  <rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel><title>GAMESNEWS</title><link>${canonical}${home}</link>
    <atom:link href="${canonical}${self}" rel="self" type="application/rss+xml"/><generator>GAMESNEWS (${canonical}agent)</generator><item>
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
    assert.equal($("img[src^='https://example.invalid/gamesnews/media/']:not([hidden])").length, 45);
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
    assert.match($("img").eq(0).attr("src") ?? "", /^https:\/\/example\.invalid\/gamesnews\/media\//);
    assert.equal($("img").eq(0).attr("src"), $("img").eq(1).attr("src"));
  } finally { await fixture.cleanup(); }
});

test("Pages removes private and expired proxy URLs from about data", async () => {
  const stats = { sampleSources: [], latest: [{ id: "x1", image: { url: proxy("15"), srcSet: `${proxy("16")} 720w` } }] };
  const fixture = await exportFixture({ stats, fail: ["16"] });
  try {
    assert.equal(fixture.status, 0, fixture.stderr);
    const data = JSON.parse(await readFile(path.join(fixture.output, "about-data.json"), "utf8"));
    assert.match(data.latest[0].image.url, /^https:\/\/example\.invalid\/gamesnews\/media\//);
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
  const baseline = await exportFixture();
  let budget: number;
  try {
    assert.equal(baseline.status, 0, baseline.stderr);
    budget = Number(baseline.stdout.match(/"allocated":(\d+)/)?.[1]);
    assert.ok(budget > 0);
  } finally { await baseline.cleanup(); }
  const fixture = await exportFixture({ home: Array.from({ length: 7 }, (_, i) => `<img src="${proxy(String(i + 70))}">`).join(""), budget, padding: 900 * 1024 });
  try {
    assert.notEqual(fixture.status, 0);
    assert.match(fixture.stderr, /Snapshot exceeds its publishing budget/);
    assert.ok(fixture.requested.length > 0 && fixture.requested.length <= 6, `later media batch must not run: ${fixture.requested.length} downloads`);
  } finally { await fixture.cleanup(); }
});

test("Pages saves all required outputs at the file boundary and yields optional files as reader pages grow", async () => {
  const dates = ["2026-11-22", "2026-11-21", "2026-11-20"];
  const cards = Array.from({ length: 18 }, (_, i) => {
    const anchorAt = dates[i < 16 ? 0 : i - 15] + "T09:00:00Z";
    const id = `budget-${i}`;
    return { key: id, anchorAt, group: null, item: { id, title: id, summary: null, reason: null, source: { name: "Test" },
      publishedAt: anchorAt, timelineAt: anchorAt, category: null, tags: [], score: null, selected: true, channel: "news", image: null, x: null } };
  });
  const feedPaths = ["feed.xml", "feed/all.xml", "feed/daily.xml", "feed/weekly.xml", "feed/monthly.xml"];
  const home = `<img alt="first" src="${proxy("21")}" srcset="${proxy("22")} 720w"><img alt="duplicate" src="${proxy("276")}">
    <section aria-label="${dates[0]}"><ol></ol></section>`;
  const options = {
    home, timeline: { cards, nextCursor: null, dayCounts: {}, filters: { channel: "all", category: null, tag: null } },
    feeds: Object.fromEntries(feedPaths.map((file) => ["/" + file, '<rss version="2.0"><channel><title>Test</title><item><guid>fixture</guid></item></channel></rss>'])),
  };
  const baseline = await exportFixture(options);
  let required: number;
  try {
    assert.equal(baseline.status, 0, baseline.stderr);
    required = Number(baseline.stdout.match(/"required":(\d+)/)?.[1]);
    assert.ok(required > 0);
  } finally { await baseline.cleanup(); }

  const atLimit = await exportFixture({ ...options, fileLimit: required + 4 });
  const growing = { ...options, home: home + '<a href="/items/extra">Extra report</a>' };
  const exact = await exportFixture({ ...growing, fileLimit: required + 1 });
  const overflow = await exportFixture({ ...growing, fileLimit: required });
  try {
    assert.equal(atLimit.status, 0, atLimit.stderr);
    assert.equal((await readdir(path.join(atLimit.output, "media"))).length, 1);
    const html = load(await readFile(path.join(atLimit.output, "index.html"), "utf8"));
    assert.ok(html('img[alt="first"]').attr("src"));
    assert.equal(html('img[alt="duplicate"]').attr("src"), html('img[alt="first"]').attr("src"));
    assert.equal(html('img[alt="first"]').attr("srcset"), undefined);
    const chunks = JSON.parse(await readFile(path.join(atLimit.output, html("[data-snapshot-day-index]").attr("data-snapshot-day-index")!), "utf8")) as { path: string }[];
    assert.equal(chunks.length, 3);
    for (const chunk of chunks) assert.ok((await readFile(path.join(atLimit.output, chunk.path), "utf8")).length > 0);

    assert.equal(exact.status, 0, exact.stderr);
    assert.equal((await readdir(exact.output, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).length, required + 1);
    for (const file of [...feedPaths, "search/index.html", "search-index.json", "search-feed.json", "items/extra/index.html"]) {
      assert.ok((await readFile(path.join(exact.output, file))).length > 0, file);
    }
    for (const removed of ["archive/index.html", "archive/index.json", "404.html"]) {
      await assert.rejects(readFile(path.join(exact.output, removed)), { code: "ENOENT" }, removed);
    }
    for (const pageFile of ["index.html", "more/index.html"]) {
      const content = await readFile(path.join(exact.output, pageFile), "utf8");
      assert.ok(!content.includes("过刊架") && !content.includes("data-snapshot-archive-link"), pageFile);
    }
    await assert.rejects(readdir(path.join(exact.output, "media")), { code: "ENOENT" });
    assert.notEqual(overflow.status, 0);
    assert.match(overflow.stderr, /Required Pages files exceed the publishing budget/);
    assert.equal(overflow.requested.length, 0);
  } finally { await Promise.all([atLimit.cleanup(), exact.cleanup(), overflow.cleanup()]); }
});

test("Pages keeps reader pages and primary images when responsive variants exhaust the media budget", async () => {
  const fixture = await exportFixture({
    home: `<img src="${proxy("70")}" srcset="${proxy("71")} 720w"><a href="/items/example">报道</a>`,
    htmlByPath: { "/items/example": `<img src="${proxy("72")}"><img src="${proxy("70")}">` },
    mediaBudget: 3 * 4096,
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
      assert.ok((await readFile(path.join(fixture.output, new URL(src).pathname.replace("/gamesnews/", "")))).length > 0);
    }
    assert.equal(detail("img").last().attr("src"), home("img").attr("src"));
    assert.ok((await readFile(path.join(fixture.output, "search-index.json"), "utf8")).length > 0);
  } finally { await fixture.cleanup(); }
});

test("Pages uses the configured HTTPS media root for content-hashed files and sanitizes external images", async () => {
  const fixture = await exportFixture({
    mediaBase: "https://assets.example/snapshot",
    home: `<img src="${proxy("74")}"><img src="https://source.example/image.jpg"><img src="http://source.example/image.jpg">`,
  });
  try {
    assert.equal(fixture.status, 0, fixture.stderr);
    const $ = load(await readFile(path.join(fixture.output, "index.html"), "utf8"));
    const entries = $("main img").toArray().map((node) => $(node));
    assert.match(entries[0]?.attr("src") ?? "", /^https:\/\/assets\.example\/snapshot\/media\/[a-f0-9]{64}\.png$/);
    assert.equal($('meta[name="snapshot-media-root"]').attr("content"), "https://assets.example/snapshot/");
    assert.equal(entries[1]?.attr("referrerpolicy"), "no-referrer");
    assert.match(entries[1]?.attr("onerror") ?? "", /hidden/);
    assert.equal(entries[2]?.attr("src"), undefined);
    assert.ok(entries[2]?.is("[hidden]"));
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
  const item = { id: "responsive1", title: "测试", summary: "", reason: null, category: "releases", source: { name: "源" }, score: 5, selected: false, publishedAt: new Date().toISOString(), timelineAt: new Date().toISOString(), tags: [], image: { url: proxy("51"), srcSet: `${proxy("52")} 720w, ${proxy("53")} 2x` } };
  const fixture = await exportFixture({ home: `<picture><source srcset="${proxy("54")} 720w, ${proxy("55")} 2x"><img src="${proxy("51")}" srcset="${proxy("52")} 720w, ${proxy("99")} 2x"></picture><video poster="${proxy("56")}"></video>`, pool: [item], fail: ["99"] });
  try {
    assert.equal(fixture.status, 0, fixture.stderr);
    const $ = load(await readFile(path.join(fixture.output, "index.html"), "utf8"));
    assert.match($("source").attr("srcset") ?? "", /^https:\/\/example\.invalid\/gamesnews\/media\/[^ ]+ 720w, https:\/\/example\.invalid\/gamesnews\/media\/[^ ]+ 2x$/);
    assert.match($("img").attr("srcset") ?? "", /^https:\/\/example\.invalid\/gamesnews\/media\/[^ ]+ 720w$/);
    assert.match($("video").attr("poster") ?? "", /^https:\/\/example\.invalid\/gamesnews\/media\//);
    const rows = JSON.parse(await readFile(path.join(fixture.output, "search-index.json"), "utf8"));
    assert.match(rows[0].image.srcSet, /^https:\/\/example\.invalid\/gamesnews\/media\/[^ ]+ 720w, https:\/\/example\.invalid\/gamesnews\/media\/[^ ]+ 2x$/);
    assert.match(fixture.stderr, /99\.png|99%2Epng/);
    assert.match(fixture.stderr, /Media not saved \(1(?:, [^)]+)?\):/, "only the deliberately missing candidate fails");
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
  const poolItem = (id: string, photo: string) => ({ id, title: `${id} 标题`, summary: "", reason: null, category: "releases", source: { name: "测试源" }, score: 5, selected: false, publishedAt: new Date().toISOString(), timelineAt: new Date().toISOString(), tags: [], image: image(photo) });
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
    const runSwActivate = async (scope: string, initialCaches: string[]) => {
      const store = new Set(initialCaches);
      const listeners = new Map<string, (event: unknown) => void>();
      const sandbox = {
        URL,
        caches: {
          keys: async () => [...store],
          delete: async (name: string) => store.delete(name),
          open: async () => null,
        },
        self: {
          location: { origin: "https://example.invalid" },
          registration: { scope },
          clients: { claim: async () => {} },
          skipWaiting: async () => {},
          addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, fn),
        },
      };
      vm.runInNewContext(sw, sandbox);
      let pending: Promise<unknown> = Promise.resolve();
      listeners.get("activate")?.({ waitUntil: (p: Promise<unknown>) => { pending = p; } });
      await pending;
      return [...store];
    };
    const scopeA = encodeURIComponent("/gamesnews/");
    const scopeB = encodeURIComponent("/other-site/");
    const remaining = await runSwActivate("https://example.invalid/gamesnews/", [
      `gamesnews-immutable-${scopeA}-v0`,
      `gamesnews-immutable-${scopeA}-v1`,
      `gamesnews-immutable-${scopeB}-v0`,
      `gamesnews-immutable-${scopeB}-v1`,
    ]);
    assert.deepEqual(remaining.sort(), [
      `gamesnews-immutable-${scopeA}-v1`,
      `gamesnews-immutable-${scopeB}-v0`,
      `gamesnews-immutable-${scopeB}-v1`,
    ], "SW activation only deletes stale caches belonging to its own scope");
    const $ = load(await readFile(path.join(fixture.output, "index.html"), "utf8"));
    const rulesEl = $('head script[type="speculationrules"]');
    assert.equal(rulesEl.length, 1);
    const rules = JSON.parse(rulesEl.text()) as { prefetch: Array<{ eagerness: string; where: { and: unknown[] } }> };
    assert.equal(rules.prefetch[0]?.eagerness, "moderate");
    assert.deepEqual(rules.prefetch[0]?.where.and, [
      { href_matches: "/gamesnews/*" },
      { not: { href_matches: "/gamesnews/feed*" } },
      { not: { href_matches: "/gamesnews/search/*" } },
      { not: { href_matches: "/gamesnews/media/*" } },
      { not: { href_matches: "/gamesnews/assets/*" } },
      { not: { href_matches: "/gamesnews/report-data/*" } },
      { not: { href_matches: "/gamesnews/groups/*" } },
      { not: { href_matches: "/gamesnews/*.json" } },
      { not: { href_matches: "/gamesnews/*.xml" } },
      { not: { selector_matches: "[download], [target=_blank]" } },
    ]);
    const preload = $('head link[rel="preload"][as="image"]');
    assert.equal(preload.length, 1);
    assert.equal(preload.attr("type"), "image/avif");
    assert.equal(preload.attr("imagesizes"), "160px");
    assert.match(preload.attr("imagesrcset") ?? "", /^https:\/\/example\.invalid\/gamesnews\/media\/.+ 336w$/);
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
    await page.evaluate(() => localStorage.setItem("gamesnews.saved.v1", JSON.stringify({ item1: { id: "item1", title: "旧收藏", image: { url: "http://192.168.1.10/api/img-proxy?exp=1" } }, gone: { id: "gone", title: "已过期", image: { url: "http://192.168.1.10/media/a.png" } } })));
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
    const client = new URL($("script[src*='assets/snapshot-'][src$='.js']").attr("src")!).pathname.replace("/gamesnews/", "");
    const script = await readFile(path.join(fixture.output, client), "utf8");
    assert.ok(script.includes(`meta[name="${SITE_ROOT_META}"]`), "static.js reads the site root the exporter writes");
  } finally { await fixture.cleanup(); }
});

test("Pages publishes the repository README on every replacement, rewriting history to two commits", () => {
  const script = String.raw`
set -euo pipefail
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
mkdir -p "$fixture/project/deploy/pages" "$fixture/bin" "$fixture/home"

# A real bare remote seeded with the previous published snapshot.
git init --bare -q "$fixture/remote.git"
git -C "$fixture/remote.git" symbolic-ref HEAD refs/heads/main
git -C "$fixture/remote.git" config uploadpack.allowFilter true
git -C "$fixture/remote.git" config uploadpack.allowAnySHA1InWant true
git clone -q "$fixture/remote.git" "$fixture/seed"
git -C "$fixture/seed" config user.name Test
git -C "$fixture/seed" config user.email test@example.invalid
printf 'old output README\n' > "$fixture/seed/README.md"
printf 'obsolete\n' > "$fixture/seed/obsolete.html"
git -C "$fixture/seed" add -A
git -C "$fixture/seed" commit -qm seed
git -C "$fixture/seed" push -q origin HEAD:refs/heads/main
cp deploy/pages/publish.sh deploy/pages/repository-size.py deploy/pages/retain-assets.py "$fixture/project/deploy/pages/"

realgit=$(command -v git)
cat > "$fixture/bin/git" <<'GIT'
#!/usr/bin/env bash
args=("${"$"}@")
for i in "${"$"}{!args[@]}"; do
  if [[ ${"$"}{args[${"$"}i]} == ssh://git@github.com/* ]]; then args[${"$"}i]="__REMOTE__"; fi
done
if [[ $1 == clone && ! -e "$HOME/clone-attempt" ]]; then
  touch "$HOME/clone-attempt"
  echo 'ssh: Could not resolve hostname ssh.github.com: Temporary failure in name resolution' >&2
  exit 128
fi
if [[ $3 == push && ! -e "$HOME/push-attempt" ]]; then
  touch "$HOME/push-attempt"
  if [[ $PUSH_FIXTURE != interrupted ]]; then "__REALGIT__" "${"$"}{args[@]}" || exit 1; fi
  echo 'send-pack: unexpected disconnect while reading sideband packet' >&2
  exit 128
fi
exec "__REALGIT__" "${"$"}{args[@]}"
GIT
sed -i "s|__REMOTE__|file://$fixture/remote.git|; s|__REALGIT__|$realgit|" "$fixture/bin/git"

cat > "$fixture/bin/docker" <<'DOCKER'
#!/usr/bin/env bash
set -euo pipefail
for arg in "$@"; do
  if [[ $arg == type=bind,source=*,target=/snapshot ]]; then
    snapshot=${"$"}{arg#type=bind,source=}
    snapshot=${"$"}{snapshot%,target=/snapshot}
    printf 'new site\n' > "$snapshot/index.html"
    if [[ ${"$"}{PUBLISH_FIXTURE_OVERFLOW:-0} == 1 ]]; then
      python3 -c 'import pathlib, sys; root = pathlib.Path(sys.argv[1]); [(root / str(i)).touch() for i in range(12000)]' "$snapshot"
    fi
    exit 0
  fi
done
exit 1
DOCKER
cat > "$fixture/bin/curl" <<'CURL'
#!/usr/bin/env bash
set -euo pipefail
if [[ $2 == --version ]]; then echo 'curl 8.0.0'; exit; fi
args=("$@")
[[ ${"$"}{args[-1]} == https://api.github.com/repos/example/test ]]
[[ " ${"$"}{args[*]} " != *fixture-pages-token* ]]
[[ " ${"$"}{args[*]} " == *" --config - "* ]]
grep -qxF 'header = "Authorization: Bearer fixture-pages-token"' <<< "$(cat)"
printf '{"size":1}\n200\n\n'
CURL
chmod +x "$fixture/bin/git" "$fixture/bin/docker" "$fixture/bin/curl"
export PATH="$fixture/bin:$PATH"
export HOME="$fixture/home"
export GITHUB_TOKEN=fixture-pages-token
export GAMESNEWS_PAGES_REPO=example/test GAMESNEWS_PAGES_URL=https://example.invalid/
export GAMESNEWS_PAGES_KEY=unused GAMESNEWS_PAGES_KNOWN_HOSTS=unused GAMESNEWS_PAGES_AUTHOR_EMAIL=test@example.invalid

state="$HOME/.local/state/gamesnews"
mkdir -p "$state"
old_head=$(git -C "$fixture/remote.git" rev-parse main)
printf '%040d\n' 0 > "$state/pages-expected-head"
if bash "$fixture/project/deploy/pages/publish.sh" > "$fixture/mismatch.log" 2>&1; then
  printf 'Publisher accepted a different Pages head\n' >&2
  exit 1
fi
grep -F 'Pages head mismatch:' "$fixture/mismatch.log"
test "$(git -C "$fixture/remote.git" rev-parse main)" = "$old_head"
printf '%s\n' "$old_head" > "$state/pages-expected-head"

for version in first second; do
  printf '%s README from source\n' "$version" > "$fixture/project/deploy/pages/output-README.md"
  if [[ $version == second ]]; then
    export PUSH_FIXTURE=interrupted
    rm "$HOME/push-attempt"
  fi
  bash "$fixture/project/deploy/pages/publish.sh"
  rm -rf "$fixture/verify"
  git clone -q "$fixture/remote.git" "$fixture/verify"
  if ! cmp -s "$fixture/project/deploy/pages/output-README.md" "$fixture/verify/README.md"; then
    printf 'published README does not match source (%s publication)\n' "$version" >&2
    exit 1
  fi
  test -s "$fixture/verify/index.html"
  test ! -e "$fixture/verify/obsolete.html"
  if [[ $version == first ]]; then
    test "$(git -C "$fixture/remote.git" rev-parse 'main^^{tree}')" = "$(git -C "$fixture/seed" rev-parse 'HEAD^{tree}')"
    unlink "$state/pages-expected-head"
  fi
done
count=$(git -C "$fixture/remote.git" rev-list --count main)
if [[ $count -ne 2 ]]; then
  printf 'bounded history kept %s commits, expected 2\n' "$count" >&2
  exit 1
fi
test "$(ls -1 "$fixture/home/.local/state/gamesnews/backups"/pages-*.bundle | wc -l)" -ge 1
published=$(git -C "$fixture/remote.git" rev-parse main)
if PUBLISH_FIXTURE_OVERFLOW=1 bash "$fixture/project/deploy/pages/publish.sh" > "$fixture/overflow.log" 2>&1; then
  printf 'Publisher accepted a site whose required files exceed the final limit\n' >&2
  exit 1
fi
grep -F 'Snapshot and retained assets exceed the publishing ceiling' "$fixture/overflow.log"
test "$(git -C "$fixture/remote.git" rev-parse main)" = "$published"
`;
  const result = spawnSync(process.env.PAGES_TEST_BASH ?? "bash", ["-c", script], { encoding: "utf8" });
  assert.equal(result.status, 0, `${result.error ?? ""}\n${result.stdout}\n${result.stderr}`);
});

test("GAMESNEWS release holds the timer after a controlled Pages attempt", () => {
  const script = String.raw`
set -euo pipefail
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
export HOME="$fixture/home" LIVE_DIR="$fixture/live" BACKUP_ROOT="$fixture/backups"
export SYSTEMCTL_LOG="$fixture/systemctl.log" PAGES_ATTEMPT="$fixture/pages-attempt"
mkdir -p "$HOME/.config/systemd/user" "$fixture/bin" "$fixture/origin"
git -C "$fixture/origin" init -q
printf '.env\n' > "$fixture/origin/.gitignore"
git -C "$fixture/origin" add .gitignore
git -C "$fixture/origin" -c user.name=Fixture -c user.email=test@example.invalid commit -qm seed
export SHA
SHA=$(git -C "$fixture/origin" rev-parse HEAD)
git clone -q "$fixture/origin" "$LIVE_DIR"
mkdir -p "$LIVE_DIR/deploy/pages"
cp deploy/pages/gamesnews-pages.{service,timer} "$LIVE_DIR/deploy/pages/"
git -C "$LIVE_DIR" add deploy
git -C "$LIVE_DIR" -c user.name=Fixture -c user.email=test@example.invalid commit -qm units
SHA=$(git -C "$LIVE_DIR" rev-parse HEAD)
touch "$LIVE_DIR/.env" "$HOME/.config/systemd/user/gamesnews-pages.timer"
release="$PWD/deploy/release.sh"

cat > "$fixture/bin/systemctl" <<'SYSTEMCTL'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$SYSTEMCTL_LOG"
case "$*" in
  '--user is-enabled --quiet gamesnews-pages.timer') exit 0 ;;
  '--user is-active --quiet gamesnews-pages.timer') exit 0 ;;
  '--user show gamesnews-pages.service -p ActiveState --value') printf 'inactive\n' ;;
  '--user list-unit-files gamesnews-pages.service --no-legend') printf 'gamesnews-pages.service static\n' ;;
  '--user start gamesnews-pages.service')
    file="$HOME/.local/state/gamesnews/pages-expected-head"
    if [[ -f $file ]]; then cat "$file" > "$PAGES_ATTEMPT"; else printf 'default\n' > "$PAGES_ATTEMPT"; fi
    exit "$PAGES_EXIT"
    ;;
esac
SYSTEMCTL
cat > "$fixture/bin/curl" <<'CURL'
#!/usr/bin/env bash
printf '{"ok":true,"db":"ok","release":"%s"}\n' "$(git -C "$LIVE_DIR" rev-parse HEAD)"
CURL
export DOCKER_LOG="$fixture/docker.log"
cat > "$fixture/bin/docker" <<'DOCKER'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
if [[ "$*" == "$FAIL_STOP" ]] && grep -Fxq 'stop localdb' "$DOCKER_LOG"; then exit 41; fi
if [[ "$FAIL_STOP" == "stop localapp" && "$*" == "$FAIL_STOP" ]]; then exit 42; fi
case "$*" in
  'run --detach --rm --network none '*) echo localdb ;;
  'run --detach --rm --network container:localdb '*) echo localapp ;;
  'exec -i localdb pg_restore '*) cat >/dev/null; exit "${"$"}{RESTORE_EXIT:-0}" ;;
  'image inspect '*) printf 'fixture-image\n' ;;
  'inspect gamesnews-api-1 --format {{.Image}}') printf 'fixture-image\n' ;;
  'inspect gamesnews-api-1 gamesnews-worker-1 gamesnews-web-1')
    printf '[{"State":{"Running":true},"Image":"fixture-image"}]\n'
    ;;
  'inspect gamesnews-caddy-1 '*) exit 1 ;;
  *'exec psql '*) printf 'database-identity\n' ;;
  *'exec pg_dump '*) printf 'fixture-dump\n' ;;
  *'--list /backup/database.dump'*) printf 'fixture-list\n' ;;
  *'scripts/smoke.ts'*) exit "${"$"}{SMOKE_EXIT:-0}" ;;
  *'scripts/mcp-check.ts'*) exit "${"$"}{MCP_EXIT:-0}" ;;
esac
DOCKER
chmod +x "$fixture/bin/"*
export PATH="$fixture/bin:$PATH"
state="$HOME/.local/state/gamesnews"
old_head=218a5ae9eff87d644968aa153cc0fd529c6c19b0
for mode in default skip-pages skip-pages-rollback success failure stage-restore stage-smoke stage-mcp stage stage-app-stop stage-db-stop stage-worker-stop stage-api-stop stage-smoke-stop; do
  : > "$DOCKER_LOG"
  export RESTORE_EXIT=0 MCP_EXIT=0 FAIL_STOP=""
  : > "$SYSTEMCTL_LOG"
  PAGES_EXIT=0
  SMOKE_EXIT=0
  args=()
  if [[ $mode == skip-pages || $mode == skip-pages-rollback ]]; then args=(--skip-pages);
  elif [[ $mode != default ]]; then args=(--expect-pages-head="$old_head"); fi
  if [[ $mode == stage* ]]; then args=(--stage-only); fi
  if [[ $mode == stage-restore ]]; then RESTORE_EXIT=24; fi
  if [[ $mode == stage-smoke ]]; then SMOKE_EXIT=25; fi
  if [[ $mode == stage-mcp ]]; then MCP_EXIT=26; fi
  case "$mode" in
    stage-app-stop) FAIL_STOP="stop localapp" ;;
    stage-db-stop) FAIL_STOP="stop localdb" ;;
    stage-worker-stop) FAIL_STOP="compose -p gamesnews stop worker" ;;
    stage-api-stop) FAIL_STOP="compose -p gamesnews stop api web" ;;
    stage-smoke-stop) SMOKE_EXIT=25; FAIL_STOP="stop localapp" ;;
  esac
  if [[ $mode == failure ]]; then PAGES_EXIT=23; fi
  if [[ $mode == skip-pages-rollback ]]; then SMOKE_EXIT=1; fi
  export PAGES_EXIT SMOKE_EXIT
  status=0
  bash "$release" "$SHA" --skip-ci-check "${"$"}{args[@]}" > "$fixture/release.log" || status=$?
  if [[ $mode == stage* ]]; then
    expected=$((RESTORE_EXIT + SMOKE_EXIT + MCP_EXIT))
    if [[ -n $FAIL_STOP && $expected == 0 ]]; then expected=1; fi
    printf 'mode=%s expected=%s actual=%s\n' "$mode" "$expected" "$status"
    test "$status" = "$expected"
    if [[ $expected == 0 ]]; then
      grep -F 'Isolated validation passed' "$fixture/release.log"
    elif grep -F 'Isolated validation passed' "$fixture/release.log"; then exit 1; fi
    test "$(grep -Fxc 'compose -p gamesnews stop worker' "$DOCKER_LOG")" = 2
    test "$(grep -Fxc 'compose -p gamesnews stop api web' "$DOCKER_LOG")" = 2
    test -f "$state/pages-paused"
    grep -F -- 'stop worker' "$DOCKER_LOG"
    grep -F -- 'stop api web' "$DOCKER_LOG"
    grep -F -- 'exec -i localdb pg_restore' "$DOCKER_LOG"
    grep -F -- 'stop localdb' "$DOCKER_LOG"
    if grep -E 'up .* (api|web|worker)|run --rm --no-deps -T setup$|rollback-pre-.* gamesnews-app:latest' "$DOCKER_LOG"; then exit 1; fi
    if grep -E -- '--user (enable|start)' "$SYSTEMCTL_LOG"; then exit 1; fi
    if [[ $mode != stage-restore ]]; then
      grep -F -- 'exec localapp node scripts/smoke.ts' "$DOCKER_LOG"
      grep -F -- 'stop localapp' "$DOCKER_LOG"
    fi
    if [[ $mode == stage ]]; then grep -F -- 'scripts/mcp-check.ts' "$DOCKER_LOG"; fi
    continue
  fi
  if [[ $mode == skip-pages-rollback ]]; then
    test "$status" != 0
  else
    test "$status" = "$PAGES_EXIT"
  fi
  grep -Fx -- '--user disable --now gamesnews-pages.timer' "$SYSTEMCTL_LOG"
  if [[ $mode == skip-pages ]]; then
    if grep -Fx -- '--user start gamesnews-pages.service' "$SYSTEMCTL_LOG"; then exit 1; fi
    if grep -E -- '--user (enable|start).*gamesnews-pages.timer' "$SYSTEMCTL_LOG"; then exit 1; fi
  elif [[ $mode == skip-pages-rollback ]]; then
    if grep -Fx -- '--user start gamesnews-pages.service' "$SYSTEMCTL_LOG"; then exit 1; fi
    grep -Fx -- '--user enable gamesnews-pages.timer' "$SYSTEMCTL_LOG"
    grep -Fx -- '--user start gamesnews-pages.timer' "$SYSTEMCTL_LOG"
    test ! -e "$state/pages-paused"
  else
    grep -Fx -- '--user start gamesnews-pages.service' "$SYSTEMCTL_LOG"
    if [[ $mode == default ]]; then
      test "$(cat "$PAGES_ATTEMPT")" = default
      grep -Fx -- '--user enable --now gamesnews-pages.timer' "$SYSTEMCTL_LOG"
      test ! -e "$state/pages-expected-head"
    else
      test "$(cat "$PAGES_ATTEMPT")" = "$old_head"
      test "$(cat "$state/pages-expected-head")" = "$old_head"
      if grep -E -- '--user (enable|start).*gamesnews-pages.timer' "$SYSTEMCTL_LOG"; then exit 1; fi
      unlink "$state/pages-expected-head"
    fi
  fi
done
`;
  const result = spawnSync("bash", ["-c", script], { encoding: "utf8" });
  assert.equal(result.status, 0, `${result.error ?? ""}\n${result.stdout}\n${result.stderr}`);
});

test("Pages blobless clone retains recently retired assets and removes expired ones on real git push", { skip: spawnSync("python3", ["--version"]).error ? "python3 is required" : false }, async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "gamesnews-blobless-publish-"));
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
    const uploadPackLog = path.join(fixture, "upload-pack.log");
    const uploadPackWrapper = path.join(fixture, "count-upload-pack.sh");
    await writeFile(uploadPackWrapper, `#!/usr/bin/env bash\nprintf 'fetch\\n' >> ${JSON.stringify(uploadPackLog)}\nexec git-upload-pack "$@"\n`);
    await chmod(uploadPackWrapper, 0o755);
    execFileSync("git", ["-C", clone, "config", "remote.origin.uploadpack", uploadPackWrapper]);
    const countFetches = async () => (await readFile(uploadPackLog, "utf8").catch(() => "")).trim().split("\n").filter(Boolean).length;
    const retainRun = spawnSync("python3", ["deploy/pages/retain-assets.py", snapshot, clone], { encoding: "utf8" });
    assert.equal(retainRun.status, 0, retainRun.stderr);
    const fetchCount = await countFetches();
    assert.equal(fetchCount, 2, `Expected batched promisor fetches (1 history + 1 batch for retired blobs), got ${fetchCount}`);
    execFileSync("git", ["-C", clone, "rm", "-qr", "--cached", "--ignore-unmatch", "--", "."]);
    for (const entry of await readdir(clone)) {
      if (entry !== ".git") await rm(path.join(clone, entry), { recursive: true, force: true });
    }
    execFileSync("cp", ["-a", `${snapshot}/.`, `${clone}/`]);
    execFileSync("git", ["-C", clone, "add", "--all"]);
    execFileSync("git", ["-C", clone, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--quiet", "-m", "Update snapshot"]);
    const fetchesBeforePush = await countFetches();
    const pushRun = spawnSync("git", ["-C", clone, "push", "--no-thin", "--quiet", "origin", "HEAD:refs/heads/main"], { encoding: "utf8" });
    assert.equal(pushRun.status, 0, pushRun.stderr);
    assert.equal((await countFetches()) - fetchesBeforePush, 0, "Expected git push --no-thin to fetch 0 promisor blobs");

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
      { id: "xpost1", title: "Steam 新作官宣", summary: "", reason: null, category: "releases", source: { name: "Valve" }, score: 5, selected: false, publishedAt: date, timelineAt: date, tags: [], channel: "x" },
      { id: "xpost2", title: "X 原推文本链接", summary: "", reason: null, category: "releases", source: { name: "PlayStation" }, score: 5, selected: false, publishedAt: date, timelineAt: date, tags: [], channel: "x" },
    ],
    htmlByPath: {
      "/items/xpost1": '<a href="https://news.example/other">无关链接</a><a href="https://store.steampowered.com/news/app/12345" data-original-link="">查看原推文</a>',
      "/items/xpost2": '<a href="https://x.com/PlayStation/status/999">在 X 查看原推</a>',
    },
  });
  try {
    assert.equal(fixture.status, 0, fixture.stderr);
    const searchIndex = JSON.parse(await readFile(path.join(fixture.output, "search-index.json"), "utf8")) as Array<{ id: string; original: string | null }>;
    const byId = new Map(searchIndex.map((entry) => [entry.id, entry]));
    assert.equal(byId.get("xpost1")?.original, "https://store.steampowered.com/news/app/12345");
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
      localStorage.setItem("gamesnews.saved.v1", JSON.stringify({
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
      localStorage.setItem("gamesnews.saved.v1", JSON.stringify({
        s1: { id: "s1", title: "第一条收藏", original: "https://news.example/1" },
        s2: { id: "s2", title: "第二条收藏", original: "https://news.example/2" },
      }));
    });
    await page.addScriptTag({ path: "deploy/pages/static.js" });
    await page.locator('article[data-item-id="s1"]').waitFor();
    assert.equal(await page.locator('header[data-phone-bar] button[data-snapshot-back="more/"]').count(), 1);

    await page.locator('article[data-item-id="s1"] button[aria-label="Remove bookmark"]').click();
    await page.waitForFunction(() => document.querySelectorAll("article[data-item-id]").length === 1);
    assert.equal(await page.locator('header[data-phone-bar] button[data-snapshot-back="more/"]').count(), 1);
    assert.equal(await page.locator('article[data-item-id="s2"]').count(), 1);

    await page.evaluate((base) => {
      localStorage.setItem("gamesnews.read.v1", JSON.stringify(Array.from({ length: 5000 }, (_, i) => `r${i}`)));
      const savedSeed: Record<string, { id: string; title: string }> = {};
      for (let i = 0; i < 500; i++) savedSeed[`k${i}`] = { id: `k${i}`, title: `收藏 ${i}` };
      localStorage.setItem("gamesnews.saved.v1", JSON.stringify(savedSeed));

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
      const saved = JSON.parse(localStorage.getItem("gamesnews.saved.v1") || "{}");
      return Boolean(saved["new-star"]);
    });
    const caps = await page.evaluate(() => ({
      read: JSON.parse(localStorage.getItem("gamesnews.read.v1") || "[]") as string[],
      savedKeys: Object.keys(JSON.parse(localStorage.getItem("gamesnews.saved.v1") || "{}")),
    }));
    assert.equal(caps.read.length, 5000);
    assert.equal(caps.read[0], "r1");
    assert.equal(caps.read.at(-1), "new-read");
    assert.equal(caps.savedKeys.length, 500);
    assert.ok(!caps.savedKeys.includes("k0"));
    assert.ok(caps.savedKeys.includes("new-star"));
  } finally { await browser.close(); }
});

test("Pages toggles BackToTop, traps and restores modal focus with aria-labelledby, and aligns mobile filter parity", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(3000);
    const html = `<meta charset="utf-8"><meta name="${SITE_ROOT_META}" content="${published}"><body data-snapshot-view="search"><main id="main"><div><div class="pb-6">
      <nav aria-label="Filter"><a href="${published}all/">All</a><a href="${published}filtered/all/releases/">Releases</a></nav><a href="${published}filtered/all/first-party/" data-official-toggle="">Official only</a>
      <input id="site-search"><p data-search-status></p><div data-search-results></div>
      <button type="button" aria-label="Filter (active)">Filter</button>
      <button type="button" id="outside-btn">Outside button</button>
      <div style="height: 3000px"></div>
    </div></div></main><button type="button" data-back-to-top="" aria-label="Back to top" class="pointer-events-none translate-y-2 opacity-0">Top</button></body>`;
    await page.route("https://example.invalid/**", async (route) => {
      if (route.request().url().endsWith("search-index.json")) await route.fulfill({ json: [] });
      else if (route.request().url().endsWith("search-feed.json")) await route.fulfill({ json: { cards: {}, days: {} } });
      else await route.fulfill({ contentType: "text/html", body: html });
    });
    await page.goto(`${published}search/?category=releases`);
    await page.addScriptTag({ path: "deploy/pages/static.js" });

    const topButton = page.getByRole("button", { name: "Back to top" });
    assert.ok((await topButton.getAttribute("class"))?.includes("opacity-0"));
    await page.evaluate(() => window.scrollTo(0, 1200));
    await page.waitForFunction(() => document.querySelector('button[aria-label="Back to top"]')?.classList.contains("opacity-100"));
    const shownClass = (await topButton.getAttribute("class")) ?? "";
    assert.ok(shownClass.includes("translate-y-0") && !shownClass.includes("pointer-events-none") && !shownClass.includes("opacity-0"));
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForFunction(() => document.querySelector('button[aria-label="Back to top"]')?.classList.contains("opacity-0"));

    const filterTrigger = page.getByRole("button", { name: "Filter (active)" });
    await filterTrigger.focus();
    await filterTrigger.click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    const labelledBy = await dialog.getAttribute("aria-labelledby");
    assert.ok(labelledBy);
    assert.equal(await page.locator(`#${labelledBy}`).textContent(), "Filter");
    assert.ok(await dialog.evaluate((el) => el.contains(document.activeElement)));
    assert.equal(await dialog.getByRole("link", { name: "Releases" }).getAttribute("aria-current"), "true");
    assert.equal(await dialog.getByRole("link", { name: "Official only" }).count(), 1);
    assert.equal(await dialog.getByRole("link", { name: "Any" }).count(), 1);
    assert.equal(await dialog.getByRole("link", { name: "Hardware" }).count(), 1);
    assert.equal(await dialog.getByRole("link", { name: "Platform & Hardware" }).count(), 0);
    assert.equal(await dialog.getByRole("link", { name: "PC", exact: true }).count(), 0);

    // Keyboard Tab and Shift+Tab must stay trapped inside the modal and wrap cleanly.
    await page.keyboard.press("Shift+Tab");
    assert.ok(await dialog.evaluate((el) => el.contains(document.activeElement)), "Shift+Tab wraps to last element inside dialog");
    const lastText = await page.evaluate(() => document.activeElement?.textContent?.trim());
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "Close", "Tab wraps from last element back to close button");
    await page.keyboard.press("Shift+Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), lastText, "Shift+Tab from first element wraps to last element");

    await page.keyboard.press("Escape");
    assert.equal(await dialog.count(), 0);
    assert.equal(await filterTrigger.evaluate((el) => el === document.activeElement), true);

    await filterTrigger.click();
    await dialog.waitFor();
    await dialog.getByRole("button", { name: "Close" }).click();
    assert.equal(await dialog.count(), 0);
    assert.equal(await filterTrigger.evaluate((el) => el === document.activeElement), true);
  } finally { await browser.close(); }
});

test("retain-assets.py recovers from corrupt history and rejects boolean timestamps", { skip: spawnSync("python3", ["--version"]).error ? "python3 is required" : false }, async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "gamesnews-retain-recover-"));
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

test("retain-assets.py retains from a single root commit with no asset manifest and no HEAD^", { skip: spawnSync("python3", ["--version"]).error ? "python3 is required" : false }, async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "gamesnews-retain-root-"));
  try {
    const repo = path.join(fixture, "repo");
    const snapshot = path.join(fixture, "snapshot");
    await mkdir(path.join(repo, "media"), { recursive: true });
    await mkdir(path.join(repo, "assets"), { recursive: true });
    await mkdir(path.join(snapshot, "media"), { recursive: true });
    execFileSync("git", ["init", "--quiet", "--initial-branch=main", repo]);
    execFileSync("git", ["-C", repo, "config", "user.name", "Test"]);
    execFileSync("git", ["-C", repo, "config", "user.email", "test@example.invalid"]);
    await writeFile(path.join(repo, "media/old.webp"), "old-bytes");
    await writeFile(path.join(repo, "assets/old.js"), "old-script");
    execFileSync("git", ["-C", repo, "add", "--all"]);
    execFileSync("git", ["-C", repo, "commit", "--quiet", "-m", "Root commit"]);
    const heads = execFileSync("git", ["-C", repo, "rev-list", "--parents", "-n", "1", "HEAD"], { encoding: "utf8" }).trim().split(/\s+/);
    assert.equal(heads.length, 1, "the fixture has a single root commit, so there is no HEAD^ to read");

    await writeFile(path.join(snapshot, "media/new.webp"), "new-bytes");
    const run = spawnSync("python3", ["deploy/pages/retain-assets.py", snapshot, repo], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(await readFile(path.join(snapshot, "media/old.webp"), "utf8"), "old-bytes");
    assert.equal(await readFile(path.join(snapshot, "assets/old.js"), "utf8"), "old-script");
    const history = JSON.parse(await readFile(path.join(snapshot, ".pages-asset-history.json"), "utf8")) as { current: string[]; retired: Record<string, number> };
    assert.deepEqual(history.current, ["media/new.webp"]);
    assert.deepEqual(Object.keys(history.retired).sort(), ["assets/old.js", "media/old.webp"]);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("retention fills 12,000 slots without displacing either cached timeline format", async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "gamesnews-retention-count-"));
  try {
    const snapshot = path.join(fixture, "new");
    const previous = path.join(fixture, "old");
    const required = ["assets/snapshot-previous.js", "assets/timeline-flat.json", "assets/timeline/home/index-previous.json"];
    execFileSync("python3", ["-c", `
from pathlib import Path
import sys
new, old = map(Path, sys.argv[1:3])
new.mkdir()
(new / "README.md").write_text("publisher metadata")
for i in range(10498):
    (new / f"reader-{i}.html").touch()
for name in sys.argv[3:]:
    target = old / name
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(name)
(old / "media").mkdir()
for i in range(1499):
    (old / "media" / f"{i:04}.png").write_bytes(b"x")
`, snapshot, previous, ...required]);
    const result = spawnSync("python3", ["deploy/pages/retain-assets.py", snapshot, previous], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    for (const file of required) assert.equal(await readFile(path.join(snapshot, file), "utf8"), file);
    const originals = await readdir(path.join(snapshot, "media"));
    assert.equal(originals.length, 1497);
    assert.ok(originals.includes("0000.png") && !originals.includes("1498.png"));
    assert.equal((await readdir(snapshot, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).length, 12_000);
  } finally { await rm(fixture, { recursive: true, force: true }); }
});

test("retain-assets.py keeps old scripts before images when the retention byte cap is reached", { skip: spawnSync("python3", ["--version"]).error ? "python3 is required" : false }, async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "gamesnews-retain-cap-"));
  try {
    const repo = path.join(fixture, "repo");
    const snapshot = path.join(fixture, "snapshot");
    await mkdir(path.join(repo, "media"), { recursive: true });
    await mkdir(path.join(repo, "assets"), { recursive: true });
    await mkdir(snapshot, { recursive: true });
    execFileSync("git", ["init", "--quiet", "--initial-branch=main", repo]);
    execFileSync("git", ["-C", repo, "config", "user.name", "Test"]);
    execFileSync("git", ["-C", repo, "config", "user.email", "test@example.invalid"]);
    // One image fills the 60 MiB cap on its own; the small script must still survive it.
    await writeFile(path.join(repo, "media/huge.webp"), Buffer.alloc(61 * 1024 * 1024));
    await writeFile(path.join(repo, "assets/timeline-old.json"), "chunk");
    execFileSync("git", ["-C", repo, "add", "--all"]);
    execFileSync("git", ["-C", repo, "commit", "--quiet", "-m", "Root commit"]);

    await writeFile(path.join(snapshot, "index.html"), "page");
    const run = spawnSync("python3", ["deploy/pages/retain-assets.py", snapshot, repo], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(await readFile(path.join(snapshot, "assets/timeline-old.json"), "utf8"), "chunk");
    assert.equal(await readFile(path.join(snapshot, "media/huge.webp")).catch(() => null), null);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("Pages exports translated /items/:id/original pages and degrades unavailable originals without dead links", async () => {
  const fixture = await exportFixture({
    home: '<a href="/items/trans1">有原文</a><a href="/items/trans2">原文下架</a><a href="/items/trans3">无外链</a>',
    htmlByPath: {
      "/items/trans1": '<a data-original-link="" href="https://news.example/trans1">打开原文</a><nav aria-label="正文语言"><a href="/items/trans1">中文</a><a href="/items/trans1/original">原文</a></nav>',
      "/items/trans1/original": '<a data-original-link="" href="https://news.example/trans1">打开原文</a><nav aria-label="正文语言"><a href="/items/trans1">中文</a><a href="/items/trans1/original">原文</a></nav><p>Original English body</p>',
      "/items/trans2": '<a data-original-link="" href="https://news.example/trans2">打开原文</a><nav aria-label="正文语言"><a href="/items/trans2">中文</a><a href="/items/trans2/original">原文</a></nav><p data-item-incomplete-translation="">译文尚不完整，完整内容请切换到原文。</p>',
      "/items/trans3": '<nav aria-label="正文语言"><a href="/items/trans3">中文</a><a href="/items/trans3/original">原文</a></nav><p data-item-incomplete-translation="">译文尚不完整，完整内容请切换到原文。</p>',
    },
    statusByPath: {
      "/items/trans2/original": 404,
      "/items/trans3/original": 404,
    },
  });
  try {
    assert.equal(fixture.status, 0, fixture.stderr);
    const $t1 = load(await readFile(path.join(fixture.output, "items/trans1/index.html"), "utf8"));
    assert.equal($t1('nav[aria-label="正文语言"] a').eq(1).attr("href"), `${published}items/trans1/original/`);
    const $t1Orig = load(await readFile(path.join(fixture.output, "items/trans1/original/index.html"), "utf8"));
    assert.equal($t1Orig('nav[aria-label="正文语言"] a').eq(0).attr("href"), `${published}items/trans1/`);
    assert.equal($t1Orig("body").attr("data-snapshot-item"), "trans1");
    assert.equal($t1Orig('link[rel="canonical"]').attr("href"), `${published}items/trans1/original/`);

    const $t2 = load(await readFile(path.join(fixture.output, "items/trans2/index.html"), "utf8"));
    const t2OrigLink = $t2('nav[aria-label="正文语言"] a').eq(1);
    assert.equal(t2OrigLink.attr("href"), "https://news.example/trans2");
    assert.equal(t2OrigLink.attr("target"), "_blank");
    assert.equal($t2("[data-item-incomplete-translation] a").attr("href"), "https://news.example/trans2");
    assert.equal($t2("nav[aria-label='正文语言'] a:not([href])").length, 0);

    const $t3 = load(await readFile(path.join(fixture.output, "items/trans3/index.html"), "utf8"));
    assert.equal($t3('main nav[aria-label="正文语言"], main nav[aria-label="Article language"]').length, 0, "removes language switcher when neither original page nor verified external URL exists");
    assert.equal($t3("main [data-item-incomplete-translation]").text(), "Translation is incomplete.");
    assert.match($t3("#snapshot-lang-zh").html() ?? "", /译文尚不完整。/);
  } finally { await fixture.cleanup(); }
});

test("Pages skips 404 and follows 3xx in-site detail merges while aborting on 5xx upstream failures", async () => {
  const okFixture = await exportFixture({
    home: '<a href="/items/gone">已下架</a><a href="/story/old-story">旧事件</a>',
    htmlByPath: { "/story/new-story": "<h1>合并后事件</h1>" },
    statusByPath: { "/items/gone": 404, "/story/new-story": [503], "/story/new-story?lang=zh": [503] },
    redirects: { "/story/old-story": "/story/new-story" },
  });
  try {
    assert.equal(okFixture.status, 0, okFixture.stderr);
    const $home = load(await readFile(path.join(okFixture.output, "index.html"), "utf8"));
    assert.equal($home("a").filter((_, el) => $home(el).text() === "旧事件").attr("href"), `${published}story/new-story/`);
    assert.match(await readFile(path.join(okFixture.output, "story/new-story/index.html"), "utf8"), /合并后事件/);
  } finally { await okFixture.cleanup(); }

  const errFixture = await exportFixture({
    home: '<a href="/items/broken503">故障详情</a>',
    statusByPath: { "/items/broken503": 503 },
  });
  try {
    assert.notEqual(errFixture.status, 0, "5xx on detail page must abort export so previous snapshot is preserved");
    assert.match(errFixture.stderr, /\/items\/broken503/);
    assert.match(errFixture.stderr, /503/);
  } finally { await errFixture.cleanup(); }
});

test("Pages replaces media zoom buttons, isolates search SEO metadata, injects platform options, and preserves policy contact links", async () => {
  const fixture = await exportFixture({
    home: [
      `<button type="button" data-media-zoom="gallery" aria-label="查看大图：截图" class="group cursor-zoom-in"><picture><img src="${proxy("101")}" alt="截图"></picture></button>`,
      `<button type="button" data-media-zoom="thumb" aria-label="查看图片" class="relative z-10 cursor-zoom-in"><picture><img src="${proxy("102")}" alt="缩略图"></picture></button>`,
    ].join(""),
    fail: ["102"],
    htmlByPath: {
      "/privacy": '<div class="prose"><p>动态站点可通过<a href="/feedback">反馈页</a>提交，任何情况下均可直接通过 <a href="https://github.com/qwerwanghao/gamesnews-pages/issues">GitHub Issues</a> 联系我们。</p></div><footer><a href="/feedback">反馈页</a></footer>',
    },
  });
  try {
    assert.equal(fixture.status, 0, fixture.stderr);
    const $home = load(await readFile(path.join(fixture.output, "index.html"), "utf8"));
    assert.equal($home("button[data-media-zoom], button[aria-label^='查看大图'], button[aria-label^='查看图片']").length, 0);
    const galleryLink = $home('a[aria-label="查看大图：截图"]');
    assert.match(galleryLink.attr("href") ?? "", /^https:\/\/example\.invalid\/gamesnews\/media\//);
    assert.equal(galleryLink.attr("target"), "_blank");
    assert.ok(!(galleryLink.attr("class") ?? "").includes("cursor-zoom-in"));
    assert.equal($home("span img[hidden]").length, 1, "missing image degrades to non-interactive span");

    const $search = load(await readFile(path.join(fixture.output, "search/index.html"), "utf8"));
    assert.equal($search("title").text(), "Search · GAMESNEWS");
    assert.equal($search('meta[name="robots"]').attr("content"), "noindex");
    assert.equal($search('link[rel="canonical"]').attr("href"), `${published}search/`);
    assert.equal($search('meta[property="og:title"]').attr("content"), "Search · GAMESNEWS");
    assert.equal($search('meta[property="og:url"]').attr("content"), `${published}search/`);
    assert.equal($search('meta[name="twitter:title"]').attr("content"), "Search · GAMESNEWS");
    assert.match($search('meta[name="description"]').attr("content") ?? "", /Search/);
    assert.equal($search('meta[property="og:description"]').attr("content"), $search('meta[name="description"]').attr("content"));
    assert.equal($search('meta[name="twitter:description"]').attr("content"), $search('meta[name="description"]').attr("content"));
    assert.equal($search("#snapshot-lang-zh").attr("data-title"), "搜索 · GAMESNEWS");

    const clientFile = new URL($home("script[src*='assets/snapshot-'][src$='.js']").attr("src")!).pathname.replace("/gamesnews/", "");
    const clientCode = await readFile(path.join(fixture.output, clientFile), "utf8");
    assert.ok(!clientCode.includes("__SNAPSHOT_PLATFORMS__") && !clientCode.includes("__SNAPSHOT_PLATFORM_MODES__"));

    const cssFile = new URL($home("link[href*='assets/snapshot-'][href$='.css']").attr("href")!).pathname.replace("/gamesnews/", "");
    const cssCode = await readFile(path.join(fixture.output, cssFile), "utf8");
    assert.match(cssCode, /@media \(max-width: 699px\) \{ \.snapshot-mobile-search/);
    assert.doesNotMatch(cssCode, /max-width: 1023px/);

    const $privacy = load(await readFile(path.join(fixture.output, "privacy/index.html"), "utf8"));
    assert.match($privacy("main .prose p").text(), /动态站点可通过反馈页提交/);
    assert.equal($privacy('main .prose a[href="https://github.com/qwerwanghao/gamesnews-pages/issues"]').length, 1);
    assert.equal($privacy("main footer a[href='/feedback']").length, 0);
  } finally { await fixture.cleanup(); }
});

test("Pages degrades cleanly when search-feed.json fails, renders local starred items immediately, and clears failed index promise for retry", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(3000);
    const imageUrl = `${published}media/abcdef12345678901234.png`;
    const image = await sharp({ create: { width: 12, height: 8, channels: 3, background: "blue" } }).png().toBuffer();
    const entries = [{ id: "retry1", title: "降级搜索条目", summary: "索引降级摘要", available: true, day: "2026-11-20", image: { url: imageUrl, alt: "封面" } }];
    let failIndex = false;
    let indexHits = 0;
    const html = `<meta charset="utf-8"><meta name="${SITE_ROOT_META}" content="${published}"><body data-snapshot-view="search"><main id="main"><div><div data-feed-page="" class="pb-6"><input id="site-search"><p data-search-status></p><div data-search-results></div></div></div></main></body>`;
    await page.route("https://example.invalid/**", async (route) => {
      const target = route.request().url();
      if (target === imageUrl) { await route.fulfill({ contentType: "image/png", body: image }); return; }
      if (target.endsWith("search-feed.json")) { await route.fulfill({ status: 503, body: "unavailable" }); return; }
      if (target.endsWith("search-index.json")) {
        indexHits++;
        if (failIndex) { await route.fulfill({ status: 503, body: "down" }); return; }
        await route.fulfill({ json: entries });
        return;
      }
      await route.fulfill({ contentType: "text/html", body: html });
    });

    // 1) search-feed.json 503 still renders results from search-index.json.
    await page.goto(`${published}search/?q=降级`);
    await page.addScriptTag({ path: "deploy/pages/static.js" });
    await page.locator('article[data-item-id="retry1"]').waitFor();
    assert.match(await page.locator("[data-search-status]").textContent() ?? "", /1 result/);

    // 2) Starred page renders local bookmarks immediately even when search-index.json fails,
    //    and clears the rejected index promise so a subsequent star action retries cleanly.
    failIndex = true;
    indexHits = 0;
    await page.goto(`${published}starred/`);
    await page.evaluate(() => {
      document.body.dataset.snapshotView = "starred";
      localStorage.setItem("gamesnews.saved.v1", JSON.stringify({
        local1: { id: "local1", title: "本地收藏标题", original: "https://news.example/local1" },
      }));
    });
    await page.addScriptTag({ path: "deploy/pages/static.js" });
    await page.locator('article[data-item-id="local1"]').waitFor();
    assert.equal(await page.locator('article[data-item-id="local1"] h2 a').getAttribute("href"), "https://news.example/local1");
    await page.waitForFunction(() => document.querySelector(".snapshot-status")?.textContent === "1 saved");
    assert.equal(indexHits, 1, "initial starred enhancement attempted index once");

    // Now bring search-index.json back online and star a new card; cleared promise must allow retry.
    failIndex = false;
    await page.evaluate(() => {
      const box = document.createElement("article");
      box.dataset.itemId = "retry1";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute("aria-label", "收藏");
      btn.textContent = "收藏";
      box.append(btn);
      document.body.append(box);
    });
    await page.locator('article[data-item-id="retry1"] button').click();
    await page.locator('article[data-item-id="retry1"] img').waitFor();
    assert.equal(await page.locator('article[data-item-id="retry1"] img').getAttribute("src"), imageUrl);
    assert.ok(indexHits >= 2, "rejected index promise was cleared so retry fetched search-index.json again");
  } finally { await browser.close(); }
});

test("retain-assets.py fails non-zero when reading git HEAD fails and skips bootstrap only on root commit", { skip: spawnSync("python3", ["--version"]).error ? "python3 is required" : false }, async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "gamesnews-retain-head-"));
  try {
    // 1) Broken/unborn git repo where HEAD tree cannot be read must fail non-zero.
    const brokenRepo = path.join(fixture, "broken-repo");
    const brokenSnapshot = path.join(fixture, "broken-snapshot");
    await mkdir(brokenRepo, { recursive: true });
    await mkdir(brokenSnapshot, { recursive: true });
    execFileSync("git", ["init", "--quiet", "--initial-branch=main", brokenRepo]);
    const brokenRun = spawnSync("python3", ["deploy/pages/retain-assets.py", brokenSnapshot, brokenRepo], { encoding: "utf8" });
    assert.notEqual(brokenRun.status, 0, "unreadable git HEAD must exit non-zero instead of degrading to empty manifest");
    assert.match(brokenRun.stderr, /Failed to read git tree/);

    // 2) Initial root commit without parent skips HEAD^ bootstrap cleanly.
    const rootRepo = path.join(fixture, "root-repo");
    const rootSnapshot = path.join(fixture, "root-snapshot");
    await mkdir(path.join(rootRepo, "media"), { recursive: true });
    await mkdir(path.join(rootSnapshot, "media"), { recursive: true });
    execFileSync("git", ["init", "--quiet", "--initial-branch=main", rootRepo]);
    execFileSync("git", ["-C", rootRepo, "config", "user.name", "Test"]);
    execFileSync("git", ["-C", rootRepo, "config", "user.email", "test@example.invalid"]);
    await writeFile(path.join(rootRepo, "media/first.webp"), "first-bytes");
    execFileSync("git", ["-C", rootRepo, "add", "--all"]);
    execFileSync("git", ["-C", rootRepo, "commit", "--quiet", "-m", "Root commit"]);
    await writeFile(path.join(rootSnapshot, "media/second.webp"), "second-bytes");
    const rootRun = spawnSync("python3", ["deploy/pages/retain-assets.py", rootSnapshot, rootRepo], { encoding: "utf8" });
    assert.equal(rootRun.status, 0, rootRun.stderr);
    assert.equal(await readFile(path.join(rootSnapshot, "media/first.webp"), "utf8"), "first-bytes");
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("Pages exports independent bilingual static URLs, matching search metadata, and localized RSS and search", async () => {
  const sidebarAndShell = `
    <aside><a href="/" aria-label="GAMESNEWS Home">Logo</a><nav aria-label="Primary navigation"><div><div>Content</div><div><a href="/"><span>Featured</span></a><a href="/all"><span>All News</span></a><a href="/hot"><span>Hot</span></a><a href="/daily"><span>Daily</span></a></div></div></nav>
      <div data-lang-switch="pill" role="radiogroup" aria-label="Language"><span aria-hidden="true"></span><button type="button" role="radio" data-lang-choice="en" aria-checked="true">EN</button><button type="button" role="radio" data-lang-choice="zh" aria-checked="false">中文</button></div>
      <button type="button" data-lang-switch="compact" aria-label="Switch to 中文">EN</button>
      <div data-theme-switch="" role="radiogroup" aria-label="Appearance"><span aria-hidden="true"></span><button type="button" role="radio" data-theme-choice="dark" title="Dark"><span class="sr-only">Dark</span></button><button type="button" role="radio" data-theme-choice="system" title="Auto"><span class="sr-only">Auto</span></button><button type="button" role="radio" data-theme-choice="light" title="Light"><span class="sr-only">Light</span></button></div>
    </aside>`;
  const enMainHome = `${sidebarAndShell.replace(/^[\s\S]*?<\/aside>/, "")}<h1>Featured Gaming News</h1><a href="/items/bi-1">Elden Ring Nightreign Launches Co-op Update</a>`;
  const zhMainHome = `<h1>精选游戏动态</h1><a href="/items/bi-1">《艾尔登法环：黑夜君临》多人合作更新上线</a>`;
  const allEn = `<h1>All News</h1><nav aria-label="Filter"><a href="/all">All</a><a href="/all?category=releases">Releases</a></nav><a href="/all?channel=firstParty" data-official-toggle="">Official only</a><form role="search"><input id="site-search" name="q"></form><div data-feed-list="" class="transition-opacity"><section aria-label="2026-12-08"><div><h2>Dec 8</h2><span class="num">1</span></div><ol><li><article data-item-id="bi-1"><a href="/items/bi-1">Elden Ring Nightreign Launches Co-op Update</a></article></li></ol></section></div>`;
  const allZh = `<h1>全部游戏动态</h1><nav aria-label="筛选"><a href="/all">全部</a><a href="/all?category=releases">新作发售</a></nav><a href="/all?channel=firstParty" data-official-toggle="">只看官方</a><form role="search"><input id="site-search" name="q"></form><div data-feed-list="" class="transition-opacity"><section aria-label="2026-12-08"><div><h2>12月8日</h2><span class="num">1</span></div><ol><li><article data-item-id="bi-1"><a href="/items/bi-1">《艾尔登法环：黑夜君临》多人合作更新上线</a></article></li></ol></section></div>`;
  const feedPaths = [
    "feed.xml", "feed/all.xml", "feed/daily.xml", "feed/weekly.xml", "feed/monthly.xml",
    "feed/zh.xml", "feed/zh/all.xml", "feed/zh/daily.xml", "feed/zh/weekly.xml", "feed/zh/monthly.xml",
  ];
  const makeFeed = (self: string) => `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel><title>GAMESNEWS</title><link>http://127.0.0.1:3000/</link><atom:link href="http://127.0.0.1:3000/${self}" rel="self" type="application/rss+xml"/><item><title>Entry</title><link>http://127.0.0.1:3000/items/bi-1</link><guid>bi-1</guid><description>Summary</description></item></channel></rss>`;
  const date = "2026-12-08T10:00:00Z";
  const pool = [{
    id: "bi-1",
    title: "《艾尔登法环：黑夜君临》多人合作更新上线",
    titleEn: "Elden Ring Nightreign Launches Co-op Update",
    summary: "支持三人联机挑战新 Boss。",
    summaryEn: "Adds three-player co-op matchmaking and new bosses.",
    reason: "热门联机动作更新",
    reasonEn: "Major co-op mode update",
    sourceLanguage: "zh",
    category: "releases",
    tags: ["游戏发售", "Steam"],
    publishedAt: date,
    timelineAt: date,
    source: { name: "机核 GCORES" },
    selected: true,
    channel: "news",
  }];

  const directory = await mkdtemp(path.join(tmpdir(), "gamesnews-bilingual-pages-"));
  const output = path.join(directory, "snapshot");
  const server = createServer((req, res) => {
    const u = new URL(req.url!, "http://127.0.0.1");
    if (u.pathname === "/assets/site.css") { res.writeHead(200, { "content-type": "text/css" }).end("main { display: block; }"); return; }
    if (u.pathname === "/og/site.png") { res.writeHead(200, { "content-type": "image/png" }).end(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])); return; }
    if (u.pathname.startsWith("/feed")) {
      const f = feedPaths.find((p) => `/${p}` === u.pathname);
      if (f) res.writeHead(200, { "content-type": "application/rss+xml" }).end(makeFeed(f));
      else res.writeHead(404).end();
      return;
    }
    if (u.pathname.startsWith("/api/")) {
      const json = u.pathname === "/api/v1/items" ? { schemaVersion: 1, items: [] }
        : u.pathname === "/api/site/timeline" ? { cards: [], nextCursor: null, dayCounts: {}, filters: { category: null, channel: null, tag: null } }
        : u.pathname === "/api/site/pool" ? { pageCount: 1, items: pool }
        : u.pathname === "/api/site/hot" ? { entries: [] }
        : u.pathname === "/api/site/stats" ? { latest: [], sampleSources: [] }
        : {};
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(json));
      return;
    }
    const lang = u.searchParams.get("lang") === "zh" ? "zh" : "en";
    const body = u.pathname === "/" ? (lang === "zh" ? zhMainHome : enMainHome)
      : u.pathname === "/all" ? (lang === "zh" ? allZh : allEn)
      : u.pathname === "/items/bi-1" ? (lang === "zh" ? "<h1>《艾尔登法环：黑夜君临》多人合作更新上线</h1>" : "<h1>Elden Ring Nightreign Launches Co-op Update</h1>")
      : `<h1>${u.pathname} (${lang})</h1>`;
    res.writeHead(200, { "content-type": "text/html" }).end(
      `<!DOCTYPE html><html lang="${lang === "zh" ? "zh-CN" : "en"}"><head><meta charset="utf-8"><title>${lang === "zh" ? "GAMESNEWS 中文" : "GAMESNEWS English"}</title><link rel="canonical" href="http://127.0.0.1:3000${u.pathname}"><link rel="stylesheet" href="/assets/site.css"><link rel="alternate" type="application/rss+xml" href="/feed.xml"><link rel="alternate" type="application/rss+xml" href="/feed/zh.xml"></head><body>${sidebarAndShell}<main id="main"><div><div data-feed-page="" class="pb-6">${body}<div data-feed-list="" class="transition-opacity"></div></div></div></main></body></html>`,
    );
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const src = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const pagesBase = "https://example.invalid/gamesnews-pages/";
  try {
    const child = spawn(process.execPath, ["scripts/export-pages.ts", "--source", src, "--url", pagesBase, "--output", output], {
      env: { ...process.env, MEDIA_BASE_URL: "" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const status = await new Promise<number | null>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", resolve);
    });
    assert.equal(status, 0, `${stdout}\n${stderr}`);

    // Both versions have readable content in the actual HTML, not only in an inert template.
    const $zhHome = load(await readFile(path.join(output, "zh/index.html"), "utf8"));
    assert.equal($zhHome("html").attr("lang"), "zh-CN");
    assert.equal($zhHome("main h1").text(), "精选游戏动态");
    assert.equal($zhHome("title").text(), "GAMESNEWS 中文");
    assert.equal($zhHome('head link[rel="canonical"]').attr("href"), `${pagesBase}zh/`);
    assert.equal($zhHome('head link[hreflang="en"]').attr("href"), pagesBase);
    assert.equal($zhHome('head link[hreflang="x-default"]').attr("href"), pagesBase);
    assert.equal($zhHome('head link[hreflang="zh-CN"]').attr("href"), `${pagesBase}zh/`);
    assert.equal($zhHome('main a').attr("href"), `${pagesBase}zh/items/bi-1/`);
    assert.equal($zhHome('a[data-lang-choice="en"]').attr("href"), pagesBase);
    for (const f of feedPaths) {
      const xml = await readFile(path.join(output, f), "utf8");
      const localized = /^feed\/zh(?:\.xml|\/)/.test(f) ? "zh/" : "";
      assert.ok(xml.includes(`${pagesBase}${localized}items/bi-1/`), `${f} rewrites links to the correct language`);
    }
    const $home = load(await readFile(path.join(output, "index.html"), "utf8"));
    assert.equal($home("html").attr("lang"), "en");
    assert.equal($home("html").attr("data-lang"), "en");
    assert.equal($home('link[rel="canonical"]').attr("href"), pagesBase);
    assert.equal($home("main h1").text(), "Featured Gaming News");
    assert.equal($home("#snapshot-lang-zh").length, 0);
    assert.equal($home('head link[hreflang="zh-CN"]').attr("href"), `${pagesBase}zh/`);

    const searchIndex = JSON.parse(await readFile(path.join(output, "search-index.json"), "utf8")) as Array<{ id: string; titleEn?: string; tagsEn?: string[] }>;
    assert.equal(searchIndex[0]?.titleEn, "Elden Ring Nightreign Launches Co-op Update");
    assert.ok(searchIndex[0]?.tagsEn?.includes("Release"));

    // 2) Playwright verification: default EN, live toggle to ZH, reload persistence, ?lang=en override, and bilingual static search.
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ serviceWorkers: "block" });
    try {
      const page = await context.newPage();
      const serveSnapshot = async (route: Route) => {
        const reqUrl = new URL(route.request().url());
        const rel = reqUrl.pathname.slice("/gamesnews-pages/".length);
        const filePath = path.join(output, !rel || rel.endsWith("/") ? `${rel}index.html` : rel);
        const body = await readFile(filePath).catch(() => null);
        if (!body) { await route.fulfill({ status: 404 }); return; }
        const contentType = filePath.endsWith(".html") ? "text/html" : filePath.endsWith(".js") ? "text/javascript" : filePath.endsWith(".json") ? "application/json" : filePath.endsWith(".css") ? "text/css" : filePath.endsWith(".svg") ? "image/svg+xml" : "application/octet-stream";
        await route.fulfill({ contentType, body });
      };
      await page.route(`${pagesBase}**`, serveSnapshot);
      const noScript = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
      try {
        await noScript.route(`${pagesBase}**`, serveSnapshot);
        const mobile = await noScript.newPage();
        await mobile.goto(pagesBase);
        await mobile.getByRole("link", { name: "Switch to 中文", exact: true }).click();
        assert.equal(mobile.url(), `${pagesBase}zh/`);
        assert.equal(await mobile.locator("main h1").textContent(), "精选游戏动态");
        await mobile.getByRole("link", { name: "切换到 English", exact: true }).click();
        assert.equal(mobile.url(), pagesBase);
      } finally { await noScript.close(); }

      await page.goto(pagesBase);
      await page.locator("main h1").waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.dataset.lang), "en");
      assert.equal(await page.locator("main h1").textContent(), "Featured Gaming News");
      assert.equal(await page.locator(`aside nav a[href="${pagesBase}all/"]`).first().textContent(), "All News");

      // Desktop language links navigate to the equivalent static document.
      await page.locator('[data-lang-choice="zh"]').click();
      await page.waitForFunction(() => document.documentElement.dataset.lang === "zh");
      assert.equal(await page.locator("main h1").textContent(), "精选游戏动态");
      assert.equal(await page.evaluate(() => document.title), "GAMESNEWS 中文");
      assert.equal(await page.locator(`aside nav a[href="${pagesBase}zh/all/"]`).first().textContent(), "全部游戏动态");
      assert.equal(await page.evaluate(() => localStorage.getItem("gamesnews-lang")), "zh");

      assert.equal(page.url(), `${pagesBase}zh/`);
      // Reload stays Chinese because the URL, not browser storage, selects it.
      await page.reload();
      assert.equal(await page.evaluate(() => document.documentElement.dataset.lang), "zh");
      assert.equal(await page.locator("main h1").textContent(), "精选游戏动态");

      // A shared legacy URL converges to the canonical Chinese URL without losing the fragment.
      await page.goto(`${pagesBase}items/bi-1/?lang=zh#main`);
      await page.waitForURL(`${pagesBase}zh/items/bi-1/#main`);
      assert.match(await page.locator("main h1").textContent() ?? "", /黑夜君临/);
      // Opening the ordinary URL stays English even when the last page was Chinese.
      await page.goto(pagesBase);
      assert.equal(await page.evaluate(() => document.documentElement.dataset.lang), "en");
      assert.equal(await page.locator("main h1").textContent(), "Featured Gaming News");
      assert.equal(await page.evaluate(() => localStorage.getItem("gamesnews-lang")), "en");

      // Bilingual static search: EN keyword finds the item in EN mode; ?lang=zh renders ZH card.
      await page.goto(`${pagesBase}search/?q=Nightreign`);
      await page.locator('article[data-item-id="bi-1"]').waitFor();
      assert.match(await page.locator('article[data-item-id="bi-1"]').textContent() ?? "", /Nightreign/);
      await page.goto(`${pagesBase}search/?q=${encodeURIComponent("黑夜君临")}&lang=zh`);
      await page.locator('article[data-item-id="bi-1"]').waitFor();
      assert.match(await page.locator('article[data-item-id="bi-1"]').textContent() ?? "", /艾尔登法环：黑夜君临/);
    } finally {
      await context.close();
      await browser.close();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

test("Pages exports root custom domain https://gamesnews.top/ with CNAME, robots.txt, sitemap.xml, 10 RSS feeds, and root-safe Playwright E2E", async () => {
  const customRoot = "https://gamesnews.top/";
  const sidebarAndShell = `
    <aside><a href="/" aria-label="GAMESNEWS Home">Logo</a><nav aria-label="Primary navigation"><div><div>Content</div><div><a href="/"><span>Featured</span></a><a href="/all"><span>All News</span></a><a href="/hot"><span>Hot</span></a><a href="/daily"><span>Daily</span></a><a href="https://github.com/qwerwanghao/GAMESNEWS"><span>Source Repo</span></a><a href="https://example.org/"><span>External Home</span></a></div></div></nav>
      <div data-lang-switch="pill" role="radiogroup" aria-label="Language"><span aria-hidden="true"></span><button type="button" role="radio" data-lang-choice="en" aria-checked="true">EN</button><button type="button" role="radio" data-lang-choice="zh" aria-checked="false">中文</button></div>
      <div data-theme-switch="" role="radiogroup" aria-label="Appearance"><span aria-hidden="true"></span><button type="button" role="radio" data-theme-choice="dark" title="Dark"><span class="sr-only">Dark</span></button><button type="button" role="radio" data-theme-choice="system" title="Auto"><span class="sr-only">Auto</span></button><button type="button" role="radio" data-theme-choice="light" title="Light"><span class="sr-only">Light</span></button></div>
    </aside>`;
  const enMainHome = `<h1>Featured Gaming News</h1><a href="/items/bi-1">Elden Ring Nightreign Launches Co-op Update</a><a href="/topics/steam">Steam Topic</a><a href="/topics/secret-noindex">Hidden Topic</a><a href="/items/bi-1/original">Original Text</a>`;
  const zhMainHome = `<h1>精选游戏动态</h1><a href="/items/bi-1">《艾尔登法环：黑夜君临》多人合作更新上线</a><a href="/topics/steam">Steam 专题</a>`;
  const allEn = `<h1>All News</h1><nav aria-label="Filter"><a href="/all">All</a><a href="/all?category=releases">Releases</a></nav><a href="/all?channel=firstParty" data-official-toggle="">Official only</a><form role="search"><input id="site-search" name="q"></form><button type="button" aria-label="Filter">Filter</button><div data-feed-list="" class="transition-opacity"><section aria-label="2026-12-08"><div><h2>Dec 8</h2><span class="num">1</span></div><ol><li><article data-item-id="bi-1"><a href="/items/bi-1">Elden Ring Nightreign Launches Co-op Update</a></article></li></ol></section></div>`;
  const allZh = `<h1>全部游戏动态</h1><nav aria-label="筛选"><a href="/all">全部</a><a href="/all?category=releases">新作发售</a></nav><a href="/all?channel=firstParty" data-official-toggle="">只看官方</a><form role="search"><input id="site-search" name="q"></form><button type="button" aria-label="筛选">筛选</button><div data-feed-list="" class="transition-opacity"><section aria-label="2026-12-08"><div><h2>12月8日</h2><span class="num">1</span></div><ol><li><article data-item-id="bi-1"><a href="/items/bi-1">《艾尔登法环：黑夜君临》多人合作更新上线</a></article></li></ol></section></div>`;
  const releasesEn = `<h1>Releases</h1><nav aria-label="Filter"><a href="/all">All</a><a href="/all?category=releases">Releases</a></nav><a href="/all?channel=firstParty" data-official-toggle="">Official only</a><form role="search"><input id="site-search" name="q"></form><button type="button" aria-label="Filter">Filter</button><div data-feed-list="" class="transition-opacity"></div>`;
  const releasesZh = `<h1>新作发售</h1><nav aria-label="筛选"><a href="/all">全部</a><a href="/all?category=releases">新作发售</a></nav><a href="/all?channel=firstParty" data-official-toggle="">只看官方</a><form role="search"><input id="site-search" name="q"></form><button type="button" aria-label="筛选">筛选</button><div data-feed-list="" class="transition-opacity"></div>`;
  const feedPaths = [
    "feed.xml", "feed/all.xml", "feed/daily.xml", "feed/weekly.xml", "feed/monthly.xml",
    "feed/zh.xml", "feed/zh/all.xml", "feed/zh/daily.xml", "feed/zh/weekly.xml", "feed/zh/monthly.xml",
  ];
  const makeFeed = (self: string) => `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel><title>GAMESNEWS</title><link>http://127.0.0.1:3000/</link><atom:link href="http://127.0.0.1:3000/${self}" rel="self" type="application/rss+xml"/><item><title>Entry</title><link>http://127.0.0.1:3000/items/bi-1</link><guid>bi-1</guid><description>Summary</description></item></channel></rss>`;
  const date = "2026-12-08T10:00:00Z";
  const pool = [{
    id: "bi-1",
    title: "《艾尔登法环：黑夜君临》多人合作更新上线",
    titleEn: "Elden Ring Nightreign Launches Co-op Update",
    summary: "支持三人联机挑战新 Boss。",
    summaryEn: "Adds three-player co-op matchmaking and new bosses.",
    reason: "热门联机动作更新",
    reasonEn: "Major co-op mode update",
    sourceLanguage: "zh",
    category: "releases",
    tags: ["游戏发售", "Steam"],
    publishedAt: date,
    timelineAt: date,
    source: { name: "机核 GCORES" },
    selected: true,
    channel: "news",
  }];

  const directory = await mkdtemp(path.join(tmpdir(), "gamesnews-root-domain-pages-"));
  const output = path.join(directory, "snapshot");
  const server = createServer((req, res) => {
    const u = new URL(req.url!, "http://127.0.0.1");
    if (u.pathname === "/assets/site.css") { res.writeHead(200, { "content-type": "text/css" }).end("main { display: block; }"); return; }
    if (u.pathname === "/og/site.png") { res.writeHead(200, { "content-type": "image/png" }).end(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])); return; }
    if (u.pathname.startsWith("/feed")) {
      const f = feedPaths.find((p) => `/${p}` === u.pathname);
      if (f) res.writeHead(200, { "content-type": "application/rss+xml" }).end(makeFeed(f));
      else res.writeHead(404).end();
      return;
    }
    if (u.pathname.startsWith("/api/")) {
      const json = u.pathname === "/api/v1/items" ? { schemaVersion: 1, items: [] }
        : u.pathname === "/api/site/timeline" ? { cards: [], nextCursor: null, dayCounts: {}, filters: { category: null, channel: null, tag: null } }
        : u.pathname === "/api/site/pool" ? { pageCount: 2, items: pool }
        : u.pathname === "/api/site/hot" ? { entries: [] }
        : u.pathname === "/api/site/stats" ? { latest: [], sampleSources: [] }
        : {};
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(json));
      return;
    }
    const lang = u.searchParams.get("lang") === "zh" ? "zh" : "en";
    const category = u.searchParams.get("category");
    const body = u.pathname === "/" ? (lang === "zh" ? zhMainHome : enMainHome)
      : u.pathname === "/all" && category === "releases" ? (lang === "zh" ? releasesZh : releasesEn)
      : u.pathname === "/all" ? (lang === "zh" ? allZh : allEn)
      : u.pathname === "/topics/steam" ? `<h1>Steam Topic</h1><a href="/topics/steam/page/2">Page 2</a>`
      : u.pathname === "/topics/steam/page/2" ? `<h1>Steam Topic Page 2</h1>`
      : u.pathname === "/topics/secret-noindex" ? `<h1>Hidden Topic</h1>`
      : u.pathname === "/items/bi-1" ? (lang === "zh" ? "<h1>《艾尔登法环：黑夜君临》多人合作更新上线</h1>" : "<h1>Elden Ring Nightreign Launches Co-op Update</h1>")
      : u.pathname === "/items/bi-1/original" ? `<p>Original English body</p>`
      : `<h1>${u.pathname} (${lang})</h1>`;
    const robotsMeta = u.pathname === "/topics/secret-noindex" ? '<meta name="robots" content="noindex, follow">'
      : u.pathname === "/topics/steam" ? '<meta name="googlebot" content="noindex">' : "";
    res.writeHead(200, { "content-type": "text/html" }).end(
      `<!DOCTYPE html><html lang="${lang === "zh" ? "zh-CN" : "en"}"><head><meta charset="utf-8">${robotsMeta}<title>${lang === "zh" ? "GAMESNEWS 中文" : "GAMESNEWS English"}</title><link rel="canonical" href="http://127.0.0.1:3000${u.pathname}"><meta property="og:url" content="http://127.0.0.1:3000${u.pathname}"><meta property="og:image" content="http://127.0.0.1:3000/og/site.png"><meta name="twitter:image" content="http://127.0.0.1:3000/og/site.png"><link rel="stylesheet" href="/assets/site.css"><link rel="alternate" type="application/rss+xml" href="/feed.xml"><link rel="alternate" type="application/rss+xml" href="/feed/zh.xml"></head><body>${sidebarAndShell}<main id="main"><div><div data-feed-page="" class="pb-6">${body}<div data-feed-list="" class="transition-opacity"></div></div></div></main></body></html>`,
    );
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const src = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const child = spawn(process.execPath, ["scripts/export-pages.ts", "--source", src, "--url", customRoot, "--cname", "gamesnews.top", "--output", output], {
      env: { ...process.env, MEDIA_BASE_URL: "" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const status = await new Promise<number | null>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", resolve);
    });
    assert.equal(status, 0, `${stdout}\n${stderr}`);

    // 1) CNAME, robots.txt, sitemap.xml
    assert.equal(await readFile(path.join(output, "CNAME"), "utf8"), "gamesnews.top\n");
    const robots = await readFile(path.join(output, "robots.txt"), "utf8");
    assert.equal(robots, [
      "User-agent: *",
      "Allow: /",
      "Disallow: /search/",
      "Disallow: /starred/",
      "Disallow: /filtered/",
      "Disallow: /groups/",
      "Disallow: /report-data/",
      "",
      "Sitemap: https://gamesnews.top/sitemap.xml",
      "",
    ].join("\n"));

    const sitemapRaw = await readFile(path.join(output, "sitemap.xml"), "utf8");
    assert.doesNotMatch(sitemapRaw, /\/gamesnews-pages\/|localhost|127\.0\.0\.1/);
    const $sitemap = load(sitemapRaw, { xml: true });
    const locs = $sitemap("urlset > url > loc").toArray().map((el) => $sitemap(el).text());
    assert.equal(locs[0], customRoot);
    assert.ok(locs.includes(`${customRoot}all/`));
    assert.ok(locs.includes(`${customRoot}items/bi-1/`));
    assert.ok(locs.includes(`${customRoot}zh/items/bi-1/`));
    assert.ok(locs.includes(`${customRoot}zh/`));
    assert.ok(!locs.some((url) => url.startsWith(`${customRoot}zh/`) && /secret-noindex|search\//.test(url)));
    for (const locale of ["", "zh/"]) {
      assert.ok(!locs.includes(`${customRoot}${locale}topics/steam/`));
      const $topic = load(await readFile(path.join(output, locale, "topics/steam/index.html"), "utf8"));
      assert.equal($topic('meta[name="googlebot"]').attr("content"), "noindex");
    }
    for (const excluded of [
      `${customRoot}filtered/all/releases/`,
      `${customRoot}all/page/2/`,
      `${customRoot}search/`,
      `${customRoot}starred/`,
      `${customRoot}more/`,
      `${customRoot}topics/steam/page/2/`,
      `${customRoot}items/bi-1/original/`,
      `${customRoot}topics/secret-noindex/`,
    ]) {
      assert.ok(!locs.includes(excluded), `sitemap must exclude ${excluded}`);
    }

    // 2) Metadata & 10 RSS feeds
    const $home = load(await readFile(path.join(output, "index.html"), "utf8"));
    assert.equal($home('link[rel="canonical"]').attr("href"), customRoot);
    assert.equal($home('meta[property="og:url"]').attr("content"), customRoot);
    assert.equal($home('meta[property="og:image"]').attr("content"), `${customRoot}og/site.png`);
    assert.equal($home('meta[name="twitter:image"]').attr("content"), `${customRoot}og/site.png`);
    assert.equal($home(`meta[name="${SITE_ROOT_META}"]`).attr("content"), customRoot);

    for (const f of feedPaths) {
      const xml = await readFile(path.join(output, f), "utf8");
      const localized = /^feed\/zh(?:\.xml|\/)/.test(f) ? "zh/" : "";
      assert.ok(xml.includes(`<link>${customRoot}${localized}</link>`), `${f} channel link uses the correct language`);
      assert.ok(xml.includes(`href="${customRoot}${f}"`), `${f} atom:link uses root`);
      assert.ok(xml.includes(`<link>${customRoot}${localized}items/bi-1/</link>`), `${f} item link uses root`);
      assert.doesNotMatch(xml, /\/gamesnews-pages\/|qwerwanghao\.github\.io|localhost|127\.0\.0\.1/);
    }

    // 3) Playwright E2E at https://gamesnews.top/
    // The fixture uses a real domain. Chromium can reuse a speculative navigation
    // outside page.route, so only intercepted snapshot responses may be reachable.
    const browser = await chromium.launch({ headless: true, args: ["--host-resolver-rules=MAP * ~NOTFOUND"] });
    const context = await browser.newContext({ serviceWorkers: "block", offline: true });
    const documents: string[] = [];
    const notFound: string[] = [];
    const errors: string[] = [];
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(4000);
      page.on("pageerror", (err) => errors.push(err.message));
      page.on("console", (msg) => { if (msg.type() === "error") errors.push(msg.text()); });
      await page.route(`${customRoot}**`, async (route) => {
        const reqUrl = new URL(route.request().url());
        const rel = reqUrl.pathname.slice(1);
        if (route.request().isNavigationRequest()) documents.push(rel);
        const filePath = path.join(output, !rel || rel.endsWith("/") ? `${rel}index.html` : rel);
        const body = await readFile(filePath).catch(() => null);
        if (!body) {
          notFound.push(reqUrl.href);
          await route.fulfill({ status: 404 });
          return;
        }
        const contentType = filePath.endsWith(".html") ? "text/html"
          : filePath.endsWith(".js") ? "text/javascript"
          : filePath.endsWith(".json") ? "application/json"
          : filePath.endsWith(".css") ? "text/css"
          : filePath.endsWith(".svg") ? "image/svg+xml"
          : filePath.endsWith(".xml") ? "application/xml"
          : "application/octet-stream";
        await route.fulfill({ contentType, body });
      });

      await page.goto(customRoot);
      await page.locator("main h1").waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.dataset.lang), "en");
      assert.equal(await page.locator("main h1").textContent(), "Featured Gaming News");
      assert.equal(await page.locator(`aside nav a[href="${customRoot}all/"]`).first().textContent(), "All News");
      assert.equal(await page.locator('aside nav a[href="https://github.com/qwerwanghao/GAMESNEWS"]').textContent(), "Source Repo");
      assert.equal(await page.locator('aside nav a[href="https://example.org/"]').textContent(), "External Home");

      await page.locator('[data-lang-choice="zh"]').click();
      await page.waitForURL(`${customRoot}zh/`, { waitUntil: "load" });
      assert.equal(await page.evaluate(() => document.readyState), "complete");
      assert.ok(documents.includes("zh/"), "Chinese document came from the fixture");
      assert.equal(await page.evaluate(() => document.documentElement.dataset.lang), "zh");
      assert.equal(await page.locator("main h1").textContent(), "精选游戏动态");
      assert.equal(await page.locator(`aside nav a[href="${customRoot}zh/all/"]`).first().textContent(), "全部游戏动态");
      // External links inside <aside><nav> must never be overwritten by relativeSnapshotRoute at root "/"
      assert.equal(await page.locator('aside nav a[href="https://github.com/qwerwanghao/GAMESNEWS"]').textContent(), "Source Repo");
      assert.equal(await page.locator('aside nav a[href="https://example.org/"]').textContent(), "External Home");
      assert.equal(await page.evaluate(() => localStorage.getItem("gamesnews-lang")), "zh");

      await page.reload();
      assert.equal(await page.evaluate(() => document.documentElement.dataset.lang), "zh");
      assert.equal(await page.locator("main h1").textContent(), "精选游戏动态");

      await page.goto(`${customRoot}?lang=en`);
      assert.equal(await page.evaluate(() => document.documentElement.dataset.lang), "en");
      assert.equal(await page.locator("main h1").textContent(), "Featured Gaming News");

      await page.goto(`${customRoot}search/?q=Nightreign`);
      await page.locator('article[data-item-id="bi-1"]').waitFor();
      assert.match(await page.locator('article[data-item-id="bi-1"]').textContent() ?? "", /Nightreign/);

      await page.goto(`${customRoot}search/?q=${encodeURIComponent("黑夜君临")}&lang=zh`);
      await page.locator('article[data-item-id="bi-1"]').waitFor();
      assert.match(await page.locator('article[data-item-id="bi-1"]').textContent() ?? "", /艾尔登法环：黑夜君临/);

      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${customRoot}filtered/all/releases/?lang=en`);
      await page.getByRole("button", { name: "Filter" }).click();
      const official = page.getByRole("dialog").getByRole("link", { name: "Official only" });
      assert.equal(await official.getAttribute("href"), `${customRoot}search/?category=releases&channel=firstParty`);

      assert.deepEqual(notFound, [], `unexpected 404s: ${notFound.join(", ")}`);
      assert.deepEqual(errors, [], `unexpected browser errors: ${errors.join("; ")}`);
    } finally {
      await context.close();
      await browser.close();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

test("publish.sh preserves CNAME across publishes and retention, rejects invalid CNAME before git/docker, and omits CNAME on subpath rollback", { skip: spawnSync("python3", ["--version"]).error ? "python3 is required" : false }, async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "gamesnews-publish-cname-"));
  try {
    const remote = path.join(fixture, "remote.git");
    const seed = path.join(fixture, "seed");
    const homeDir = path.join(fixture, "home");
    const binDir = path.join(fixture, "bin");
    const callLog = path.join(fixture, "calls.log");
    const keyFile = path.join(fixture, "deploy.key");
    const hostsFile = path.join(fixture, "known_hosts");
    await mkdir(homeDir, { recursive: true });
    await mkdir(binDir, { recursive: true });
    await writeFile(keyFile, "dummy-key\n");
    await writeFile(hostsFile, "github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl\n");

    execFileSync("git", ["init", "--bare", "--initial-branch=main", remote]);
    execFileSync("git", ["-C", remote, "config", "uploadpack.allowFilter", "true"]);
    execFileSync("git", ["-C", remote, "config", "uploadpack.allowAnySHA1InWant", "true"]);
    execFileSync("git", ["clone", "--quiet", `file://${remote}`, seed]);
    execFileSync("git", ["-C", seed, "config", "user.name", "Test"]);
    execFileSync("git", ["-C", seed, "config", "user.email", "test@example.invalid"]);
    await mkdir(path.join(seed, "media"), { recursive: true });
    await writeFile(path.join(seed, "index.html"), "seed\n");
    await writeFile(path.join(seed, "media/old.webp"), "old-media");
    execFileSync("git", ["-C", seed, "add", "--all"]);
    execFileSync("git", ["-C", seed, "commit", "--quiet", "-m", "Seed"]);
    execFileSync("git", ["-C", seed, "push", "--quiet", "origin", "HEAD:refs/heads/main"]);

    const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    const gitWrapper = [
      "#!/usr/bin/env python3",
      "import os, subprocess, sys",
      `remote_url = "file://${remote}"`,
      `with open(${JSON.stringify(callLog)}, "a") as f: f.write("git " + " ".join(sys.argv[1:]) + "\\n")`,
      "args = [remote_url if a == 'ssh://git@github.com/qwerwanghao/gamesnews-pages.git' else a for a in sys.argv[1:]]",
      `sys.exit(subprocess.call([${JSON.stringify(realGit)}, *args]))`,
    ].join("\n") + "\n";
    await writeFile(path.join(binDir, "git"), gitWrapper);
    await chmod(path.join(binDir, "git"), 0o755);

    const dockerWrapper = [
      "#!/usr/bin/env python3",
      "import os, pathlib, sys",
      `with open(${JSON.stringify(callLog)}, "a") as f: f.write("docker " + " ".join(sys.argv[1:]) + "\\n")`,
      "args = sys.argv[1:]",
      "snapshot_dir = None",
      "cname = None",
      "for i, a in enumerate(args):",
      "    if a == '--mount' and i + 1 < len(args) and 'target=/snapshot' in args[i + 1]:",
      "        for part in args[i + 1].split(','):",
      "            if part.startswith('source='):",
      "                snapshot_dir = pathlib.Path(part.split('=', 1)[1])",
      "    elif a == '--cname' and i + 1 < len(args):",
      "        cname = args[i + 1]",
      "assert snapshot_dir is not None",
      "marker = os.environ.get('TEST_SNAPSHOT_BODY', 'snapshot-v1')",
      "(snapshot_dir / 'index.html').write_text(f'<html>{marker}</html>\\n')",
      "asset = os.environ.get('TEST_MEDIA_FILE', '')",
      "if asset:",
      "    (snapshot_dir / 'media').mkdir(exist_ok=True)",
      "    (snapshot_dir / 'media' / asset).write_text('media-bytes')",
      "if cname and os.environ.get('TEST_SKIP_CNAME') != '1':",
      "    (snapshot_dir / 'CNAME').write_text(f'{cname}\\n')",
    ].join("\n") + "\n";
    await writeFile(path.join(binDir, "docker"), dockerWrapper);
    await chmod(path.join(binDir, "docker"), 0o755);

    const curlWrapper = "#!/usr/bin/env bash\nif [[ $2 == --version ]]; then echo 'curl 8.0.0'; exit; fi\nprintf '{\"size\":1024}\\n200\\n\\n'\n";
    await writeFile(path.join(binDir, "curl"), curlWrapper);
    await chmod(path.join(binDir, "curl"), 0o755);

    const baseEnv = {
      ...process.env,
      HOME: homeDir,
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
      GAMESNEWS_PAGES_REPO: "qwerwanghao/gamesnews-pages",
      GAMESNEWS_PAGES_KEY: keyFile,
      GAMESNEWS_PAGES_KNOWN_HOSTS: hostsFile,
      GAMESNEWS_PAGES_AUTHOR_EMAIL: "test@example.invalid",
    };

    // 1) Mismatched / invalid GAMESNEWS_PAGES_CNAME must fail before calling git or docker
    for (const [badUrl, badCname] of [
      ["https://other.top/", "gamesnews.top"],
      ["https://gamesnews.top/gamesnews-pages/", "gamesnews.top"],
      ["https://gamesnews.top/", "https://gamesnews.top"],
      ["https://gamesnews.top/", "example.github.io"],
    ]) {
      await writeFile(callLog, "");
      const failRun = spawnSync("bash", ["deploy/pages/publish.sh"], {
        env: { ...baseEnv, GAMESNEWS_PAGES_URL: badUrl, GAMESNEWS_PAGES_CNAME: badCname },
        encoding: "utf8",
      });
      assert.notEqual(failRun.status, 0, `expected failure for url=${badUrl} cname=${badCname}`);
      assert.equal(await readFile(callLog, "utf8"), "", "must fail before invoking git or docker");
    }

    // 2) First custom-domain publish (with stub omitting CNAME to verify publish.sh fallback enforcement)
    const run1 = spawnSync("bash", ["deploy/pages/publish.sh"], {
      env: { ...baseEnv, GAMESNEWS_PAGES_URL: "https://gamesnews.top/", GAMESNEWS_PAGES_CNAME: "gamesnews.top", TEST_SNAPSHOT_BODY: "v1", TEST_MEDIA_FILE: "new.webp", TEST_SKIP_CNAME: "1" },
      encoding: "utf8",
    });
    assert.equal(run1.status, 0, `${run1.stdout}\n${run1.stderr}`);
    assert.equal(execFileSync("git", ["-C", remote, "show", "HEAD:CNAME"], { encoding: "utf8" }), "gamesnews.top\n");
    assert.equal(execFileSync("git", ["-C", remote, "show", "HEAD:media/old.webp"], { encoding: "utf8" }), "old-media");
    const tree1 = execFileSync("git", ["-C", remote, "rev-parse", "HEAD^{tree}"], { encoding: "utf8" }).trim();

    // 3) Identical no-op publish preserves CNAME and exits 0 cleanly
    const run2 = spawnSync("bash", ["deploy/pages/publish.sh"], {
      env: { ...baseEnv, GAMESNEWS_PAGES_URL: "https://gamesnews.top/", GAMESNEWS_PAGES_CNAME: "gamesnews.top", TEST_SNAPSHOT_BODY: "v1", TEST_MEDIA_FILE: "new.webp" },
      encoding: "utf8",
    });
    assert.equal(run2.status, 0, `${run2.stdout}\n${run2.stderr}`);
    assert.match(run2.stdout, /Pages snapshot is current/);
    assert.equal(execFileSync("git", ["-C", remote, "rev-parse", "HEAD^{tree}"], { encoding: "utf8" }).trim(), tree1);
    assert.equal(execFileSync("git", ["-C", remote, "show", "HEAD:CNAME"], { encoding: "utf8" }), "gamesnews.top\n");

    // 4) Updated publish with asset retention preserves CNAME and does not record CNAME in asset history
    const run3 = spawnSync("bash", ["deploy/pages/publish.sh"], {
      env: { ...baseEnv, GAMESNEWS_PAGES_URL: "https://gamesnews.top/", GAMESNEWS_PAGES_CNAME: "gamesnews.top", TEST_SNAPSHOT_BODY: "v2", TEST_MEDIA_FILE: "v2.webp" },
      encoding: "utf8",
    });
    assert.equal(run3.status, 0, `${run3.stdout}\n${run3.stderr}`);
    assert.equal(execFileSync("git", ["-C", remote, "show", "HEAD:CNAME"], { encoding: "utf8" }), "gamesnews.top\n");
    assert.equal(execFileSync("git", ["-C", remote, "show", "HEAD:media/new.webp"], { encoding: "utf8" }), "media-bytes");
    const history3 = JSON.parse(execFileSync("git", ["-C", remote, "show", "HEAD:.pages-asset-history.json"], { encoding: "utf8" })) as { current: string[]; retired: Record<string, number> };
    assert.ok(!history3.current.includes("CNAME") && !("CNAME" in history3.retired));

    // 5) Rollback to *.github.io subpath cleanly removes CNAME and retain-assets.py does not resurrect it
    const rollback = spawnSync("bash", ["deploy/pages/publish.sh"], {
      env: { ...baseEnv, GAMESNEWS_PAGES_URL: "https://example.github.io/gamesnews-pages/", GAMESNEWS_PAGES_CNAME: "", TEST_SNAPSHOT_BODY: "rollback", TEST_MEDIA_FILE: "v2.webp" },
      encoding: "utf8",
    });
    assert.equal(rollback.status, 0, `${rollback.stdout}\n${rollback.stderr}`);
    const lsCname = spawnSync("git", ["-C", remote, "cat-file", "-e", "HEAD:CNAME"], { encoding: "utf8" });
    assert.notEqual(lsCname.status, 0, "CNAME must not exist in remote HEAD after rollback to subpath");
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("repository preflight retries transient reads only, never trusts an unknown size or leaks a body", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "pages-size-"));
  try {
    const curl = path.join(dir, "curl");
    await writeFile(curl, `#!/bin/sh
if [ "$2" = "--version" ]; then echo 'curl 8.0.0'; exit; fi
[ "$2 $3" = "--proto =https" ] || exit 1
echo hit >> calls
line=$(head -1 responses)
sed -i '1d' responses
if [ "$line" = "timeout" ]; then exit 28; fi
# curl --write-out ends at the last header, with no extra newline.
case "$line" in *'|'*'|'*'|'*) ;; *) line="$line|" ;; esac
printf '%s' "$line" | tr '|' '\\n'
`, { mode: 0o755 });
    const ok = '{"size":123}|200|';
    const invoke = (pack: string) => spawnSync("python3", [path.resolve("deploy/pages/repository-size.py"), "example/test", pack], {
      cwd: dir, env: { PATH: dir + ":/usr/bin:/bin" }, encoding: "utf8",
    });
    await writeFile(path.join(dir, "responses"), ok + "\n");
    assert.notEqual(invoke("-1").status, 0);
    assert.equal(await readFile(path.join(dir, "responses"), "utf8"), ok + "\n");
    for (const [response, calls, success] of [
      ['{"size":123}|200||0', 1, true], ['{"size":4194304}|200||0', 1, false], ["private|403||0", 1, false],
      ["timeout", 2, true], ["timeout\ntimeout", 2, false],
      ["private|403|1|0", 1, false], ["private|503|3600", 1, false],
      ["private|503|", 2, true], ["private|403|1", 2, true], ["private|403|", 1, false],
      ["private|401|", 1, false], ["private|429|60", 1, false], ["private|502|\nprivate|502|", 2, false],
      ['{"size":true}|200|', 1, false], ["private|200|", 1, false], ['{"size":4194304}|200|', 1, false],
    ] as const) {
      await writeFile(path.join(dir, "responses"), response + "\n" + ok + "\n");
      await writeFile(path.join(dir, "calls"), "");
      const run = invoke("1");
      assert.equal(run.status === 0, success, run.stderr);
      assert.equal((await readFile(path.join(dir, "calls"), "utf8")).trim().split("\n").length, calls);
      assert.doesNotMatch(run.stderr + run.stdout, /private/);
      if (success) assert.equal(run.stdout.trim(), "123");
    }
    await writeFile(curl, "#!/bin/sh\necho 'curl 7.83.1'\n");
    assert.match(invoke("1").stderr, /requires curl/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("repository preflight authenticates with GITHUB_TOKEN through stdin only and stays anonymous without it", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "pages-auth-"));
  try {
    const curl = path.join(dir, "curl");
    await writeFile(curl, `#!/bin/sh
if [ "$2" = "--version" ]; then echo 'curl 8.0.0'; exit; fi
[ -z "\${GITHUB_TOKEN:-}" ] || exit 8
printf '%s\\n' "$@" > argv
has_config=0
prev=
for arg in "$@"; do
  if [ "$prev" = "--config" ]; then
    [ "$arg" = "-" ] || exit 9
    cat > config
    has_config=1
  fi
  prev=$arg
done
[ "$has_config" = 1 ] || : > config
printf '{"size":123}\\n200\\n\\n'
`, { mode: 0o755 });
    const invoke = (token?: string) => spawnSync("python3", [path.resolve("deploy/pages/repository-size.py"), "example/test", "1"], {
      cwd: dir, env: token === undefined ? { PATH: dir + ":/usr/bin:/bin" } : { PATH: dir + ":/usr/bin:/bin", GITHUB_TOKEN: token }, encoding: "utf8",
    });
    const token = "ghp_fixtureSecretToken123";
    let run = invoke(token);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.trim(), "123");
    const argv = await readFile(path.join(dir, "argv"), "utf8");
    assert.match(argv, /^--config$/m);
    assert.doesNotMatch(argv, new RegExp(token));
    assert.doesNotMatch(run.stdout + run.stderr, new RegExp(token));
    assert.match(await readFile(path.join(dir, "config"), "utf8"), new RegExp(`^header = "Authorization: Bearer ${token}"$`, "m"));

    for (const anonymous of [undefined, ""]) {
      run = invoke(anonymous);
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout.trim(), "123");
      assert.doesNotMatch(await readFile(path.join(dir, "argv"), "utf8"), /--config/);
      assert.equal(await readFile(path.join(dir, "config"), "utf8"), "");
    }

    const bad = 'ghp_bad"token\nx';
    run = invoke(bad);
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /Invalid GITHUB_TOKEN/);
    assert.doesNotMatch(run.stdout + run.stderr, /ghp_bad/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("Pages exports valid INDEXNOW_KEY file, omits it when unset, and rejects malformed keys", async () => {
  const key = "0123456789abcdef0123456789abcdef";
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    if (url.pathname === "/assets/site.css") { res.writeHead(200, { "content-type": "text/css" }).end("main { display: block; }"); return; }
    if (url.pathname === "/og/site.png") { res.writeHead(200, { "content-type": "image/png" }).end(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])); return; }
    if (url.pathname === "/api/v1/items") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ schemaVersion: 1, items: [] })); return; }
    if (url.pathname === "/api/site/timeline") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ cards: [], nextCursor: null, dayCounts: {}, filters: { category: null, channel: null, tag: null } })); return; }
    if (url.pathname === "/api/site/pool") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ pageCount: 1, items: [] })); return; }
    if (url.pathname === "/api/site/hot") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ entries: [] })); return; }
    if (url.pathname === "/api/site/stats") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ latest: [], sampleSources: [] })); return; }
    if (url.pathname.startsWith("/api/")) { res.writeHead(200, { "content-type": "application/json" }).end("{}"); return; }
    if (url.pathname.startsWith("/feed")) { res.writeHead(404).end(); return; }
    res.writeHead(200, { "content-type": "text/html" }).end(documentHtml("<h1>Home</h1>"));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const src = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const root = await mkdtemp(path.join(tmpdir(), "gamesnews-pages-indexnow-"));
  const runExport = async (name: string, indexNowEnv?: string) => {
    const output = path.join(root, name);
    const child = spawn(process.execPath, ["scripts/export-pages.ts", "--source", src, "--url", published, "--output", output], {
      env: { ...process.env, MEDIA_BASE_URL: "", ...(indexNowEnv === undefined ? { INDEXNOW_KEY: "" } : { INDEXNOW_KEY: indexNowEnv }) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const status = await new Promise<number | null>((resolve, reject) => { child.on("error", reject); child.on("close", resolve); });
    return { output, status, stdout, stderr };
  };
  try {
    const withoutKey = await runExport("unset");
    assert.equal(withoutKey.status, 0, withoutKey.stderr);
    const rootTxtUnset = (await readdir(withoutKey.output)).filter((name) => name.endsWith(".txt"));
    assert.deepEqual(rootTxtUnset, ["robots.txt"]);
    const unsetBudget = JSON.parse(withoutKey.stdout.match(/Pages budget (\{.*\})/)![1]!) as { fileBudget: { outputFiles: { staticAssets: number } } };

    const withKey = await runExport("set", key);
    assert.equal(withKey.status, 0, withKey.stderr);
    assert.equal(await readFile(path.join(withKey.output, `${key}.txt`), "utf8"), `${key}\n`);
    const setBudget = JSON.parse(withKey.stdout.match(/Pages budget (\{.*\})/)![1]!) as { fileBudget: { outputFiles: { staticAssets: number } } };
    assert.equal(setBudget.fileBudget.outputFiles.staticAssets, unsetBudget.fileBudget.outputFiles.staticAssets + 1);

    for (const [label, badKey] of [
      ["short", "0123456789abcdef"],
      ["upper", "0123456789ABCDEF0123456789abcdef"],
      ["space", ` ${key}`],
    ] as const) {
      const bad = await runExport(`bad-${label}`, badKey);
      assert.notEqual(bad.status, 0, `expected failure for ${label}`);
      assert.match(bad.stderr, /INDEXNOW_KEY/);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test("Pages preserves home webmaster verification meta tags and merges env fallbacks without overriding SSR tags", async () => {
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    if (url.pathname === "/assets/site.css") { res.writeHead(200, { "content-type": "text/css" }).end("main { display: block; }"); return; }
    if (url.pathname === "/og/site.png") { res.writeHead(200, { "content-type": "image/png" }).end(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])); return; }
    if (url.pathname === "/api/v1/items") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ schemaVersion: 1, items: [] })); return; }
    if (url.pathname === "/api/site/timeline") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ cards: [], nextCursor: null, dayCounts: {}, filters: { category: null, channel: null, tag: null } })); return; }
    if (url.pathname === "/api/site/pool") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ pageCount: 1, items: [] })); return; }
    if (url.pathname === "/api/site/hot") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ entries: [] })); return; }
    if (url.pathname === "/api/site/stats") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ latest: [], sampleSources: [] })); return; }
    if (url.pathname.startsWith("/api/")) { res.writeHead(200, { "content-type": "application/json" }).end("{}"); return; }
    if (url.pathname.startsWith("/feed")) { res.writeHead(404).end(); return; }
    const lang = url.searchParams.get("lang") === "zh" ? "zh" : "en";
    const verification = url.pathname === "/" ? '<meta name="baidu-site-verification" content="codeva-ssr-explicit">' : "";
    res.writeHead(200, { "content-type": "text/html" }).end(
      `<!DOCTYPE html><html lang="${lang === "zh" ? "zh-CN" : "en"}"><head><meta charset="utf-8"><title>GAMESNEWS</title>${verification}<link rel="canonical" href="http://127.0.0.1:3000${url.pathname}"><link rel="stylesheet" href="/assets/site.css"></head><body><main id="main"><h1>${url.pathname} (${lang})</h1></main></body></html>`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const src = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const root = await mkdtemp(path.join(tmpdir(), "gamesnews-pages-verify-meta-"));
  const output = path.join(root, "snapshot");
  try {
    const child = spawn(process.execPath, ["scripts/export-pages.ts", "--source", src, "--url", published, "--output", output], {
      env: {
        ...process.env,
        MEDIA_BASE_URL: "",
        BAIDU_SITE_VERIFICATION: "codeva-env-should-not-override",
        BING_SITE_VERIFICATION: "bing-env-code",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const status = await new Promise<number | null>((resolve, reject) => { child.on("error", reject); child.on("close", resolve); });
    assert.equal(status, 0, stderr);
    for (const rel of ["index.html", "zh/index.html"]) {
      const $ = load(await readFile(path.join(output, rel), "utf8"));
      assert.equal($('meta[name="baidu-site-verification"]').length, 1, rel);
      assert.equal($('meta[name="baidu-site-verification"]').attr("content"), "codeva-ssr-explicit", rel);
      assert.equal($('meta[name="msvalidate.01"]').attr("content"), "bing-env-code", rel);
    }
    const $all = load(await readFile(path.join(output, "all/index.html"), "utf8"));
    assert.equal($all('meta[name="baidu-site-verification"]').length, 0);
    assert.equal($all('meta[name="msvalidate.01"]').length, 0);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test("Pages external media mode writes zero files to snapshot media/, rewrites URLs, and ignores tiny --max-media-bytes", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "gamesnews-pages-ext-media-"));
  const output = path.join(root, "snapshot");
  const extDir = path.join(root, "external-media");
  const mediaRoot = "https://cdn.example.invalid/gamesnews/";
  const pngBytes = await sharp({ create: { width: 90, height: 60, channels: 3, background: { r: 20, g: 120, b: 220 } } }).png().toBuffer();
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    if (url.pathname === "/api/img-proxy") { res.writeHead(200, { "content-type": "image/png" }).end(Buffer.concat([pngBytes, Buffer.alloc(16_000)])); return; }
    if (url.pathname === "/assets/site.css") { res.writeHead(200, { "content-type": "text/css" }).end("main { display: block; }"); return; }
    if (url.pathname === "/og/site.png") { res.writeHead(200, { "content-type": "image/png" }).end(pngBytes); return; }
    if (url.pathname === "/api/v1/items") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ schemaVersion: 1, items: [] })); return; }
    if (url.pathname === "/api/site/timeline") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ cards: [], nextCursor: null, dayCounts: {}, filters: { category: null, channel: null, tag: null } })); return; }
    if (url.pathname === "/api/site/pool") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ pageCount: 1, items: [] })); return; }
    if (url.pathname === "/api/site/hot") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ entries: [] })); return; }
    if (url.pathname === "/api/site/stats") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ latest: [], sampleSources: [] })); return; }
    if (url.pathname.startsWith("/api/")) { res.writeHead(200, { "content-type": "application/json" }).end("{}"); return; }
    if (url.pathname.startsWith("/feed")) { res.writeHead(404).end(); return; }
    res.writeHead(200, { "content-type": "text/html" }).end(documentHtml(`<img src="${proxy("ext1")}" alt="ext">`));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const src = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    // Reject when MEDIA_BASE_URL equals --url (or is unset).
    const rejected = spawnSync(process.execPath, ["scripts/export-pages.ts", "--source", src, "--url", published, "--output", path.join(root, "bad-out"), "--external-media-dir", extDir], {
      env: { ...process.env, MEDIA_BASE_URL: "" },
      encoding: "utf8",
    });
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /distinct HTTPS URL/);

    const ok = spawn(process.execPath, [
      "scripts/export-pages.ts", "--source", src, "--url", published, "--output", output,
      "--external-media-dir", extDir, "--max-media-bytes", "1",
    ], {
      env: { ...process.env, MEDIA_BASE_URL: mediaRoot },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "", stderr = "";
    ok.stdout.on("data", (chunk) => { stdout += chunk; });
    ok.stderr.on("data", (chunk) => { stderr += chunk; });
    const status = await new Promise<number | null>((resolve, reject) => { ok.on("error", reject); ok.on("close", resolve); });
    assert.equal(status, 0, stderr);
    await assert.rejects(readdir(path.join(output, "media")), { code: "ENOENT" });
    const extFiles = await readdir(path.join(extDir, "media"));
    assert.equal(extFiles.length, 1);
    assert.match(extFiles[0]!, /^[a-f0-9]{64}\.png$/);
    const $ = load(await readFile(path.join(output, "index.html"), "utf8"));
    assert.equal($("img").attr("src"), `${mediaRoot}media/${extFiles[0]!}`);
    const budget = JSON.parse(stdout.match(/Pages budget (\{.*\})/)![1]!) as { mediaAllocated: number; fileBudget: { outputFiles: { media: number } }; externalMedia: { files: number } };
    assert.equal(budget.mediaAllocated, 0);
    assert.equal(budget.fileBudget.outputFiles.media, 0);
    assert.equal(budget.externalMedia.files, 1);

    // retain-assets.py handles an absent media/ directory cleanly.
    if (!spawnSync("python3", ["--version"]).error) {
      const prev = path.join(root, "previous");
      await mkdir(prev, { recursive: true });
      const retained = spawnSync("python3", [path.resolve("deploy/pages/retain-assets.py"), output, prev], { encoding: "utf8" });
      assert.equal(retained.status, 0, retained.stderr);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test("pages-media-sync uploads via HEAD 404 -> PUT 200, skips via manifest/HEAD 200, and fails closed on errors", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "gamesnews-media-sync-"));
  const mediaDir = path.join(root, "ext", "media");
  const manifestPath = path.join(root, "state", "manifest.json");
  await mkdir(mediaDir, { recursive: true });
  const pngA = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]);
  const webpB = Buffer.from("RIFFxxxxWEBP");
  await writeFile(path.join(mediaDir, "aaaa.png"), pngA);
  await writeFile(path.join(mediaDir, "bbbb.webp"), webpB);

  const stored = new Map<string, { body: Buffer; contentType: string; cacheControl: string; auth: string }>();
  const requests: Array<{ method: string; path: string }> = [];
  let failPutKey: string | null = null;
  let forceHeadStatus: number | null = null;
  let dropHead = false;
  let dropPutReply = false;
  const server = createServer((req, res) => {
    const reqPath = req.url ?? "/";
    requests.push({ method: req.method ?? "", path: reqPath });
    if (req.method === "HEAD") {
      if (dropHead) { dropHead = false; req.socket.destroy(); return; }
      if (forceHeadStatus !== null) { res.writeHead(forceHeadStatus).end(); return; }
      res.writeHead(stored.has(reqPath) ? 200 : 404).end();
      return;
    }
    if (req.method === "PUT") {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        if (failPutKey && reqPath.endsWith(failPutKey)) { res.writeHead(500).end("boom"); return; }
        stored.set(reqPath, {
          body: Buffer.concat(chunks),
          contentType: String(req.headers["content-type"] ?? ""),
          cacheControl: String(req.headers["cache-control"] ?? ""),
          auth: String(req.headers.authorization ?? ""),
        });
        if (dropPutReply) { dropPutReply = false; req.socket.destroy(); return; }
        res.writeHead(200).end();
      });
      return;
    }
    res.writeHead(405).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const syncEnv = {
    ...process.env,
    PAGES_MEDIA_STORE_SECRET_ID: "test-id",
    PAGES_MEDIA_STORE_SECRET_KEY: "test-secret",
    PAGES_MEDIA_STORE_BUCKET: "gamesnews-media",
    PAGES_MEDIA_STORE_REGION: "auto",
    PAGES_MEDIA_STORE_PATH_STYLE: "true",
    PAGES_MEDIA_STORE_PREFIX: "gamesnews",
  };
  const runSync = async (extraArgs: string[] = []) => {
    const child = spawn(process.execPath, [
      "scripts/pages-media-sync.ts", "--dir", path.join(root, "ext"), "--manifest", manifestPath, "--endpoint", endpoint, ...extraArgs,
    ], { env: syncEnv, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const status = await new Promise<number | null>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", resolve);
    });
    return { status, stdout, stderr };
  };
  try {
    // Dry run sends HEAD checks and writes neither objects nor manifest.
    const dry = await runSync(["--dry-run"]);
    assert.equal(dry.status, 0, dry.stderr);
    assert.equal(stored.size, 0);
    assert.deepEqual(requests.map((r) => r.method), ["HEAD", "HEAD"]);
    await assert.rejects(readFile(manifestPath), { code: "ENOENT" });

    // First real sync: HEAD 404 -> PUT 200 with SigV4, Content-Type, and immutable Cache-Control.
    requests.length = 0;
    const first = await runSync();
    assert.equal(first.status, 0, first.stderr);
    assert.deepEqual(requests.filter((r) => r.method === "PUT").map((r) => r.path).sort(), [
      "/gamesnews-media/gamesnews/media/aaaa.png",
      "/gamesnews-media/gamesnews/media/bbbb.webp",
    ]);
    assert.equal(stored.get("/gamesnews-media/gamesnews/media/aaaa.png")?.contentType, "image/png");
    assert.equal(stored.get("/gamesnews-media/gamesnews/media/bbbb.webp")?.contentType, "image/webp");
    assert.equal(stored.get("/gamesnews-media/gamesnews/media/aaaa.png")?.cacheControl, "public, max-age=31536000, immutable");
    assert.match(stored.get("/gamesnews-media/gamesnews/media/aaaa.png")?.auth ?? "", /^AWS4-HMAC-SHA256 /);

    // Second sync: skips via manifest without any HTTP request.
    requests.length = 0;
    const second = await runSync();
    assert.equal(second.status, 0, second.stderr);
    assert.equal(requests.length, 0);
    assert.match(second.stdout, /"skippedManifest":2/);

    // Fresh manifest: skips via HEAD 200 without re-uploading.
    await rm(manifestPath);
    requests.length = 0;
    const third = await runSync();
    assert.equal(third.status, 0, third.stderr);
    assert.deepEqual(requests.map((r) => r.method), ["HEAD", "HEAD"]);
    assert.match(third.stdout, /"skippedRemote":2/);

    for (const name of ["drop-head.png", "lost-put-reply.png"]) {
      await writeFile(path.join(mediaDir, name), pngA);
      dropHead = name === "drop-head.png";
      dropPutReply = !dropHead;
      requests.length = 0;
      const retried = await runSync();
      assert.equal(retried.status, 0, retried.stderr);
      assert.equal(requests.filter((r) => r.method === "PUT").length, 1, "recheck existence before resending an ambiguous PUT");
      assert.equal(requests.filter((r) => r.method === "HEAD").length, 2);
    }

    // PUT 500 exits non-zero (fail-closed).
    await writeFile(path.join(mediaDir, "cccc.png"), Buffer.concat([pngA, Buffer.from([2])]));
    failPutKey = "cccc.png";
    const failedPut = await runSync();
    assert.notEqual(failedPut.status, 0);
    assert.match(failedPut.stderr, /HTTP 500/);

    // HEAD 403 exits non-zero (fail-closed).
    failPutKey = null;
    requests.length = 0;
    forceHeadStatus = 403;
    const failedHead = await runSync();
    assert.notEqual(failedHead.status, 0);
    assert.match(failedHead.stderr, /HTTP 403/);
    assert.equal(requests.length, 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test("publish.sh runs external media export and sync before push and aborts push if sync fails", { skip: spawnSync("python3", ["--version"]).error ? "python3 is required" : false }, async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "gamesnews-publish-extmedia-"));
  try {
    const remote = path.join(fixture, "remote.git");
    const seed = path.join(fixture, "seed");
    const homeDir = path.join(fixture, "home");
    const binDir = path.join(fixture, "bin");
    const callLog = path.join(fixture, "calls.log");
    const keyFile = path.join(fixture, "deploy.key");
    const hostsFile = path.join(fixture, "known_hosts");
    await mkdir(homeDir, { recursive: true });
    await mkdir(binDir, { recursive: true });
    await writeFile(keyFile, "dummy-key\n");
    await writeFile(hostsFile, "github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl\n");

    execFileSync("git", ["init", "--bare", "--initial-branch=main", remote]);
    execFileSync("git", ["-C", remote, "config", "uploadpack.allowFilter", "true"]);
    execFileSync("git", ["-C", remote, "config", "uploadpack.allowAnySHA1InWant", "true"]);
    execFileSync("git", ["clone", "--quiet", `file://${remote}`, seed]);
    execFileSync("git", ["-C", seed, "config", "user.name", "Test"]);
    execFileSync("git", ["-C", seed, "config", "user.email", "test@example.invalid"]);
    await writeFile(path.join(seed, "index.html"), "seed\n");
    execFileSync("git", ["-C", seed, "add", "--all"]);
    execFileSync("git", ["-C", seed, "commit", "--quiet", "-m", "Seed"]);
    execFileSync("git", ["-C", seed, "push", "--quiet", "origin", "HEAD:refs/heads/main"]);
    const seedHead = execFileSync("git", ["-C", remote, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();

    const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    const gitWrapper = [
      "#!/usr/bin/env python3",
      "import subprocess, sys",
      `remote_url = "file://${remote}"`,
      `with open(${JSON.stringify(callLog)}, "a") as f: f.write("git " + " ".join(sys.argv[1:]) + "\\n")`,
      "args = [remote_url if a == 'ssh://git@github.com/qwerwanghao/gamesnews-pages.git' else a for a in sys.argv[1:]]",
      `sys.exit(subprocess.call([${JSON.stringify(realGit)}, *args]))`,
    ].join("\n") + "\n";
    await writeFile(path.join(binDir, "git"), gitWrapper, { mode: 0o755 });

    const dockerWrapper = [
      "#!/usr/bin/env python3",
      "import os, pathlib, sys",
      "args = sys.argv[1:]",
      `with open(${JSON.stringify(callLog)}, "a") as f: f.write("docker " + " ".join(args) + "\\n")`,
      "if 'scripts/export-pages.ts' in args:",
      "    assert '--external-media-dir' in args",
      "    for i, a in enumerate(args):",
      "        if a == '--mount' and i + 1 < len(args) and 'target=/snapshot' in args[i + 1]:",
      "            snap = pathlib.Path(args[i + 1].split('source=', 1)[1].split(',', 1)[0])",
      "            (snap / 'index.html').write_text('<html>ext</html>\\n')",
      "elif 'scripts/pages-media-sync.ts' in args:",
      "    if os.environ.get('TEST_SYNC_FAIL') == '1':",
      "        sys.stderr.write('sync failed\\n')",
      "        sys.exit(1)",
    ].join("\n") + "\n";
    await writeFile(path.join(binDir, "docker"), dockerWrapper, { mode: 0o755 });
    await writeFile(path.join(binDir, "curl"), "#!/usr/bin/env bash\nif [[ $2 == --version ]]; then echo 'curl 8.0.0'; exit; fi\nprintf '{\"size\":1024}\\n200\\n\\n'\n", { mode: 0o755 });

    const baseEnv = {
      ...process.env,
      HOME: homeDir,
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
      GAMESNEWS_PAGES_REPO: "qwerwanghao/gamesnews-pages",
      GAMESNEWS_PAGES_URL: "https://gamesnews.top/",
      GAMESNEWS_PAGES_CNAME: "gamesnews.top",
      GAMESNEWS_PAGES_KEY: keyFile,
      GAMESNEWS_PAGES_KNOWN_HOSTS: hostsFile,
      GAMESNEWS_PAGES_AUTHOR_EMAIL: "test@example.invalid",
      MEDIA_BASE_URL: "https://cdn.gamesnews.top/",
      PAGES_MEDIA_STORE_BUCKET: "gamesnews-media",
      INDEXNOW_KEY: "0123456789abcdef0123456789abcdef",
    };

    const failRun = spawnSync("bash", ["deploy/pages/publish.sh"], { env: { ...baseEnv, TEST_SYNC_FAIL: "1" }, encoding: "utf8" });
    assert.notEqual(failRun.status, 0);
    assert.equal(execFileSync("git", ["-C", remote, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(), seedHead, "remote HEAD must not move when sync fails");

    await writeFile(callLog, "");
    const okRun = spawnSync("bash", ["deploy/pages/publish.sh"], { env: baseEnv, encoding: "utf8" });
    assert.equal(okRun.status, 0, `${okRun.stdout}\n${okRun.stderr}`);
    const log = await readFile(callLog, "utf8");
    const syncIdx = log.indexOf("scripts/pages-media-sync.ts");
    const pushIdx = log.indexOf(" push ");
    assert.ok(log.includes("--env INDEXNOW_KEY"), "INDEXNOW_KEY forwarded to exporter");
    assert.ok(log.includes("--env BAIDU_SITE_VERIFICATION"), "BAIDU_SITE_VERIFICATION forwarded to exporter");
    assert.ok(log.includes("--env BING_SITE_VERIFICATION"), "BING_SITE_VERIFICATION forwarded to exporter");
    assert.ok(syncIdx > 0 && pushIdx > syncIdx, "media sync runs before git push");
    assert.notEqual(execFileSync("git", ["-C", remote, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(), seedHead);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("static.js filters /zh/games/ and /zh/releases/, translates Releases/Games sidebar labels, and leaves report 本期版面 untouched", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const published = "https://example.invalid/";

    // 1) /zh/daily/: sidebar Releases/Games translate to Chinese while <main> aside ("本期版面") stays intact.
    const dailyHtml = `<!doctype html>
<html lang="zh-CN" data-lang="zh" data-snapshot-locale="zh">
<head><meta charset="utf-8"><meta name="${SITE_ROOT_META}" content="${published}"></head>
<body>
  <aside class="w-60">
    <nav aria-label="Primary navigation">
      <a href="${published}daily/"><span>Daily</span></a>
      <a href="${published}releases/"><span>Releases</span></a>
      <a href="${published}games/"><span>Games</span></a>
    </nav>
  </aside>
  <main id="main">
    <aside>
      <nav aria-label="本期版面">
        <ol>
          <li><a href="#sec-1"><span>01</span><span>版本更新</span><span>3</span></a></li>
          <li><a href="#sec-2"><span>02</span><span>业界动态</span><span>2</span></a></li>
        </ol>
      </nav>
    </aside>
  </main>
</body>
</html>`;
    await page.route(`${published}**`, async (route) => {
      await route.fulfill({ contentType: "text/html", body: dailyHtml });
    });
    await page.goto(`${published}zh/daily/`);
    await page.addScriptTag({ path: "deploy/pages/static.js" });
    assert.equal(await page.locator('body > aside a[href$="releases/"] span').textContent(), "发售日历");
    assert.equal(await page.locator('body > aside a[href$="games/"] span').textContent(), "游戏库");
    assert.equal(await page.locator('main aside nav[aria-label="本期版面"] a[href="#sec-1"]').textContent(), "01版本更新3");
    assert.equal(await page.locator('main aside nav[aria-label="本期版面"] a[href="#sec-2"]').textContent(), "02业界动态2");

    // 2) /zh/games/: filter pill and search input toggle card visibility and empty state without reload.
    const gamesHtml = `<!doctype html>
<html lang="zh-CN" data-lang="zh" data-snapshot-locale="zh">
<head><meta charset="utf-8"><meta name="${SITE_ROOT_META}" content="${published}"></head>
<body>
  <main id="main">
    <div data-games-hub="">
      <div data-games-filters="">
        <div role="tablist">
          <button type="button" role="tab" data-tab-key="all" aria-selected="true" class="text-ink"><span class="absolute inset-0 rounded-full bg-surface"></span><span>全部 (3)</span></button>
          <button type="button" role="tab" data-tab-key="deals" aria-selected="false" class="text-ink-3 hover:text-ink"><span>喜加一·史低 (1)</span></button>
        </div>
      </div>
      <input type="search" data-games-search="">
      <div data-games-empty="" hidden>没有匹配的游戏</div>
      <ul data-games-list="">
        <li data-game-card="" data-game-flags="deals,rankings" data-game-search="漫威蜘蛛侠 marvels spider-man pc">Spider-Man</li>
        <li data-game-card="" data-game-flags="picks" data-game-search="艾尔登法环 elden ring pc">Elden Ring</li>
        <li data-game-card="" data-game-flags="releases" data-game-search="巫师 iv the witcher iv pc">Witcher IV</li>
      </ul>
    </div>
  </main>
</body>
</html>`;
    await page.unroute(`${published}**`);
    await page.route(`${published}**`, async (route) => {
      await route.fulfill({ contentType: "text/html", body: gamesHtml });
    });
    await page.goto(`${published}zh/games/`);
    await page.addScriptTag({ path: "deploy/pages/static.js" });
    await page.locator('[data-games-filters] button[data-tab-key="deals"]').click();
    await expect(page.locator("[data-game-card]:not([hidden])")).toHaveCount(1);
    await page.locator('[data-games-filters] button[data-tab-key="all"]').click();
    await expect(page.locator("[data-game-card]:not([hidden])")).toHaveCount(3);
    await page.locator("[data-games-search]").fill("蜘蛛侠");
    await expect(page.locator("[data-game-card]:not([hidden])")).toHaveCount(1);
    await page.locator("[data-games-search]").fill("不存在的游戏xyz");
    await expect(page.locator("[data-game-card]:not([hidden])")).toHaveCount(0);
    await expect(page.locator("[data-games-empty]")).toBeVisible();
    // NFKC fullwidth & Han/ASCII boundary splitting in static game-hub search.
    await page.locator("[data-games-search]").fill("ＭＡＲＶＥＬＳ");
    await expect(page.locator("[data-game-card]:not([hidden])")).toHaveCount(1);
    await page.locator("[data-games-search]").fill("艾尔登法环elden");
    await expect(page.locator("[data-game-card]:not([hidden])")).toHaveCount(1);

    // 3) /zh/releases/: platform button and bucket tab filter cards and update group counts.
    const releasesHtml = `<!doctype html>
<html lang="zh-CN" data-lang="zh" data-snapshot-locale="zh">
<head><meta charset="utf-8"><meta name="${SITE_ROOT_META}" content="${published}"></head>
<body>
  <main id="main">
    <div data-releases-calendar="">
      <div data-releases-buckets="">
        <div role="tablist">
          <button type="button" role="tab" data-tab-key="all" aria-selected="true" class="text-ink"><span class="absolute inset-0 rounded-full bg-surface"></span><span>全部 (3)</span></button>
          <button type="button" role="tab" data-tab-key="recent" aria-selected="false" class="text-ink-3 hover:text-ink"><span>近期发售 (1)</span></button>
        </div>
      </div>
      <nav data-releases-platforms="">
        <button type="button" data-release-platform="all" aria-pressed="true" class="border-accent bg-accent font-semibold text-accent-contrast">全部平台</button>
        <button type="button" data-release-platform="Switch" aria-pressed="false" class="border-line bg-surface text-ink-2">Switch</button>
      </nav>
      <div data-releases-empty="" hidden>空</div>
      <div data-releases-groups="">
        <section data-release-group="">
          <span data-release-group-count="">2 款</span>
          <ul>
            <li data-release-card="" data-release-bucket="upcoming" data-release-platforms="pc,playstation">PC/PS</li>
            <li data-release-card="" data-release-bucket="upcoming" data-release-platforms="nintendo switch">Switch Game</li>
          </ul>
        </section>
        <section data-release-group="">
          <span data-release-group-count="">1 款</span>
          <ul>
            <li data-release-card="" data-release-bucket="recent" data-release-platforms="pc">Recent PC</li>
          </ul>
        </section>
      </div>
    </div>
  </main>
</body>
</html>`;
    await page.unroute(`${published}**`);
    await page.route(`${published}**`, async (route) => {
      await route.fulfill({ contentType: "text/html", body: releasesHtml });
    });
    await page.goto(`${published}zh/releases/`);
    await page.addScriptTag({ path: "deploy/pages/static.js" });
    await page.locator('[data-release-platform="Switch"]').click();
    await expect(page.locator("[data-release-card]:not([hidden])")).toHaveCount(1);
    await expect(page.locator("[data-release-group]:not([hidden])")).toHaveCount(1);
    await expect(page.locator("[data-release-group]:not([hidden]) [data-release-group-count]")).toHaveText("1 款");
    await page.locator('[data-release-platform="all"]').click();
    await page.locator('[data-releases-buckets] button[data-tab-key="recent"]').click();
    await expect(page.locator("[data-release-card]:not([hidden])")).toHaveCount(1);
    await expect(page.locator("[data-release-group]:not([hidden]) [data-release-group-count]")).toHaveText("1 款");
  } finally {
    await browser.close();
  }
});

test("export-pages.ts normalizes EN/ZH JSON-LD entities & URLs safely, strips main/search LD, and skips missing/invalid zh LD", async () => {
  const siteBase = published.slice(0, -1);
  const subPublished = "https://example.invalid/sub/";
  const subBase = subPublished.slice(0, -1);
  const xssHeadlineEn = "English <!--<script>alert(1)</script>\u2028\u2029";
  const xssHeadlineZh = "中文标题 <!--<script>alert(1)</script>\u2028\u2029";
  const buildFixture = (base: string, useSubpaths: boolean) => ({
    enItemLd: JSON.stringify([
      {
        "@context": "https://schema.org",
        "@type": ["Organization"],
        "@id": "/#organization",
        name: "GAMESNEWS",
        url: "/",
        logo: { "@type": "ImageObject", url: `${base}/icon.png` },
      },
      {
        "@context": "https://schema.org",
        "@type": "NewsArticle",
        "@id": "http://127.0.0.1:3000/items/a1#article",
        url: useSubpaths ? "/sub/items/a1" : "http://127.0.0.1:3000/items/a1",
        isPartOf: { "@id": "/#website" },
        mainEntityOfPage: { "@type": "WebPage", "@id": "/items/a1" },
        isBasedOn: "https://external.example/news/1",
        headline: xssHeadlineEn,
      },
    ]),
    zhItemLd: JSON.stringify([
      {
        "@context": "https://schema.org",
        "@type": ["Organization"],
        "@id": `${base}/#organization`,
        name: "GAMESNEWS",
        url: base,
        logo: { "@type": "ImageObject", url: `${base}/icon.png` },
      },
      {
        "@context": "https://schema.org",
        "@type": "WebSite",
        "@id": `${base}/#website`,
        url: `${base}/`,
        publisher: { "@id": `${base}/#organization` },
      },
      {
        "@context": "https://schema.org",
        "@type": "Dataset",
        "@id": `${base}/#dataset`,
        url: base,
        distribution: [
          { "@type": "DataDownload", encodingFormat: "application/rss+xml", contentUrl: `${base}/feed.xml` },
          { "@type": "DataDownload", encodingFormat: "application/json", contentUrl: `${base}/api/v1/items` },
        ],
      },
      {
        "@context": "https://schema.org",
        "@type": "NewsArticle",
        "@id": useSubpaths ? "/sub/items/a1#article" : `${base}/items/a1#article`,
        url: "/items/a1",
        isPartOf: { "@id": `${base}/#website` },
        mainEntityOfPage: { "@type": "WebPage", "@id": "http://127.0.0.1:3000/items/a1" },
        isBasedOn: "https://external.example/news/1",
        sameAs: `${base}/items/a1`,
        headline: xssHeadlineZh,
      },
      {
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "首页", item: `${base}/` },
          { "@type": "ListItem", position: 2, name: "报道", item: "/items/a1" },
          { "@type": "ListItem", position: 3, name: "未配对", item: `${base}/items/unpaired` },
        ],
      },
    ]),
    allItemListLd: JSON.stringify({
      "@context": "https://schema.org",
      "@type": "ItemList",
      name: "All News",
      url: `${base}/all`,
    }),
  });
  let currentBase = siteBase;
  let currentSub = false;
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    if (url.pathname === "/assets/site.css") { res.writeHead(200, { "content-type": "text/css" }).end("main { display: block; }"); return; }
    if (url.pathname === "/og/site.png") { res.writeHead(200, { "content-type": "image/png" }).end(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])); return; }
    if (url.pathname === "/api/v1/items") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ schemaVersion: 1, items: [] })); return; }
    if (url.pathname === "/api/site/timeline") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ cards: [], nextCursor: null, dayCounts: {}, filters: { category: null, channel: null, tag: null } })); return; }
    if (url.pathname === "/api/site/pool") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        pageCount: 1,
        items: [
          {
            id: "a1",
            title: "游戏论坛独家",
            originalTitle: "遊戲論壇獨家",
            summary: "Summary",
            reason: null,
            category: "industry",
            tags: [],
            source: { name: "Source" },
            score: 80,
            selected: false,
            channel: "media",
            publishedAt: "2026-10-04T08:00:00.000Z",
            timelineAt: "2026-10-04T08:00:00.000Z",
            image: null,
          },
        ],
      }));
      return;
    }
    if (url.pathname === "/api/site/hot") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ entries: [] })); return; }
    if (url.pathname === "/api/site/stats") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ latest: [], sampleSources: [] })); return; }
    if (url.pathname.startsWith("/api/")) { res.writeHead(200, { "content-type": "application/json" }).end("{}"); return; }
    if (url.pathname.startsWith("/feed")) { res.writeHead(404).end(); return; }
    const { enItemLd, zhItemLd, allItemListLd } = buildFixture(currentBase, currentSub);
    const isZh = url.searchParams.get("lang") === "zh";
    let ldTags = "";
    let body = `<a href="/items/a1">A1</a><a href="/items/no-zh-ld">NoZh</a><a href="/items/bad-zh-ld">BadZh</a>`;
    if (url.pathname === "/all") {
      ldTags = `<script type="application/ld+json">${allItemListLd}</script>`;
      body = `<div data-feed-page="" class="pb-6"><div data-feed-list="" class="transition-opacity"></div><script type="application/ld+json">${allItemListLd}</script></div>`;
    } else if (url.pathname === "/items/a1") {
      ldTags = `<script type="application/ld+json">${(isZh ? zhItemLd : enItemLd).replace(/</g, "\\u003c")}</script>`;
      body = `<h1>${isZh ? "中文" : "EN"}</h1><script type="application/ld+json">{"@type":"Thing","name":"main-ld-must-be-stripped"}</script>`;
    } else if (url.pathname === "/items/no-zh-ld") {
      ldTags = isZh ? "" : `<script type="application/ld+json">${enItemLd}</script>`;
      body = `<h1>${isZh ? "中文无LD" : "EN with LD"}</h1>`;
    } else if (url.pathname === "/items/bad-zh-ld") {
      ldTags = isZh ? `<script type="application/ld+json">{bad json</script>` : `<script type="application/ld+json">${enItemLd}</script>`;
      body = `<h1>${isZh ? "中文坏LD" : "EN bad LD"}</h1>`;
    }
    res.writeHead(200, { "content-type": "text/html" }).end(
      `<!DOCTYPE html><html lang="${isZh ? "zh-CN" : "en"}"><head><meta charset="utf-8"><title>GAMESNEWS</title><meta name="description" content="desc">${ldTags}<link rel="canonical" href="http://127.0.0.1:3000${url.pathname}"><link rel="stylesheet" href="/assets/site.css"></head><body><main id="main">${body}</main></body></html>`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const src = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const root = await mkdtemp(path.join(tmpdir(), "gamesnews-pages-jsonld-"));
  const output = path.join(root, "snapshot");
  const subOutput = path.join(root, "sub-snapshot");
  const runExport = async (targetUrl: string, targetDir: string) => {
    const child = spawn(process.execPath, ["scripts/export-pages.ts", "--source", src, "--url", targetUrl, "--output", targetDir], {
      env: { ...process.env, MEDIA_BASE_URL: "" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const status = await new Promise<number | null>((resolve, reject) => { child.on("error", reject); child.on("close", resolve); });
    assert.equal(status, 0, stderr);
  };
  try {
    await runExport(published, output);

    const $zhA1 = load(await readFile(path.join(output, "zh/items/a1/index.html"), "utf8"));
    assert.equal($zhA1('main script[type="application/ld+json"]').length, 0, "zh main LD must be stripped");
    const zhScripts = $zhA1('head script[type="application/ld+json"]').toArray();
    assert.equal(zhScripts.length, 1);
    const rawZhLd = $zhA1(zhScripts[0]!).html()!;
    assert.ok(!rawZhLd.includes("<"), "raw zh JSON-LD script must contain zero literal '<'");
    assert.ok(!rawZhLd.includes("\u2028") && !rawZhLd.includes("\u2029"), "raw zh JSON-LD script must escape U+2028/U+2029");
    const parsedZh = JSON.parse(rawZhLd) as Array<Record<string, any>>;
    assert.equal(parsedZh[0]!["@id"], `${published}#organization`);
    assert.equal(parsedZh[0]!.url, published);
    assert.equal(parsedZh[0]!.logo.url, `${siteBase}/icon.png`);
    assert.equal(parsedZh[1]!["@id"], `${published}#website`);
    assert.equal(parsedZh[1]!.url, `${published}zh/`);
    assert.equal(parsedZh[1]!.publisher["@id"], `${published}#organization`);
    assert.equal(parsedZh[2]!["@id"], `${published}#dataset`);
    assert.equal(parsedZh[2]!.distribution[0].contentUrl, `${siteBase}/feed.xml`);
    assert.equal(parsedZh[2]!.distribution[1].contentUrl, `${siteBase}/api/v1/items`);
    assert.equal(parsedZh[3]!["@id"], `${published}zh/items/a1/#article`);
    assert.equal(parsedZh[3]!.url, `${published}zh/items/a1/`);
    assert.equal(parsedZh[3]!.isPartOf["@id"], `${published}#website`);
    assert.equal(parsedZh[3]!.mainEntityOfPage["@id"], `${published}zh/items/a1/`);
    assert.equal(parsedZh[3]!.isBasedOn, "https://external.example/news/1");
    assert.equal(parsedZh[3]!.sameAs, `${siteBase}/items/a1`);
    assert.equal(parsedZh[3]!.headline, xssHeadlineZh);
    assert.deepEqual(parsedZh[4]!.itemListElement.map((el: { item: string }) => el.item), [
      `${published}zh/`,
      `${published}zh/items/a1/`,
      `${siteBase}/items/unpaired`,
    ]);

    const $enA1 = load(await readFile(path.join(output, "items/a1/index.html"), "utf8"));
    assert.equal($enA1('main script[type="application/ld+json"]').length, 0, "en main LD must be stripped");
    const rawEnLd = $enA1('head script[type="application/ld+json"]').html()!;
    assert.ok(!rawEnLd.includes("<"), "raw en JSON-LD script must contain zero literal '<'");
    assert.ok(!rawEnLd.includes("\u2028") && !rawEnLd.includes("\u2029"), "raw en JSON-LD script must escape U+2028/U+2029");
    const parsedEn = JSON.parse(rawEnLd) as Array<Record<string, any>>;
    assert.equal(parsedEn[0]!["@id"], `${published}#organization`);
    assert.equal(parsedEn[0]!.url, published);
    assert.equal(parsedEn[1]!["@id"], `${published}items/a1/#article`);
    assert.equal(parsedEn[1]!.url, `${published}items/a1/`);
    assert.equal(parsedEn[1]!.mainEntityOfPage["@id"], `${published}items/a1/`);
    assert.equal(parsedEn[1]!.isPartOf["@id"], `${published}#website`);
    assert.equal(parsedEn[1]!.headline, xssHeadlineEn);

    const $noZhLd = load(await readFile(path.join(output, "zh/items/no-zh-ld/index.html"), "utf8"));
    assert.equal($noZhLd('head script[type="application/ld+json"]').length, 0, "zh page without LD must not inherit EN LD");

    const $badZhLd = load(await readFile(path.join(output, "zh/items/bad-zh-ld/index.html"), "utf8"));
    assert.equal($badZhLd('head script[type="application/ld+json"]').length, 0, "invalid zh LD must be skipped safely");

    const $search = load(await readFile(path.join(output, "search/index.html"), "utf8"));
    assert.equal($search('script[type="application/ld+json"]').length, 0, "search page must not retain head or main JSON-LD");

    const searchIndex = JSON.parse(await readFile(path.join(output, "search-index.json"), "utf8")) as Array<{ id: string; originalTitle?: string; searchAlias?: string }>;
    const indexedA1 = searchIndex.find((item) => item.id === "a1");
    assert.equal(indexedA1?.originalTitle, "遊戲論壇獨家");
    assert.equal(indexedA1?.searchAlias, "游戏论坛独家");

    // Verify relative URLs (/items/a1 and /sub/items/a1) under a subpath deployment.
    currentBase = subBase;
    currentSub = true;
    await runExport(subPublished, subOutput);
    const $subEn = load(await readFile(path.join(subOutput, "items/a1/index.html"), "utf8"));
    const parsedSubEn = JSON.parse($subEn('head script[type="application/ld+json"]').html()!) as Array<Record<string, any>>;
    assert.equal(parsedSubEn[0]!["@id"], `${subPublished}#organization`);
    assert.equal(parsedSubEn[0]!.url, subPublished);
    assert.equal(parsedSubEn[1]!.url, `${subPublished}items/a1/`);
    assert.equal(parsedSubEn[1]!.mainEntityOfPage["@id"], `${subPublished}items/a1/`);
    assert.equal(parsedSubEn[1]!["@id"], `${subPublished}items/a1/#article`);

    const $subZh = load(await readFile(path.join(subOutput, "zh/items/a1/index.html"), "utf8"));
    const parsedSubZh = JSON.parse($subZh('head script[type="application/ld+json"]').html()!) as Array<Record<string, any>>;
    assert.equal(parsedSubZh[0]!["@id"], `${subPublished}#organization`);
    assert.equal(parsedSubZh[0]!.url, subPublished);
    assert.equal(parsedSubZh[1]!["@id"], `${subPublished}#website`);
    assert.equal(parsedSubZh[1]!.publisher["@id"], `${subPublished}#organization`);
    assert.equal(parsedSubZh[3]!["@id"], `${subPublished}zh/items/a1/#article`);
    assert.equal(parsedSubZh[3]!.url, `${subPublished}zh/items/a1/`);
    assert.equal(parsedSubZh[3]!.isPartOf["@id"], `${subPublished}#website`);
    assert.equal(parsedSubZh[3]!.mainEntityOfPage["@id"], `${subPublished}zh/items/a1/`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test("static.js keeps Unread only visible on phones from renderTimelineSection without collapsing the day", async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    const published = "https://example.invalid/";
    await page.addInitScript(() => {
      try { localStorage.setItem("gamesnews.read.v1", JSON.stringify(["read-1"])); } catch { /* ignore */ }
    });
    const baseCss = `
      .hidden { display: none; }
      .flex { display: flex; }
      [hidden] { display: none !important; }
      @media (min-width: 1024px) {
        .lg\\:flex { display: flex; }
        .lg\\:hidden { display: none; }
      }
    `;
    for (const [lang, label] of [["en", "Unread only"], ["zh", "只看未读"]] as const) {
      const rendered = load(renderTimelineSection("2026-10-04", "2026-10-04", 2, true, lang), {}, false);
      rendered("ol").append(
        '<li><article data-item-id="read-1"><h2>Read story</h2></article></li>',
        '<li><article data-item-id="unread-2"><h2>Unread story</h2></article></li>',
      );
      const html = `<!doctype html>
<html lang="${lang === "zh" ? "zh-CN" : "en"}" data-lang="${lang}" data-snapshot-locale="${lang}">
<head><meta charset="utf-8"><meta name="${SITE_ROOT_META}" content="${published}"><style>${baseCss}</style></head>
<body><main id="main">${rendered.html()}</main></body>
</html>`;
      await page.unroute(`${published}**`).catch(() => {});
      await page.route(`${published}**`, async (route) => {
        await route.fulfill({ contentType: "text/html", body: html });
      });
      await page.goto(`${published}${lang === "zh" ? "zh/" : ""}`);
      await page.addScriptTag({ path: "deploy/pages/static.js" });

      const toggle = page.getByRole("button", { name: label }).filter({ visible: true });
      await expect(toggle).toHaveCount(1);
      await expect(toggle).toHaveAttribute("aria-pressed", "false");
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator('article[data-item-id="read-1"]')).toBeHidden();
      await expect(page.locator('article[data-item-id="unread-2"]')).toBeVisible();
      const fold = page.locator("section[aria-label='2026-10-04'] > div").first().locator("button[aria-expanded]").filter({ visible: true });
      await expect(fold).toHaveAttribute("aria-expanded", "true");
    }
    await context.close();
  } finally {
    await browser.close();
  }
});

test("static.js reveals sticky PhoneBar title after desktop-to-mobile resize, supports scroll fallback, syncs initial counts, and rebinds after lang swap", async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const published = "https://example.invalid/";
    const css = `
      :root { --bar-h: 48px; }
      body { margin: 0; }
      .sticky { position: sticky; top: 0; }
      .opacity-0 { opacity: 0; }
      .opacity-100 { opacity: 1; }
      @media (min-width: 1024px) {
        .lg\\:hidden { display: none; }
      }
      [hidden] { display: none !important; }
    `;
    const phoneBarHtml = (title: string, releasesCount: number, withLangSwitch = false) => `
      ${withLangSwitch ? '<button type="button" data-lang-choice="zh">中文</button>' : ""}
      <header data-phone-bar="" class="sticky top-0 z-40 lg:hidden">
        <div class="grid items-center">
          <div><button type="button" data-phone-back="">Back</button></div>
          <div class="flex min-w-0 justify-center max-w-[calc(100vw-184px)]" style="max-width: 0">
            <span aria-hidden="true" class="truncate text-[15.5px] font-semibold text-ink translate-y-1 opacity-0">${title}</span>
          </div>
          <div></div>
        </div>
      </header>
      <div class="pb-3 pt-0.5"><h1 data-page-title="" style="margin: 16px 0; height: 40px;">${title}</h1></div>
      <div data-releases-calendar="">
        <div data-releases-buckets=""><div role="tablist">
          <button type="button" role="tab" data-tab-key="all" aria-selected="true" class="text-ink"><span class="absolute rounded-full bg-surface"></span><span>All</span></button>
          <button type="button" role="tab" data-tab-key="recent" aria-selected="false" class="text-ink-3 hover:text-ink"><span>Recent</span></button>
        </div></div>
        <button type="button" data-release-platform="all" aria-pressed="false">All</button>
        <button type="button" data-release-platform="Switch" aria-pressed="true">Switch</button>
        <div data-releases-empty="" hidden>Empty</div>
        <div data-releases-groups="">
          <section data-release-group="">
            <span data-release-group-count="">99 titles</span>
            <ul>
              <li data-release-card="" data-release-bucket="upcoming" data-release-platforms="nintendo switch">Switch Only</li>
              ${releasesCount > 1 ? '<li data-release-card="" data-release-bucket="upcoming" data-release-platforms="nintendo switch">Switch Two</li>' : ""}
              <li data-release-card="" data-release-bucket="upcoming" data-release-platforms="pc">PC Only</li>
            </ul>
          </section>
        </div>
      </div>
      <div style="height: 1600px;"></div>
    `;
    const html = `<!doctype html>
<html lang="en" data-lang="en">
<head><meta charset="utf-8"><meta name="${SITE_ROOT_META}" content="${published}"><style>${css}</style></head>
<body>
  <main id="main">${phoneBarHtml("Releases", 1, true)}</main>
  <template id="snapshot-lang-zh" data-title="发售日历">${phoneBarHtml("发售日历", 2)}</template>
</body>
</html>`;
    await page.route(`${published}**`, async (route) => {
      await route.fulfill({ contentType: "text/html", body: html });
    });
    await page.goto(`${published}releases/`);
    await page.addScriptTag({ path: "deploy/pages/static.js" });

    // Initial apply() ran on load and formatted singular English count as "1 title".
    await expect(page.locator("[data-release-group-count]")).toHaveText("1 title");
    // Desktop header is hidden; resizing down to mobile must bind without locking it to shown.
    await page.setViewportSize({ width: 390, height: 844 });

    const barTitle = page.locator("header[data-phone-bar] div.justify-center > span");
    await expect(barTitle).toHaveAttribute("aria-hidden", "true");
    await expect(barTitle).toHaveCSS("opacity", "0");

    await page.evaluate(() => window.scrollTo(0, 300));
    await expect(barTitle).toHaveAttribute("aria-hidden", "false");
    await expect(barTitle).toHaveCSS("opacity", "1");

    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(barTitle).toHaveAttribute("aria-hidden", "true");
    await expect(barTitle).toHaveCSS("opacity", "0");

    // Switch back to desktop and down to mobile again to verify watcher re-attaches.
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => window.scrollTo(0, 300));
    await expect(barTitle).toHaveAttribute("aria-hidden", "false");
    await expect(barTitle).toHaveCSS("opacity", "1");
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(barTitle).toHaveAttribute("aria-hidden", "true");
    await expect(barTitle).toHaveCSS("opacity", "0");

    // Switch language (replaces <main> with zh template) and verify WeakSet rebinds both PhoneBar and ReleasesCalendar.
    await page.getByRole("button", { name: "中文" }).click();
    await expect(page.locator("[data-release-group-count]")).toHaveText("2 款");
    await page.locator('[data-release-platform="all"]').click();
    await expect(page.locator("[data-release-group-count]")).toHaveText("3 款");
    await page.evaluate(() => window.scrollTo(0, 300));
    await expect(page.locator("header[data-phone-bar] div.justify-center > span")).toHaveAttribute("aria-hidden", "false");
    await expect(page.locator("header[data-phone-bar] div.justify-center > span")).toHaveCSS("opacity", "1");
    await expect(page.locator("header[data-phone-bar] div.justify-center > span")).toHaveText("发售日历");

    // Fallback scroll listener works when IntersectionObserver is unavailable.
    const fallbackCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const fallbackPage = await fallbackCtx.newPage();
    await fallbackPage.addInitScript(() => {
      // @ts-expect-error test override
      delete window.IntersectionObserver;
    });
    await fallbackPage.route(`${published}**`, async (route) => {
      await route.fulfill({ contentType: "text/html", body: html });
    });
    await fallbackPage.goto(`${published}releases/`);
    await fallbackPage.addScriptTag({ path: "deploy/pages/static.js" });
    await fallbackPage.setViewportSize({ width: 390, height: 844 });
    const fbTitle = fallbackPage.locator("header[data-phone-bar] div.justify-center > span");
    await expect(fbTitle).toHaveAttribute("aria-hidden", "true");
    await expect(fbTitle).toHaveCSS("opacity", "0");
    await fallbackPage.evaluate(() => window.scrollTo(0, 300));
    await expect(fbTitle).toHaveAttribute("aria-hidden", "false");
    await expect(fbTitle).toHaveCSS("opacity", "1");
    await fallbackPage.evaluate(() => window.scrollTo(0, 0));
    await expect(fbTitle).toHaveAttribute("aria-hidden", "true");
    await expect(fbTitle).toHaveCSS("opacity", "0");
    await fallbackCtx.close();

    // Static /search/ uses #site-search (primary flow), normalizes NFKC, splits Han/ASCII boundaries, and matches originalTitle + searchAlias.
    const searchPage = await browser.newPage();
    const searchItems = [
      {
        id: "s1",
        title: "快讯",
        originalTitle: "遊戲論壇獨家",
        searchAlias: "游戏论坛独家",
        summary: "Summary",
        source: "Source",
        category: "industry",
        tags: [],
        tagsEn: [],
        channel: "media",
        selected: false,
        day: "2026-10-04",
        available: true,
      },
      {
        id: "s2",
        title: "多模态RAG游戏公告",
        summary: "Summary",
        source: "Source",
        category: "industry",
        tags: [],
        tagsEn: [],
        channel: "media",
        selected: false,
        day: "2026-10-04",
        available: true,
      },
    ];
    const searchHtml = `<!doctype html>
<html lang="zh-CN" data-lang="zh" data-snapshot-locale="zh">
<head><meta charset="utf-8"><meta name="${SITE_ROOT_META}" content="${published}"></head>
<body data-snapshot-view="search"><main id="main"><div data-feed-page=""><form role="search"><input id="site-search" type="search" name="q"></form><p data-search-status=""></p><div data-search-results=""></div></div></main></body>
</html>`;
    await searchPage.route(`${published}**`, async (route) => {
      const target = route.request().url();
      if (target.endsWith("search-index.json")) await route.fulfill({ json: searchItems });
      else if (target.endsWith("search-feed.json")) await route.fulfill({ json: { cards: {}, days: {}, groups: {} } });
      else await route.fulfill({ contentType: "text/html", body: searchHtml });
    });
    await searchPage.goto(`${published}zh/search/?q=${encodeURIComponent("遊戲論壇")}`);
    await searchPage.addScriptTag({ path: "deploy/pages/static.js" });
    await expect(searchPage.locator("#site-search")).toHaveAttribute("data-snapshot-search-bound", "1");
    await expect(searchPage.locator('[data-search-results] article[data-item-id="s1"]')).toBeVisible();
    await expect(searchPage.locator('[data-search-results]')).toContainText("快讯");
    await expect(searchPage.locator('[data-search-results] article[data-item-id="s2"]')).toHaveCount(0);
    await searchPage.locator("#site-search").fill("游戏论坛");
    await expect(searchPage.locator('[data-search-results] article[data-item-id="s1"]')).toBeVisible();
    await expect(searchPage.locator('[data-search-results] article[data-item-id="s2"]')).toHaveCount(0);
    await searchPage.locator("#site-search").fill("多模态 ＲＡＧ");
    await expect(searchPage.locator('[data-search-results] article[data-item-id="s2"]')).toBeVisible();
    await expect(searchPage.locator('[data-search-results] article[data-item-id="s1"]')).toHaveCount(0);
    await searchPage.locator("#site-search").fill("完全不匹配zzz");
    await expect(searchPage.locator('[data-search-results] article')).toHaveCount(0);
    await searchPage.close();
    await context.close();
  } finally {
    await browser.close();
  }
});

test("export-pages.ts maps default local SITE_URL JSON-LD assets, filters unexported distribution endpoints, handles subpath local routes, and falls back unpaired zh routes to EN", async () => {
  const localSite = "http://127.0.0.1:3000";
  const subPublished = "https://example.invalid/sub/";
  const feedXml = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel><title>GAMESNEWS</title><link>${localSite}/</link><atom:link href="${localSite}/feed.xml" rel="self" type="application/rss+xml"/></channel></rss>`;
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    if (url.pathname === "/assets/site.css") { res.writeHead(200, { "content-type": "text/css" }).end("main { display: block; }"); return; }
    if (url.pathname === "/og/site.png" || url.pathname === "/icon.png") {
      res.writeHead(200, { "content-type": "image/png" }).end(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      return;
    }
    if (url.pathname === "/feed.xml") { res.writeHead(200, { "content-type": "application/rss+xml" }).end(feedXml); return; }
    if (url.pathname.startsWith("/feed")) { res.writeHead(404).end(); return; }
    if (url.pathname === "/api/v1/items") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ schemaVersion: 1, items: [] })); return; }
    if (url.pathname === "/api/site/timeline") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ cards: [], nextCursor: null, dayCounts: {}, filters: { category: null, channel: null, tag: null } })); return; }
    if (url.pathname === "/api/site/pool") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ pageCount: 1, items: [] })); return; }
    if (url.pathname === "/api/site/hot") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ entries: [] })); return; }
    if (url.pathname === "/api/site/stats") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ latest: [], sampleSources: [] })); return; }
    if (url.pathname.startsWith("/api/")) { res.writeHead(200, { "content-type": "application/json" }).end("{}"); return; }
    const isZh = url.searchParams.get("lang") === "zh";
    if (url.pathname === "/items/en-only" && isZh) {
      // Return EN lang so en-only stays unpaired in zh while remaining in knownRoutes.
      res.writeHead(200, { "content-type": "text/html" }).end(
        `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>GAMESNEWS</title><link rel="stylesheet" href="/assets/site.css"></head><body><main id="main"><h1>EN Only</h1></main></body></html>`,
      );
      return;
    }
    let ldTags = "";
    if (url.pathname === "/items/a1") {
      const ld = JSON.stringify([
        {
          "@context": "https://schema.org",
          "@type": "Organization",
          "@id": `${localSite}/#organization`,
          name: "GAMESNEWS",
          url: localSite,
          logo: `${localSite}/icon.png`,
          image: { "@type": "ImageObject", url: `${localSite}/icon.png` },
        },
        {
          "@context": "https://schema.org",
          "@type": "Dataset",
          "@id": `${localSite}/#dataset`,
          url: `${localSite}/`,
          distribution: [
            { "@type": "DataDownload", encodingFormat: "application/rss+xml", contentUrl: `${localSite}/feed.xml` },
            { "@type": "DataDownload", encodingFormat: "application/json", contentUrl: `${localSite}/api/v1/items` },
            { "@type": "DataDownload", encodingFormat: "application/json", contentUrl: `${localSite}/openapi-v1.json` },
            { "@type": "DataDownload", encodingFormat: "application/json", contentUrl: "https://external.example/data.json" },
          ],
        },
        {
          "@context": "https://schema.org",
          "@type": "NewsArticle",
          "@id": `${localSite}/sub/items/a1#article`,
          url: `${localSite}/sub/items/a1`,
          mainEntityOfPage: { "@type": "WebPage", "@id": `${localSite}/sub/items/a1` },
        },
        {
          "@context": "https://schema.org",
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "Home", item: `${localSite}/` },
            { "@type": "ListItem", position: 2, name: "Article", item: `${localSite}/sub/items/a1` },
            { "@type": "ListItem", position: 3, name: "EN Only", item: `${localSite}/items/en-only` },
            { "@type": "ListItem", position: 4, name: "Missing Local", item: `${localSite}/items/missing-local` },
            { "@type": "ListItem", position: 5, name: "Public Unexported", item: `${subPublished}items/public-unexported` },
          ],
        },
      ]);
      ldTags = `<script type="application/ld+json">${ld.replace(/</g, "\\u003c")}</script>`;
    }
    const body = `<a href="/items/a1">A1</a><a href="/items/en-only">EN Only</a>`;
    res.writeHead(200, { "content-type": "text/html" }).end(
      `<!DOCTYPE html><html lang="${isZh ? "zh-CN" : "en"}"><head><meta charset="utf-8"><title>GAMESNEWS</title><meta name="description" content="desc">${ldTags}<link rel="canonical" href="${localSite}${url.pathname}"><link rel="stylesheet" href="/assets/site.css"></head><body><main id="main">${body}</main></body></html>`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const src = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const root = await mkdtemp(path.join(tmpdir(), "gamesnews-pages-local-ld-"));
  const output = path.join(root, "snapshot");
  try {
    const child = spawn(process.execPath, ["scripts/export-pages.ts", "--source", src, "--url", subPublished, "--output", output], {
      env: { ...process.env, MEDIA_BASE_URL: "" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const status = await new Promise<number | null>((resolve, reject) => { child.on("error", reject); child.on("close", resolve); });
    assert.equal(status, 0, stderr);

    for (const [rel, expectedLocale] of [["items/a1/index.html", "en"], ["zh/items/a1/index.html", "zh"]] as const) {
      const rawHtml = await readFile(path.join(output, rel), "utf8");
      assert.ok(!rawHtml.includes(localSite), `${rel} must pass emit() with zero local origin leaks`);
      const $ = load(rawHtml);
      const parsed = JSON.parse($('head script[type="application/ld+json"]').html()!) as Array<Record<string, any>>;
      assert.equal(parsed[0]!["@id"], `${subPublished}#organization`);
      assert.equal(parsed[0]!.url, subPublished);
      assert.equal(parsed[0]!.logo, `${subPublished}icon.png`);
      assert.equal(parsed[0]!.image.url, `${subPublished}icon.png`);
      assert.deepEqual(
        parsed[1]!.distribution.map((entry: { contentUrl: string }) => entry.contentUrl),
        [`${subPublished}feed.xml`, "https://external.example/data.json"],
      );
      const articleBase = expectedLocale === "zh" ? `${subPublished}zh/items/a1/` : `${subPublished}items/a1/`;
      assert.equal(parsed[2]!["@id"], `${articleBase}#article`);
      assert.equal(parsed[2]!.url, articleBase);
      assert.equal(parsed[2]!.mainEntityOfPage["@id"], articleBase);
      assert.deepEqual(parsed[3]!.itemListElement, [
        { "@type": "ListItem", position: 1, name: "Home", item: expectedLocale === "zh" ? `${subPublished}zh/` : subPublished },
        { "@type": "ListItem", position: 2, name: "Article", item: articleBase },
        { "@type": "ListItem", position: 3, name: "EN Only", item: `${subPublished}items/en-only/` },
        { "@type": "ListItem", position: 4, name: "Missing Local" },
        { "@type": "ListItem", position: 5, name: "Public Unexported", item: `${subPublished}items/public-unexported` },
      ]);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test("export-pages.ts collects and rewrites /api/img-proxy JSON-LD images (bundled and external media) and omits failed ones", async () => {
  const published = "https://example.invalid/";
  const mediaOrigin = "https://media.example.invalid/";
  const localSite = "http://localhost:3000";
  const pngBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const okUrl = (id: string, mode = "image-1200") => `/api/img-proxy?u=${encodeURIComponent(`https://images.example/${id}.png`)}&mode=${mode}&exp=2000000000&sig=2000000000`;
  const badUrl = (id: string) => `/api/img-proxy?u=${encodeURIComponent(`https://images.example/${id}.png`)}&mode=image-1200&exp=2000000000&sig=2000000000`;

  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    if (url.pathname === "/assets/site.css") { res.writeHead(200, { "content-type": "text/css" }).end("main { display: block; }"); return; }
    if (url.pathname === "/og/site.png" || url.pathname === "/icon.png") {
      res.writeHead(200, { "content-type": "image/png" }).end(pngBytes);
      return;
    }
    if (url.pathname === "/api/img-proxy") {
      const target = url.searchParams.get("u") ?? "";
      if (target.includes("missing")) { res.writeHead(404).end(); return; }
      const byteTag = Buffer.from(target.slice(-12));
      res.writeHead(200, { "content-type": "image/png" }).end(Buffer.concat([pngBytes, byteTag]));
      return;
    }
    if (url.pathname.startsWith("/feed")) { res.writeHead(404).end(); return; }
    if (url.pathname === "/api/v1/items") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ schemaVersion: 1, items: [] })); return; }
    if (url.pathname === "/api/site/timeline") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ cards: [], nextCursor: null, dayCounts: {}, filters: { category: null, channel: null, tag: null } })); return; }
    if (url.pathname === "/api/site/pool") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ pageCount: 1, items: [] })); return; }
    if (url.pathname === "/api/site/hot") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ entries: [] })); return; }
    if (url.pathname === "/api/site/stats") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ latest: [], sampleSources: [] })); return; }
    if (url.pathname.startsWith("/api/")) { res.writeHead(200, { "content-type": "application/json" }).end("{}"); return; }

    const isZh = url.searchParams.get("lang") === "zh";
    let ldTags = "";
    if (url.pathname === "/items/prod-ok") {
      const ld = JSON.stringify({
        "@context": "https://schema.org",
        "@type": "VideoGame",
        name: "Prod OK",
        image: `${published.slice(0, -1)}${okUrl("prod-ok")}`,
      });
      ldTags = `<script type="application/ld+json">${ld}</script>`;
    } else if (url.pathname === "/items/local-ok") {
      const ld = JSON.stringify({
        "@context": "https://schema.org",
        "@type": "VideoGame",
        name: "Local OK",
        image: `${localSite}${okUrl("local-ok")}`,
      });
      ldTags = `<script type="application/ld+json">${ld}</script>`;
    } else if (url.pathname === "/items/rel-ok") {
      const ld = JSON.stringify({
        "@context": "https://schema.org",
        "@type": "VideoGame",
        name: "Relative OK",
        image: okUrl("rel-ok"),
      });
      ldTags = `<script type="application/ld+json">${ld}</script>`;
    } else if (url.pathname === "/items/bad-img") {
      const ld = JSON.stringify([
        {
          "@context": "https://schema.org",
          "@type": "VideoGame",
          name: "Bad String Image",
          image: `${published.slice(0, -1)}${badUrl("missing-str")}`,
        },
        {
          "@context": "https://schema.org",
          "@type": "VideoGame",
          name: "Bad Object Image",
          image: { "@type": "ImageObject", url: `${published.slice(0, -1)}${badUrl("missing-obj")}` },
        },
      ]);
      ldTags = `<script type="application/ld+json">${ld}</script>`;
    }
    const body = `<a href="/items/prod-ok">Prod OK</a><a href="/items/local-ok">Local OK</a><a href="/items/rel-ok">Rel OK</a><a href="/items/bad-img">Bad Img</a>`;
    res.writeHead(200, { "content-type": "text/html" }).end(
      `<!DOCTYPE html><html lang="${isZh ? "zh-CN" : "en"}"><head><meta charset="utf-8"><title>GAMESNEWS</title><meta name="description" content="desc">${ldTags}<link rel="canonical" href="${published}${url.pathname.slice(1)}"><link rel="stylesheet" href="/assets/site.css"></head><body><main id="main">${body}</main></body></html>`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const src = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const root = await mkdtemp(path.join(tmpdir(), "gamesnews-pages-ld-proxy-"));
  try {
    for (const [mode, expectedPrefix, extraArgs, extraEnv] of [
      ["bundled", `${published}media/`, [] as string[], { MEDIA_BASE_URL: "" }],
      ["external", `${mediaOrigin}media/`, ["--external-media-dir", path.join(root, "ext-media")], { MEDIA_BASE_URL: mediaOrigin }],
    ] as const) {
      const output = path.join(root, `snapshot-${mode}`);
      const child = spawn(process.execPath, ["scripts/export-pages.ts", "--source", src, "--url", published, "--output", output, ...extraArgs], {
        env: { ...process.env, ...extraEnv },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stderr = "";
      child.stderr.on("data", (chunk) => { stderr += chunk; });
      const status = await new Promise<number | null>((resolve, reject) => { child.on("error", reject); child.on("close", resolve); });
      assert.equal(status, 0, `${mode}: ${stderr}`);

      for (const slug of ["prod-ok", "local-ok", "rel-ok"]) {
        for (const rel of [`items/${slug}/index.html`, `zh/items/${slug}/index.html`]) {
          const raw = await readFile(path.join(output, rel), "utf8");
          assert.ok(!raw.includes("/api/img-proxy"), `${mode} ${rel} must not leak /api/img-proxy`);
          const $ = load(raw);
          const parsed = JSON.parse($('head script[type="application/ld+json"]').html()!) as Record<string, unknown>;
          assert.equal(typeof parsed.image, "string", `${mode} ${rel} image should be a string`);
          assert.ok((parsed.image as string).startsWith(expectedPrefix) && (parsed.image as string).endsWith(".png"), `${mode} ${rel} image=${parsed.image}`);
          const hashFile = `media/${(parsed.image as string).slice(expectedPrefix.length)}`;
          const diskPath = mode === "bundled" ? path.join(output, hashFile) : path.join(root, "ext-media", hashFile);
          assert.ok((await readFile(diskPath)).length > 0, `${mode} ${rel} asset ${diskPath} must exist`);
        }
      }
      for (const rel of ["items/bad-img/index.html", "zh/items/bad-img/index.html"]) {
        const raw = await readFile(path.join(output, rel), "utf8");
        assert.ok(!raw.includes("/api/img-proxy"), `${mode} ${rel} must not leak /api/img-proxy on failed images`);
        const $ = load(raw);
        const parsed = JSON.parse($('head script[type="application/ld+json"]').html()!) as Array<Record<string, unknown>>;
        assert.equal("image" in parsed[0]!, false, `${mode} ${rel} failed string image must be omitted`);
        assert.equal("image" in parsed[1]!, false, `${mode} ${rel} failed ImageObject must be omitted`);
      }
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test("export-pages.ts bakes Chinese sidebar, bottom nav, and back-to-top chrome into raw /zh/* HTML without JS", async () => {
  const published = "https://example.invalid/";
  const renderShell = (isZh: boolean, routePath: string) => {
    const langAttr = isZh ? "zh-CN" : "en";
    const railNav = isZh
      ? `<aside class="w-16"><a href="/" aria-label="GAMESNEWS 首页">Logo</a><nav aria-label="主导航"><a href="/"><span>精选</span></a><a href="/all"><span>全部</span></a><a href="/more"><span>我的</span></a></nav><button data-lang-switch="compact" type="button">中</button></aside>`
      : `<aside class="w-16"><a href="/" aria-label="GAMESNEWS Home">Logo</a><nav aria-label="Primary navigation"><a href="/"><span>Featured</span></a><a href="/all"><span>All</span></a><a href="/more"><span>More</span></a></nav><button data-lang-switch="compact" type="button">EN</button></aside>`;
    const wideAside = isZh
      ? `<aside class="w-[180px]"><a href="/" aria-label="GAMESNEWS 首页">GAMESNEWS</a><nav aria-label="主导航"><div><div>内容</div><div><a href="/"><span>精选</span></a><a href="/all"><span>全部游戏动态</span></a><a href="/releases"><span>发售日历</span></a><a href="/games"><span>游戏库</span></a></div></div><div><div>更多</div><div><a href="/about"><span>关于</span></a></div></div></nav><div data-lang-switch="pill"><span aria-hidden="true"></span><button type="button" data-lang-choice="en" class="text-ink-4 hover:text-ink-2">EN</button><button type="button" data-lang-choice="zh" class="text-ink">中</button></div></aside>`
      : `<aside class="w-[180px]"><a href="/" aria-label="GAMESNEWS Home">GAMESNEWS</a><nav aria-label="Primary navigation"><div><div>Content</div><div><a href="/"><span>Featured</span></a><a href="/all"><span>All News</span></a><a href="/releases"><span>Releases</span></a><a href="/games"><span>Games</span></a></div></div><div><div>More</div><div><a href="/about"><span>About</span></a></div></div></nav><div data-lang-switch="pill"><span aria-hidden="true"></span><button type="button" data-lang-choice="en" class="text-ink">EN</button><button type="button" data-lang-choice="zh" class="text-ink-4 hover:text-ink-2">中</button></div></aside>`;
    const bottomNav = isZh
      ? `<nav aria-label="底部导航"><a href="/"><span>精选</span></a><a href="/games"><span>游戏库</span></a><a href="/more"><span>我的</span></a></nav>`
      : `<nav aria-label="Bottom navigation"><a href="/"><span>Featured</span></a><a href="/games"><span>Games</span></a><a href="/more"><span>More</span></a></nav>`;
    const backTop = isZh
      ? `<button type="button" data-back-to-top="" aria-label="回到顶部"></button>`
      : `<button type="button" data-back-to-top="" aria-label="Back to top"></button>`;
    const mainAside = isZh ? `<aside data-inner-content="zh">本期版面</aside>` : `<aside data-inner-content="en">In this issue</aside>`;
    const heading = routePath === "/games" ? (isZh ? "游戏库" : "Games") : routePath === "/releases" ? (isZh ? "发售日历" : "Releases") : (isZh ? "精选" : "Featured");
    const main = `<main id="main"><h1>${heading}</h1>${mainAside}<a href="/">Home</a><a href="/games">Games</a><a href="/releases">Releases</a></main>`;
    return `<!DOCTYPE html><html lang="${langAttr}"><head><meta charset="utf-8"><title>${heading} · GAMESNEWS</title><meta name="description" content="desc"><link rel="canonical" href="${published}${routePath.slice(1)}"><link rel="stylesheet" href="/assets/site.css"></head><body><a href="#main">Skip to main content</a>${railNav}${main}${wideAside}${bottomNav}${backTop}</body></html>`;
  };
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    if (url.pathname === "/assets/site.css") { res.writeHead(200, { "content-type": "text/css" }).end("main { display: block; }"); return; }
    if (url.pathname === "/og/site.png" || url.pathname === "/icon.png") {
      res.writeHead(200, { "content-type": "image/png" }).end(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      return;
    }
    if (url.pathname.startsWith("/feed")) { res.writeHead(404).end(); return; }
    if (url.pathname === "/api/v1/items") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ schemaVersion: 1, items: [] })); return; }
    if (url.pathname === "/api/site/timeline") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ cards: [], nextCursor: null, dayCounts: {}, filters: { category: null, channel: null, tag: null } })); return; }
    if (url.pathname === "/api/site/pool") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ pageCount: 1, items: [] })); return; }
    if (url.pathname === "/api/site/hot") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ entries: [] })); return; }
    if (url.pathname === "/api/site/stats") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ latest: [], sampleSources: [] })); return; }
    if (url.pathname.startsWith("/api/")) { res.writeHead(200, { "content-type": "application/json" }).end("{}"); return; }
    const isZh = url.searchParams.get("lang") === "zh";
    res.writeHead(200, { "content-type": "text/html" }).end(renderShell(isZh, url.pathname));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const src = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const root = await mkdtemp(path.join(tmpdir(), "gamesnews-pages-zh-chrome-"));
  const output = path.join(root, "snapshot");
  try {
    const child = spawn(process.execPath, ["scripts/export-pages.ts", "--source", src, "--url", published, "--output", output], {
      env: { ...process.env, MEDIA_BASE_URL: "" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const status = await new Promise<number | null>((resolve, reject) => { child.on("error", reject); child.on("close", resolve); });
    assert.equal(status, 0, stderr);

    const $zhGames = load(await readFile(path.join(output, "zh/games/index.html"), "utf8"));
    const zhOuterAsides = $zhGames("aside").filter((_i, el) => !$zhGames(el).closest("main").length);
    assert.equal(zhOuterAsides.length, 2);
    const zhWideText = zhOuterAsides.eq(1).text();
    for (const label of ["内容", "精选", "全部游戏动态", "发售日历", "游戏库", "更多"]) {
      assert.ok(zhWideText.includes(label), `expected Chinese sidebar label "${label}" in raw /zh/games/index.html`);
    }
    for (const enLabel of ["Featured", "All News", "Releases", "Games"]) {
      assert.ok(!zhWideText.includes(enLabel), `unexpected English sidebar label "${enLabel}" in raw /zh/games/index.html`);
    }
    assert.equal(zhOuterAsides.eq(1).find('nav a[href="https://example.invalid/zh/games/"]').length, 1);
    assert.equal(zhOuterAsides.eq(1).find('nav a[href="https://example.invalid/zh/releases/"]').length, 1);
    assert.equal(zhOuterAsides.eq(1).find('[data-lang-switch="pill"] a[data-lang-choice="zh"][aria-current="page"]').length, 1);
    assert.equal(zhOuterAsides.eq(0).find('a[title="切换到 English"]').text(), "中");
    const zhBottomNav = $zhGames('nav[aria-label="底部导航"]');
    assert.equal(zhBottomNav.length, 1);
    assert.ok(zhBottomNav.text().includes("游戏库") && !zhBottomNav.text().includes("Games"));
    assert.equal($zhGames("button[data-back-to-top]").attr("aria-label"), "回到顶部");
    assert.equal($zhGames('main aside[data-inner-content="zh"]').text(), "本期版面");

    const $enGames = load(await readFile(path.join(output, "games/index.html"), "utf8"));
    const enOuterAsides = $enGames("aside").filter((_i, el) => !$enGames(el).closest("main").length);
    const enWideText = enOuterAsides.eq(1).text();
    for (const label of ["Content", "Featured", "All News", "Releases", "Games"]) {
      assert.ok(enWideText.includes(label), `expected English sidebar label "${label}" in raw /games/index.html`);
    }
    assert.equal($enGames('nav[aria-label="Bottom navigation"]').length, 1);
    assert.equal($enGames("button[data-back-to-top]").attr("aria-label"), "Back to top");
    assert.equal($enGames('main aside[data-inner-content="en"]').text(), "In this issue");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test("export-pages.ts emits slimmed 20-card /zh/games/ and /zh/releases/ with data/*.json catalogs and client pagination/filtering/URL sync", async () => {
  const pub = "https://example.invalid/";
  const localSite = "http://127.0.0.1:3000";
  const imgUrl = (id: string, w: string) =>
    `/api/img-proxy?u=${encodeURIComponent(`https://images.example/${id}-${w}.png`)}&mode=card&exp=2000000000&sig=2000000000`;
  const makeImage = (id: string) => ({
    url: imgUrl(id, "720"),
    srcSet: `${imgUrl(id, "336")} 336w, ${imgUrl(id, "720")} 720w, ${imgUrl(id, "1200")} 1200w`,
    width: 720,
    height: 405,
    alt: `cover ${id}`,
    sourceUrl: `https://images.example/source/${id}`,
  });

  const games = Array.from({ length: 45 }, (_, i) => {
    const n = i + 1;
    const isGenreless = n === 22;
    const isTopRatedRpgSwitch = n === 25;
    return {
      slug: `game-${n}`,
      appid: 1000 + n,
      title: isTopRatedRpgSwitch ? "异度之刃测试版" : `游戏 ${String(n).padStart(2, "0")}`,
      titleEn: isTopRatedRpgSwitch ? "Xenoblade Test" : `Game ${String(n).padStart(2, "0")}`,
      genres: isGenreless ? [] : isTopRatedRpgSwitch ? ["角色扮演"] : ["动作"],
      genresEn: isGenreless ? [] : isTopRatedRpgSwitch ? ["RPG"] : ["Action"],
      genreSlugs: isGenreless ? [] : isTopRatedRpgSwitch ? ["rpg"] : ["action"],
      platforms: isGenreless || isTopRatedRpgSwitch ? ["Nintendo Switch"] : ["PC"],
      releaseDate: n <= 5 ? "2027-03-01" : "2025-11-10",
      releaseWindow: null,
      comingSoon: n <= 5,
      image: makeImage(`g${n}`),
      inRankings: n <= 20,
      inPicks: n === 1 || isTopRatedRpgSwitch,
      inReleases: n <= 5,
      topRank: n <= 20 ? n : null,
      latestPickYear: n === 1 || isTopRatedRpgSwitch ? 2026 : null,
      isFree: n === 2,
      reviewPercent: isTopRatedRpgSwitch ? 99 : n === 21 ? 82 : 70,
      reviewCount: isTopRatedRpgSwitch ? 120000 : 1200,
      regions: {
        zh: {
          hasFreebie: n === 1,
          hasSteamLow: n === 3,
          discountPercent: n === 3 ? 50 : 0,
          finalPrice: n === 1 || n === 2 ? null : 9900,
          normalPrice: n === 3 ? 19800 : 9900,
          currency: n === 1 || n === 2 ? null : "CNY",
          isFree: n === 2,
          priceSource: n === 3 ? "low" : "ranking",
        },
        en: {
          hasFreebie: false,
          hasSteamLow: false,
          discountPercent: 0,
          finalPrice: 1999,
          normalPrice: 1999,
          currency: "USD",
          isFree: false,
          priceSource: "ranking",
        },
      },
    };
  });

  const releases = Array.from({ length: 25 }, (_, i) => {
    const n = i + 1;
    const isEnOnly = n === 21;
    const isTranslated = n === 22;
    const isCuratedSwitch = n === 23;
    return {
      slug: `rel-${n}`,
      appid: 2000 + n,
      title: isEnOnly ? "リサイクルショップ" : `发售新游 ${String(n).padStart(2, "0")}`,
      titleEn: isEnOnly ? "RecycleShopECO" : `Release Title ${String(n).padStart(2, "0")}`,
      titleDisplayZh: isEnOnly ? "RecycleShopECO" : `发售新游 ${String(n).padStart(2, "0")}`,
      releaseDate: n <= 22 ? `2027-02-${String(Math.min(28, n)).padStart(2, "0")}` : "2027-04-01",
      releaseWindow: null,
      comingSoon: true,
      platforms: isCuratedSwitch ? ["Nintendo Switch", "PlayStation 5"] : ["PC"],
      genres: ["动作"],
      genresEn: ["Action"],
      developers: ["Studio X"],
      publishers: ["Pub Y"],
      storeUrl: isEnOnly ? "javascript:alert(1)" : isTranslated ? `${localSite}/bad` : `https://store.steampowered.com/app/${2000 + n}/`,
      source: isCuratedSwitch ? "curated" : "steam",
      image: makeImage(`r${n}`),
      relatedNewsCount: isCuratedSwitch ? 3 : 0,
      highSignal: isCuratedSwitch,
      summary: isEnOnly ? "Pure English summary that must stay hidden on zh" : isTranslated ? "中文译文简介在这里" : null,
      summaryEn: "English release summary",
      summarySource: isEnOnly ? "en" : isTranslated ? "translated" : "en",
    };
  });

  const ssrGamesPage = (isZh: boolean) => {
    const cards = games.slice(0, 18).map((g) => `<li data-game-card="" data-game-slug="${g.slug}" data-game-flags="${g.inRankings ? "rankings" : ""}" data-game-genres="${g.genreSlugs.join(",")}" data-game-platforms="${g.platforms.map((p) => p.toLowerCase()).join(",")}" data-game-search="${g.title} ${g.titleEn}"><a href="/games/${g.slug}"><img src="${g.image.url}" alt="${g.title}"><h2>${isZh ? g.title : g.titleEn}</h2><span data-game-genres-slot="">${(isZh ? g.genres : g.genresEn).slice(0, 2).join(" · ")}</span></a></li>`).join("");
    return `<!DOCTYPE html><html lang="${isZh ? "zh-CN" : "en"}"><head><meta charset="utf-8"><title>${isZh ? "游戏库" : "Games"}</title><meta name="description" content="desc"><link rel="stylesheet" href="/assets/site.css"></head><body><main id="main"><div data-games-hub=""><div class="scroll-mt-4"><div data-games-filters=""><div role="tablist"><button type="button" role="tab" data-tab-key="all" aria-selected="true" class="text-ink"><span class="absolute rounded-full bg-surface"></span><span>${isZh ? "全部" : "All"}</span></button><button type="button" role="tab" data-tab-key="deals" aria-selected="false" class="text-ink-3 hover:text-ink"><span>${isZh ? "优惠" : "Deals"}</span></button></div></div><input type="search" data-games-search=""><select data-games-genre=""><option value="all">${isZh ? "全部类型" : "All Genres"}</option><option value="action">${isZh ? "动作" : "Action"}</option><option value="rpg">${isZh ? "角色扮演" : "RPG"}</option></select><select data-games-platform=""><option value="all">${isZh ? "全部平台" : "All Platforms"}</option><option value="PC">PC</option><option value="Switch">Switch</option></select><select data-games-sort=""><option value="default">${isZh ? "综合排序" : "Recommended"}</option><option value="rating">${isZh ? "好评最高" : "Highest Rated"}</option></select><span data-games-summary="">${isZh ? "共 45 款 · 第 1 / 3 页" : "45 titles · Page 1/3"}</span></div><div data-games-empty="" hidden>Empty</div><ul data-games-list="">${cards}</ul><nav data-pagination="" data-games-pagination=""><button type="button" data-page="1" aria-current="page">1</button><button type="button" data-page="2">2</button><button type="button" data-page="3">3</button></nav></div></main></body></html>`;
  };

  const ssrReleasesPage = (isZh: boolean) => {
    const cards = releases.slice(0, 18).map((r) => `<li data-release-card="" data-release-bucket="upcoming" data-release-platforms="${r.platforms.map((p) => p.toLowerCase()).join(",")}" data-release-featured="${r.highSignal ? "1" : "0"}"><a href="/games/${r.slug}"><img src="${r.image.url}" alt="${r.title}"><h3>${isZh ? r.titleDisplayZh : r.titleEn}</h3></a></li>`).join("");
    return `<!DOCTYPE html><html lang="${isZh ? "zh-CN" : "en"}"><head><meta charset="utf-8"><title>${isZh ? "发售日历" : "Releases"}</title><meta name="description" content="desc"><link rel="stylesheet" href="/assets/site.css"></head><body><main id="main"><div data-releases-calendar=""><div class="scroll-mt-4"><div data-releases-buckets=""><div role="tablist"><button type="button" role="tab" data-tab-key="all" aria-selected="true" class="text-ink"><span class="absolute rounded-full bg-surface"></span><span>${isZh ? "全部" : "All"}</span></button><button type="button" role="tab" data-tab-key="upcoming" aria-selected="false" class="text-ink-3 hover:text-ink"><span>${isZh ? "即将发售" : "Upcoming"}</span></button></div></div><button type="button" data-release-platform="all" aria-pressed="true">${isZh ? "全部平台" : "All Platforms"}</button><button type="button" data-release-platform="Switch" aria-pressed="false">Switch</button><button type="button" data-release-focus="" aria-pressed="false">${isZh ? "只看高关注" : "Featured only"}</button><span data-releases-summary="">${isZh ? "共 25 款 · 第 1 / 2 页" : "25 titles · Page 1/2"}</span></div><div data-releases-empty="" hidden>Empty</div><div data-releases-groups=""><section data-release-group=""><h2>${isZh ? "2027 年 2 月" : "February 2027"}</h2><span data-release-group-count="">${isZh ? "18 款" : "18 titles"}</span><ul>${cards}</ul></section></div><nav data-pagination="" data-releases-pagination=""><button type="button" data-page="1" aria-current="page">1</button><button type="button" data-page="2">2</button></nav></div></main></body></html>`;
  };

  const png = await sharp({ create: { width: 16, height: 9, channels: 3, background: { r: 30, g: 120, b: 200 } } }).png().toBuffer();
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    if (url.pathname === "/api/img-proxy") {
      res.writeHead(200, { "content-type": "image/png" }).end(png);
      return;
    }
    if (url.pathname === "/assets/site.css") { res.writeHead(200, { "content-type": "text/css" }).end("[hidden]{display:none!important}"); return; }
    if (url.pathname === "/og/site.png" || url.pathname === "/icon.png") { res.writeHead(200, { "content-type": "image/png" }).end(png); return; }
    if (url.pathname.startsWith("/feed")) { res.writeHead(404).end(); return; }
    if (url.pathname === "/api/v1/items") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ schemaVersion: 1, items: [] })); return; }
    if (url.pathname === "/api/site/timeline") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ cards: [], nextCursor: null, dayCounts: {}, filters: { category: null, channel: null, tag: null } })); return; }
    if (url.pathname === "/api/site/pool") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ pageCount: 1, items: [] })); return; }
    if (url.pathname === "/api/site/hot") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ entries: [] })); return; }
    if (url.pathname === "/api/site/stats") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ latest: [], sampleSources: [] })); return; }
    if (url.pathname === "/api/site/games") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ updatedAt: "2026-12-29T05:00:00Z", asOfDay: "2026-12-29", total: games.length, games }));
      return;
    }
    if (url.pathname === "/api/site/releases") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ fetchedAt: "2026-12-29T05:00:00Z", total: releases.length, items: releases }));
      return;
    }
    if (url.pathname.startsWith("/api/")) { res.writeHead(200, { "content-type": "application/json" }).end("{}"); return; }
    const isZh = url.searchParams.get("lang") === "zh";
    if (url.pathname === "/games") { res.writeHead(200, { "content-type": "text/html" }).end(ssrGamesPage(isZh)); return; }
    if (url.pathname === "/releases") { res.writeHead(200, { "content-type": "text/html" }).end(ssrReleasesPage(isZh)); return; }
    res.writeHead(200, { "content-type": "text/html" }).end(`<!DOCTYPE html><html lang="${isZh ? "zh-CN" : "en"}"><head><meta charset="utf-8"><title>GAMESNEWS</title><meta name="description" content="desc"><link rel="stylesheet" href="/assets/site.css"></head><body><main id="main"><h1>${url.pathname}</h1></main></body></html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const src = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const root = await mkdtemp(path.join(tmpdir(), "gamesnews-pages-catalogs-"));
  const output = path.join(root, "snapshot");
  try {
    const child = spawn(process.execPath, ["scripts/export-pages.ts", "--source", src, "--url", pub, "--output", output], {
      env: { ...process.env, MEDIA_BASE_URL: "" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const status = await new Promise<number | null>((resolve, reject) => { child.on("error", reject); child.on("close", resolve); });
    assert.equal(status, 0, stderr);

    const $zhGames = load(await readFile(path.join(output, "zh/games/index.html"), "utf8"));
    assert.equal($zhGames("[data-game-card]").length, 18);
    const $zhReleases = load(await readFile(path.join(output, "zh/releases/index.html"), "utf8"));
    assert.equal($zhReleases("[data-release-card]").length, 18);

    const gamesJsonText = await readFile(path.join(output, "data/games-catalog.json"), "utf8");
    const releasesJsonText = await readFile(path.join(output, "data/releases-catalog.json"), "utf8");
    for (const raw of [gamesJsonText, releasesJsonText]) {
      assert.doesNotMatch(raw, /127\.0\.0\.1|localhost:3000|img-proxy/);
      assert.doesNotMatch(raw, /1600w/);
    }
    const gamesCatalog = JSON.parse(gamesJsonText) as { games: Array<{ slug: string; image?: { url: string; srcSet?: string } }> };
    const releasesCatalog = JSON.parse(releasesJsonText) as { items: Array<{ slug: string; storeUrl: string | null; image?: { url: string; srcSet?: string } }> };
    assert.equal(gamesCatalog.games.length, 45);
    assert.equal(releasesCatalog.items.length, 25);
    assert.match(gamesCatalog.games[25]!.image?.url ?? "", /^https:\/\/example\.invalid\/media\/[a-f0-9]{64}\.png$/);
    assert.match(gamesCatalog.games[25]!.image?.srcSet ?? "", /1200w/);
    assert.match(releasesCatalog.items[20]!.image?.url ?? "", /^https:\/\/example\.invalid\/media\/[a-f0-9]{64}\.png$/);
    assert.equal(releasesCatalog.items[20]!.storeUrl, null, "javascript: storeUrl must be stripped");
    assert.equal(releasesCatalog.items[21]!.storeUrl, null, "local origin storeUrl must be stripped");

    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ serviceWorkers: "block" });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      let gamesCatalogFetches = 0;
      let releasesCatalogFetches = 0;
      await page.route(`${pub}**`, async (route) => {
        const reqPath = new URL(route.request().url()).pathname.slice(1);
        if (reqPath === "data/games-catalog.json") gamesCatalogFetches++;
        if (reqPath === "data/releases-catalog.json") releasesCatalogFetches++;
        const file = path.join(output, !reqPath || reqPath.endsWith("/") ? `${reqPath}index.html` : reqPath);
        const body = await readFile(file).catch(() => null);
        if (!body) { await route.fulfill({ status: 404 }); return; }
        const contentType = file.endsWith(".html") ? "text/html"
          : file.endsWith(".js") ? "text/javascript"
          : file.endsWith(".json") ? "application/json"
          : file.endsWith(".png") ? "image/png"
          : "text/css";
        await route.fulfill({ contentType, body });
      });

      await page.goto(`${pub}zh/games/`);
      assert.equal(gamesCatalogFetches, 0, "default page 1 must not fetch games-catalog.json");
      await expect(page.locator("[data-game-card]")).toHaveCount(18);

      await page.locator('[data-games-pagination] button[data-page="2"]').click();
      await expect(page).toHaveURL(/\/zh\/games\/\?page=2$/);
      assert.equal(gamesCatalogFetches, 1);
      await expect(page.locator("[data-game-card]")).toHaveCount(18);
      // Genre-less Switch game (game-22) must leave left footer genre slot strictly empty.
      await expect(page.locator('[data-game-card][data-game-slug="game-22"] [data-game-genres-slot]')).toHaveText("");

      // Go to page 3 then Back to restore page 2 from cache without re-fetching.
      await page.locator("[data-games-pagination]").getByRole("button", { name: "第 3 页" }).click();
      await expect(page).toHaveURL(/\/zh\/games\/\?page=3$/);
      await expect(page.locator("[data-game-card]")).toHaveCount(9);
      await page.goBack();
      await expect(page).toHaveURL(/\/zh\/games\/\?page=2$/);
      await expect(page.locator("[data-game-card]")).toHaveCount(18);
      assert.equal(gamesCatalogFetches, 1, "catalog JSON must stay cached in memory");

      // Genre + platform + sort + search + reset.
      await page.locator("[data-games-genre]").selectOption("rpg");
      await expect(page).toHaveURL(/\/zh\/games\/\?genre=rpg$/);
      await expect(page.locator("[data-game-card]")).toHaveCount(1);
      await expect(page.locator("[data-game-card]").first()).toContainText("异度之刃测试版");

      await page.locator("[data-games-platform]").selectOption("Switch");
      await expect(page).toHaveURL(/genre=rpg/);
      await expect(page).toHaveURL(/platform=Switch/);
      await expect(page.locator("[data-game-card]")).toHaveCount(1);

      await page.locator("[data-games-sort]").selectOption("rating");
      await expect(page).toHaveURL(/sort=rating/);
      await page.locator("[data-games-search]").fill("Xenoblade");
      await expect(page.locator("[data-game-card]")).toHaveCount(1);
      await page.locator("[data-games-search]").fill("notfound-xyz");
      await expect(page.locator("[data-games-empty]")).toBeVisible();

      await page.locator("[data-games-reset]").click();
      await expect(page).toHaveURL(/\/zh\/games\/$/);
      await expect(page.locator("[data-game-card]")).toHaveCount(18);

      // Releases calendar: page 1 -> page 2 (cont. month heading + ZH English-summary guard + titleDisplayZh + focus + platform).
      await page.goto(`${pub}zh/releases/`);
      assert.equal(releasesCatalogFetches, 0, "default page 1 must not fetch releases-catalog.json");
      await expect(page.locator("[data-release-card]")).toHaveCount(18);

      await page.locator('[data-releases-pagination] button[data-page="2"]').click();
      await expect(page).toHaveURL(/\/zh\/releases\/\?page=2$/);
      assert.equal(releasesCatalogFetches, 1);
      await expect(page.locator("[data-release-card]")).toHaveCount(7);
      await expect(page.locator("[data-release-group] h2").first()).toContainText("2027 年 2 月（续）");
      await expect(page.locator("[data-releases-groups]")).toContainText("RecycleShopECO");
      await expect(page.locator("[data-releases-groups]")).not.toContainText("Pure English summary");
      await expect(page.locator("[data-releases-groups]")).toContainText("中文译文简介在这里");

      await page.locator("[data-release-focus]").click();
      await expect(page).toHaveURL(/\/zh\/releases\/\?focus=1$/);
      await expect(page.locator("[data-release-card]")).toHaveCount(1);
      await page.locator('[data-release-platform="Switch"]').click();
      await expect(page).toHaveURL(/focus=1/);
      await expect(page).toHaveURL(/platform=Switch/);
      await expect(page.locator("[data-release-card]")).toHaveCount(1);
      await page.goBack();
      await expect(page).toHaveURL(/\/zh\/releases\/$/);
      await expect(page.locator("[data-release-card]")).toHaveCount(18);
      assert.equal(releasesCatalogFetches, 1);
    } finally {
      await browser.close();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
