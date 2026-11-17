import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { config } from "@aihot/backend/config";
import { refreshFreeOffers, refreshSteamPrices } from "@aihot/backend/jobs/offers";
import { loadOffers, loadOffersSnapshot, saveOffers } from "@aihot/backend/publication/offers";

// Store calls are replaced by deterministic responses; no real service is contacted.
test("official game images are stored raw and projected only on public reads", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "gamehot-offers-"));
  const originalDir = config.dataDir;
  const originalFetch = globalThis.fetch;
  const originalSecret = process.env.IMG_PROXY_SIGN_SECRET;
  config.dataDir = dir;
  process.env.IMG_PROXY_SIGN_SECRET = "test-img-secret-0123456789";
  const epicImage = "https://images.example.com/epic-game.jpg";
  const steamImage = "https://images.example.com/steam-game.jpg";
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("freeGamesPromotions")) return Response.json({ data: { Catalog: { searchStore: { elements: [{
      title: "Epic game", productSlug: "epic-game", keyImages: [
        { type: "Logo", url: "https://images.example.com/logo.png" },
        { type: "OfferImageWide", url: epicImage, width: 1200, height: 1600 },
      ], price: { totalPrice: { originalPrice: 5000, discountPrice: 0, currencyCode: "CNY" } },
      promotions: { promotionalOffers: [{ promotionalOffers: [{ startDate: "2020-01-01T00:00:00Z", endDate: "2099-01-01T00:00:00Z" }] }] },
    }] } } } });
    if (url.includes("GetMostPlayedGames")) return Response.json({ response: { ranks: [{ appid: 123 }] } });
    if (url.includes("appdetails")) return Response.json({ 123: { success: true, data: { name: "Steam game", header_image: steamImage,
      price_overview: { currency: "CNY", initial: 10000, final: 8000, discount_percent: 20 } } } });
    throw new Error(`unexpected request ${url}`);
  };
  try {
    await refreshFreeOffers();
    await refreshSteamPrices();
    const raw = await loadOffersSnapshot();
    assert.equal(raw.free[0]?.image?.url, epicImage);
    assert.equal(raw.steam[0]?.image?.url, steamImage);
    const published = await loadOffers();
    for (const [game, expected] of [[published.free[0], epicImage], [published.steam[0], steamImage]] as const) {
      assert.ok(game?.image);
      assert.equal(new URL(game.image.url, "https://site.example").searchParams.get("u"), expected);
      assert.equal(game.image.sourceUrl, game.url);
      assert.equal(game.image.type, "game-cover");
      assert.ok(game.image.srcSet);
    }
  } finally {
    globalThis.fetch = originalFetch;
    config.dataDir = originalDir;
    if (originalSecret === undefined) delete process.env.IMG_PROXY_SIGN_SECRET;
    else process.env.IMG_PROXY_SIGN_SECRET = originalSecret;
    await rm(dir, { recursive: true, force: true });
  }
});
test("invalid or irrelevant store images are not published and valid candidates remain eligible", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "gamehot-offers-"));
  const originalDir = config.dataDir;
  const originalFetch = globalThis.fetch;
  const originalSecret = process.env.IMG_PROXY_SIGN_SECRET;
  config.dataDir = dir;
  process.env.IMG_PROXY_SIGN_SECRET = "test-img-secret-0123456789";
  const game = (title: string, keyImages: object[]) => ({ title, productSlug: title, keyImages,
    price: { totalPrice: { originalPrice: 100, discountPrice: 0 } },
    promotions: { promotionalOffers: [{ promotionalOffers: [{ startDate: "2020-01-01T00:00:00Z", endDate: "2099-01-01T00:00:00Z" }] }] } });
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("freeGamesPromotions")) return Response.json({ data: { Catalog: { searchStore: { elements: [
      game("with-cover", [{ type: "OfferImageWide", url: "https://images.example.com/pixel.png", width: 1, height: 1 },
        { type: "OfferImageWide", url: "https://images.example.com/actual.jpg" }]),
      game("logo-only", [{ type: "Logo", url: "https://images.example.com/logo.png" }]),
    ] } } } });
    if (url.includes("GetMostPlayedGames")) return Response.json({ response: { ranks: [{ appid: 123 }] } });
    if (url.includes("appdetails")) return Response.json({ 123: { success: true, data: { name: "Steam game", header_image: "javascript:alert(1)",
      price_overview: { initial: 10000, final: 8000, discount_percent: 20 } } } });
    throw new Error(`unexpected request ${url}`);
  };
  try {
    await refreshFreeOffers();
    await refreshSteamPrices();
    const offers = await loadOffers();
    const cover = offers.free.find((item) => item.title === "with-cover")?.image;
    assert.ok(cover);
    assert.equal(new URL(cover.url, "https://site.example").searchParams.get("u"), "https://images.example.com/actual.jpg");
    assert.equal(offers.free.find((item) => item.title === "logo-only")?.image, null);
    assert.equal(offers.steam[0]?.image, null);
  } finally {
    globalThis.fetch = originalFetch;
    config.dataDir = originalDir;
    if (originalSecret === undefined) delete process.env.IMG_PROXY_SIGN_SECRET;
    else process.env.IMG_PROXY_SIGN_SECRET = originalSecret;
    await rm(dir, { recursive: true, force: true });
  }
});

