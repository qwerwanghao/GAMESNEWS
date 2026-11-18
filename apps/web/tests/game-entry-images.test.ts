import assert from "node:assert/strict";
import { test } from "node:test";
import { render, renderPage } from "./render.ts";
import { chromium, expect } from "@playwright/test";
import { fakeApi, startWebServer, visit } from "./web-server.ts";

const image = (name: string) => ({ url: `https://cdn.example/${name}.jpg`, width: 640, height: 360, alt: `${name}画面`, sourceUrl: `https://source.example/${name}` });
const ranking = { slug: "example", kind: "tga", title: "榜单", description: "介绍", updatedAt: "2026-01-01", years: [{ year: 2026, winner: "Winner", winnerImage: image("winner"), nominees: [{ name: "Nominee", image: image("nominee") }, { name: "No image", image: null }], sourceUrl: "https://source.example/award" }] };
const portal2HistoricalLow = { source: "itad", country: "CN", currency: "CNY", shop: "Steam", itadId: "018d937f-21e1-728e-86d7-9acb3c59f2bb", price: 300, at: "2019-06-26T03:09:50+02:00", checkedAt: "2026-11-17T08:00:00.000Z", url: "https://isthereanydeal.com/game/portal-2/", coverageSince: null };

test("ranking pages show the winner and every available nominee image with attribution", async () => {
  const { default: Page } = await import("../app/routes/ranking.tsx");
  const html = await renderPage(Page, { ranking });
  for (const name of ["winner", "nominee"]) {
    assert.ok(html.includes(`src="https://cdn.example/${name}.jpg"`));
    assert.ok(html.includes(`alt="${name}画面"`));
    assert.ok(html.includes(`href="https://source.example/${name}"`));
  }
  assert.ok(html.includes("No image"));
  assert.ok(html.includes('href="https://source.example/award"'));
  assert.equal((html.match(/<img\b/g) ?? []).length, 2);
});

test("editorial rankings show each game cover and its note", async () => {
  const { default: Page } = await import("../app/routes/ranking.tsx");
  const html = await renderPage(Page, { ranking: { ...ranking, kind: "editorial", years: undefined, items: [{ rank: 1, name: "Game", note: "说明", image: image("game") }] } });
  assert.ok(html.includes('src="https://cdn.example/game.jpg"'));
  assert.ok(html.includes("说明"));
});

test("free and Steam offers show their own covers and keep store links", async () => {
  const { default: Page } = await import("../app/routes/freebies.tsx");
  const data = { freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, free: [{ store: "epic", storeName: "Epic", title: "Free", url: "https://store.example/free", originalPrice: 100, currency: "CNY", startsAt: null, endsAt: null, image: image("free") }], steam: [{ appid: 1, title: "Steam", url: "https://store.example/steam", discountPercent: 50, finalPrice: 100, normalPrice: 200, trackedLow: 100, trackedLowAt: "2026-01-01", currency: "CNY", image: image("steam") }] };
  for (const [steam, name] of [[false, "free"], [true, "steam"]] as const) {
    const html = await renderPage(Page, { data, steam });
    assert.ok(html.includes(`src="https://cdn.example/${name}.jpg"`));
    assert.ok(html.includes(`href="https://source.example/${name}"`));
    assert.ok(html.includes(`href="https://store.example/${name}"`));
  }
});

test("free page keeps the GamerPower entry separate from verified Epic offers", async () => {
  const { default: Page } = await import("../app/routes/freebies.tsx");
  const data = { freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, steamLows: [], free: [], steam: [] };
  const html = await renderPage(Page, { data, steam: false });
  assert.ok(html.includes("更多赠品"));
  assert.ok(html.includes('href="https://www.gamerpower.com/giveaways"'));
  assert.ok(html.includes("本站不逐项核实"));
  assert.ok(!html.includes("已收录 0 项"));
});

