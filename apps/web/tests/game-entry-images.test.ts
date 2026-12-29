import assert from "node:assert/strict";
import { test } from "node:test";
import { renderPage } from "./render.ts";
import { chromium, expect } from "@playwright/test";
import { fakeApi, startWebServer, visit } from "./web-server.ts";

const image = (name: string) => ({
  url: `https://cdn.example/${name}.jpg`,
  srcSet: [336, 480, 720, 1200, 1600].map((width) => `https://cdn.example/${name}-${width}.jpg ${width}w`).join(", "),
  width: 640, height: 360, alt: `${name}画面`, sourceUrl: `https://source.example/${name}`,
});
const review = (name: string) => ({
  title: `${name}深度评测`,
  source: "游民星空",
  url: `https://review.example/${name}`,
  summary: `${name}凭借严谨的关卡节奏、清晰的分工配合与极易上手的引导体验获得深度好评，本文梳理了核心玩法亮点与适用场景。`,
});
const pick = {
  slug: "example",
  kind: "tga",
  title: "推荐",
  description: "介绍",
  updatedAt: "2026-01-01",
  years: [{ year: 2026, winner: "Winner", winnerImage: image("winner"), review: review("winner"), nominees: [{ name: "Nominee", image: image("nominee") }, { name: "No image", image: null }], sourceUrl: "https://source.example/award" }],
};
const genreRanking = (slug = "action", label = "动作") => ({
  slug,
  label,
  title: `${label}游戏热度榜`,
  group: "core",
  description: "说明",
  sourceUrl: `https://store.steampowered.com/category/${slug}/`,
  fetchedAt: "2026-11-18T09:25:00.000Z",
  items: [
    {
      rank: 1, appid: 730, title: "Counter-Strike 2", url: "https://store.steampowered.com/app/730/",
      isFree: true, finalPrice: null, normalPrice: null, discountPercent: 0, currency: "CNY" as const,
      reviewLabel: "特别好评", percentPositive: 88, reviewCount: 1423005, releaseDate: "2012-08-21",
      image: image("game"),
    },
    {
      rank: 2, appid: 1771300, title: "天国：拯救2", url: "https://store.steampowered.com/app/1771300/",
      isFree: false, finalPrice: 7524, normalPrice: 22800, discountPercent: 67, currency: "CNY" as const,
      reviewLabel: "特别好评", percentPositive: 92, reviewCount: 31780, releaseDate: "2025-02-04",
      image: image("game"),
    },
  ],
});
const portal2HistoricalLow = { source: "itad", country: "CN", currency: "CNY", shop: "Steam", itadId: "018d937f-21e1-728e-86d7-9acb3c59f2bb", price: 300, at: "2019-06-26T03:09:50+02:00", checkedAt: "2026-11-17T08:00:00.000Z", url: "https://isthereanydeal.com/game/portal-2/", coverageSince: null };

test("pick TGA pages show the winner, nominee covers, and in-depth review summary", async () => {
  const { default: Page } = await import("../../../modules/game-discovery/web/routes/picks.tsx");
  const html = await renderPage(Page, { pick, tabs: [pick] });
  for (const name of ["winner", "nominee"]) {
    assert.ok(html.includes(`src="https://cdn.example/${name}.jpg"`));
    assert.ok(html.includes(`alt="${name}画面"`));
    assert.ok(html.includes(`href="https://source.example/${name}"`));
  }
  assert.ok(html.includes("No image"));
  assert.ok(html.includes('href="https://source.example/award"'));
  assert.ok(html.includes("游民星空"));
  assert.ok(html.includes("(ZH)"));
  assert.ok(html.includes("Critic review summary"));
  assert.ok(html.includes('aria-label="Read review: winner深度评测"'));
  assert.ok(html.includes('href="https://review.example/winner"'));
  assert.equal((html.match(/<img\b/g) ?? []).length, 2);
  assert.equal((html.match(/href="\/all\?q=Winner"/g) ?? []).length, 1);
  assert.ok(html.includes('href="/all?q=Nominee"'));
  assert.ok(html.includes('href="/all?q=No%20image"'));
  assert.equal((html.match(/loading="eager"/g) ?? []).length, 2);
  assert.match(html, /fetchPriority="high"|fetchpriority="high"/i);
  assert.ok(html.includes("winner-720.jpg 720w"));
  assert.ok(!html.includes("winner-1200.jpg 1200w"));
  assert.ok(html.includes("nominee-720.jpg 720w"));
  assert.ok(!html.includes("nominee-1200.jpg 1200w"));

  const twoYearPick = {
    ...pick,
    years: [
      pick.years[0]!,
      { year: 2025, winner: "Champion2025", winnerImage: image("champion-2025"), review: review("champion-2025"), nominees: [{ name: "Contender2025", image: image("contender-2025") }] },
    ],
  };
  const yearHtml = await renderPage(Page, { pick: twoYearPick, tabs: [twoYearPick], years: [2026, 2025], activeYear: 2025, totalCount: 5 });
  assert.ok(yearHtml.includes("Champion2025"));
  assert.ok(yearHtml.includes("Contender2025"));
  assert.ok(!yearHtml.includes("Winner"));
  assert.ok(!yearHtml.includes("Nominee"));
  assert.ok(yearHtml.includes('href="/picks/example/2026"'));
  assert.ok(yearHtml.includes('href="/picks/example/2025"'));
  assert.match(yearHtml, /href="\/picks\/example\/2025"[^>]*aria-current="page"|aria-current="page"[^>]*href="\/picks\/example\/2025"/);
  assert.ok(!yearHtml.includes('href="#year-'));
});

test("editorial picks show each game cover, note, and authoritative review link", async () => {
  const { default: Page } = await import("../../../modules/game-discovery/web/routes/picks.tsx");
  const html = await renderPage(Page, {
    pick: { ...pick, kind: "editorial", years: undefined, items: [{ rank: 1, name: "Game", note: "说明", review: review("game"), image: image("game") }] },
    tabs: [pick],
  });
  assert.ok(html.includes('src="https://cdn.example/game.jpg"'));
  assert.ok(html.includes("说明"));
  assert.ok(html.includes("Read review"));
  assert.ok(html.includes('title="game深度评测"'));
  assert.ok(html.includes('aria-label="Read review: game深度评测"'));
  assert.ok(html.includes('href="https://review.example/game"'));
  assert.ok(html.includes('href="/all?q=Game"'));
  assert.match(html, /loading="eager"/);
  assert.match(html, /fetchPriority="high"|fetchpriority="high"/i);
  assert.ok(html.includes("game-720.jpg 720w"));
  assert.ok(!html.includes("game-1200.jpg 1200w"));
});

test("genre rankings show Steam Top 10 covers, review stats, prices, and genre chips", async () => {
  const { default: Page } = await import("../../../modules/game-discovery/web/routes/rankings.tsx");
  const action = genreRanking("action", "动作");
  const rpg = genreRanking("rpg", "角色扮演");
  const html = await renderPage(Page, {
    fetchedAt: "2026-11-18T09:25:00.000Z",
    groups: [{ key: "core", name: "核心动作与角色扮演" }],
    genres: [action, rpg],
    activeSlug: "action",
    isDetail: false,
  });
  assert.ok(html.includes("动作游戏热度榜"));
  assert.ok(html.includes('href="/rankings/action"'));
  assert.ok(html.includes('href="/rankings/rpg"'));
  assert.ok(html.includes("Free to Play"));
  assert.ok(html.includes("-67%"));
  assert.ok(html.includes("75.24"));
  assert.ok(html.includes("Very Positive · 88%"));
  assert.ok(html.includes('src="https://cdn.example/game.jpg"'));
  assert.ok(html.includes('href="https://store.steampowered.com/app/730/"'));
  assert.ok(html.includes('href="/all?q=Counter-Strike%202"'));
  assert.ok(html.includes(`href="/all?q=${encodeURIComponent("天国 拯救 2")}"`));
  assert.match(html, /loading="eager"/);
  assert.match(html, /fetchPriority="high"|fetchpriority="high"/i);
  assert.ok(html.includes("game-720.jpg 720w"));
  assert.ok(!html.includes("game-1200.jpg 1200w"));
});

