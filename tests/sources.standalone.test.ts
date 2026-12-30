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
import { config, REPO_ROOT } from "@gamesnews/backend/config";
import { extractFromUrl, pageRules } from "@gamesnews/backend/content/extract";
import { sanitizeBody, trimTrailingChrome } from "@gamesnews/backend/content/sanitize";
import { unsupportedConfig } from "@gamesnews/backend/sources/config-keys";
import { SELECTION } from "@gamesnews/industry/selection";
import { COMMUNITY_FEEDS } from "@gamesnews/site";
import { CATEGORIES, isRedundantCardTag, SUBTYPE_TAGS, SUBTYPE_TO_CATEGORY, TAG_LABELS_EN, TAG_SYNONYMS } from "@gamesnews/industry/taxonomy";
import { normalizeTags, resolveTaxonomy } from "@gamesnews/backend/editorial/vocabulary";
import { isRelease } from "../packages/backend/src/editorial/vocabulary.ts";
import { migrateLegacyClassification, migrateOverrideFields, migrateReportContent } from "../scripts/backfill-taxonomy.ts";
import { fetchDetail, fetchWebList, fromHtml, fromMarkdown } from "@gamesnews/backend/sources/web-list";
import { fetchRss } from "@gamesnews/backend/sources/rss";
import { fetchJsonList } from "@gamesnews/backend/sources/json-list";
import { admitListing, noiseFiltered } from "@gamesnews/backend/sources/filters";
import type { Candidate, SourceRow } from "@gamesnews/backend/sources/types";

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
  // Bluesky-style RSS 2.0 items omit <title> and carry only <description>.
  "/bsky.xml": () =>
    `<?xml version="1.0"?><rss version="2.0"><channel><title>@wario64.bsky.social</title>` +
    `<item><link>https://bsky.app/profile/wario64.bsky.social/post/abc</link>` +
    `<description>Metaphor: ReFantazio is &lt;b&gt;$19.99&lt;/b&gt; on Amazon today.</description>` +
    `<pubDate>Sun, 27 Dec 2026 16:01:00 +0000</pubDate></item>` +
    `<item><link>https://bsky.app/profile/wario64.bsky.social/post/empty</link></item></channel></rss>`,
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
    sources: Array<{ id: string; kind: "rss" | "web_list" | "json_list" | "x_search" | "mp_account" | "external"; tier?: string; participation_mode?: string; interval_minutes?: number; selection_class?: string | null; config: Record<string, unknown> }>;
  };
  assert.equal(new Set(sources.map((s) => s.id)).size, sources.length, "industry/sources.json IDs must be unique");
  for (const s of sources) {
    assert.deepEqual(unsupportedConfig(s.kind, s.config), [], s.id);
    if (s.selection_class != null) assert.ok(Object.hasOwn(SELECTION.classes, s.selection_class), `${s.id} selection_class ${s.selection_class}`);
  }
  assert.deepEqual(COMMUNITY_FEEDS.reddit, []);
  assert.deepEqual(COMMUNITY_FEEDS.hn, ["rss-hn-gamedev"]);
  for (const removedRedditId of [
    "rss-reddit-games",
    "rss-reddit-pcgaming",
    "rss-reddit-nintendoswitch",
    "rss-reddit-ps5",
    "rss-reddit-xboxseriesx",
    "rss-reddit-steam",
  ]) {
    assert.equal(sources.some((s) => s.id === removedRedditId), false, `blocked Reddit source ${removedRedditId} must be removed`);
  }
  const expectedSignalFeeds = [
    "rss-bsky-wario64",
    "rss-bsky-steamdb",
    "rss-bsky-jasonschreier",
    "rss-bsky-geoffkeighley",
    "rss-bsky-shinobi602",
    "rss-lemmy-gaming",
    "rss-hn-gamedev",
    "rss-lobsters-games",
  ];
  for (const signalId of expectedSignalFeeds) {
    const entry = sources.find((s) => s.id === signalId);
    assert.ok(entry, `missing ${signalId}`);
    assert.equal(entry.kind, "rss");
    assert.equal(entry.tier, "T2");
    assert.equal(entry.participation_mode, "hot_signal");
    assert.equal(entry.interval_minutes, 60);
    if (signalId.startsWith("rss-bsky-")) {
      assert.equal(entry.config.summaryIsBody, true, `${signalId} must set summaryIsBody`);
    }
  }
  for (const t15Id of ["rss-unreal-engine", "rss-unity-blog", "rss-godot-blog", "rss-khronos-news"]) {
    const entry = sources.find((s) => s.id === t15Id);
    assert.ok(entry, `missing ${t15Id}`);
    assert.equal(entry.kind, "rss");
    assert.equal(entry.tier, "T1_5");
    assert.equal(entry.participation_mode, "editorial");
    assert.equal(entry.selection_class, "ecosystem");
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

  const pocketTactics = sources.find((s) => s.id === "rss-pocket-tactics");
  assert.ok(pocketTactics, "missing rss-pocket-tactics");
  const admittedPocketTactics = admitListing([
    { url: "https://www.pockettactics.com/free-monopoly-go-dice", title: "Free Monopoly Go dice links, new for today (December 2026)" },
    { url: "https://www.pockettactics.com/bingo-blitz/free-credits", title: "Bingo Blitz free credits December 2026" },
    { url: "https://www.pockettactics.com/coin-master/free-spins", title: "Coin Master free spins December 2026" },
    { url: "https://www.pockettactics.com/match-masters/free-coins", title: "Match Masters free coins links" },
    { url: "https://www.pockettactics.com/gamesir-x5-lite-review", title: "GameSir X5 Lite Xbox 25th anniversary controller review - a triumph for console lovers" },
    { url: "https://www.pockettactics.com/silver-palace-release", title: "New gacha game Silver Palace is out now" },
  ] as unknown as Candidate[], pocketTactics as unknown as SourceRow);
  assert.deepEqual(admittedPocketTactics.map((c) => c.url), [
    "https://www.pockettactics.com/gamesir-x5-lite-review",
    "https://www.pockettactics.com/silver-palace-release",
  ]);

  // Unified 6-category, 22-subtype tree consistency, tag priority, and legacy migration rules.
  assert.equal(CATEGORIES.length, 6);
  assert.equal(SUBTYPE_TAGS.length, 22);
  for (const sub of SUBTYPE_TAGS) {
    assert.ok(TAG_LABELS_EN[sub], `missing EN label for subtype ${sub}`);
    assert.ok(SUBTYPE_TO_CATEGORY[sub], `missing parent category for subtype ${sub}`);
  }
  for (const noisyKey of ["推荐", "盘点", "必玩", "游戏清单", "合集", "其他", "游戏推荐", "ea"]) {
    assert.equal(Object.hasOwn(TAG_SYNONYMS, noisyKey), false, noisyKey);
  }
  assert.deepEqual(normalizeTags(["新作公布", "盘点", "合集", "游戏推荐"]), ["新作公布"]);
  assert.deepEqual(normalizeTags(["新作公布", "游戏更新", "评测实测", "PC", "RPG"]), ["新作公布", "RPG", "PC"]);

  // Slotted taxonomy resolution: parent-child alignment, strong overrides, composite subject cap, priority sort, max 5.
  assert.deepEqual(
    resolveTaxonomy({
      category: "releases",
      subtype: "专访",
      platforms: ["PC", "主机", "掌机"],
      topics: ["RPG", "附带优惠", "动作游戏"],
      subjects: ["cdpr", "unknown-co", "playstation"],
      scope: "single",
    }),
    { category: "reviews", tags: ["专访", "CD Projekt RED", "PlayStation", "RPG", "附带优惠"], subjects: ["cdpr", "playstation"] },
  );
  assert.deepEqual(
    resolveTaxonomy({
      category: "deals",
      subtype: "限时免费",
      platforms: ["PC"],
      topics: ["附带优惠", "独立游戏"],
      subjects: ["epic", "ubisoft"],
      scope: "single",
    }),
    { category: "deals", tags: ["限时免费", "Epic Games", "育碧", "独立游戏", "PC"], subjects: ["epic", "ubisoft"] },
  );
  assert.deepEqual(
    resolveTaxonomy({
      category: "industry",
      subtype: "展会与奖项",
      platforms: ["PC", "主机"],
      topics: [],
      subjects: ["rockstar", "nintendo", "cdpr"],
      scope: "composite",
    }),
    { category: "industry", tags: ["展会与奖项", "Rockstar Games", "PC", "主机"], subjects: ["rockstar"] },
  );
  assert.deepEqual(
    resolveTaxonomy({ category: "hardware", subtype: "游戏发售", platforms: ["Switch"], topics: [], subjects: ["valve"], scope: "single" }),
    { category: "hardware", tags: ["硬件新品", "Steam", "主机"], subjects: ["valve"] },
  );
  assert.deepEqual(
    resolveTaxonomy({ category: null, subtype: null, tags: ["其他"], subjects: [] }),
    { category: null, tags: [], subjects: [] },
  );
  assert.equal(isRedundantCardTag("updates", "版本更新", "zh"), true);
  assert.equal(isRedundantCardTag("updates", "版本更新", "en"), true);
  assert.equal(isRedundantCardTag("updates", "DLC/资料片", "zh"), false);
  assert.equal(isRedundantCardTag("industry", "行业动态", "zh"), true);
  assert.equal(isRedundantCardTag("industry", "行业动态", "en"), true);

  // Legacy migration covers real production cases cleanly.
  assert.deepEqual(
    migrateLegacyClassification({ category: "platform-offers", tags: ["其他", "游戏硬件", "PC", "NVIDIA"], subjects: ["nvidia"], title: "NVIDIA Reflex 2 Frame Warp 现已登陆 THE FINALS" }),
    { category: "hardware", tags: ["系统与驱动", "NVIDIA", "PC"], subjects: ["nvidia"] },
  );
  assert.deepEqual(
    migrateLegacyClassification({ category: "platform-offers", tags: ["平台动态", "游戏硬件", "Steam"], subjects: ["valve"], title: "Steam Beta 更新引入后量子 ML-KEM 密钥交换" }),
    { category: "hardware", tags: ["平台功能", "Steam"], subjects: ["valve"] },
  );
  assert.deepEqual(
    migrateLegacyClassification({ category: "opinion", tags: ["评测", "RPG", "新作公布", "CD Projekt RED"], subjects: ["cdpr"], title: "《巫师4》叙事总监访谈：希里主演与选择系统进化" }),
    { category: "reviews", tags: ["专访", "CD Projekt RED", "RPG"], subjects: ["cdpr"] },
  );
  assert.deepEqual(
    migrateLegacyClassification({ category: "game-updates", tags: ["游戏更新", "抢先体验", "VR", "限时免费"], subjects: [], title: "《Marathon》1.3.0 更新加入 PvE 模式与免费试玩周" }),
    { category: "updates", tags: ["版本更新", "附带优惠", "VR"], subjects: [] },
  );
  assert.deepEqual(
    migrateLegacyClassification({ category: "game-releases", tags: ["新作公布", "其他", "Switch", "PlayStation", "Xbox", "PC", "卡普空", "任天堂"], subjects: ["capcom"], title: "卡普空公布《逆转裁判：新章》" }),
    { category: "releases", tags: ["新作公布", "卡普空", "主机", "PC"], subjects: ["capcom"] },
  );
  assert.deepEqual(
    migrateLegacyClassification({ category: "tip", tags: ["攻略", "动作游戏"], subjects: ["rockstar"], title: "《GTA 6》完美通关攻略" }),
    { category: "reviews", tags: ["实用攻略", "Rockstar Games", "动作游戏"], subjects: ["rockstar"] },
  );
  assert.deepEqual(
    migrateLegacyClassification({ category: "industry", tags: ["行业动态", "电竞", "政策/监管"], subjects: [], title: "电竞赛事新闻" }),
    { category: "industry", tags: ["电竞赛事"], subjects: [] },
  );
  assert.deepEqual(
    migrateLegacyClassification({ category: "game-offers", tags: ["优惠", "限时免费"], subjects: ["epic"], title: "Epic 喜加一" }),
    { category: "deals", tags: ["限时免费", "Epic Games"], subjects: ["epic"] },
  );
  assert.deepEqual(
    migrateLegacyClassification({ category: "game-updates", tags: ["游戏更新", "DLC"], subjects: [], title: "大型资料片发布" }),
    { category: "updates", tags: ["DLC/资料片"], subjects: [] },
  );
  assert.deepEqual(
    migrateLegacyClassification({ category: "game-releases", tags: ["新作公布", "游戏发售"], subjects: [], title: "今日正式发售" }),
    { category: "releases", tags: ["游戏发售"], subjects: [] },
  );
  assert.deepEqual(
    migrateLegacyClassification({ category: "game-releases", tags: ["新作公布", "抢先体验", "PC"], subjects: [], title: "新作宣布明年开启抢先体验" }),
    { category: "releases", tags: ["新作公布", "PC"], subjects: [] },
  );
  assert.equal(isRelease("releases", ["新作公布", "PC"]), false);
  assert.deepEqual(
    migrateLegacyClassification({ category: "game-releases", tags: ["抢先体验", "新作公布", "PC"], subjects: [], title: "新作宣布明年开启抢先体验" }),
    { category: "releases", tags: ["新作公布", "PC"], subjects: [] },
  );
  assert.deepEqual(
    migrateLegacyClassification({ category: "game-releases", tags: ["测试/试玩", "抢先体验", "PC"], subjects: [], title: "试玩版上线，下月开启抢先体验" }),
    { category: "releases", tags: ["测试/试玩", "PC"], subjects: [] },
  );
  const launchedEa = migrateLegacyClassification({ category: "game-releases", tags: ["游戏发售", "抢先体验", "PC"], subjects: [], title: "正式开启抢先体验" });
  assert.deepEqual(launchedEa, { category: "releases", tags: ["抢先体验", "PC"], subjects: [] });
  assert.equal(isRelease(launchedEa.category, launchedEa.tags), true);
  assert.deepEqual(
    migrateLegacyClassification({ category: "releases", tags: ["抢先体验", "PC"], subjects: [], title: "现已开启抢先体验" }),
    { category: "releases", tags: ["抢先体验", "PC"], subjects: [] },
  );
  assert.deepEqual(
    migrateLegacyClassification({ category: "platform-offers", tags: ["评测", "游戏硬件", "PC"], subjects: [], title: "RTX 5090 评测" }),
    { category: "reviews", tags: ["评测实测", "硬件外设", "PC"], subjects: [] },
  );
  assert.deepEqual(
    migrateLegacyClassification({ category: "reviews", tags: ["评测实测", "PC"], subjects: [], title: "KTC H27E6S 显示器评测" }),
    { category: "reviews", tags: ["评测实测", "硬件外设", "PC"], subjects: [] },
  );
  assert.deepEqual(
    migrateLegacyClassification({ category: "platform-offers", tags: ["平台动态", "评测", "游戏硬件"], subjects: [], title: "Steam Deck OLED 深度体验" }),
    { category: "reviews", tags: ["评测实测", "硬件外设"], subjects: [] },
  );
  assert.deepEqual(
    resolveTaxonomy({ category: "reviews", subtype: "评测实测", platforms: ["PC"], topics: ["硬件新品"], subjects: [], scope: "single" }),
    { category: "reviews", tags: ["评测实测", "硬件外设", "PC"], subjects: [] },
  );
  assert.deepEqual(
    resolveTaxonomy({ category: "hardware", subtype: "硬件新品", platforms: ["PC"], topics: ["硬件外设"], subjects: [], scope: "single" }),
    { category: "hardware", tags: ["硬件新品", "PC"], subjects: [] },
  );
  assert.deepEqual(
    normalizeTags(["评测实测", "硬件新品", "PC"], "reviews"),
    ["评测实测", "硬件外设", "PC"],
  );
  assert.deepEqual(
    normalizeTags(["硬件新品", "硬件外设", "PC"], "hardware"),
    ["硬件新品", "PC"],
  );
  assert.deepEqual(
    migrateOverrideFields({ title: "人工标题", selected: true, category: "tip", tags: ["攻略", "Switch", "entity:hoyoverse", "entity:invalid"] }),
    { next: { title: "人工标题", selected: true, category: "reviews", tags: ["实用攻略", "主机", "entity:hoyoverse"] }, changed: true },
  );
  assert.deepEqual(
    migrateOverrideFields({ title: "RTX 5090 实测精修", category: "platform-offers", tags: ["评测", "游戏硬件", "PC"] }),
    { next: { title: "RTX 5090 实测精修", category: "reviews", tags: ["评测实测", "硬件外设", "PC"] }, changed: true },
  );
  const tagOnlyHwReview = migrateOverrideFields({ tags: ["评测", "游戏硬件", "PC"] }, "hardware");
  assert.deepEqual(tagOnlyHwReview, { next: { category: "reviews", tags: ["评测实测", "硬件外设", "PC"] }, changed: true });
  assert.equal(migrateOverrideFields(tagOnlyHwReview.next, "reviews").changed, false);
  assert.equal(migrateOverrideFields({ title: "人工标题", category: "reviews", tags: ["实用攻略", "entity:hoyoverse"] }).changed, false);
  assert.deepEqual(
    migrateReportContent("daily", {
      sections: [
        { label: "新作与发售", labelEn: "New Releases", items: [{ itemId: "a" }] },
        { label: "更新与 DLC", labelEn: "Updates & DLC", items: [{ itemId: "b" }] },
        { label: "游戏硬件", labelEn: "Gaming Hardware", items: [{ itemId: "c" }] },
        { label: "行业动态", labelEn: "Industry", items: [{ itemId: "d" }] },
        { label: "攻略与评测", labelEn: "Guides & Reviews", items: [{ itemId: "e" }] },
      ],
    }),
    {
      next: {
        sections: [
          { label: "新作发售", labelEn: "New Releases", items: [{ itemId: "a" }] },
          { label: "版本更新", labelEn: "Updates & DLC", items: [{ itemId: "b" }] },
          { label: "硬件与平台", labelEn: "Hardware & Platforms", items: [{ itemId: "c" }] },
          { label: "行业与赛事", labelEn: "Industry & Esports", items: [{ itemId: "d" }] },
          { label: "评测与深度", labelEn: "Reviews & Guides", items: [{ itemId: "e" }] },
        ],
      },
      changed: true,
    },
  );
  const mergedDaily = migrateReportContent("daily", {
    sections: [
      { label: "优惠与订阅", labelEn: "Deals & Subscriptions", items: [{ itemId: "deal1" }] },
      { label: "新作与发售", labelEn: "New Releases", items: [{ itemId: "a" }, { itemId: "shared" }] },
      { label: "新作发售", labelEn: "New Releases", items: [{ itemId: "shared" }, { itemId: "b" }] },
    ],
  });
  assert.deepEqual(mergedDaily, {
    next: {
      sections: [
        { label: "新作发售", labelEn: "New Releases", items: [{ itemId: "a" }, { itemId: "shared" }, { itemId: "b" }] },
        { label: "优惠与订阅", labelEn: "Deals & Subscriptions", items: [{ itemId: "deal1" }] },
      ],
    },
    changed: true,
  });
  assert.equal(migrateReportContent("daily", mergedDaily.next).changed, false);
  assert.deepEqual(
    migrateReportContent("weekly", {
      themes: [
        { heading: "更新与 DLC", headingEn: "Updates & DLC", storyRefs: [{ itemId: "x" }] },
        { heading: "手写专题标题", headingEn: "Custom Theme", storyRefs: [{ itemId: "y" }] },
      ],
    }),
    {
      next: {
        themes: [
          { heading: "版本更新", headingEn: "Updates & DLC", storyRefs: [{ itemId: "x" }] },
          { heading: "手写专题标题", headingEn: "Custom Theme", storyRefs: [{ itemId: "y" }] },
        ],
      },
      changed: true,
    },
  );
  assert.deepEqual(
    migrateReportContent("weekly", {
      themes: [
        { heading: "新作与发售", headingEn: "New Releases", summary: "旧摘要", storyRefs: [{ itemId: "a" }] },
        { heading: "新作发售", headingEn: "New Releases", summary: "新摘要", storyRefs: [{ itemId: "b" }] },
      ],
    }),
    {
      next: {
        themes: [
          { heading: "新作发售", headingEn: "New Releases", summary: null, storyRefs: [{ itemId: "a" }, { itemId: "b" }] },
        ],
      },
      changed: true,
    },
  );
});

test("fetchRss falls back to description when RSS 2.0 items omit <title> (Bluesky format)", async () => {
  const res = await fetchRss({ id: "rss-bsky-test", kind: "rss", participation_mode: "hot_signal", uses: [], config: { feedUrl: `${site}/bsky.xml`, summaryIsBody: true } } as unknown as SourceRow);
  assert.equal(res.candidates.length, 1);
  assert.equal(res.candidates[0]!.url, "https://bsky.app/profile/wario64.bsky.social/post/abc");
  assert.equal(res.candidates[0]!.title, "Metaphor: ReFantazio is $19.99 on Amazon today.");
  assert.equal(res.candidates[0]!.bodyStatus, "ok");
});