test("Steam current lows split the first 100 ranked games into five pages and keep source links", async (t) => {
  const { default: Page, loader } = await import("../app/routes/freebies.tsx");
  const deal = { appid: 620, title: "Portal 2", url: "https://store.steampowered.com/app/620/", currency: "CNY",
    normalPrice: 4500, finalPrice: 900, discountPercent: 80, lowPrice: 900, lowAt: "2019-06-26T03:09:50+02:00",
    checkedAt: "2026-11-18T00:00:00.000Z", itadId: portal2HistoricalLow.itadId, itadUrl: portal2HistoricalLow.url, image: image("portal-low") };
  const data = { freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, lowsFetchedAt: "2026-11-18T00:00:00.000Z",
    steamLowTotal: 1200, steamLows: [deal, ...Array.from({ length: 100 }, (_, i) => ({ ...deal, appid: i + 1, title: `Ranked deal ${i + 2}` }))], free: [], steam: [] };
  t.mock.method(globalThis, "fetch", async () => Response.json(data));
  const loadPage = async (query = "") => (await loader({ request: new Request(`http://localhost/freebies/steam${query}`) } as never)).data;
  const html = await renderPage(Page, await loadPage());
  assert.ok(html.includes("正在史低"));
  assert.match(html, /Steam 国区热销/);
  assert.ok(html.includes('href="https://isthereanydeal.com/"'));
  assert.ok(html.includes("ITAD 记录史低"));
  assert.match(html, /9\.00/);
  assert.match(html, /2019-06-26/);
  assert.ok(html.includes(`href="${deal.itadUrl}"`));
  assert.ok(html.includes(`href="${deal.url}"`));
  assert.equal((html.match(/ITAD 原始页面/g) ?? []).length, 20);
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
  const { default: Page } = await import("../app/routes/freebies.tsx");
  const historicalLow = portal2HistoricalLow;
  const data = { freeFetchedAt: null, pricesFetchedAt: historicalLow.checkedAt, priceSince: "2026-11-01", free: [], steam: [
    { appid: 620, title: "Portal 2", url: "https://store.steampowered.com/app/620/", discountPercent: 80, finalPrice: 900, normalPrice: 4500, trackedLow: 900, trackedLowAt: "2026-11-01T08:00:00.000Z", currency: "CNY", image: image("portal-2"), historicalLow },
  ] };
  const html = await renderPage(Page, { data, steam: true });
  assert.ok(html.includes("ITAD 记录史低"), "the external historical record is labelled separately from site tracking");
  assert.ok(html.includes("Steam 国区 · CNY"), "the shop, region and native currency are explicit");
  assert.match(html, /[¥￥]3\.00/, "CNY minor units are rendered as yuan, not converted USD");
  assert.match(html, /低价发生[\s\S]*2019-06-26/, "the historical price date keeps its year");
  assert.ok(html.includes(`href="${historicalLow.url}"`), "the provider-supplied original game page is clickable");
  assert.ok(html.includes("ITAD 记录史低"));
  assert.ok(html.includes("历史覆盖起点未知"));
  assert.ok(html.includes("不保证覆盖自发售以来的全部历史"));
  assert.ok(html.includes("2026-11-01"), "site tracking keeps its own start rather than the historical price date");
  assert.ok(html.includes("不包含此前历史"));
  assert.ok(html.includes('src="https://cdn.example/portal-2.jpg"'));
  assert.ok(html.includes('href="https://store.steampowered.com/app/620/"'));
});

test("Steam rows reject mismatched or malformed historical records instead of verifying them", async () => {
  const { default: Page } = await import("../app/routes/freebies.tsx");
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
    assert.ok(row.includes("暂无已核实历史价"), `${name}: a bad DTO is not a verified China-region historical low`);
    assert.ok(!row.includes("ITAD 记录史低"), `${name}: no verified-record label`);
    assert.ok(row.includes("本站跟踪最低"), `${name}: tracking data stays available`);
    assert.ok(row.includes('src="https://cdn.example/portal-2.jpg"'), `${name}: covers stay available`);
  }
});