test("free and Steam offers show their own covers and keep store links", async () => {
  const { default: Page } = await import("../../../modules/game-discovery/web/routes/freebies.tsx");
  const data = { freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, free: [{ store: "epic", storeName: "Epic", title: "Free", url: "https://store.example/free", originalPrice: 100, currency: "CNY", startsAt: null, endsAt: null, image: image("free") }], steam: [{ appid: 1, title: "Steam", url: "https://store.example/steam", discountPercent: 50, finalPrice: 100, normalPrice: 200, trackedLow: 100, trackedLowAt: "2026-01-01", currency: "CNY", image: image("steam") }], steamLows: [{ appid: 2, title: "Low", url: "https://store.steampowered.com/app/2/", currency: "CNY", normalPrice: 200, finalPrice: 50, discountPercent: 75, lowPrice: 50, lowAt: "2026-11-01T00:00:00Z", checkedAt: "2026-11-18T00:00:00Z", itadId: portal2HistoricalLow.itadId, itadUrl: portal2HistoricalLow.url, image: image("low") }] };
  const freeHtml = await renderPage(Page, { data, steam: false });
  assert.ok(freeHtml.includes('src="https://cdn.example/free.jpg"'));
  assert.ok(freeHtml.includes('href="https://source.example/free"'));
  assert.ok(freeHtml.includes('href="https://store.example/free"'));
  assert.ok(freeHtml.includes('href="/all?q=Free"'));
  assert.doesNotMatch(freeHtml, /sizes="auto\b/);
  assert.match(freeHtml, /loading="eager"/);
  assert.match(freeHtml, /fetchPriority="high"|fetchpriority="high"/i);
  assert.ok(freeHtml.includes("free-1200.jpg 1200w"));
  assert.ok(!freeHtml.includes("free-1600.jpg 1600w"));

  const steamHtml = await renderPage(Page, { data, steam: true });
  assert.ok(steamHtml.includes('src="https://cdn.example/steam.jpg"'));
  assert.ok(steamHtml.includes('src="https://cdn.example/low.jpg"'));
  assert.ok(steamHtml.includes('href="/all?q=Low"'));
  assert.ok(steamHtml.includes('href="/all?q=Steam"'));
  assert.match(steamHtml, /loading="eager"/);
  assert.match(steamHtml, /fetchPriority="high"|fetchpriority="high"/i);
  assert.ok(steamHtml.includes("low-720.jpg 720w"));
  assert.ok(!steamHtml.includes("low-1200.jpg 1200w"));
  assert.ok(steamHtml.includes("steam-720.jpg 720w"));
  assert.ok(!steamHtml.includes("steam-1200.jpg 1200w"));
});

test("free page keeps the GamerPower entry separate from verified Epic offers", async () => {
  const { default: Page } = await import("../../../modules/game-discovery/web/routes/freebies.tsx");
  const data = { freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, steamLows: [], free: [], steam: [] };
  const html = await renderPage(Page, { data, steam: false });
  assert.ok(html.includes("More giveaways"));
  assert.ok(html.includes('href="https://www.gamerpower.com/giveaways"'));
  assert.ok(html.includes("Not individually verified by GAMESNEWS"));
  assert.ok(!html.includes("已收录 0 项"));
});

test("Steam current lows split the first 100 ranked games into five pages and keep source links", async (t) => {
  const { default: Page, loader } = await import("../../../modules/game-discovery/web/routes/freebies.tsx");
  const deal = { appid: 620, title: "Portal 2", url: "https://store.steampowered.com/app/620/", currency: "CNY",
    normalPrice: 4500, finalPrice: 900, discountPercent: 80, lowPrice: 900, lowAt: "2019-06-26T03:09:50+02:00",
    checkedAt: "2026-11-18T00:00:00.000Z", itadId: portal2HistoricalLow.itadId, itadUrl: portal2HistoricalLow.url, image: image("portal-low") };
  const data = { freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, lowsFetchedAt: "2026-11-18T00:00:00.000Z",
    steamLowTotal: 1200, steamLows: [deal, ...Array.from({ length: 100 }, (_, i) => ({ ...deal, appid: i + 1, title: `Ranked deal ${i + 2}` }))], free: [], steam: [] };
  t.mock.method(globalThis, "fetch", async () => Response.json(data));
  const loadPage = async (query = "") => (await loader({ request: new Request(`http://localhost/freebies/steam${query}`) } as never)).data;
  const html = await renderPage(Page, await loadPage());
  assert.ok(html.includes("Current historical lows"));
  assert.match(html, /Steam China/);
  assert.ok(html.includes('href="https://isthereanydeal.com/"'));
  assert.ok(html.includes("ITAD low"));
  assert.match(html, /9\.00/);
  assert.match(html, /2019-06-26/);
  assert.ok(html.includes(`href="${deal.itadUrl}"`));
  assert.ok(html.includes(`href="${deal.url}"`));
  assert.equal((html.match(/ITAD page/g) ?? []).length, 20);
  assert.ok(html.includes('href="/freebies/steam?page=2"'));
  assert.ok(html.includes('href="/freebies/steam?page=5"'));
  assert.ok(!html.includes("Ranked deal 21"));
  assert.ok(html.includes('src="https://cdn.example/portal-low.jpg"'));
  const pages = await Promise.all([1, 2, 3, 4, 5].map(page => loadPage(`?page=${page}`)));
  assert.deepEqual(pages.flatMap(page => page.data.steamLows.map(row => row.appid)), data.steamLows.slice(0, 100).map(row => row.appid));
  assert.equal((await loadPage("?page=99")).data.steamLows.at(-1)?.title, "Ranked deal 100");
  assert.equal((await loadPage("?page=invalid")).data.steamLows[0]?.title, deal.title);
  data.steamLows.length = 21;
  assert.equal((await loadPage("?page=5")).data.steamLows.length, 1);
});

test("Steam rows attribute verified China-region CNY history to ITAD with its date and original page", async () => {
  const { default: Page } = await import("../../../modules/game-discovery/web/routes/freebies.tsx");
  const historicalLow = portal2HistoricalLow;
  const data = { freeFetchedAt: null, pricesFetchedAt: historicalLow.checkedAt, priceSince: "2026-11-01", free: [], steam: [
    { appid: 620, title: "Portal 2", url: "https://store.steampowered.com/app/620/", discountPercent: 80, finalPrice: 900, normalPrice: 4500, trackedLow: 900, trackedLowAt: "2026-11-01T08:00:00.000Z", currency: "CNY", image: image("portal-2"), historicalLow },
  ] };
  const html = await renderPage(Page, { data, steam: true });
  assert.ok(html.includes("ITAD low"), "the external historical record is labelled separately from site tracking");
  assert.ok(html.includes("Steam China · CNY"), "the shop, region and native currency are explicit");
  assert.match(html, /CN¥3\.00|CN￥3\.00|[¥￥]3\.00/, "CNY minor units are rendered as yuan, not converted USD");
  assert.match(html, /Low on[\s\S]*2019-06-26/, "the historical price date keeps its year");
  assert.ok(html.includes(`href="${historicalLow.url}"`), "the provider-supplied original game page is clickable");
  assert.ok(html.includes("Coverage start dates are unknown"));
  assert.ok(html.includes("full history back to launch is not guaranteed"));
  assert.ok(html.includes("2026-11-01"), "site tracking keeps its own start rather than the historical price date");
  assert.ok(html.includes("prior history is not included"));
  assert.ok(html.includes('src="https://cdn.example/portal-2.jpg"'));
  assert.ok(html.includes('href="https://store.steampowered.com/app/620/"'));

  const zhHtml = await renderPage(Page, { data, steam: true }, "zh");
  assert.ok(zhHtml.includes("ITAD 记录史低"));
  assert.ok(zhHtml.includes("Steam 国区 · CNY"));
});

test("Steam rows reject mismatched or malformed historical records instead of verifying them", async () => {
  const { default: Page } = await import("../../../modules/game-discovery/web/routes/freebies.tsx");
  const invalid = [
    ["source", { source: "other" }], ["country", { country: "US" }], ["currency", { currency: "USD" }], ["shop", { shop: "GOG" }],
    ["negative price", { price: -1 }], ["fractional cents", { price: 0.5 }], ["string price", { price: "300" }], ["null price", { price: null }],
    ["NaN price", { price: NaN }], ["infinite price", { price: Infinity }], ["unsafe integer price", { price: Number.MAX_SAFE_INTEGER + 1 }],
    ["invalid date", { at: "not-a-date" }], ["invalid check date", { checkedAt: "not-a-date" }], ["missing identity", { itadId: "" }],
    ["missing source URL", { url: undefined }], ["non-HTTPS source URL", { url: "javascript:alert(1)" }],
    ["wrong source host", { url: "https://isthereanydeal.com.evil.example/game/portal-2/" }],
  ] as const;
  for (const [name, over] of invalid) {
    const data = { freeFetchedAt: null, pricesFetchedAt: null, priceSince: "2026-11-01", free: [], steam: [
      { appid: 620, title: "Portal 2", url: "https://store.steampowered.com/app/620/", discountPercent: 80, finalPrice: 900, normalPrice: 4500, trackedLow: 900, trackedLowAt: "2026-11-01", currency: "CNY", image: image("portal-2"), historicalLow: { ...portal2HistoricalLow, ...over } },
    ] };
    const html = await renderPage(Page, { data, steam: true });
    const row = html.match(/<li\b[^>]*>[\s\S]*?<\/li>/)?.[0] ?? "";
    assert.ok(row.includes("No verified ITAD history yet"), `${name}: a bad DTO is not a verified China-region historical low`);
    assert.ok(!row.includes("ITAD low"), `${name}: no verified-record label`);
    assert.ok(row.includes("Tracked low"), `${name}: tracking data stays available`);
    assert.ok(row.includes('src="https://cdn.example/portal-2.jpg"'), `${name}: covers stay available`);
  }
});

test("Steam rows ignore obsolete USD records and keep unverified history separate from site tracking", async () => {
  const { default: Page } = await import("../../../modules/game-discovery/web/routes/freebies.tsx");
  const data = { freeFetchedAt: null, pricesFetchedAt: null, priceSince: "2026-11-01", free: [], steam: [
    { appid: 1, title: "With record", url: "https://store.example/steam", discountPercent: 50, finalPrice: 100, normalPrice: 200, trackedLow: 100, trackedLowAt: "2026-11-01", currency: "CNY", image: image("steam"), usdAllTimeLow: { price: 775, at: "2026-09-20T12:00:00.000Z" } },
    { appid: 2, title: "No record", url: "https://store.example/none", discountPercent: 30, finalPrice: 300, normalPrice: 400, trackedLow: 300, trackedLowAt: "2026-11-01", currency: "CNY", image: image("none"), usdAllTimeLow: null, historicalLow: null },
  ] };
  const html = await renderPage(Page, { data, steam: true });
  assert.ok(!html.includes("CheapShark"), "obsolete USD records are not shown");
  assert.ok(!html.includes("7.75"), "the USD price is not presented as a China-region price");
  const rows = html.match(/<li\b[^>]*>[\s\S]*?<\/li>/g) ?? [];
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.ok(row.includes("No verified ITAD history yet"), "both missing and null history get an explicit per-game state");
    assert.ok(row.includes("Tracked low"), "every game keeps its own tracked CNY low");
  }
  assert.ok(html.includes("2026-11-01"), "the site's tracking start remains visible");
  assert.ok(html.includes("prior history is not included"), "the history limitation is explicit");
  assert.ok(!html.includes("New tracked low"), "a current price equal to the tracked low is not itself a new low");
  const newer = await renderPage(Page, { data: { ...data, steam: [{ ...data.steam[0], isNewLow: true }] }, steam: true });
  assert.ok(newer.includes("New tracked low"), "an explicit isNewLow still means only a tracking-period new low");
});