test("old snapshots without images remain readable without store requests", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "gamehot-offers-"));
  const originalDir = config.dataDir;
  const originalFetch = globalThis.fetch;
  config.dataDir = dir;
  globalThis.fetch = async () => { throw new Error("public read must not fetch"); };
  try {
    await saveOffers({ freeFetchedAt: null, pricesFetchedAt: null, priceSince: null,
      free: [{ store: "epic", storeName: "Epic", title: "Old", url: "https://store.epicgames.com/p/old", originalPrice: null, currency: "CNY", startsAt: null, endsAt: null }],
      steam: [{ appid: 1, title: "Old Steam", url: "https://store.steampowered.com/app/1/", currency: "CNY", normalPrice: 100, finalPrice: 80, discountPercent: 20, trackedLow: 80, trackedLowAt: "2020-01-01", isNewLow: false }] });
    const offers = await loadOffers();
    assert.equal(offers.free[0]?.image, null);
    assert.equal(offers.steam[0]?.image, null);
  } finally {
    globalThis.fetch = originalFetch;
    config.dataDir = originalDir;
    await rm(dir, { recursive: true, force: true });
  }
});

test("Steam retains its observed low through full price, an Epic refresh and a later discount", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "gamehot-offers-"));
  const originalDir = config.dataDir;
  const originalFetch = globalThis.fetch;
  config.dataDir = dir;
  let final = 8000;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("GetMostPlayedGames")) return Response.json({ response: { ranks: [{ appid: 1 }] } });
    if (url.includes("appdetails")) return Response.json({ 1: { success: true, data: { name: "Game", price_overview: { currency: "CNY", initial: 10000, final, discount_percent: (10000 - final) / 100 } } } });
    if (url.includes("freeGamesPromotions")) return Response.json({ data: { Catalog: { searchStore: { elements: [] } } } });
    throw new Error(`unexpected request ${url}`);
  };
  try {
    await refreshSteamPrices();
    final = 10000;
    await refreshSteamPrices();
    assert.deepEqual((await loadOffers()).steam, [], "the public page hides normal prices");
    await refreshFreeOffers();
    final = 9000;
    await refreshSteamPrices();
    const game = (await loadOffers()).steam[0];
    assert.equal(game?.trackedLow, 8000);
    assert.equal(game?.isNewLow, false);
  } finally {
    globalThis.fetch = originalFetch;
    config.dataDir = originalDir;
    await rm(dir, { recursive: true, force: true });
  }
});

