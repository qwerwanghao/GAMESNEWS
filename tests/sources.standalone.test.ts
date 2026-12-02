// Listing parsers on the page shapes Jina returns for real sites: card links that wrap an image, a title
// attribute, http links under https prefixes, and navigation that is no post. Also what made articles
// flip between versions: in-page anchors of an HTML listing and
// promotions a feed rotates inside its posts. A Next.js flight payload whose posts carry arrays of their
// own ("categories":["patches"]) was cut at the first "]" and read as no posts. A site that negotiates
// its language sent our default Chinese preference to its translation: a source's own language
// must reach every read of it.
import "./setup.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { after, test } from "node:test";
import { config, REPO_ROOT } from "@aihot/backend/config";
import { extractFromUrl, pageRules } from "@aihot/backend/content/extract";
import { sanitizeBody, trimTrailingChrome } from "@aihot/backend/content/sanitize";
import { unsupportedConfig } from "@aihot/backend/sources/config-keys";
import { isHardwareReport } from "@aihot/industry/discovery";
import { HARDWARE_PC_GROUP, HARDWARE_PLATFORM_GROUPS, INDUSTRY_PLATFORM_GROUPS, inPlatform, platformKeysOf } from "@aihot/industry/platforms";
import { sectionOf, SECTIONS } from "@aihot/industry/sections";
import { SELECTION } from "@aihot/industry/selection";
import { TAG_SYNONYMS } from "@aihot/industry/taxonomy";
import { normalizeTags } from "@aihot/backend/editorial/vocabulary";
import { fetchDetail, fetchWebList, fromHtml, fromMarkdown } from "@aihot/backend/sources/web-list";
import { fetchRss } from "@aihot/backend/sources/rss";
import { fetchJsonList } from "@aihot/backend/sources/json-list";
import { admitListing, noiseFiltered } from "@aihot/backend/sources/filters";
import type { Candidate, SourceRow } from "@aihot/backend/sources/types";

const source = (config: Record<string, unknown>) => ({ id: "test-list", config }) as never;