test("Steam metadata describes conditional ITAD history without promising full historical coverage", async () => {
  const { meta } = await import("../../../modules/game-discovery/web/routes/freebies.tsx");
  const enSteam = meta({ loaderData: { steam: true } } as never);
  const enDesc = String((enSteam.find(tag => "name" in tag && tag.name === "description") as { content?: string })?.content ?? "");
  assert.ok(enDesc.includes("ITAD recorded historical lows"));
  const steam = meta({ loaderData: { steam: true }, location: { search: "?lang=zh" } } as never);
  const description = steam.find(tag => "name" in tag && tag.name === "description");
  assert.ok(description && "content" in description);
  const content = String(description.content);
  assert.ok(content.includes("ITAD 记录史低"));
  assert.ok(content.includes("Steam 国区"));
  assert.ok(content.includes("提供方收录范围"), "provider configuration alone is not a successful historical record");
  assert.ok(content.includes("不保证覆盖自发售以来全部历史"));
  assert.ok(content.includes("不包含此前历史"), "the site's own tracking limit remains explicit");
  const free = JSON.stringify(meta({ loaderData: { steam: false }, location: { search: "?lang=zh" } } as never));
  assert.ok(free.includes("Epic Games Store 当前可在国区免费领取的游戏"), "free-offer metadata names the verified store");
  assert.ok(free.includes("Steam 官方限时 -100% 永久入库"));
  assert.ok(!free.includes("ITAD"));
});

test("freebies, rankings, and picks expose dedicated OG share cards, updated 10-set picks metadata, and normalized search queries", async () => {
  const { meta: freebiesMeta } = await import("../../../modules/game-discovery/web/routes/freebies.tsx");
  const { meta: rankingsMeta } = await import("../../../modules/game-discovery/web/routes/rankings.tsx");
  const { meta: picksMeta } = await import("../../../modules/game-discovery/web/routes/picks.tsx");
  const { gameNewsHref, gameSearchQuery } = await import("../../../modules/game-discovery/web/game-links.ts");

  const ogImage = (tags: Array<Record<string, unknown>>) =>
    String(tags.find((t) => t.property === "og:image")?.content ?? "");

  assert.match(ogImage(freebiesMeta({ loaderData: { steam: false } } as never) as never), /\/og\/pages\/freebies\.png$/);
  assert.match(ogImage(freebiesMeta({ loaderData: { steam: true } } as never) as never), /\/og\/pages\/freebies\.png$/);

  const action = genreRanking("action", "动作");
  assert.match(ogImage(rankingsMeta({ loaderData: { genres: [action], activeSlug: "action", isDetail: false } } as never) as never), /\/og\/pages\/rankings\.png$/);
  assert.match(ogImage(rankingsMeta({ loaderData: { genres: [action], activeSlug: "action", isDetail: true } } as never) as never), /\/og\/pages\/rankings\.png$/);

  const picksDefault = picksMeta({ loaderData: undefined } as never) as Array<Record<string, unknown>>;
  assert.match(ogImage(picksDefault), /\/og\/pages\/picks\.png$/);
  const picksDesc = String(picksDefault.find((t) => t.name === "description")?.content ?? "");
  assert.ok(picksDesc.includes("10 curated must-play lists"));
  assert.ok(picksDesc.includes("Chinese buy-to-play gems"));
  assert.equal((picksDefault.find((t) => "script:ld+json" in t)?.["script:ld+json"] as { numberOfItems?: number })?.numberOfItems, 10);
  const picksDetail = picksMeta({ loaderData: { pick, tabs: [pick], isDetail: true } } as never) as Array<Record<string, unknown>>;
  assert.match(ogImage(picksDetail), /\/og\/pages\/picks\.png$/);
  const picksYearDetail = picksMeta({
    loaderData: { pick, tabs: [pick], years: [2026], activeYear: 2026, totalCount: 3, isDetail: true, isYearDetail: true },
  } as never) as Array<Record<string, unknown>>;
  assert.match(String(picksYearDetail.find((t) => "title" in t)?.title ?? ""), /2026/);
  assert.match(String(picksYearDetail.find((t) => t.rel === "canonical")?.href ?? ""), /\/picks\/example\/2026$/);
  assert.match(ogImage(picksYearDetail), /\/og\/pages\/picks\.png$/);

  assert.equal(gameSearchQuery("《黑神话：悟空》"), "黑神话 悟空");
  assert.equal(gameSearchQuery("天国：拯救2"), "天国 拯救 2");
  assert.equal(gameSearchQuery("Grand Theft Auto V 增强版"), "Grand Theft Auto V");
  assert.equal(gameSearchQuery("The Elder Scrolls V: Skyrim Special Edition"), "The Elder Scrolls V Skyrim");
  assert.equal(gameSearchQuery("Portal 2 / 传送门 2"), "传送门 2");
  assert.equal(gameSearchQuery("Counter-Strike 2"), "Counter-Strike 2");
  assert.equal(gameNewsHref("光与影：33号远征队"), `/all?q=${encodeURIComponent("光与影 33 号远征队")}`);
});

