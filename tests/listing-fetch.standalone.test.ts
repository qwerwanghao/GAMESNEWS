// Free listing reads: one retry after a dropped connection or an upstream 500, YouTube's intermittent
// missing feed included, and nothing else is read twice. Without live services or a database.
import assert from "node:assert/strict";
import { syncBuiltinESMExports } from "node:module";
import { after, mock, test } from "node:test";
import timersPromises from "node:timers/promises";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { config } from "@gamesnews/backend/config";
import { fetchListing, formatSourceError } from "@gamesnews/backend/sources/listing-fetch";
import { fetchRss } from "@gamesnews/backend/sources/rss";
import { fetchWebList } from "@gamesnews/backend/sources/web-list";
import { unsupportedConfig } from "@gamesnews/backend/sources/config-keys";
import { fetchJsonList } from "@gamesnews/backend/sources/json-list";
import type { SourceRow } from "@gamesnews/backend/sources/types";

const previousDispatcher = getGlobalDispatcher();
const previousPrivate = config.allowPrivateNetworkFetch;
const previousProxy = config.egressProxyUrl;
const mockAgent = new MockAgent();
mockAgent.disableNetConnect();
setGlobalDispatcher(mockAgent);
config.allowPrivateNetworkFetch = true;
config.egressProxyUrl = null;
// The pause before the retry is not what is under test.
mock.method(timersPromises, "setTimeout", async () => undefined);
syncBuiltinESMExports();
after(async () => {
  mock.restoreAll();
  syncBuiltinESMExports();
  config.allowPrivateNetworkFetch = previousPrivate;
  config.egressProxyUrl = previousProxy;
  setGlobalDispatcher(previousDispatcher);
  await mockAgent.close();
});

const origin = "https://publisher.invalid";
const channelPath = "/feeds/videos.xml?channel_id=UCV03SRZXJEz-hchIAogeJOg";
const youtube = "https://www.youtube.com";
const xml = '<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>A new video</title><link href="https://www.youtube.com/watch?v=video"/><published>2026-10-02T19:44:06Z</published></entry></feed>';
const source = (kind: string, config: Record<string, unknown>, cursor: SourceRow["cursor"] = null) =>
  ({ id: "listing-retry", kind, config, cursor, participation_mode: "editorial" }) as SourceRow;
const dropped = (message = "Client network socket disconnected before secure TLS connection was established") =>
  Object.assign(new Error(message), { code: "ECONNRESET" });

test("RSS, HTML and JSON listings recover from a dropped connection, a second drop fails", async () => {
  for (const [kind, path, body] of [
    ["rss", "/rss.xml", xml],
    ["web_list", "/blog", '<a href="/blog/post"><h3>A new post</h3><p>October 02, 2026</p></a>'],
    ["json_list", "/items", JSON.stringify([{ title: "A new post", url: origin + "/post" }])],
  ] as const) {
    mockAgent.get(origin).intercept({ path }).replyWithError(dropped());
    mockAgent.get(origin).intercept({ path }).reply(200, body);
    const items = kind === "rss" ? (await fetchRss(source(kind, { feedUrl: origin + path }))).candidates
      : kind === "web_list" ? await fetchWebList(source(kind, { url: origin + path, parseMode: "html", itemSelector: "a:has(h3)", titleSelector: "h3", publishedAtSelector: "p", publishedAtUtcOffset: "+00:00" }))
      : await fetchJsonList(source(kind, { url: origin + path, titlePaths: ["title"], urlTemplate: "{raw:url}" }));
    assert.equal(items.length, 1, kind);
    assert.match(items[0]!.title, /^A new /);
  }
  const failure = dropped("Socket closed");
  mockAgent.get(origin).intercept({ path: "/twice" }).replyWithError(failure).times(2);
  mockAgent.get(origin).intercept({ path: "/twice" }).reply(200, "Must not be read");
  await assert.rejects(fetchListing(origin + "/twice"), (error: Error) => (error.cause as NodeJS.ErrnoException)?.code === failure.code);
  assert.equal(mockAgent.pendingInterceptors().filter(i => i.path === "/twice").length, 1);
});

test("YouTube's intermittent 404 is retried with the same validators and accepts a valid 304", async () => {
  const s = source("rss", { feedUrl: youtube + channelPath });
  mockAgent.get(youtube).intercept({ path: channelPath }).reply(200, xml, { headers: { etag: '"saved"' } });
  const first = await fetchRss(s);
  assert.equal(first.candidates.length, 1);
  s.cursor = { rss: first.validator };
  for (const status of [404, 304]) {
    mockAgent.get(youtube).intercept({ path: channelPath, headers: { "if-none-match": '"saved"' } }).reply(status, "");
  }
  const second = await fetchRss(s);
  assert.equal(second.notModified, true);
  assert.deepEqual(second.candidates, []);
  assert.equal(second.validator.etag, '"saved"');
});