test("Steam rows ignore obsolete USD records and keep unverified history separate from site tracking", async () => {
  const { default: Page } = await import("../app/routes/freebies.tsx");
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
    assert.ok(row.includes("暂无已核实历史价"), "both missing and null history get an explicit per-game state");
    assert.ok(row.includes("本站跟踪最低"), "every game keeps its own tracked CNY low");
  }
  assert.ok(html.includes("2026-11-01"), "the site's tracking start remains visible");
  assert.ok(html.includes("不包含此前历史"), "the history limitation is explicit");
  assert.ok(!html.includes("跟踪期新低"), "a current price equal to the tracked low is not itself a new low");
  const newer = await renderPage(Page, { data: { ...data, steam: [{ ...data.steam[0], isNewLow: true }] }, steam: true });
  assert.ok(newer.includes("跟踪期新低"), "an explicit isNewLow still means only a tracking-period new low");
});

test("Steam metadata describes conditional ITAD history without promising full historical coverage", async () => {
  const { meta } = await import("../app/routes/freebies.tsx");
  const steam = meta({ loaderData: { steam: true } } as never);
  const description = steam.find(tag => "name" in tag && tag.name === "description");
  assert.ok(description && "content" in description);
  const content = String(description.content);
  assert.ok(content.includes("ITAD 记录史低"));
  assert.ok(content.includes("Steam 国区"));
  assert.ok(content.includes("提供方收录范围"), "provider configuration alone is not a successful historical record");
  assert.ok(content.includes("不保证覆盖自发售以来全部历史"));
  assert.ok(content.includes("不包含此前历史"), "the site's own tracking limit remains explicit");
  const free = JSON.stringify(meta({ loaderData: { steam: false } } as never));
  assert.ok(free.includes("Epic Games Store 当前可在国区免费领取的游戏"), "free-offer metadata names the verified store");
  assert.ok(!free.includes("ITAD"));
});

test("an empty free-offer snapshot does not assert stores have no promotions", async () => {
  const { default: Page } = await import("../app/routes/freebies.tsx");
  const data = { freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, free: [], steam: [] };
  const html = await renderPage(Page, { data, steam: false });
  assert.ok(!html.includes("商店暂时没有进行中的免费活动"));
  assert.ok(html.includes("当前没有已核实的免费领取活动"));
});

test("an upcoming free offer shows when it starts, not its deadline as a start", async () => {
  const { default: Page } = await import("../app/routes/freebies.tsx");
  const startsAt = "2099-06-01T16:00:00.000Z";
  const endsAt = "2099-12-08T16:00:00.000Z";
  const data = { freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, free: [{ store: "epic", storeName: "Epic", title: "Next free", url: "https://store.example/next", originalPrice: 100, currency: "CNY", startsAt, endsAt, image: null }], steam: [] };
  const html = await renderPage(Page, { data, steam: false });
  assert.ok(html.includes("即将开始"));
  assert.ok(html.includes("6月"), "the start month is shown");
  assert.ok(!html.match(/开始[^<]*12月/), "the deadline month is never labelled as the start");
  assert.ok(html.includes("截至"), "the deadline stays visible too");
});

test("ranking directory uses a representative entry image without nested links", async () => {
  const { default: Page } = await import("../app/routes/rankings.tsx");
  const html = await renderPage(Page, { rankings: [ranking] });
  assert.ok(html.includes('src="https://cdn.example/winner.jpg"'));
  assert.ok(html.includes('href="/rankings/example"'));
  assert.ok(!html.includes('href="https://source.example/winner"'));
});

test("topics ranking entries show representative pictures linking to the list", async () => {
  const { default: Page } = await import("../app/routes/topics.tsx");
  const html = await renderPage(Page, { groups: [], topics: [], rankings: [ranking] });
  assert.ok(html.includes('src="https://cdn.example/winner.jpg"'));
  assert.ok(html.includes('href="/rankings/example"'));
  assert.ok(!html.includes('href="https://source.example/winner"'));
});

test("ranking detail loader requests the HTTP endpoint and preserves 404", async () => {
  const { loader } = await import("../app/routes/ranking.tsx");
  const originalFetch = globalThis.fetch;
  const seen: string[] = [];
  globalThis.fetch = async (input) => {
    seen.push(String(input));
    return seen.length === 1 ? Response.json({ ranking }) : Response.json({ error: "not found" }, { status: 404 });
  };
  try {
    const request = new Request("http://localhost/rankings/example");
    const result = await loader({ params: { slug: "example" }, request } as never);
    assert.equal(result.data.ranking.years?.[0]?.winnerImage?.url, image("winner").url);
    await assert.rejects(() => loader({ params: { slug: "missing" }, request } as never), (error: any) => error.init?.status === 404);
    assert.ok(seen[0]?.endsWith("/api/site/rankings/example"));
    assert.ok(seen[1]?.endsWith("/api/site/rankings/missing"));
  } finally { globalThis.fetch = originalFetch; }
});