test("an empty free-offer snapshot does not assert stores have no promotions", async () => {
  const { default: Page } = await import("../../../modules/game-discovery/web/routes/freebies.tsx");
  const data = { freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, free: [], steam: [] };
  const html = await renderPage(Page, { data, steam: false });
  assert.ok(!html.includes("商店暂时没有进行中的免费活动"));
  assert.ok(html.includes("No verified free giveaways right now"));
});

test("an upcoming free offer shows when it starts, not its deadline as a start", async () => {
  const { default: Page } = await import("../../../modules/game-discovery/web/routes/freebies.tsx");
  const startsAt = "2099-06-01T16:00:00.000Z";
  const endsAt = "2099-12-08T16:00:00.000Z";
  const data = { freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, free: [{ store: "epic", storeName: "Epic", title: "Next free", url: "https://store.example/next", originalPrice: 100, currency: "CNY", startsAt, endsAt, image: null }], steam: [] };
  const html = await renderPage(Page, { data, steam: false });
  assert.ok(html.includes("Starting soon"));
  assert.ok(html.includes("Jun"), "the start month is shown");
  assert.ok(!html.match(/Starts[^<]*Dec/), "the deadline month is never labelled as the start");
  assert.ok(html.includes("Ends"), "the deadline stays visible too");
});

test("picks page renders active collection directly with short switcher pills and freebies links directly to /picks", async () => {
  const { default: PicksPage } = await import("../../../modules/game-discovery/web/routes/picks.tsx");
  const { default: FreebiesPage } = await import("../../../modules/game-discovery/web/routes/freebies.tsx");
  const html = await renderPage(PicksPage, {
    pick: { ...pick, label: "TGA 年度", labelEn: "TGA GOTY" },
    tabs: [
      { ...pick, label: "TGA 年度", labelEn: "TGA GOTY" },
      { ...pick, slug: "aaa-starters", kind: "editorial", label: "3A 入门", labelEn: "AAA Starters", title: "值得一玩的 3A 入门作" },
    ],
  });
  assert.ok(html.includes("TGA GOTY"));
  assert.ok(html.includes("AAA Starters"));
  assert.ok(html.includes('href="/picks/example"'));
  assert.ok(html.includes('href="/picks/aaa-starters"'));
  assert.ok(html.includes("Critic review summary"));
  assert.ok(!html.includes("All Game Picks"));

  const freebiesHtml = await renderPage(FreebiesPage, {
    data: { freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, steamLows: [], free: [], steam: [] },
    steam: false,
  });
  assert.ok(freebiesHtml.includes('href="/picks"'));
  assert.ok(!freebiesHtml.includes('/all?section=picks'));
});

test("topics page shows compact picks pills, folds zero-recent topics, and shows genre ranking links", async () => {
  const { default: Page } = await import("../app/routes/topics.tsx");
  const groups = [{ key: "company" as const, name: "平台与厂商", nameEn: "Platforms & Publishers", blurb: "厂商公告" }];
  const topics = [
    { slug: "quiet", name: "冷门工作室", group: "company" as const, definition: "无近况", brand: null, total: 0, recent: 0, indexable: false, latest: null },
    { slug: "active", name: "热门厂商", group: "company" as const, definition: "有近况", brand: null, total: 5, recent: 5, indexable: true, latest: { title: "新消息", at: "2026-11-18T00:00:00.000Z" } },
  ];
  const html = await renderPage(Page, { groups, topics, modules: { "game-discovery": [{ ...pick, label: "TGA 年度", labelEn: "TGA GOTY" }] } });
  assert.ok(html.includes('href="/picks/example"'));
  assert.ok(html.includes("TGA GOTY"));
  assert.ok(html.includes('href="/rankings/action"'));
  assert.ok(html.includes("Inactive in last 30d (1 — click to expand)"));
  assert.ok(html.indexOf("热门厂商") < html.indexOf("冷门工作室"));
  assert.ok(!html.includes('src="https://cdn.example/winner.jpg"'));
});

test("pick detail and genre ranking loaders request HTTP endpoints, strip inactive collections and preserve 404", async () => {
  const { loader: pickLoader } = await import("../../../modules/game-discovery/web/routes/picks.tsx");
  const { loader: rankingsLoader } = await import("../../../modules/game-discovery/web/routes/rankings.tsx");
  const originalFetch = globalThis.fetch;
  const seen: string[] = [];
  const multiYearPick = {
    ...pick,
    years: [
      pick.years![0]!,
      { ...pick.years![0]!, year: 2024, winner: "Winner2024", nominees: [{ name: "Nominee2024", image: image("nominee-2024") }] },
    ],
  };
  const editorialPick = {
    slug: "editorial",
    kind: "editorial",
    label: "编辑推荐",
    title: "编辑推荐",
    description: "介绍",
    updatedAt: "2026-01-01",
    items: [{ rank: 1, name: "Game", note: "说明", review: review("game"), image: image("game") }],
  };
  const otherPick = { ...pick, slug: "other-pick", label: "其它", years: [{ ...pick.years![0]!, year: 2020 }] };
  globalThis.fetch = async (input) => {
    const url = String(input);
    seen.push(url);
    if (url.includes("/api/site/picks/example")) return Response.json({ pick: multiYearPick });
    if (url.includes("/api/site/picks/editorial")) return Response.json({ pick: editorialPick });
    if (url.includes("/api/site/picks/missing")) return Response.json({ error: "not found" }, { status: 404 });
    if (url.endsWith("/api/site/picks")) return Response.json({ picks: [multiYearPick, otherPick] });
    if (url.endsWith("/api/site/rankings")) return Response.json({ fetchedAt: null, groups: [{ key: "core", name: "核心" }], genres: [genreRanking("action", "动作"), genreRanking("rpg", "角色扮演")] });
    return Response.json({ error: "not found" }, { status: 404 });
  };
  try {
    const rootResult = await pickLoader({ params: {}, request: new Request("http://localhost/picks") } as never);
    assert.equal(rootResult.data.pick.slug, "example");
    assert.equal(rootResult.data.isDetail, false);
    assert.equal(rootResult.data.isYearDetail, false);
    assert.deepEqual(rootResult.data.years, [2026, 2024]);
    assert.equal(rootResult.data.activeYear, 2026);
    assert.equal(rootResult.data.pick.years?.length, 1);
    assert.equal(rootResult.data.pick.years?.[0]?.year, 2026);
    assert.equal(rootResult.data.tabs.length, 2);
    assert.equal(rootResult.data.tabs[1]?.years, undefined, "inactive pick tabs omit heavy years/items payloads");

    const request = new Request("http://localhost/picks/example");
    const result = await pickLoader({ params: { slug: "example" }, request } as never);
    assert.equal(result.data.pick.years?.[0]?.winnerImage?.url, image("winner").url);
    assert.equal(result.data.pick.years?.length, 1);
    assert.equal(result.data.activeYear, 2026);
    assert.equal(result.data.isDetail, true);
    assert.equal(result.data.isYearDetail, false);
    assert.equal(result.data.tabs[0]?.years, undefined);

    const yearResult = await pickLoader({ params: { slug: "example", year: "2024" }, request: new Request("http://localhost/picks/example/2024") } as never);
    assert.equal(yearResult.data.activeYear, 2024);
    assert.equal(yearResult.data.isDetail, true);
    assert.equal(yearResult.data.isYearDetail, true);
    assert.deepEqual(yearResult.data.pick.years?.map((y) => y.year), [2024]);
    assert.equal(yearResult.data.pick.years?.[0]?.winner, "Winner2024");

    await assert.rejects(() => pickLoader({ params: { slug: "example", year: "1999" }, request } as never), (error: any) => error.init?.status === 404);
    await assert.rejects(() => pickLoader({ params: { slug: "example", year: "abc" }, request } as never), (error: any) => error.init?.status === 404);
    await assert.rejects(() => pickLoader({ params: { slug: "editorial", year: "2024" }, request } as never), (error: any) => error.init?.status === 404);
    await assert.rejects(() => pickLoader({ params: { slug: "missing" }, request } as never), (error: any) => error.init?.status === 404);
    assert.ok(seen.some((u) => u.endsWith("/api/site/picks/example")));
    assert.ok(seen.some((u) => u.endsWith("/api/site/picks/missing")));

    const rankRes = await rankingsLoader({ params: { slug: "action" }, request: new Request("http://localhost/rankings/action") } as never);
    assert.equal(rankRes.data.activeSlug, "action");
    assert.ok(rankRes.data.genres.find((g) => g.slug === "action")!.items.length > 0);
    assert.equal(rankRes.data.genres.find((g) => g.slug === "rpg")!.items.length, 0, "inactive genre items are stripped from loader data");
    await assert.rejects(
      () => rankingsLoader({ params: { slug: "missing-genre" }, request: new Request("http://localhost/rankings/missing-genre") } as never),
      (error: any) => error.init?.status === 404,
    );
  } finally { globalThis.fetch = originalFetch; }
});