test("upstream 500 is retried once, but ordinary missing URLs and access/rate refusals are read once", async () => {
  mockAgent.get(origin).intercept({ path: "/temporary" }).reply(500, "Temporary error");
  mockAgent.get(origin).intercept({ path: "/temporary" }).reply(200, "Recovered");
  assert.equal((await fetchListing(origin + "/temporary")).text(), "Recovered");
  for (const [host, path, status] of [
    [origin, "/missing", 404], [origin, "/auth", 401], [origin, "/verify", 403], [origin, "/rate", 429],
    ["https://www.youtube.com.evil.invalid", channelPath, 404], [youtube, "/watch?v=missing", 404],
  ] as const) {
    let hits = 0;
    mockAgent.get(host).intercept({ path }).reply(status, () => { hits++; return "Refused"; }).persist();
    assert.equal((await fetchListing(host + path)).status, status);
    assert.equal(hits, 1, host + path);
  }
});

const riot = "https://www.riotgames.com";
const news = riot + "/en/news/";
const mapSource = (url = riot + "/sitemap.xml") => source("web_list", { url, parseMode: "sitemap", allowUrlPrefixes: [news] });
const mapXml = (...urls: string[]) => `<urlset>${urls.map(url => `<url><loc>${url}</loc><lastmod>2026-12-15</lastmod></url>`).join("")}</urlset>`;
const articlePage = (name: string) => `<html><head><link rel="canonical" href="${news + name}"><script type="application/ld+json">{"datePublished":"2026-11-01T00:00:00Z"}</script></head><body><article><h1>${name}</h1><p>${"An official update to the game and the tournament rules. ".repeat(12)}</p></article></body></html>`;

test("sitemap rejects unsafe entries before any reads, orders ties and preserves valid articles alongside failures", async () => {
  const pool = mockAgent.get(riot);
  const hits: string[] = [];
  pool.intercept({ path: "/sitemap.xml" }).reply(200, mapXml(
    news, news + "a/", news + "a/b", news + "a?x", news + "a#y", news + "%2e%2e/x", news.replace("//", "//user@") + "a",
    news.replace("https:", "http:") + "a", origin + "/en/news/a", riot + "/en/other",
    news + "d", news + "c", news + "a", news + "b", news + "a",
  ));
  pool.intercept({ path: "/en/news/b" }).reply(302, "", { headers: { location: news + "trap" } });
  pool.intercept({ path: /.*/ }).reply(200, ({ path }) => { hits.push(path); return articlePage(path.split("/").at(-1)!); }).times(4);
  let failed = 0;
  const items = await fetchWebList(mapSource(), n => { failed = n; });
  assert.deepEqual(hits, ["/en/news/a", "/en/news/c"]);
  assert.equal(failed, 1);
  assert.deepEqual(items.map(i => [i.title, i.publishedAt?.toISOString()]), [["a", "2026-11-01T00:00:00.000Z"], ["c", "2026-11-01T00:00:00.000Z"]]);
});

test("sitemap never follows listing redirects, accepts no directories, and fails closed on unusable articles", async () => {
  const base = "https://publisher.invalid";
  const draft = (url: string) => source("web_list", { url, parseMode: "sitemap", allowUrlPrefixes: [base + "/en/news/"] });
  for (const url of ["http://publisher.invalid/sitemap.xml", "https://user@publisher.invalid/sitemap.xml", base + "/other"]) {
    await assert.rejects(fetchWebList(draft(url)), /sitemap URL/);
  }
  const pool = mockAgent.get(base);
  const map = draft(base + "/sitemap.xml");
  pool.intercept({ path: "/sitemap.xml" }).reply(302, "", { headers: { location: base + "/elsewhere" } });
  await assert.rejects(fetchWebList(map), /redirect/i);
  pool.intercept({ path: "/sitemap.xml" }).reply(200, mapXml(base + "/en/news/"));
  await assert.rejects(fetchWebList(map), /no items/);
  pool.intercept({ path: "/sitemap.xml" }).reply(200, mapXml(...["a", "b", "c"].map(name => base + "/en/news/" + name)));
  pool.intercept({ path: "/en/news/a" }).reply(200, articlePage("a"));
  pool.intercept({ path: "/en/news/b" }).reply(200, articlePage("b").replace(riot, base).replace("datePublished", "dateModified"));
  pool.intercept({ path: "/en/news/c" }).reply(200, articlePage("c").replace(riot, base).replace("<h1>c</h1>", ""));
  await assert.rejects(fetchWebList(map), /3 sitemap articles failed/);
});