test("Epic uses official product mappings and includes a future free window while the game is still paid", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "gamehot-offers-"));
  const originalDir = config.dataDir;
  const originalFetch = globalThis.fetch;
  config.dataDir = dir;
  const now = Date.now();
  const start = new Date(now + 86400_000).toISOString();
  const end = new Date(now + 8 * 86400_000).toISOString();
  const base = { title: "Upcoming game", productSlug: null, urlSlug: "internal-id-not-a-product",
    catalogNs: { mappings: [{ pageSlug: "official-game-page", pageType: "productHome" }] },
    price: { totalPrice: { originalPrice: 5500, discountPrice: 5500, currencyCode: "CNY" } },
    promotions: { upcomingPromotionalOffers: [{ promotionalOffers: [{ startDate: start, endDate: end,
      discountSetting: { discountType: "PERCENTAGE", discountPercentage: 0 } }] }] } };
  globalThis.fetch = async () => Response.json({ data: { Catalog: { searchStore: { elements: [base,
    { ...base, title: "Ordinary upcoming discount", catalogNs: { mappings: [{ pageSlug: "discount-page", pageType: "productHome" }] },
      promotions: { upcomingPromotionalOffers: [{ promotionalOffers: [{ startDate: start, endDate: end,
        discountSetting: { discountType: "PERCENTAGE", discountPercentage: 20 } }] }] } },
  ] } } } });
  try {
    await refreshFreeOffers();
    const offers = (await loadOffers()).free;
    assert.equal(offers.length, 1);
    assert.equal(offers[0].url, "https://store.epicgames.com/zh-CN/p/official-game-page");
    assert.equal(offers[0].startsAt, start);
    assert.equal(offers[0].endsAt, end);
  } finally {
    globalThis.fetch = originalFetch;
    config.dataDir = originalDir;
    await rm(dir, { recursive: true, force: true });
  }
});

test("public offers omit expired activities from an old snapshot without contacting stores", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "gamehot-offers-"));
  const originalDir = config.dataDir;
  const originalFetch = globalThis.fetch;
  config.dataDir = dir;
  globalThis.fetch = async () => { throw new Error("public read must not fetch"); };
  try {
    const offer = { store: "epic" as const, storeName: "Epic", title: "Game", url: "https://store.epicgames.com/p/game", originalPrice: 100, currency: "CNY", startsAt: null };
    await saveOffers({ freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, steam: [], free: [
      { ...offer, title: "Expired", endsAt: new Date(Date.now() - 1000).toISOString() },
      { ...offer, title: "Active", endsAt: new Date(Date.now() + 86400_000).toISOString() },
    ] });
    assert.deepEqual((await loadOffers()).free.map((game) => game.title), ["Active"]);
  } finally {
    globalThis.fetch = originalFetch;
    config.dataDir = originalDir;
    await rm(dir, { recursive: true, force: true });
  }
});

test("a game leaving and returning to the top list keeps its previous low without showing a stale deal", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "gamehot-offers-"));
  const originalDir = config.dataDir;
  const originalFetch = globalThis.fetch;
  config.dataDir = dir;
  let appid = 1;
  let final = 8000;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("GetMostPlayedGames")) return Response.json({ response: { ranks: [{ appid }] } });
    if (url.includes("appdetails")) return Response.json({ [appid]: { success: true, data: { name: `Game ${appid}`, price_overview: { currency: "CNY", initial: 10000, final, discount_percent: (10000 - final) / 100 } } } });
    throw new Error(`unexpected request ${url}`);
  };
  try {
    await refreshSteamPrices();
    appid = 2;
    await refreshSteamPrices();
    assert.deepEqual((await loadOffers()).steam.map((game) => game.appid), [2]);
    appid = 1;
    final = 9000;
    await refreshSteamPrices();
    const game = (await loadOffers()).steam[0];
    assert.equal(game?.trackedLow, 8000);
    assert.equal(game?.isNewLow, false);
  } finally {
    globalThis.fetch = originalFetch;
    config.dataDir = originalDir;
    await rm(dir, { recursive: true, force: true });
  }
});