test("wide free-game cards request enough image pixels on high-DPI desktops", async () => {
  const cover = { ...image("wide"), url: "https://cdn.example/336.png",
    srcSet: [336, 720, 1200, 1600].map(width => `https://cdn.example/${width}.png ${width}w`).join(", ") };
  const offer = { store: "epic", storeName: "Epic", title: "免费游戏", url: "https://store.example/free", originalPrice: 100, currency: "CNY", startsAt: null, endsAt: null, image: cover };
  const web = await startWebServer(fakeApi(url => {
    if (url.pathname === "/api/site/offers") return { freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, free: [offer, { ...offer, title: "第二款游戏", url: "https://store.example/second" }], steam: [] };
  }));
  const browser = await chromium.launch({ channel: "chromium" });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 });
    await page.route("https://cdn.example/**", route => route.fulfill({ contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64") }));
    await visit(page, web.origin + "/freebies");
    const picture = page.getByAltText("wide画面").first();
    await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && !!img.currentSrc)).toBe(true);
    const pixels = await picture.evaluate((img: HTMLImageElement) => ({ selected: Number(new URL(img.currentSrc).pathname.match(/\d+/)?.[0]), needed: img.clientWidth * devicePixelRatio }));
    assert.ok(pixels.selected >= Math.min(1600, pixels.needed), JSON.stringify(pixels));
  } finally { await browser.close(); await web.stop(); }
});

test("game image pages fit phones and Steam history fits desktop without losing covers", async () => {
  const cover = { ...image("game"), url: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", srcSet: undefined };
  const editorPick = {
    slug: "editor",
    kind: "editorial",
    title: "编辑推荐榜单",
    description: "介绍",
    updatedAt: "2026-01-01",
    items: [{ rank: 1, name: "游戏", note: "一句介绍", review: review("game"), image: cover }],
  };
  const actionGenre = { ...genreRanking("action", "动作"), items: [{ ...genreRanking("action", "动作").items[1]!, image: cover }] };
  const rpgGenre = { ...genreRanking("rpg", "角色扮演"), items: [{ ...genreRanking("rpg", "角色扮演").items[0]!, image: cover }] };
  const offer = { store: "epic", storeName: "Epic", title: "免费游戏", url: "https://store.example/free", originalPrice: 100, currency: "CNY", startsAt: null, endsAt: null, image: cover };
  const game = { appid: 620, title: "Portal 2 / 传送门 2", url: "https://store.steampowered.com/app/620/", discountPercent: 80, finalPrice: 900, normalPrice: 4500, trackedLow: 900, trackedLowAt: "2026-11-01", currency: "CNY", image: cover, historicalLow: portal2HistoricalLow };
  const unverified = { ...game, appid: 2, title: "Steam 游戏：较长的游戏名称与版本信息，用于检查价格记录布局", url: "https://store.example/none", historicalLow: null };
  const deal = { ...game, appid: 3, title: "国区热销史低游戏", url: "https://store.steampowered.com/app/3/", lowPrice: 900,
    lowAt: "2026-11-01T00:00:00Z", itadUrl: "https://isthereanydeal.com/game/ranked-deal/" };
  const api = fakeApi((url) => {
    if (url.pathname === "/api/site/rankings") return { fetchedAt: "2026-11-18T09:25:00.000Z", groups: [{ key: "core", name: "核心动作与角色扮演" }], genres: [actionGenre, rpgGenre] };
    if (url.pathname === "/api/site/picks") return { picks: [editorPick] };
    if (url.pathname === "/api/site/picks/editor") return { pick: editorPick };
    if (url.pathname === "/api/site/topics") return { groups: [], topics: [], modules: { "game-discovery": [editorPick] } };
    if (url.pathname === "/api/site/offers") return { freeFetchedAt: null, pricesFetchedAt: null, priceSince: "2026-11-01", free: [offer], steam: [game, unverified], steamLows: [deal] };
  });
  const web = await startWebServer(api);
  const browser = await chromium.launch({ channel: "chromium" });
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 720 }, isMobile: true });
    for (const path of ["/freebies", "/freebies/steam", "/rankings", "/rankings/rpg", "/picks", "/picks/editor", "/topics", "/more"]) {
      await visit(page, web.origin + path);
      if (path === "/topics") {
        await expect(page.locator('a[href="/picks/editor"]')).toBeVisible();
      } else if (path !== "/more") {
        await expect(page.getByAltText("game画面").first()).toBeVisible();
      } else {
        await expect(page.getByRole("link", { name: /Rankings/ })).toBeVisible();
        await expect(page.getByRole("link", { name: /Game Picks/ })).toBeVisible();
      }
      const dimensions = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, viewport: innerWidth }));
      assert.ok(dimensions.scroll <= dimensions.viewport + 1, `${path}: ${JSON.stringify(dimensions)}`);
    }
    for (const width of [320, 390, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      for (const path of ["/rankings", "/picks/editor"]) {
        await visit(page, web.origin + path);
        const dimensions = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, viewport: innerWidth }));
        assert.ok(dimensions.scroll <= dimensions.viewport + 1, `${path} at ${width}: ${JSON.stringify(dimensions)}`);
      }
      await visit(page, web.origin + "/freebies/steam");
      const more = page.getByRole("link", { name: "More deals on IsThereAnyDeal" });
      await expect(more).toBeVisible();
      await expect(more).toHaveAttribute("href", "https://isthereanydeal.com/");
      const watch = page.getByText("Top-Played Price Tracker · 2", { exact: false });
      await expect(page.getByRole("link", { name: game.title, exact: true })).toBeHidden();
      await watch.click();
      const verified = page.getByRole("listitem").filter({ has: page.getByRole("link", { name: game.title, exact: true }) });
      await expect(verified.getByText("ITAD low", { exact: false })).toBeVisible();
      await expect(verified.getByText("Steam China · CNY", { exact: true })).toBeVisible();
      await expect(verified.getByText("2019-06-26", { exact: true })).toBeVisible();
      await expect(verified.getByRole("link", { name: "ITAD page" })).toHaveAttribute("href", portal2HistoricalLow.url);
      await expect(page.getByText("No verified ITAD history yet", { exact: true })).toBeVisible();
      for (const picture of await page.getByAltText("game画面").all()) {
        await picture.scrollIntoViewIfNeeded();
        await expect(picture).toBeVisible();
        await expect.poll(() => picture.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
      }
      const dimensions = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, viewport: innerWidth }));
      assert.ok(dimensions.scroll <= dimensions.viewport + 1, `Steam history at ${width}: ${JSON.stringify(dimensions)}`);
      const clipped = await verified.evaluate(row => row.scrollWidth > row.clientWidth + 1);
      assert.equal(clipped, false, `Steam historical and tracked prices fit their row at ${width}`);
    }
  } finally { await browser.close(); await web.stop(); }
});