const riotCard = (n: number) => `<div class="summary summary--game-meta"><a class="summary__overlay-link" href="/en/news/old-${n}"><span class="is-vhidden">Old story ${n}</span></a><div class="summary__content"><span>Old story ${n}</span><p>Historical card blurb ${n} that must never read as the article body.</p></div></div>`;
const fixtureOrigin = "https://riot-news.example";
const fixtureNews = fixtureOrigin + "/en/news/";
const fixtureMapSource = () => source("web_list", { url: fixtureOrigin + "/sitemap.xml", parseMode: "sitemap", allowUrlPrefixes: [fixtureNews], bodySelector: ".article-body" });
const riotPage = (name: string, hasBody = true) => {
  const prose = "The official post explains the winter schedule, tournament results and the changes players can expect next season. ".repeat(3);
  const body = hasBody ? `<div class="article-body"><div class="widget"><div class="prose"><p>${prose}</p><h2>What changes</h2><p>See <a href="/en/news/faq">the FAQ</a>.</p><figure><img src="https://cdn.example/schedule.jpg" width="640" height="360" alt="Schedule"></figure></div></div></div>` : "";
  return `<html><head><title>${name} | Riot Games</title><link rel="canonical" href="${fixtureNews + name}">` +
    `<script type="application/ld+json">[{"@context":"https://schema.org","@type":"WebPage","name":"${name}"},{"@context":"https://schema.org","@type":"Article","headline":"${name}","datePublished":"2026-12-18T23:00:00.000Z"}]</script></head>` +
    `<body><main><header class="article-header"><h1>${name}</h1><strong>Dec 18, 2026</strong></header>${body}` +
    `<div class="widget__wrapper widget__wrapper--latestnews"><div class="latest-news"><div class="grid">${Array.from({ length: 40 }, (_, i) => riotCard(i)).join("")}</div></div></div>` +
    `</main></body></html>`;
};

test("sitemap reads the declared body container instead of the page's recommendation stream", async () => {
  const pool = mockAgent.get(fixtureOrigin);
  const withBody = fixtureMapSource();
  assert.deepEqual(unsupportedConfig("web_list", withBody.config), []);
  pool.intercept({ path: "/sitemap.xml" }).reply(200, mapXml(fixtureNews + "winter-break"));
  pool.intercept({ path: "/en/news/winter-break" }).reply(200, riotPage("winter-break"));
  const [item] = await fetchWebList(withBody);
  assert.equal(item!.title, "winter-break");
  assert.equal(item!.publishedAt?.toISOString(), "2026-12-18T23:00:00.000Z");
  assert.equal(item!.bodyStatus, "ok");
  assert.match(item!.bodyText!, /winter schedule, tournament results/);
  assert.match(item!.bodyText!, /What changes/);
  assert.doesNotMatch(item!.bodyText!, /Historical card blurb|Old story/);
  assert.match(item!.bodyHtml!, new RegExp(`href="${fixtureOrigin}/en/news/faq"`));
  assert.doesNotMatch(item!.bodyHtml!, /latest-news|summary__/);
  assert.deepEqual(item!.media?.map((m) => m.url), ["https://cdn.example/schedule.jpg"]);
});

test("a missing declared body container fails instead of storing the recommendation stream", async () => {
  const pool = mockAgent.get(fixtureOrigin);
  const withBody = fixtureMapSource();
  pool.intercept({ path: "/sitemap.xml" }).reply(200, mapXml(fixtureNews + "missing-body"));
  pool.intercept({ path: "/en/news/missing-body" }).reply(200, riotPage("missing-body", false));
  await assert.rejects(fetchWebList(withBody), /1 sitemap articles failed/);
});

test("formatSourceError preserves sanitized error.cause for fetch failed and stays TRANSIENT-compatible", () => {
  const nested = new TypeError("fetch failed", {
    cause: Object.assign(new Error("Connect Timeout Error (attempted address: api.example.com?token=secret123456)"), { code: "UND_ERR_CONNECT_TIMEOUT" }),
  });
  const formatted = formatSourceError(nested);
  assert.match(formatted, /^fetch failed \(UND_ERR_CONNECT_TIMEOUT: Connect Timeout Error/);
  assert.doesNotMatch(formatted, /secret123456/);
  assert.match(formatted, /^([A-Za-z]*Error: )?(fetch failed|The operation was aborted due to timeout|Client network socket disconnected|other side closed|Connect Timeout Error|DNS lookup failed|((jina|socialdata) )?HTTP [0-9]{3})/);

  const agg = new TypeError("fetch failed", {
    cause: new AggregateError([Object.assign(new Error("refused"), { code: "ECONNREFUSED" })], "all failed"),
  });
  assert.match(formatSourceError(agg), /^fetch failed \(AggregateError\(ECONNREFUSED refused\)\)$/);

  assert.equal(formatSourceError(new Error("feed parse error: unexpected token")), "feed parse error: unexpected token");
});

test("connect timeout on attempt 0 leaves retry budget and recovers on attempt 1", async () => {
  const err = new TypeError("fetch failed", {
    cause: Object.assign(new Error("Connect Timeout Error"), { code: "UND_ERR_CONNECT_TIMEOUT" }),
  });
  const pool = mockAgent.get(origin);
  pool.intercept({ path: "/mihoyo-slow" }).replyWithError(err);
  pool.intercept({ path: "/mihoyo-slow" }).reply(200, JSON.stringify([{ title: "Genshin Update", url: origin + "/genshin" }]));
  const items = await fetchJsonList(source("json_list", {
    url: origin + "/mihoyo-slow",
    titlePaths: ["title"],
    urlTemplate: "{raw:url}",
  }));
  assert.equal(items.length, 1);
  assert.equal(items[0]!.title, "Genshin Update");
});