test("picks rail retains a rankings link when the API has not loaded", async () => {
  const { PicksRail } = await import("../app/features/feed/PicksRail.tsx");
  assert.ok(render(PicksRail).includes('href="/rankings"'));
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
  const cover = { ...image("game"), url: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" };
  const editor = { slug: "editor", kind: "editorial", title: "编辑榜单", description: "介绍", updatedAt: "2026-01-01", items: [{ rank: 1, name: "游戏", image: cover }] };
  const offer = { store: "epic", storeName: "Epic", title: "免费游戏", url: "https://store.example/free", originalPrice: 100, currency: "CNY", startsAt: null, endsAt: null, image: cover };
  const game = { appid: 620, title: "Portal 2 / 传送门 2", url: "https://store.steampowered.com/app/620/", discountPercent: 80, finalPrice: 900, normalPrice: 4500, trackedLow: 900, trackedLowAt: "2026-11-01", currency: "CNY", image: cover, historicalLow: portal2HistoricalLow };
  const unverified = { ...game, appid: 2, title: "Steam 游戏：较长的游戏名称与版本信息，用于检查价格记录布局", url: "https://store.example/none", historicalLow: null };
  const deal = { ...game, appid: 3, title: "国区热销史低游戏", url: "https://store.steampowered.com/app/3/", lowPrice: 900,
    lowAt: "2026-11-01T00:00:00Z", itadUrl: "https://isthereanydeal.com/game/ranked-deal/" };
  const api = fakeApi((url) => {
    if (url.pathname === "/api/site/rankings") return { rankings: [editor] };
    if (url.pathname === "/api/site/rankings/editor") return { ranking: editor };
    if (url.pathname === "/api/site/topics") return { groups: [], topics: [] };
    if (url.pathname === "/api/site/offers") return { freeFetchedAt: null, pricesFetchedAt: null, priceSince: "2026-11-01", free: [offer], steam: [game, unverified], steamLows: [deal] };
    if (url.pathname === "/api/site/timeline") return { filters: { channel: "all", category: null, section: "picks", tag: null }, cards: [], nextCursor: null, hot: null, dayCounts: {} };
  });
  const web = await startWebServer(api);
  const browser = await chromium.launch({ channel: "chromium" });
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 720 }, isMobile: true });
    for (const path of ["/freebies", "/freebies/steam", "/rankings", "/rankings/editor", "/topics", "/?section=picks"]) {
      await visit(page, web.origin + path);
      await expect(page.getByAltText("game画面").first()).toBeVisible();
      const dimensions = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, viewport: innerWidth }));
      assert.ok(dimensions.scroll <= dimensions.viewport + 1, `${path}: ${JSON.stringify(dimensions)}`);
    }
    for (const width of [320, 390, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await visit(page, web.origin + "/freebies/steam");
      const more = page.getByRole("link", { name: "去 IsThereAnyDeal 看更多优惠" });
      await expect(more).toBeVisible();
      await expect(more).toHaveAttribute("href", "https://isthereanydeal.com/");
      const watch = page.getByText("热门游戏价格跟踪 · 2 款", { exact: true });
      await expect(page.getByRole("link", { name: game.title, exact: true })).toBeHidden();
      await watch.click();
      const verified = page.getByRole("listitem").filter({ has: page.getByRole("link", { name: game.title, exact: true }) });
      await expect(verified.getByText("ITAD 记录史低", { exact: false })).toBeVisible();
      await expect(verified.getByText("Steam 国区 · CNY", { exact: true })).toBeVisible();
      await expect(verified.getByText("2019-06-26", { exact: true })).toBeVisible();
      await expect(verified.getByRole("link", { name: "ITAD 原始页面" })).toHaveAttribute("href", portal2HistoricalLow.url);
      await expect(page.getByText("暂无已核实历史价", { exact: true })).toBeVisible();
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