test("navigation highlights, chip switching, sidebar order, and mobile back targets work for picks and genre rankings", async () => {
  const cover = { ...image("navgame"), url: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", srcSet: undefined };
  const tgaPick = {
    slug: "tga-game-of-the-year",
    kind: "tga",
    label: "TGA 年度",
    title: "历年 TGA 年度游戏必玩推荐（2014–2025）",
    description: "历年年度回顾",
    updatedAt: "2026-11-18",
    years: [
      {
        year: 2025,
        winner: "Winner2025",
        winnerZh: "光与影",
        winnerImage: cover,
        review: review("winner2025"),
        nominees: [{ name: "Death Stranding 2: On the Beach", zh: "死亡搁浅2：冥滩之上", image: cover }],
      },
      {
        year: 2024,
        winner: "Astro Bot",
        winnerZh: "宇宙机器人",
        winnerImage: cover,
        review: review("astro"),
        nominees: [{ name: "Black Myth: Wukong", zh: "黑神话：悟空", image: cover }],
      },
    ],
  };
  const editorPick = {
    slug: "couples",
    kind: "editorial",
    label: "情侣双人",
    title: "适合情侣的双人游戏",
    description: "介绍",
    updatedAt: "2026-11-18",
    items: [
      { rank: 1, name: "It Takes Two", zh: "双人成行", platforms: ["PC"], note: "说明", review: review("ItTakesTwo"), image: cover },
      { rank: 2, name: "Split Fiction", zh: "双影奇境", platforms: ["PC", "PS5"], note: "双人合作冒险", review: review("SplitFiction"), image: cover },
    ],
  };
  const extraTabs = [
    { ...editorPick, slug: "aaa-starters", label: "3A 入门" },
    { ...editorPick, slug: "kids-switch", label: "儿童 Switch" },
  ];
  const actionGenre = { ...genreRanking("action", "动作"), items: [{ ...genreRanking("action", "动作").items[0]!, image: cover }] };
  const rpgGenre = { ...genreRanking("rpg", "角色扮演"), items: [{ ...genreRanking("rpg", "角色扮演").items[1]!, image: cover }] };
  const web = await startWebServer(fakeApi((url) => {
    if (url.pathname === "/api/site/rankings") return { fetchedAt: "2026-11-18T09:25:00.000Z", groups: [{ key: "core", name: "核心动作与角色扮演" }], genres: [actionGenre, rpgGenre] };
    if (url.pathname === "/api/site/picks") return { picks: [tgaPick, editorPick, ...extraTabs] };
    if (url.pathname === "/api/site/picks/tga-game-of-the-year") return { pick: tgaPick };
    if (url.pathname === "/api/site/picks/couples") return { pick: editorPick };
    if (url.pathname === "/api/site/topics") return { groups: [], topics: [], modules: { "game-discovery": [editorPick] } };
  }));
  const browser = await chromium.launch({ channel: "chromium" });
  try {
    const desktop = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await visit(desktop, web.origin + "/picks");
    const contentHrefs = await desktop.locator('aside nav[aria-label="Primary navigation"] > div').first().locator("a").evaluateAll((els) => els.map((el) => el.getAttribute("href")));
    assert.deepEqual(contentHrefs, ["/", "/all", "/hot", "/daily", "/releases", "/games", "/rankings", "/picks", "/freebies", "/topics", "/starred"]);
    await expect(desktop.locator('aside nav[aria-label="Primary navigation"] a[href="/picks"]')).toHaveAttribute("aria-current", "page");
    await expect(desktop.locator('aside nav[aria-label="Primary navigation"] a[href="/rankings"]')).toBeVisible();
    await expect(desktop.getByRole("heading", { name: tgaPick.title })).toBeVisible();
    await expect(desktop.getByRole("heading", { name: "Winner2025" })).toBeVisible();
    await expect(desktop.getByRole("heading", { name: "Astro Bot" })).toBeHidden();
    await expect(desktop.locator('nav[aria-label="Browse by year"] a[href="/picks/tga-game-of-the-year/2025"]')).toHaveAttribute("aria-current", "page");
    await desktop.locator('nav[aria-label="Browse by year"] a[href="/picks/tga-game-of-the-year/2024"]').click();
    await expect(desktop).toHaveURL(/\/picks\/tga-game-of-the-year\/2024$/);
    await expect(desktop.locator('aside nav[aria-label="Primary navigation"] a[href="/picks"]')).toHaveAttribute("aria-current", "page");
    await expect(desktop.locator('nav[aria-label="Pick collections"] a[href="/picks/tga-game-of-the-year"]')).toHaveAttribute("aria-current", "page");
    await expect(desktop.locator('nav[aria-label="Browse by year"] a[href="/picks/tga-game-of-the-year/2024"]')).toHaveAttribute("aria-current", "page");
    await expect(desktop.getByRole("heading", { name: "Astro Bot" })).toBeVisible();
    await expect(desktop.getByRole("heading", { name: "Winner2025" })).toBeHidden();
    await desktop.locator('nav[aria-label="Pick collections"] a[href="/picks/couples"]').click();
    await expect(desktop).toHaveURL(/\/picks\/couples$/);
    await expect(desktop.locator('aside nav[aria-label="Primary navigation"] a[href="/picks"]')).toHaveAttribute("aria-current", "page");
    await expect(desktop.getByText("Critic review summary", { exact: false }).first()).toBeVisible();
    const wideGrid = await desktop.locator("main ol > li").evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
    assert.equal(wideGrid[0], wideGrid[1], "wide desktop displays editorial picks in 2 columns");

    await desktop.setViewportSize({ width: 700, height: 900 });
    const narrowLayout = await desktop.locator("main ol > li").evaluateAll((els) => els.map((el) => {
      const box = el.getBoundingClientRect();
      const textCol = el.querySelector(":scope > div > div")?.getBoundingClientRect();
      return { top: Math.round(box.top), textWidth: Math.round(textCol?.width ?? 0) };
    }));
    assert.ok(narrowLayout[1]!.top > narrowLayout[0]!.top, "narrow 700px desktop keeps editorial picks single-column");
    assert.ok(narrowLayout[0]!.textWidth >= 200, `700px editorial text column stays readable: ${JSON.stringify(narrowLayout)}`);

    await visit(desktop, web.origin + "/rankings");
    await expect(desktop.locator('aside nav[aria-label="Primary navigation"] a[href="/rankings"]')).toHaveAttribute("aria-current", "page");
    await expect(desktop.getByRole("heading", { name: "动作游戏热度榜" })).toBeVisible();
    await desktop.locator('nav[aria-label="Genre rankings"] a[href="/rankings/rpg"]').click();
    await expect(desktop).toHaveURL(/\/rankings\/rpg$/);
    await expect(desktop.getByRole("heading", { name: "角色扮演游戏热度榜" })).toBeVisible();

    const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
    await visit(phone, web.origin + "/more");
    await phone.getByRole("link", { name: /Game Picks/ }).click();
    await expect(phone).toHaveURL(/\/picks$/);
    await expect(phone.getByRole("heading", { name: tgaPick.title })).toBeVisible();
    const nomineeLabel = phone.getByText("Death Stranding 2: On the Beach", { exact: true });
    await expect(nomineeLabel).toBeVisible();
    const subtitleFit = await nomineeLabel.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const tile = el.closest("li")!.getBoundingClientRect();
      return { height: Math.round(box.height), clipped: box.bottom > tile.bottom + 1 };
    });
    assert.ok(subtitleFit.height > 0 && !subtitleFit.clipped, `long nominee title stays unclipped on phone: ${JSON.stringify(subtitleFit)}`);

    await phone.locator('nav[aria-label="Browse by year"] a[href="/picks/tga-game-of-the-year/2024"]').click();
    await expect(phone).toHaveURL(/\/picks\/tga-game-of-the-year\/2024$/);
    await expect(phone.getByRole("heading", { name: "Astro Bot" })).toBeVisible();
    await expect(phone.getByRole("heading", { name: "Winner2025" })).toBeHidden();
    await phone.setViewportSize({ width: 320, height: 720 });
    const phoneYearLayout = await phone.evaluate(() => ({
      scrollOverflow: document.documentElement.scrollWidth - innerWidth,
      tabs: [...document.querySelectorAll('nav[aria-label="Browse by year"] a')].map((a) => Math.round(a.getBoundingClientRect().right)),
      viewport: innerWidth,
    }));
    assert.ok(phoneYearLayout.scrollOverflow <= 1, `320px picks year page has no horizontal overflow: ${JSON.stringify(phoneYearLayout)}`);
    assert.ok(phoneYearLayout.tabs.every((right) => right <= phoneYearLayout.viewport + 1), `all year pills stay inside 320px viewport: ${JSON.stringify(phoneYearLayout)}`);
    await phone.setViewportSize({ width: 390, height: 844 });

    await visit(phone, web.origin + "/picks/couples");
    await expect(phone.locator("header[data-phone-bar] button", { hasText: "More" })).toBeVisible();
    await phone.setViewportSize({ width: 320, height: 720 });
    const narrowSwitcher = await phone.evaluate(() => ({
      scrollOverflow: document.documentElement.scrollWidth - innerWidth,
      tabs: [...document.querySelectorAll('nav[aria-label="Pick collections"] a')].map((a) => Math.round(a.getBoundingClientRect().right)),
      viewport: innerWidth,
    }));
    assert.ok(narrowSwitcher.scrollOverflow <= 1, `320px picks switcher has no horizontal overflow: ${JSON.stringify(narrowSwitcher)}`);
    assert.ok(narrowSwitcher.tabs.every((right) => right <= narrowSwitcher.viewport + 1), `all wrapped tabs stay visible at 320px: ${JSON.stringify(narrowSwitcher)}`);

    await visit(phone, web.origin + "/rankings/rpg");
    await expect(phone.locator("header[data-phone-bar] button", { hasText: "Rankings" })).toBeVisible();
  } finally {
    await browser.close();
    await web.stop();
  }
});

