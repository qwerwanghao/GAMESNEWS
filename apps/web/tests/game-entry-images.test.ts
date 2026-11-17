import assert from "node:assert/strict";
import { test } from "node:test";
import { render, renderPage } from "./render.ts";
import { chromium, expect } from "@playwright/test";
import { fakeApi, startWebServer, visit } from "./web-server.ts";

const image = (name: string) => ({ url: `https://cdn.example/${name}.jpg`, width: 640, height: 360, alt: `${name}画面`, sourceUrl: `https://source.example/${name}` });
const ranking = { slug: "example", kind: "tga", title: "榜单", description: "介绍", updatedAt: "2026-01-01", years: [{ year: 2026, winner: "Winner", winnerImage: image("winner"), nominees: [{ name: "Nominee", image: image("nominee") }, { name: "No image", image: null }], sourceUrl: "https://source.example/award" }] };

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

test("Steam rows ignore obsolete USD records and explain the China-region tracking limit", async () => {
  const { default: Page } = await import("../app/routes/freebies.tsx");
  const data = { freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, free: [], steam: [
    { appid: 1, title: "With record", url: "https://store.example/steam", discountPercent: 50, finalPrice: 100, normalPrice: 200, trackedLow: 100, trackedLowAt: "2026-01-01", currency: "CNY", image: image("steam"), usdAllTimeLow: { price: 775, at: "2026-09-20T12:00:00.000Z" } },
    { appid: 2, title: "No record", url: "https://store.example/none", discountPercent: 30, finalPrice: 300, normalPrice: 400, trackedLow: 300, trackedLowAt: "2026-01-01", currency: "CNY", image: image("none"), usdAllTimeLow: null },
  ] };
  const html = await renderPage(Page, { data, steam: true });
  assert.ok(!html.includes("CheapShark"), "obsolete USD records are not shown");
  assert.ok(!html.includes("7.75"), "the USD price is not presented as a China-region price");
  assert.ok(html.includes("跟踪最低"), "the tracked CNY low stays");
  assert.ok(html.includes("不包含此前历史"), "the history limitation is explicit");
});

test("free offers show their activity kind and aggregated source label", async () => {
  const { default: Page } = await import("../app/routes/freebies.tsx");
  const offer = (over: Record<string, unknown>) => ({ store: "epic", storeName: "Epic Games Store", title: "Game", url: "https://store.example/g", originalPrice: 100, currency: "CNY", startsAt: null, endsAt: "2099-01-01T00:00:00.000Z", image: image("g"), ...over });
  const data = { freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, free: [
    offer({}),
    offer({ store: "xbox" as const, storeName: "Xbox", title: "Console keep", sourceNote: "GamerPower（社区聚合）" }),
    offer({ store: "mobile" as const, storeName: "Android / iOS", title: "Forever free", kind: "f2p" as const, sourceNote: "GamerPower（社区聚合）" }),
    offer({ store: "nintendo" as const, storeName: "Nintendo Switch", title: "Try it", kind: "trial" as const, sourceNote: "GamerPower（社区聚合）" }),
  ], steam: [] };
  const html = await renderPage(Page, { data, steam: false });
  assert.ok(!html.includes("覆盖 GOG、主机、手机和 itch.io"), "coverage is not claimed without verified sources");
  assert.ok(html.includes("以商店页面为准"));
  assert.ok(html.includes("永久免费"));
  assert.ok(html.includes("限时试玩"));
  assert.ok(html.includes("现在可领"), "the default keep kind keeps its claim label");
  assert.ok((html.match(/GamerPower（社区聚合）/g) ?? []).length >= 3, "every aggregated row names its source");
});

test("an empty free-offer snapshot does not assert stores have no promotions", async () => {
  const { default: Page } = await import("../app/routes/freebies.tsx");
  const data = { freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, free: [], steam: [] };
  const html = await renderPage(Page, { data, steam: false });
  assert.ok(!html.includes("商店暂时没有进行中的免费活动"));
  assert.ok(html.includes("没有可展示的活动"));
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

test("game image pages fit a phone and the picks rail loads its covers", async () => {
  const cover = { ...image("game"), url: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" };
  const editor = { slug: "editor", kind: "editorial", title: "编辑榜单", description: "介绍", updatedAt: "2026-01-01", items: [{ rank: 1, name: "游戏", image: cover }] };
  const offer = { store: "epic", storeName: "Epic", title: "免费游戏", url: "https://store.example/free", originalPrice: 100, currency: "CNY", startsAt: null, endsAt: null, image: cover };
  const game = { appid: 1, title: "Steam 游戏", url: "https://store.example/steam", discountPercent: 50, finalPrice: 100, normalPrice: 200, trackedLow: 100, trackedLowAt: "2026-01-01", currency: "CNY", image: cover };
  const api = fakeApi((url) => {
    if (url.pathname === "/api/site/rankings") return { rankings: [editor] };
    if (url.pathname === "/api/site/rankings/editor") return { ranking: editor };
    if (url.pathname === "/api/site/topics") return { groups: [], topics: [] };
    if (url.pathname === "/api/site/offers") return { freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, free: [offer], steam: [game] };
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
  } finally { await browser.close(); await web.stop(); }
});