const pages: Record<string, () => string> = {
  // A news site's feed: a teaser that ends in "Read the full story", next to a post whose feed carries it whole.
  "/teaser.xml": () =>
    `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">` +
    `<entry><title>Lantern Studio announces its autumn season</title><link rel="alternate" href="https://example.org/lantern-autumn"/><published>2026-09-28T17:31:35-04:00</published>` +
    `<summary type="html">Lantern Studio announced today that its autumn season has started.</summary>` +
    `<content type="html"><![CDATA[<p>${"Lantern Studio announced today that its autumn season has started, with new maps on every platform. ".repeat(8)}</p><p>Read the full story at Example News.</p>]]></content></entry>` +
    `<entry><title>A whole post</title><link rel="alternate" href="https://example.org/whole"/><published>2026-09-28T10:00:00Z</published>` +
    `<content type="html"><![CDATA[<p>${"The feed carries this post whole, paragraph after paragraph. ".repeat(30)}</p>]]></content></entry></feed>`,
  // A podcast whose feed summary is the whole episode note, in RSS and in Atom.
  "/notes.xml": () =>
    `<?xml version="1.0"?><rss version="2.0"><channel><title>Show</title><item><title>Episode 42</title><link>https://example.org/episodes/42</link>` +
    `<pubDate>Wed, 30 Sep 2026 00:00:00 GMT</pubDate><description>How leaders build confidence with their team.</description></item></channel></rss>`,
  "/notes.atom": () =>
    `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Episode 42</title><link rel="alternate" href="https://example.org/episodes/42"/>` +
    `<published>2026-09-30T00:00:00Z</published><summary type="html">How leaders build confidence with their team.</summary></entry></feed>`,
  // A list API that gives wall-clock times without a zone, and a page whose metadata does too.
  "/zoneless.json": () => JSON.stringify({ result: [{ id: "a", title: "采购公告", publishDate: "2026-09-30 17:43:58" }, { id: "b", title: "Zoned", publishDate: "2026-09-30T17:43:58Z" }, { id: "c", title: "Abbreviated zone", publishDate: "Wed, 30 Sep 2026 17:43:58 EST" }] }),
  "/zoneless-post": () => `<html><head><meta property="article:published_time" content="2026-09-30 17:43:58"></head><body><p>Post</p></body></html>`,
  // A Next.js page whose embedded posts hold arrays and brackets of their own.
  "/flight": () => `<html><body><script>self.__next_f.push([1,${JSON.stringify(`5:["$","div",null,{"children":[],"posts":${JSON.stringify([
    { slug: "first", title: "First [draft] post", categories: ["patches", "news"] }, { slug: "second", title: "Second post", meta: { tags: [["a"]] } },
  ])},"after":["x"]}]\n`)}])</script></body></html>`,
  // A list API that gives calendar days as yyyymmdd.
  "/days.json": () => JSON.stringify({ data: { list: [{ seq: 695, ttl: "MCFlow", day: "20260922" }, { seq: 1, ttl: "Bad day", day: "20260230" }] } }),
  // A developer blog: no date in the feed or in meta tags, only in JSON-LD.
  "/ld-post": () =>
    `<html><head><script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebSite","name":"Blog"},` +
    `{"@type":"BlogPosting","headline":"Inside the making of Emberfall","datePublished":"2026-09-24"}]}</script></head><body><p>Post</p></body></html>`,
  // A site that negotiates its language: the article at /en/post, its translation at /zh/post.
  "/en/blog": () => `<a class="row" href="/en/post"><p>Season 4 starts next week</p><time>Sep 23, 2026</time></a>`,
  "/en/post": () => article("Season 4 starts next week", "The new season adds maps, quests and rewards for every platform. ".repeat(8)),
  "/zh/post": () => article("Season 4 下周开启", "新赛季为全平台加入新地图、任务和奖励。".repeat(12)),
  "/en/feed.xml": () => `<rss version="2.0"><channel><item><title>Season 4 starts next week</title><link>${site}/en/post</link><pubDate>Wed, 23 Sep 2026 12:00:00 GMT</pubDate></item></channel></rss>`,
  // A game's patch notes page was 8.7 MB: the framework inlines the whole page payload again as script.
  "/large/post": () => article("Emberfall", `Benchmarks for the new build. ${"Each row compares the same scene. ".repeat(12)}</p><table><tr><th>Benchmark</th><th>Emberfall</th></tr><tr><td><p>HarborClaw</p></td><td><p>45.60</p></td></tr></table><p>`)
    .replace("</body>", `<script>${"x".repeat(9 * 1024 * 1024)}</script></body>`),
  "/en/items.json": () => JSON.stringify([{ title: "Season 4 starts next week", url: `${site}/en/post` }]),
};
function article(title: string, text: string) {
  return `<html><head><title>${title}</title><meta property="article:published_time" content="2026-09-23T12:00:00Z"></head><body><article><h1>${title}</h1><p>${text}</p></article></body></html>`;
}
const languages: Array<{ path: string; language: string | undefined }> = [];
const server = http.createServer((req, res) => {
  const path = req.url ?? "";
  languages.push({ path, language: req.headers["accept-language"] });
  if (path === "/en/post" && /^zh/.test(req.headers["accept-language"] ?? "")) {
    res.writeHead(307, { location: "/zh/post" });
    return res.end();
  }
  const found = Object.hasOwn(pages, path);
  res.writeHead(found ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
  res.end(found ? pages[path]!() : "");
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
const site = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
config.allowPrivateNetworkFetch = true;
after(() => new Promise<void>((resolve) => server.close(() => resolve())));

test("Jina card links become posts with their own titles", () => {
  const md = [
    "[Skip to main content](http://example.org/blog/#main)",
    "[![Image 1: hero](https://cdn.example.org/a.jpg) ##### 任天堂公布秋季阵容 新闻资讯 | 2026-09-20](https://example.org/blog/220.html \"任天堂公布秋季阵容\")",
    "[![Image 2](https://cdn.example.org/b.png) ##### 《余烬之秋》首发测评 尾巴视频](http://example.org/blog/784.html)",
    "[![Image 3](https://cdn.example.org/c.png)](https://example.org/blog/carousel.html)",
    "# [Introducing Season 6](http://example.org/blog/introducing-v6)",
    "[2026](http://example.org/blog/2026) [Guides & Walkthroughs](http://example.org/blog/label/guides) [Next page](http://example.org/blog/page/2)",
  ].join("\n\n");
  const out = fromMarkdown(md, "https://example.org", source({ url: "https://r.jina.ai/http://example.org/blog/", allowUrlPrefixes: ["https://example.org/blog/"] }));
  assert.deepEqual(out, [
    { url: "https://example.org/blog/220.html", title: "任天堂公布秋季阵容" },
    { url: "https://example.org/blog/784.html", title: "《余烬之秋》首发测评 尾巴视频" },
    { url: "https://example.org/blog/introducing-v6", title: "Introducing Season 6" },
  ]);
});

test("anchors into the listing page itself are navigation, not posts", () => {
  // A game's site links its own sections (#game, #blog, #join): all one address once the fragment goes.
  const html = [
    '<a href="/#game">Game</a>', '<a href="/#blog">Blog</a>', '<a href="https://example.org/#join">Join Us</a>',
    '<a href="/">Home</a>', '<a href="/blog/patch-1-6-fixes">Diagnosing stutters in the harbor</a>',
  ].join("");
  const out = fromHtml(html, "https://example.org/", source({ url: "https://example.org/" }));
  assert.deepEqual(out.map((c) => c.url), ["https://example.org/blog/patch-1-6-fixes"]);
});

test("posts addressed by a query on the listing's path are posts, its pages and filters are not", () => {
  // WordPress plain permalinks: every post is /?p=N on the listing's own path.
  const links: [string, string][] = [
    ["/?p=123", "First patch announcement"], ["/?p=456&lang=en", "Second patch announcement"],
    ["/?utm_source=nav", "Home with tracking"], ["/?paged=2", "Older posts page"], ["/?cat=3", "Patch category"], ["/#about", "About this site"],
  ];
  const html = links.map(([href, text]) => `<a href="${href}">${text}</a>`).join("");
  const md = links.map(([href, text]) => `[${text}](https://example.org${href})`).join("\n\n");
  const posts = ["https://example.org/?p=123", "https://example.org/?p=456&lang=en"];
  assert.deepEqual(fromHtml(html, "https://example.org/", source({ url: "https://example.org/" })).map((c) => c.url), posts);
  assert.deepEqual(fromMarkdown(md, "https://example.org/", source({ url: "https://r.jina.ai/https://example.org/" })).map((c) => c.url), posts);
  // The listing's own query in another order, with tracking and a page number, is still the listing.
  const filtered = source({ url: "https://example.org/news?lang=en&kind=offers" });
  const out = fromHtml('<a href="/news?kind=offers&lang=en&utm_medium=x&page=2">Next page of news</a><a href="/news?kind=offers&lang=en&id=7">A news post</a>', "https://example.org/", filtered);
  assert.deepEqual(out.map((c) => c.url), ["https://example.org/news?kind=offers&lang=en&id=7"]);
  // Hosts still compare as written: www is another host.
  assert.equal(fromHtml('<a href="https://www.example.org/">Home on www</a>', "https://example.org/", source({ url: "https://example.org/" })).length, 1);
});

test("promotions a feed rotates inside its posts are left out of the body", () => {
  // A publisher's feed puts a different podcast or product promotion into each post on every load.
  const promo = (label: string, name: string) =>
    `<div class="border-bottom border-top mt-5 mb-5 msr-promo text-center alignwide" data-bi-aN="promo">` +
    `<p class="msr-promo__label text-uppercase"><span>${label}</span></p><div class="row"><div class="msr-promo__content">` +
    `<h2 class="h4">${name}</h2><p>Join the developers.</p><a href="https://example.org/podcast">Listen now</a></div></div></div>`;
  const post = (p: string) => `<p>The autumn update is now available on every platform.</p>${p}<p>From beta branch to full release.</p>`;
  const a = sanitizeBody(post(promo("PODCAST SERIES", "Dev Diary")), "https://example.org/post");
  const b = sanitizeBody(post(promo("", "Art Book")), "https://example.org/post");
  assert.equal(a, b, "the same post whichever promotion it carried");
  assert.ok(!/PODCAST SERIES|Dev Diary|Art Book|Listen now/.test(a));
  assert.ok(a.includes("full release"), "the post's own text stays");
});

test("a listing that links other articles in its teasers takes only the links that begin a line", () => {
  // A news listing through Jina: each headline stands on its own line; its teaser links older stories inline.
  const md = [
    "### [Lantern Studio delays Emberfall to next spring](https://example.org/2026/09/27/emberfall-delay)",
    "[![Image 3: Announcement](https://example.org/a.jpg)](https://example.org/2026/09/27/delay)",
    "[Scoop: Emberfall's launch moves to March](https://example.org/2026/09/27/delay)",
    "[How the harbor raid went off the rails in 3 weeks](https://example.org/2026/09/25/harbor)[![Image 12: Harbor raid](https://example.org/b.jpg)](https://example.org/2026/09/25/harbor)",
    "The harbor raid's two weekend events were canceled Friday, capping a [chaotic three weeks](https://example.org/2026/09/15/harbor-loop).",
    "**Why it matters:** Live games live on updates. [Server costs](https://example.org/2026/09/24/server-costs) can slow progress.",
    "[Go deeper (3 min. read)](https://example.org/2026/09/25/harbor)",
  ].join("\n\n");
  const config = { url: "https://r.jina.ai/https://example.org/technology", allowUrlPrefixes: ["https://example.org/2"], linksStartLine: true };
  assert.deepEqual(fromMarkdown(md, "https://example.org", source(config)).map((c) => c.title), [
    "Lantern Studio delays Emberfall to next spring",
    "Scoop: Emberfall's launch moves to March",
    "How the harbor raid went off the rails in 3 weeks",
  ]);
  assert.equal(fromMarkdown(md, "https://example.org", source({ ...config, linksStartLine: undefined })).length, 5, "without the option prose links count");
});

test("feed text that only teases the article is a summary: the page is fetched before judging", async () => {
  const read = await fetchRss({ id: "test-feed", config: { feedUrl: `${site}/teaser.xml` }, participation_mode: "editorial", cursor: null } as never, { force: true });
  const [teaser, whole] = read.candidates;
  assert.equal(teaser!.bodyStatus, "pending");
  assert.equal(teaser!.bodyText, null);
  assert.equal(teaser!.excerpt, "Lantern Studio announced today that its autumn season has started.");
  assert.equal(whole!.bodyStatus, "ok");
  assert.ok(whole!.bodyText!.length > 1200);
  // Discussion sources only need what the feed says; one a module reads (sources.uses) is read whole.
  const signal = await fetchRss({ id: "test-feed", config: { feedUrl: `${site}/teaser.xml` }, participation_mode: "hot_signal", uses: [], cursor: null } as never, { force: true });
  assert.equal(signal.candidates[0]!.bodyStatus, "ok");
  const used = await fetchRss({ id: "test-feed", config: { feedUrl: `${site}/teaser.xml` }, participation_mode: "isolated", uses: ["free-tokens"], cursor: null } as never, { force: true });
  assert.equal(used.candidates[0]!.bodyStatus, "pending");
  assert.equal(used.candidates[0]!.bodyText, null);
});

test("a source that declares its feed summary the body keeps a short one, in RSS and Atom; a teaser is still a summary", async () => {
  const note = "How leaders build confidence with their team.";
  const read = async (path: string, summaryIsBody?: boolean) =>
    (await fetchRss({ id: "test-feed", config: { feedUrl: `${site}${path}`, ...(summaryIsBody ? { summaryIsBody } : {}) }, participation_mode: "editorial", cursor: null } as never, { force: true })).candidates;
  for (const path of ["/notes.xml", "/notes.atom"]) {
    const [plain] = await read(path);
    assert.deepEqual([plain!.bodyStatus, plain!.bodyText, plain!.excerpt], ["pending", null, note], `${path}: a short summary sends the item to its page`);
    const [declared] = await read(path, true);
    assert.deepEqual([declared!.bodyStatus, declared!.bodyText, declared!.excerpt], ["ok", note, note], `${path}: declared, it is the body`);
  }
  assert.equal((await read("/teaser.xml", true))[0]!.bodyStatus, "pending", "a teaser still asks for the page");
  const alternate = await fetchRss({ id: "test-feed", config: { feedUrl: `${site}/teaser.xml`, detail: { bodyUrlSuffix: ".patch" } }, participation_mode: "isolated", uses: ["free-tokens"], cursor: null } as never, { force: true });
  assert.ok(alternate.candidates.length);
  assert.ok(alternate.candidates.every((c) => c.bodyStatus === "pending"), "an explicit body alternate also replaces long commit summaries");
});

test("hidden page parts are dropped whole, and a news page's closing blocks are trimmed", () => {
  // Some posts carry <template> blocks of base64 that became 330,000 characters of "body".
  const html = sanitizeBody(
    `<p>Patch 1.6 is our most stable build so far.</p><template><div><p>${"QUFB".repeat(500)}</p></div></template>` +
      `<svg><text>chart label</text></svg><p>Energy <math><mi>E</mi><annotation encoding="application/x-tex">E=mc^2</annotation></math> matters.</p>`,
    "https://example.org/post",
  );
  assert.ok(!/QUFB|chart label|mc\^2/.test(html), html);
  assert.ok(html.includes("most stable build so far") && html.includes("Energy E matters"));
  // A linked chart in a paragraph of its own survives, also when a translation is cleaned again.
  const chart = '<p><a href="https://example.org/chart.png"><img src="https://example.org/chart.png" alt="GPU prices"></a></p>';
  assert.ok(sanitizeBody(sanitizeBody(`<p>Prices doubled.</p>${chart}<p> </p>`)).includes('alt="GPU prices"'));
  assert.equal(sanitizeBody("<p>Text.</p><p> <br></p><p><a href=\"https://example.org/\"></a></p>"), "<p>Text.</p>");
  // A newsletter wraps each picture in a link to its full size, with the picture inside a frame and icon buttons beside it.
  const figure =
    '<div class="captioned-image-container"><figure><a class="image-link" href="https://cdn.example.org/full.jpeg">' +
    '<div class="image2-inset"><picture><source type="image/webp" srcset="https://cdn.example.org/w_424.webp 424w">' +
    '<img src="https://cdn.example.org/w_1456.jpeg" width="500" height="625" alt=""></picture>' +
    '<div class="image-link-expand"><div><button type="button"><svg viewBox="0 0 20 20"><path d="M2 7"></path></svg></button></div></div>' +
    '</div></a><figcaption>Players reported an improvement.</figcaption></figure></div>';
  const kept = sanitizeBody(`<p>Results below.</p>${figure}<p>Next section.</p>`, "https://example.org/p/post");
  // The frame is not a paragraph: Markdown cannot hold one inside a link.
  assert.equal(kept, '<p>Results below.</p><figure><a href="https://cdn.example.org/full.jpeg"><picture><img src="https://cdn.example.org/w_1456.jpeg" width="500" height="625" alt=""></picture></a>' +
    "<figcaption>Players reported an improvement.</figcaption></figure><p>Next section.</p>");
  assert.equal(sanitizeBody(kept, "https://example.org/p/post"), kept, "cleaning again keeps it");
  assert.ok(sanitizeBody('<a href="https://example.org/t"><div>Title</div><div>Teaser</div></a>').includes("<p>Title</p><p>Teaser</p>"), "text in a link keeps its lines");
  // Links with nothing to show inside still go, however deep: an empty frame, an icon, a tracking pixel.
  for (const empty of ['<a href="https://example.org/a"><div><span> </span></div></a>', '<a href="https://example.org/b"><div><svg><path d="M1 1"></path></svg></div></a>', '<a href="https://example.org/c"><div><img src="https://example.org/px.gif" width="1" height="1"></div></a>']) {
    assert.equal(sanitizeBody(`<p>Text.</p><p>${empty}</p>`), "<p>Text.</p>", empty);
  }
  // A news site ends every article the same way.
  const article = "<p>Lantern Studio’s shares dropped by more than 17%.</p><h2>Topics</h2><p>More on the deal.</p><p>Subscribe to our plan to play online.</p>";
  assert.equal(trimTrailingChrome(`${article}<p>Topics</p><p>Subscribe for the industry’s biggest tech news</p><h2>Latest in Games</h2>`), article);
  assert.equal(trimTrailingChrome(article), article);
});

test("noise words match whatever their case", () => {
  // 笔记本 is noise, but the lower-case exemption steam keeps a post about a Steam game.
  const source = { config: { ingestNoiseFilter: { dropMarkers: ["笔记本", "iphone"], keepIfMatches: ["steam"] } } } as never;
  const c = (title: string, excerpt: string) => ({ url: "https://example.org/a", title, excerpt }) as never;
  assert.equal(noiseFiltered(c("Valve：正组建团队开发面向国内市场的产品", "与笔记本厂商合作的 Steam 游戏"), source), false);
  assert.equal(noiseFiltered(c("新款笔记本开售", "首发价 4999 元"), source), true);
  assert.equal(noiseFiltered(c("iPhone 18 开售", ""), source), true);
});

test("a time without a zone is read in the source's offset, in JSON lists and in detail page metadata", async () => {
  const list = async (extra: Record<string, unknown> = {}) => (await fetchJsonList({ id: "test-json", config: { url: `${site}/zoneless.json`, itemsPath: "result", titlePaths: ["title"], urlTemplate: "https://example.org/p/{id}", publishedAtPath: "publishDate", ...extra } } as never))
    .map((c) => c.publishedAt?.toISOString());
  assert.deepEqual(await list(), ["2026-09-30T09:43:58.000Z", "2026-09-30T17:43:58.000Z", "2026-09-30T22:43:58.000Z"], "+08:00 by default, as list pages; a time with its zone keeps it");
  assert.deepEqual(await list({ publishedAtUtcOffset: "+00:00" }), ["2026-09-30T17:43:58.000Z", "2026-09-30T17:43:58.000Z", "2026-09-30T22:43:58.000Z"]);
  const detail = async (offset?: string) => (await fetchDetail(`${site}/zoneless-post`, { id: "test-feed", config: { detail: { maxFetches: 20, publishedAtUtcOffset: offset } } } as never, { date: true, title: false, summary: false, body: false })).publishedAt?.toISOString();
  assert.deepEqual([await detail(), await detail("+00:00")], ["2026-09-30T09:43:58.000Z", "2026-09-30T17:43:58.000Z"]);
});

test("posts embedded in a flight payload keep their own arrays and brackets inside strings", async () => {
  const posts = await fetchJsonList({ id: "test-json", config: { url: `${site}/flight`, mode: "html_json_key", jsonKey: "posts", titlePaths: ["title"], urlTemplate: "https://example.org/blog/{slug}" } } as never);
  assert.deepEqual(posts.map((c) => [c.title, c.url]), [["First [draft] post", "https://example.org/blog/first"], ["Second post", "https://example.org/blog/second"]]);
});

test("dates in yyyymmdd and in JSON-LD are read", async () => {
  const days = await fetchJsonList({ id: "test-json", config: { url: `${site}/days.json`, itemsPath: "data.list", titlePaths: ["ttl"], urlTemplate: "https://example.org/blog/view?seq={seq}", publishedAtPath: "day", publishedAtUnit: "yyyymmdd" } } as never);
  assert.deepEqual(days.map((c) => c.publishedAt?.toISOString() ?? null), ["2026-09-21T16:00:00.000Z", null], "calendar days use the source offset; February 30 is no date");
  const got = await fetchDetail(`${site}/ld-post`, { id: "test-feed", config: { detail: { maxFetches: 20 } } } as never, { date: true, title: false, summary: false, body: false });
  assert.equal(got.publishedAt?.toISOString(), "2026-09-23T16:00:00.000Z");
  assert.equal(got.publicationTime, "2026-09-24");
});

test("a source's language reaches its listing, detail page and article body, which stay in that language", async () => {
  const EN = "en-US,en;q=0.9";
  const sent = (path: string) => languages.filter((hit) => hit.path === path).at(-1)?.language;
  const listing = { url: `${site}/en/blog`, parseMode: "html", itemSelector: "a.row", titleSelector: "p", publishedAtSelector: "time", publishedAtUtcOffset: "+00:00" };
  const web = source({ ...listing, acceptLanguage: EN, detail: { publishedAtSelector: "meta[property='article:published_time']" } });
  const [item] = await fetchWebList(web);
  assert.equal(sent("/en/blog"), EN);
  assert.equal(item?.url, `${site}/en/post`, "the article keeps its own address");
  const detail = await fetchDetail(item!.url, web, { date: true, title: false, summary: false, body: true });
  assert.match(detail.body?.text ?? "", /^The new season adds/);
  const body = await extractFromUrl(item!.url, "article:fixture", pageRules({ acceptLanguage: EN }));
  assert.match(body?.text ?? "", /^The new season adds/);
  assert.equal(languages.some((hit) => hit.path === "/zh/post"), false, "no read was sent to the translation");
  await fetchRss(source({ feedUrl: `${site}/en/feed.xml`, acceptLanguage: EN }));
  assert.equal(sent("/en/feed.xml"), EN);
  await fetchJsonList(source({ url: `${site}/en/items.json`, titlePaths: ["title"], urlTemplate: "{raw:url}", acceptLanguage: EN }));
  assert.equal(sent("/en/items.json"), EN);

  // Without one, the default Chinese preference stays.
  await fetchWebList(source(listing));
  assert.match(sent("/en/blog") ?? "", /^zh-CN/);
  assert.match((await extractFromUrl(item!.url, "article:fixture", pageRules({})))?.text ?? "", /^新赛季/);
});

test("a page of several megabytes is read directly, keeping its tables", async () => {
  const body = await extractFromUrl(`${site}/large/post`, "article:fixture", {}, { paidFallback: false });
  assert.equal(body?.via, "readability");
  assert.match(body?.html ?? "", /<table>.*HarborClaw.*45\.60.*<\/table>/s);
});

test("a source's language is an Accept-Language value, refused by kinds that read no pages", () => {
  for (const kind of ["rss", "web_list", "json_list"] as const) {
    assert.deepEqual(unsupportedConfig(kind, { acceptLanguage: "en-US,en;q=0.9" }), [], kind);
    for (const acceptLanguage of ["", " ", 1, null, ["en"], "en\r\nx-injected: 1"]) {
      assert.deepEqual(unsupportedConfig(kind, { acceptLanguage }), ["acceptLanguage"], `${kind} ${JSON.stringify(acceptLanguage)}`);
    }
  }
  for (const kind of ["x_search", "mp_account", "external"] as const) assert.deepEqual(unsupportedConfig(kind, { acceptLanguage: "en" }), ["acceptLanguage"], kind);
});

test("industry/sources.json uses only supported configs and platform rules cover Apple Store and VR without false positives", () => {
  const { sources } = JSON.parse(readFileSync(path.join(REPO_ROOT, "industry/sources.json"), "utf8")) as {
    sources: Array<{ id: string; kind: "rss" | "web_list" | "json_list" | "x_search" | "mp_account" | "external"; selection_class?: string | null; config: Record<string, unknown> }>;
  };
  for (const s of sources) {
    assert.deepEqual(unsupportedConfig(s.kind, s.config), [], s.id);
    if (s.selection_class != null) assert.ok(Object.hasOwn(SELECTION.classes, s.selection_class), `${s.id} selection_class ${s.selection_class}`);
  }
  for (const requiredId of [
    "rss-uploadvr", "rss-roadtovr", "rss-steamvr",
    "rss-ign-cn", "rss-gnn", "rss-yystv", "rss-chuapp", "rss-4gamers",
    "rss-overwatch2", "rss-diablo4", "rss-mh-wilds", "rss-marvel-rivals", "rss-delta-force",
    "json-genshin-official", "json-hsr-official", "json-zzz-official", "json-rockstar-newswire",
    "web-nvidia-geforce",
    "rss-atlus-official", "rss-sega-lad", "rss-sega-sonic",
  ]) {
    assert.ok(sources.some((s) => s.id === requiredId), `missing ${requiredId}`);
  }
  for (const removedId of ["json-epic-store-news", "rss-rocket-league"]) {
    assert.equal(sources.some((s) => s.id === removedId), false, `stale/broken source ${removedId} must be removed`);
  }
  for (const liveId of [
    "rss-bungie", "rss-path-of-exile", "web-brawl-stars", "rss-cs2", "rss-dota2",
    "rss-overwatch2", "rss-diablo4", "rss-mh-wilds", "rss-marvel-rivals", "rss-delta-force",
    "rss-apex-legends", "rss-r6-siege", "rss-tekken8", "rss-ff14",
    "json-genshin-official", "json-hsr-official", "json-zzz-official",
  ]) {
    assert.equal(sources.find((s) => s.id === liveId)?.selection_class, "live_service", `${liveId} must use live_service`);
  }
  for (const platformId of ["rss-steam", "rss-playstation", "web-nvidia-geforce"]) {
    assert.equal(sources.find((s) => s.id === platformId)?.selection_class ?? null, null, `${platformId} must keep default tier threshold`);
  }
  const techspot = sources.find((s) => s.id === "rss-techspot");
  assert.ok(techspot, "missing rss-techspot");
  const admittedTechspot = admitListing([
    { url: "https://www.techspot.com/news/114672-gta-6.html", title: "GTA 6 leaker releases Xbox build executable", excerpt: "Grand Theft Auto VI port" },
    { url: "https://www.techspot.com/downloads/drivers/essentials/nvidia-geforce-hotfix/", title: "Nvidia releases GeForce 621.35 hotfix", excerpt: "Driver update" },
    { url: "https://www.techspot.com/news/114658-ai-server-prices.html", title: "Dell and HPE are hiking AI server prices", excerpt: "Enterprise servers" },
    { url: "https://www.techspot.com/news/114665-cars.html", title: "Tech-packed cars are driving up repair bills", excerpt: "Vehicle sensors" },
    { url: "https://www.techspot.com/article/3101-ipad-buying-guide-26/", title: "Which iPad Model Should You Get? Full 2026 Update", excerpt: "Apple tablet buying guide" },
    { url: "https://www.techspot.com/products/graphics-cards/rtx-5090/", title: "GeForce RTX 5090 product page", excerpt: "Gaming GPU listing" },
  ] as unknown as Candidate[], techspot as unknown as SourceRow);
  assert.deepEqual(admittedTechspot.map((c) => c.url), [
    "https://www.techspot.com/news/114672-gta-6.html",
    "https://www.techspot.com/downloads/drivers/essentials/nvidia-geforce-hotfix/",
  ]);

  assert.deepEqual(platformKeysOf({ title: "App Store 周末新游上架", tags: [], url: "https://apps.apple.com/app/id1" }).sort(), ["apple-store", "mobile"]);
  assert.equal(inPlatform("apple-store", { title: "Apple Arcade 新增两款游戏", tags: [] }), true);
  assert.equal(inPlatform("apple-store", { title: "Steam 新品节开启", tags: ["Steam"] }), false);

  assert.equal(inPlatform("meta-quest", { title: "The First $100 You Should Spend on Meta Quest Games", tags: [], url: "https://roadtovr.com/top-oculus-quest-games-100/" }), true);
  assert.equal(inPlatform("vr", { title: "New Trailer Reveals First Look At Coltrane, A New Immersive VR Series", tags: [], url: "https://www.uploadvr.com/new-trailer-coltrane-a-new-immersive-vr-series/" }), true);
  assert.equal(inPlatform("steamvr", { title: "SteamVR Beta Updated - 2.19.3", tags: [] }), true);
  assert.equal(inPlatform("ps-vr2", { title: "PS VR2 游戏阵容更新", tags: [] }), true);
  assert.equal(inPlatform("pico", { title: "PICO 4 Ultra 游戏商店更新", tags: [] }), true);

  for (const title of ["Dragon Quest XII 最新情报", "泰坦之旅 Titan Quest II 发售", "PICO-8 与 PICO PARK 联机更新", "显示器 VRR 与显存 VRAM 实测"]) {
    assert.equal(inPlatform("vr", { title, tags: [] }), false, title);
  }
  assert.equal(inPlatform("pc", { title: "PC 游戏性能实测", tags: [] }), true);
  assert.equal(isHardwareReport("新一代 VR 头显正式发布", []), true);
  assert.equal(sectionOf({ title: "节奏光剑登陆 PS VR2 平台", tags: ["VR"], category: "game-releases" }), "releases");
  assert.equal(sectionOf({ category: "tip" }), "reviews");
  assert.equal(sectionOf({ category: "platform-offers" }), "platform");

  assert.deepEqual(HARDWARE_PLATFORM_GROUPS.map((g) => g.key), ["hw-pc", "hw-console", "hw-handheld", "hw-vr"]);
  assert.deepEqual(
    HARDWARE_PC_GROUP.platforms.filter((p) => p.key !== "hw-pc-other").map((p) => p.label),
    ["显卡", "CPU", "主板", "内存", "硬盘", "电源", "机箱", "散热", "风扇", "显示器", "笔记本", "整机", "键盘", "鼠标", "音响耳机", "手柄"],
  );
  assert.equal(inPlatform("hw-gpu", { title: "技嘉推出 AMD Radeon RX 9060 Gaming OC 8 GB 显卡，三风扇工厂超频设计", tags: [] }), true);
  assert.equal(inPlatform("hw-fan", { title: "技嘉推出 AMD Radeon RX 9060 Gaming OC 8 GB 显卡，三风扇工厂超频设计", tags: [] }), false);
  assert.equal(inPlatform("hw-fan", { title: "Thermaltake 推出带 4 英寸小屏幕的 Swafan Ultra 120 机箱风扇", tags: [] }), true);
  assert.equal(inPlatform("hw-case", { title: "Thermaltake 推出带 4 英寸小屏幕的 Swafan Ultra 120 机箱风扇", tags: [] }), false);
  assert.equal(inPlatform("hw-case", { title: "NZXT S5 RGB Deluxe 机壳 12 月 1 日在台上市，强调全景视野与 GPU 散热", tags: [] }), true);
  assert.equal(inPlatform("hw-gpu", { title: "NZXT S5 RGB Deluxe 机壳 12 月 1 日在台上市，强调全景视野与 GPU 散热", tags: [] }), false);
  assert.equal(inPlatform("hw-cooler", { title: "NZXT S5 RGB Deluxe 机壳 12 月 1 日在台上市，强调全景视野与 GPU 散热", tags: [] }), false);
  assert.equal(inPlatform("hw-laptop", { title: "TUXEDO 发布 InfinityBook Pro 15 Gen11 Linux 轻薄本，搭载 Ryzen AI 9 HX 470", tags: [] }), true);
  assert.equal(inPlatform("hw-cpu", { title: "TUXEDO 发布 InfinityBook Pro 15 Gen11 Linux 轻薄本，搭载 Ryzen AI 9 HX 470", tags: [] }), false);
  assert.equal(inPlatform("hw-laptop", { title: "Lenovo 推出 IdeaPad Vibe 14 新款：搭载 AMD Ryzen 200 系列处理器与 120 Hz 屏幕", tags: [] }), true);
  assert.equal(inPlatform("hw-cpu", { title: "Lenovo 推出 IdeaPad Vibe 14 新款：搭载 AMD Ryzen 200 系列处理器与 120 Hz 屏幕", tags: [] }), false);
  assert.equal(inPlatform("hw-desktop", { title: "黑五促销：HyperX Omen RTX 5080 游戏台式机在 Walmart 降价至 2700 美元", tags: [] }), true);
  assert.equal(inPlatform("hw-gpu", { title: "黑五促销：HyperX Omen RTX 5080 游戏台式机在 Walmart 降价至 2700 美元", tags: [] }), false);
  assert.equal(inPlatform("hw-memory", { title: "Origin Code 发布 Vortex EVO DDR5 内存：48 GB 套装、AMD EXPO ULL 认证、三风扇主动散热", tags: [] }), true);
  assert.equal(inPlatform("hw-cooler", { title: "Origin Code 发布 Vortex EVO DDR5 内存：48 GB 套装、AMD EXPO ULL 认证、三风扇主动散热", tags: [] }), false);
  assert.equal(inPlatform("hw-gpu", { title: "Nvidia 发布 621.40 驱动，修复反复刷写日志损耗 SSD 的 bug", tags: [] }), true);
  assert.equal(inPlatform("hw-storage", { title: "Nvidia 发布 621.40 驱动，修复反复刷写日志损耗 SSD 的 bug", tags: [] }), false);
  assert.equal(inPlatform("hw-storage", { title: "JSAUX GAMING 推出适用于 Steam Machine 的 M.2 SSD 扩展底座，售价 35.99 美元", tags: [] }), true);
  assert.equal(inPlatform("hw-desktop", { title: "JSAUX GAMING 推出适用于 Steam Machine 的 M.2 SSD 扩展底座，售价 35.99 美元", tags: [] }), false);
  assert.equal(inPlatform("hw-motherboard", { title: "铭瑄推出 MS-Terminator Z890-C WIFI 主板", tags: [] }), true);
  assert.equal(inPlatform("hw-memory", { title: "DDR5-8000 游戏内存套装上市", tags: [] }), true);
  assert.equal(inPlatform("hw-storage", { title: "PCIe 5.0 NVMe 固态硬盘实测", tags: [] }), true);
  assert.equal(inPlatform("hw-cooler", { title: "华擎推出旗舰一体式水冷 Taichi AQUA 360 LCD", tags: [] }), true);
  assert.equal(inPlatform("hw-keyboard", { title: "CHERRY 推出 PIXIU 68 磁轴游戏键盘", tags: [] }), true);
  assert.equal(inPlatform("hw-mouse", { title: "Zowie 公布 EW 系列电竞鼠标", tags: [] }), true);
  assert.equal(inPlatform("hw-audio", { title: "SteelSeries Arctis Nova 7 无线游戏耳机降价", tags: [] }), true);
  assert.equal(inPlatform("hw-controller", { title: "8BitDo Ultimate 2 无线手柄发售", tags: [] }), true);
  assert.ok(platformKeysOf({ title: "GeForce RTX 5090 显卡发布", tags: [] }).includes("hw-gpu"));

  // Dedicated hardware console/handheld/VR rules keep games, subscriptions, awards and plushies out.
  assert.equal(inPlatform("hw-playstation", { title: "索尼发布PS5 14.23固件更新，游玩《GTA6》前必须安装", tags: [] }), true);
  assert.equal(inPlatform("hw-playstation", { title: "2026年12月PS Plus Essential会员免费游戏已开放领取", tags: [] }), false);
  assert.equal(inPlatform("hw-playstation", { title: "PlayStation Blog 公布 2026 年度游戏奖项提名，投票现已开启", tags: [] }), false);
  assert.equal(inPlatform("hw-xbox", { title: "XBOX Elite 无线控制器 Series 3 原型机上手影片曝光", tags: [] }), true);
  assert.equal(inPlatform("hw-xbox", { title: "亚马逊英国黑五促销：ASUS ROG Xbox Ally 掌机降价 £120 至 £379.99", tags: [] }), false);
  assert.equal(inPlatform("hw-handheld-other", { title: "亚马逊英国黑五促销：ASUS ROG Xbox Ally 掌机降价 £120 至 £379.99", tags: [] }), true);
  assert.equal(inPlatform("hw-switch2", { title: "iFixit 拆解欧洲修订版 Switch 2，电池更换不再需要专用工具", tags: [] }), true);
  assert.equal(inPlatform("hw-switch2", { title: "任天堂 Switch 2 Pro 手柄网络星期一降至 71.99 美元", tags: [] }), true);
  assert.equal(inPlatform("hw-switch2", { title: "《Final Fantasy 7 Remake Intergrade》Switch 2 实体版迎来亚马逊英国黑五历史最低价", tags: [] }), false);
  assert.equal(inPlatform("hw-switch", { title: "NS会员限定试玩同乐会开启，《绘图方块 PICROSS S》可免费游玩至12月6日", tags: [] }), false);
  assert.equal(inPlatform("hw-switch", { title: "《宝可梦 风与波》御三家首批周边玩偶 12 月 5 日开卖", tags: [] }), false);
  assert.equal(inPlatform("hw-steam-deck", { title: "Valve 发布 Steam Frame 专用 SteamOS 0.5.10 Beta", tags: [] }), true);
  assert.equal(inPlatform("hw-pico", { title: "Pico 新款 VR 头显 Space Pro 再度泄露，预计 12 月发售", tags: [] }), true);
  assert.equal(inPlatform("hw-meta-quest", { title: "Meta Quest TV 应用开放 3D 电影租赁与购买", tags: [] }), false);
  assert.equal(inPlatform("hw-steamvr", { title: "VR Forever Awards 十二月回归，同步举办 SteamVR 节", tags: [] }), false);
  assert.equal(inPlatform("hw-ps-vr2", { title: "PlayStation 黑五促销开启，PS5 配件与 PSVR2 最高立减 100 美元", tags: [] }), true);

  // 6 flat industry filters partition studio/sales/policy/events/esports/tech without TGA polluting esports.
  assert.deepEqual(INDUSTRY_PLATFORM_GROUPS.map((g) => g.key), ["ind-studio", "ind-sales", "ind-policy", "ind-events", "ind-esports", "ind-tech"]);
  assert.equal(inPlatform("ind-studio", { title: "Quantic Dream 裁员约100人，《星球大战：日蚀》部分开发人员遭解雇", tags: [] }), true);
  assert.equal(inPlatform("ind-sales", { title: "Circana 数据显示 GTA 6 上线首周占美区 PS5 与全球 Xbox Series 总游玩时长超 40%", tags: [] }), true);
  assert.equal(inPlatform("ind-policy", { title: "米哈游诉《原神》私服案二审定谳，4名被告合计赔偿人民币230万元", tags: [] }), true);
  assert.equal(inPlatform("ind-events", { title: "TGA 2026「玩家之声」投票开启，《原神》《影之刃零》入围", tags: ["电竞"] }), true);
  assert.equal(inPlatform("ind-esports", { title: "TGA 2026「玩家之声」投票开启，《原神》《影之刃零》入围", tags: ["电竞"] }), false);
  assert.equal(inPlatform("ind-esports", { title: "《绝地求生》PGC 2026 世界冠军赛开战，32 支战队角逐 150 万美元总奖金", tags: ["电竞"] }), true);
  assert.equal(inPlatform("ind-tech", { title: "Wine 11.23 发布，新增 ARM64 macOS 支持并升级 vkd3d 2.2", tags: [] }), true);
  assert.equal(inPlatform("ind-tech", { title: "Epic 公布 Unreal Engine 6 将不再支持 Blueprints 与 Actor Gameplay Framework", tags: ["行业动态", "开发工具", "Epic Games"] }), true);
  assert.equal(inPlatform("ind-tech", { title: "开源 Rust 版 NVIDIA Linux 内核驱动 Nvdriver 公布，性能最高较官方驱动快 23%", tags: ["行业动态", "PC", "NVIDIA"] }), true);
  assert.equal(inPlatform("ind-tech", { title: "AMD 公布 RT-MLAS 技术，可在开放世界中扩展可复用的光线追踪加速结构", tags: ["行业动态", "游戏硬件", "AMD", "PC"] }), true);

  // Monitor and display-panel hardware news must not leak into industry ind-tech, while matching hw-monitor.
  const eizoMonitor = {
    title: "Samsung Display 向 EIZO 供应 31.5 英寸 QD-OLED 面板，用于 ColorEdge CG3200X 专业显示器",
    tags: ["行业动态", "游戏硬件"],
    url: "https://www.techpowerup.com/355363/samsung-display-to-supply-qd-oled-panels-to-eizo",
  };
  assert.equal(inPlatform("ind-tech", eizoMonitor), false);
  assert.equal(inPlatform("hw-monitor", eizoMonitor), true);
  assert.equal(inPlatform("hw-pc", eizoMonitor), true);
  assert.ok(!platformKeysOf(eizoMonitor).includes("ind-tech"));
  assert.equal(inPlatform("ind-tech", { title: "LG UltraGear 25G590B 千Hz 面板来自 TCL CSOT，双方或合作喷墨 OLED 显示器", tags: ["行业动态", "游戏硬件"] }), false);
  assert.equal(inPlatform("ind-tech", { title: "TCL CSOT 展出 27 英寸 QHD 原生 1250 Hz 游戏面板原型", tags: ["行业动态", "游戏硬件", "其他"] }), false);
  assert.equal(inPlatform("ind-tech", { title: "TCL CSOT 在 DTC 2026 宣布实现超高通氧化物面板量产", tags: ["行业动态", "其他", "游戏硬件"] }), false);

  // Offers section & strict recommendation/hardware/platform-scoping boundaries.
  assert.equal(sectionOf({ category: "game-offers" }), "offers");
  assert.ok(SECTIONS.some((s) => s.key === "offers" && s.label === "优惠与订阅"));
  for (const noisyKey of ["推荐", "盘点", "必玩", "游戏清单", "合集"]) {
    assert.equal(Object.hasOwn(TAG_SYNONYMS, noisyKey), false, noisyKey);
  }
  assert.deepEqual(normalizeTags(["新作公布", "盘点", "合集", "游戏推荐"]), ["新作公布", "游戏推荐"]);

  assert.equal(isHardwareReport("GeForce RTX 5090 显卡正式发布", []), true);
  assert.equal(isHardwareReport("《Exodus》公布 PC 最低与推荐配置要求：RTX 2060 起，4K 需 RTX 5080", []), false);
  assert.equal(isHardwareReport("Steam Deck 最常玩游戏排行榜 Top 20 公布", []), false);
  assert.equal(isHardwareReport("25 款即将推出且已获 Steam Deck Verified 认证的重点新作盘点", []), false);

  const b2g1Platforms = platformKeysOf({
    title: "Amazon 开启黑五买二送一游戏促销：包含多款 PC 与主机游戏",
    tags: ["优惠", "PC"],
    category: "game-offers",
  });
  assert.deepEqual(b2g1Platforms.filter((k) => k.startsWith("hw-")), []);
  assert.ok(b2g1Platforms.includes("pc"));
  assert.ok(b2g1Platforms.includes("console"));
  assert.equal(
    inPlatform("hw-gpu", { title: "《Exodus》公布 PC 配置要求：RTX 5080 与 SSD", tags: ["新作公布", "PC"], category: "game-releases" }),
    false,
  );
  assert.equal(inPlatform("hw-pc-other", { title: "PC Gamer 评选 2026 年度游戏大奖", tags: ["行业动态"] }), false);
  assert.equal(inPlatform("hw-pc-other", { title: "英伟达 GeForce NOW 新增五款游戏", tags: ["平台动态"] }), false);
  assert.equal(inPlatform("hw-pc-other", { title: "任天堂 Switch 2 实体版而非 PC 版降价", tags: ["优惠"] }), false);
  assert.equal(inPlatform("hw-pc-other", { title: "Elgato 发布 4K X PC 外置采集卡", tags: [] }), true);

  assert.equal(inPlatform("hw-controller", { title: "任天堂 Switch 2 Pro 手柄网络星期一降至 71.99 美元", tags: [] }), false);
  assert.equal(inPlatform("hw-controller", { title: "索尼推出 PS5 DualSense 无线手柄限定版", tags: [] }), false);
  assert.equal(
    inPlatform("hw-controller", {
      title: "任天堂 Switch 2 Pro 手柄固件更新",
      summary: "本次更新新增支持 PC 端有线与蓝牙连接。",
      tags: [],
      category: "platform-offers",
    }),
    true,
  );
  assert.equal(inPlatform("hw-storage", { title: "Switch 2 专用 MicroSD Express 存储卡发布", tags: [] }), false);
  assert.equal(inPlatform("hw-storage", { title: "三星 990 EVO Plus 固态硬盘评测：支持 PC 与 PS5 双平台", tags: [] }), true);
  assert.equal(inPlatform("hw-desktop", { title: "某厂商发布迷你 AI 主机，搭载锐龙 AI Max+ 395", tags: [] }), true);
  assert.equal(inPlatform("hw-console-other", { title: "某厂商发布迷你 AI 主机，搭载锐龙 AI Max+ 395", tags: [] }), false);

  // PC rescue & negation alignment: media names, explicit negations, handheld-only and non-PC dual-platform stay out of hw-pc.
  const hwBase = { category: "platform-offers", tags: ["游戏硬件"] } as const;
  for (const c of [
    {
      title: "PC Gamer 实测 Switch 2 Pro 手柄",
      summary: "仅适用于 Nintendo Switch 2。",
      want: ["hw-switch2", "hw-handheld"],
      forbid: ["hw-controller", "hw-pc"],
    },
    {
      title: "任天堂 Switch 2 Pro 手柄明确不支持 PC",
      summary: "官方确认只兼容 Switch 2。",
      want: ["hw-switch2", "hw-handheld"],
      forbid: ["hw-controller", "hw-pc"],
    },
    {
      title: "Steam Deck 专用手柄发布",
      summary: "适用于 Steam Deck。",
      want: ["hw-steam-deck", "hw-handheld"],
      forbid: ["hw-controller", "hw-pc"],
    },
    {
      title: "PC Gamer 实测 Switch 2 MicroSD Express 存储卡",
      summary: "仅适用于 Nintendo Switch 2。",
      want: ["hw-switch2", "hw-handheld"],
      forbid: ["hw-storage", "hw-pc"],
    },
    {
      title: "任天堂 Switch 2 MicroSD Express 存储卡明确不支持 PC",
      summary: "官方确认只兼容 Switch 2。",
      want: ["hw-switch2", "hw-handheld"],
      forbid: ["hw-storage", "hw-pc"],
    },
    {
      title: "Steam Deck 专用 MicroSD 存储卡发布",
      summary: "适用于 Steam Deck。",
      want: ["hw-steam-deck", "hw-handheld"],
      forbid: ["hw-storage", "hw-pc"],
    },
    {
      title: "任天堂 Switch 2 Pro 手柄固件更新",
      summary: "官方确认仅支持主机，不再支持 PC 连接。",
      want: ["hw-switch2", "hw-handheld"],
      forbid: ["hw-controller", "hw-pc"],
    },
    {
      title: "PS5 与 Switch 2 双平台手柄发布",
      summary: "专为双主机打造。",
      want: ["hw-playstation", "hw-console", "hw-switch2", "hw-handheld"],
      forbid: ["hw-controller", "hw-pc"],
    },
  ]) {
    const keys: string[] = platformKeysOf({ ...hwBase, title: c.title, summary: c.summary });
    for (const k of c.want) assert.ok(keys.includes(k), `${c.title} should include ${k}, got ${keys.join(",")}`);
    for (const k of c.forbid) assert.ok(!keys.includes(k), `${c.title} should exclude ${k}, got ${keys.join(",")}`);
  }

  for (const pos of [
    {
      title: "8BitDo Ultimate 2 手柄发布：支持 PC 与 Switch 2 双平台",
      summary: "附带 2.4G 接收器。",
      want: ["hw-controller", "hw-pc", "hw-switch2", "hw-handheld"],
    },
    {
      title: "PC Gamer 实测 8BitDo 手柄：支持 PC 与 Switch 2 双平台",
      summary: "支持 PC 无线连接。",
      want: ["hw-controller", "hw-pc"],
    },
    {
      title: "任天堂 Switch 2 Pro 手柄固件更新",
      summary: "本次更新新增支持 PC 端有线与蓝牙连接。",
      want: ["hw-controller", "hw-pc", "hw-switch2", "hw-handheld"],
    },
    {
      title: "三星 990 EVO Plus 固态硬盘评测：支持 PC 与 PS5 双平台",
      summary: undefined,
      want: ["hw-storage", "hw-pc"],
    },
    {
      title: "三星 P9 MicroSD Express 存储卡发布：适配 Switch 2",
      summary: "同时支持 PC 读卡器高速传输。",
      want: ["hw-storage", "hw-pc", "hw-switch2", "hw-handheld"],
    },
  ]) {
    const keys: string[] = platformKeysOf({ ...hwBase, title: pos.title, ...(pos.summary !== undefined ? { summary: pos.summary } : {}) });
    for (const k of pos.want) assert.ok(keys.includes(k), `${pos.title} should include ${k}, got ${keys.join(",")}`);
  }
});