test("freebies mystery card renders unlock countdown attribute, Mystery badge, and View on Epic CTA", async () => {
  const { default: Page, formatUnlockCountdown } = await import("../../../modules/game-discovery/web/routes/freebies.tsx");
  const target = new Date(Date.now() + 2 * 86_400_000 + 3 * 3_600_000 + 4 * 60_000 + 5_000).toISOString();
  const data = {
    freeFetchedAt: "2026-12-11T16:00:00.000Z",
    pricesFetchedAt: null,
    priceSince: null,
    free: [
      {
        store: "epic" as const,
        storeName: "Epic Games Store",
        title: "Mystery Game 2 - Holiday Sale 2026",
        url: "https://store.epicgames.com/zh-CN/free-games",
        originalPrice: null,
        currency: "CNY",
        startsAt: target,
        endsAt: new Date(Date.parse(target) + 86_400_000).toISOString(),
        sourceId: "epic" as const,
        mystery: true,
      },
    ],
    steam: [],
  };
  const htmlZh = await renderPage(Page, { data, steam: false, page: 1, pageCount: 1, displayedCount: 0 }, "zh");
  assert.ok(htmlZh.includes("神秘游戏"));
  assert.ok(htmlZh.includes("等待解锁"));
  assert.ok(htmlZh.includes(`data-countdown-to="${target}"`));
  assert.ok(htmlZh.includes("距解锁还有"));
  assert.ok(htmlZh.includes("前往 Epic 查看"));
  assert.ok(!htmlZh.includes("站内动态"));
  assert.equal(formatUnlockCountdown(target, Date.parse(target) - (2 * 86_400 + 3 * 3600 + 4 * 60 + 5) * 1000, "zh"), "距解锁还有 2 天 03 小时 04 分 05 秒");
  assert.equal(formatUnlockCountdown(target, Date.parse(target) - (2 * 86_400 + 3 * 3600 + 4 * 60 + 5) * 1000, "en"), "Unlocks in 2d 03h 04m 05s");
});

test("game hub, release calendar, and game detail support pagination, big cover cards, genre-only left slot, clickable genre chips, and ZH summary guard", async () => {
  const { filterGames, filterReleases, paginateItems, sortGamesForDisplay } = await import("../../../modules/game-discovery/games-sort.ts");
  const cover = { ...image("hub"), url: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", srcSet: undefined };
  const sampleGames = Array.from({ length: 25 }, (_, i) => {
    const n = i + 1;
    const isNoGenre = n === 1;
    const hasLow = n === 2;
    const isF2P = n === 3;
    const isUpcoming = n === 4;
    return {
      slug: `game-${n}`,
      appid: 1000 + n,
      title: `测试游戏 ${n}`,
      titleEn: `Test Game ${n}`,
      platforms: isNoGenre ? ["PC", "PlayStation"] : ["PC"],
      genres: isNoGenre ? [] : (n % 2 === 0 ? ["动作"] : ["角色扮演"]),
      genresEn: isNoGenre ? [] : (n % 2 === 0 ? ["Action"] : ["RPG"]),
      genreSlugs: isNoGenre ? [] : (n % 2 === 0 ? ["action"] : ["rpg"]),
      releaseDate: isUpcoming ? "2027-02-15" : `2025-01-${String((n % 28) + 1).padStart(2, "0")}`,
      releaseWindow: isUpcoming ? "2027 Q1" : null,
      comingSoon: isUpcoming,
      image: cover,
      inRankings: n <= 5,
      inPicks: n === 2,
      inReleases: isUpcoming,
      topRank: n <= 5 ? n : null,
      latestPickYear: n === 2 ? 2025 : null,
      isFree: isF2P,
      reviewPercent: n === 5 ? 98 : 80,
      reviewCount: n === 5 ? 50000 : 1200,
      regions: {
        zh: {
          hasFreebie: n === 1,
          hasSteamLow: hasLow,
          discountPercent: hasLow ? 80 : (n === 5 ? 20 : 0),
          finalPrice: isF2P ? null : (n === 1 ? null : (hasLow ? 2900 : 9800)),
          normalPrice: isF2P ? null : (n === 1 ? null : (hasLow ? 14500 : 12200)),
          currency: "CNY",
          isFree: isF2P,
          priceSource: hasLow ? ("low" as const) : (isF2P || n === 1 ? null : ("ranking" as const)),
        },
        en: {
          hasFreebie: n === 1,
          hasSteamLow: hasLow,
          discountPercent: hasLow ? 80 : (n === 5 ? 20 : 0),
          finalPrice: isF2P ? null : (n === 1 ? null : (hasLow ? 499 : 1999)),
          normalPrice: isF2P ? null : (n === 1 ? null : (hasLow ? 2499 : 2499)),
          currency: "USD",
          isFree: isF2P,
          priceSource: hasLow ? ("low" as const) : (isF2P || n === 1 ? null : ("ranking" as const)),
        },
      },
    };
  });

  // Pure helper checks
  assert.equal(sortGamesForDisplay(sampleGames, "zh", "2026-12-29", "discount")[0]?.slug, "game-1");
  assert.equal(sortGamesForDisplay(sampleGames, "zh", "2026-12-29", "discount")[1]?.slug, "game-2");
  assert.equal(sortGamesForDisplay(sampleGames, "zh", "2026-12-29", "rating")[0]?.slug, "game-5");
  assert.equal(sortGamesForDisplay(sampleGames, "zh", "2026-12-29", "upcoming")[0]?.slug, "game-4");
  assert.equal(filterGames(sampleGames, { genre: "action", lang: "zh", asOfDay: "2026-12-29" }).every((g) => g.genreSlugs?.includes("action")), true);
  assert.equal(paginateItems(sampleGames, 2, 18).items.length, 7);
  assert.equal(paginateItems(sampleGames, 99, 18).page, 2);

  const sampleReleases = Array.from({ length: 24 }, (_, i) => {
    const n = i + 1;
    const isEnglishOnly = n === 1;
    const isFeatured = n <= 3 || n === 22;
    return {
      slug: `rel-${n}`,
      appid: 2000 + n,
      title: `Release ${n}`,
      titleEn: `Release ${n}`,
      titleDisplayZh: `发售测试 ${n}`,
      releaseDate: n <= 22 ? "2027-01-20" : "2027-02-10",
      releaseWindow: null,
      comingSoon: true,
      platforms: n % 2 === 0 ? ["PC", "PlayStation"] : ["Switch"],
      genres: ["动作"],
      genresEn: ["Action"],
      developers: ["Studio"],
      publishers: ["Publisher"],
      storeUrl: `https://store.steampowered.com/app/${2000 + n}/`,
      source: n === 2 ? ("curated" as const) : ("steam" as const),
      image: cover,
      relatedNewsCount: n === 3 ? 2 : 0,
      highSignal: isFeatured,
      summary: isEnglishOnly ? "English only summary should never show on ZH." : `中文简介 ${n}，将在近期发售。`,
      summaryEn: `English summary ${n}`,
    };
  });
  assert.equal(filterReleases(sampleReleases, { focus: true }).length, 4);

  const squareCover = {
    url: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
    width: 1024,
    height: 1024,
    alt: "square cover",
    sourceUrl: "https://example.com/square",
    type: "game-cover" as const,
    srcSet: undefined,
  };
  sampleGames[0]!.image = squareCover;

  const detailGame = {
    ...sampleGames[1]!,
    image: squareCover,
    developers: ["Dev Studio"],
    publishers: ["Pub Studio"],
    storeUrl: "https://store.steampowered.com/app/1002/",
    shortDescription: "English only description must stay hidden in ZH.",
    shortDescriptionEn: "Detailed English description.",
    priceHistory: [],
    priceHistoryCurrency: "CNY" as const,
    regions: {
      zh: {
        hasFreebie: false,
        hasSteamLow: false,
        discountPercent: 25,
        finalPrice: 7500,
        normalPrice: 10000,
        currency: "CNY",
        isFree: false,
        priceSource: "ranking" as const,
        storeUrl: "https://store.steampowered.com/app/1002/",
        freebie: null,
        steamLow: null,
        steamWatch: null,
        priceHistory: [],
        priceHistoryCurrency: "CNY" as const,
      },
      en: {
        hasFreebie: false,
        hasSteamLow: false,
        discountPercent: 25,
        finalPrice: 1499,
        normalPrice: 1999,
        currency: "USD",
        isFree: false,
        priceSource: "ranking" as const,
        storeUrl: "https://store.steampowered.com/app/1002/",
        freebie: null,
        steamLow: null,
        steamWatch: null,
        priceHistory: [],
        priceHistoryCurrency: "USD" as const,
      },
    },
    rankings: [{ genreSlug: "action", genreLabel: "动作", genreLabelEn: "Action", rank: 2 }],
    picks: [],
    news: [],
    related: [],
    searchQuery: "Test Game 2",
  };

  // Game Detail VideoGame JSON-LD selects the widest <= 1200w srcSet candidate and falls back to image.url
  const { meta: gameDetailMeta } = await import("../../../modules/game-discovery/web/routes/game-detail.tsx");
  const ldImageOf = (img: Record<string, unknown>) => {
    const tags = gameDetailMeta({
      loaderData: { asOfTime: "2026-12-29T04:00:00.000Z", game: { ...detailGame, image: img } },
      matches: [],
      location: { search: "?lang=zh" },
    } as never) as Array<Record<string, unknown>>;
    const ld = tags.find((t) => "script:ld+json" in t)?.["script:ld+json"] as Array<Record<string, unknown>> | undefined;
    return ld?.find((n) => n["@type"] === "VideoGame")?.image;
  };
  const seoSiteUrl = (await import("../../../apps/web/app/lib/seo.ts")).siteUrl();
  assert.equal(
    ldImageOf({
      url: "/api/img-proxy?u=https%3A%2F%2Fcdn.example%2Fcover.jpg&mode=card",
      srcSet: "/api/img-proxy?u=https%3A%2F%2Fcdn.example%2Fcover.jpg&mode=card 336w, /api/img-proxy?u=https%3A%2F%2Fcdn.example%2Fcover.jpg&mode=thumb 720w, /api/img-proxy?u=https%3A%2F%2Fcdn.example%2Fcover.jpg&mode=image-1200 1200w, /api/img-proxy?u=https%3A%2F%2Fcdn.example%2Fcover.jpg&mode=full 1600w",
      width: 1232,
      height: 706,
      alt: "Cover",
      sourceUrl: "https://store.example/app/1",
    }),
    `${seoSiteUrl}/api/img-proxy?u=https%3A%2F%2Fcdn.example%2Fcover.jpg&mode=image-1200`,
  );
  assert.equal(
    ldImageOf({
      url: "https://cdn.example/card-336.jpg",
      srcSet: "https://cdn.example/card-336.jpg 336w, https://cdn.example/thumb-720.jpg 720w, https://cdn.example/full-1600.jpg 1600w",
      width: 720,
      height: 405,
      alt: "Cover",
      sourceUrl: "https://store.example/app/1",
    }),
    "https://cdn.example/thumb-720.jpg",
  );
  assert.equal(
    ldImageOf({
      url: "/api/img-proxy?u=https%3A%2F%2Fcdn.example%2Ffallback.jpg&mode=card",
      srcSet: undefined,
      width: 616,
      height: 353,
      alt: "Cover",
      sourceUrl: "https://store.example/app/1",
    }),
    `${seoSiteUrl}/api/img-proxy?u=https%3A%2F%2Fcdn.example%2Ffallback.jpg&mode=card`,
  );

  const web = await startWebServer(fakeApi((url) => {
    if (url.pathname === "/api/site/games") return { updatedAt: "2026-12-29T04:00:00.000Z", asOfDay: "2026-12-29", asOfTime: "2026-12-29T04:00:00.000Z", total: sampleGames.length, games: sampleGames };
    if (url.pathname === "/api/site/releases") return { fetchedAt: "2026-12-29T04:00:00.000Z", total: sampleReleases.length, items: sampleReleases };
    if (url.pathname === "/api/site/games/game-2") return { asOfTime: "2026-12-29T04:00:00.000Z", game: detailGame };
  }));

  const browser = await chromium.launch({ channel: "chromium" });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    // Game Hub in ZH: page 1 has 18 items, genre-only left slot never shows platforms, big 16:9 covers
    await visit(page, web.origin + "/games?lang=zh");
    await expect(page.locator("[data-game-card]")).toHaveCount(18);
    await expect(page.locator("[data-games-pagination]")).toBeVisible();
    await expect(page.locator("[data-games-summary]")).toContainText("共 25 款 · 第 1 / 2 页");
    const noGenreLeftText = await page.locator('[data-game-card][data-game-slug="game-1"] [data-game-genres-slot]').textContent();
    assert.equal(noGenreLeftText?.trim(), "", "empty genres must leave left footer slot blank without platform fallback");
    // Square 1:1 game cover renders uncropped with object-contain + blurred backdrop
    await expect(page.locator('[data-game-card][data-game-slug="game-1"] img.object-contain')).toHaveCount(1);
    await expect(page.locator('[data-game-card][data-game-slug="game-1"] img[aria-hidden="true"]')).toHaveCount(1);

    // Go to page 2 and verify URL sync + 7 remaining items
    await page.locator('[data-games-pagination] button[data-page="2"]').first().click();
    await expect(page).toHaveURL(/page=2/);
    await expect(page.locator("[data-game-card]")).toHaveCount(7);

    // Filter by genre=action resets to page 1
    await page.locator("[data-games-genre]").selectOption("action");
    await expect(page).toHaveURL(/genre=action/);
    await expect(page).not.toHaveURL(/page=2/);
    assert.ok(await page.locator("[data-game-card]").count() > 0);
    await expect(page.locator("[data-games-reset]")).toBeVisible();
    await page.locator("[data-games-reset]").click();
    await expect(page.locator("[data-game-card]")).toHaveCount(18);

    // Releases in ZH: 18 per page, English-only summary hidden on ZH, cont. month heading on page 2, focus toggle
    await visit(page, web.origin + "/releases?lang=zh");
    await expect(page.locator("[data-release-card]")).toHaveCount(18);
    await expect(page.getByText("English only summary should never show on ZH.")).toHaveCount(0);
    await expect(page.getByText("发售测试 1", { exact: true })).toBeVisible();
    await page.locator('[data-releases-pagination] button[data-page="2"]').first().click();
    await expect(page).toHaveURL(/page=2/);
    await expect(page.locator("[data-release-card]")).toHaveCount(6);
    await expect(page.locator("[data-release-group] h2").first()).toContainText("（续）");
    await page.locator("[data-release-focus]").click();
    await expect(page).toHaveURL(/focus=1/);
    await expect(page.locator("[data-release-card]")).toHaveCount(4);

    // Game Detail in ZH: clickable genre chip links to /games?genre=action, nativeRatio on hero image, English-only description hidden
    await visit(page, web.origin + "/games/game-2?lang=zh");
    const heroAspect = await page.locator("section [data-content-image]").first().evaluate((el) => (el as HTMLElement).style.aspectRatio);
    assert.equal(heroAspect, "1024 / 1024");
    await expect(page.locator('[data-game-genres-row] a[href="/games?genre=action"]')).toBeVisible();
    await expect(page.locator("[data-game-platforms-row]")).toContainText("PC");
    await expect(page.locator("[data-game-review-badge]")).toContainText("80% 好评");
    await expect(page.locator("[data-game-listing-price]")).toContainText("Steam 当前售价");
    await expect(page.getByText("English only description must stay hidden in ZH.")).toHaveCount(0);
  } finally {
    await browser.close();
    await web.stop();
  }
});
