import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { sql, closeDb } from "@aihot/backend/db";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { after, beforeEach, test } from "node:test";
import { config } from "@aihot/backend/config";
import { refreshFreeOffers, refreshMoreFreeOffers, refreshSteamPrices } from "@aihot/backend/jobs/offers";
import { loadOffers, loadOffersSnapshot, saveOffers } from "@aihot/backend/publication/offers";

after(closeDb);
beforeEach(async () => { await sql`DELETE FROM settings WHERE key = 'offers.snapshot'`; });

test("legacy snapshot is imported only once and a broken file is never replaced", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "offers-import-"));
  const originalDir = config.dataDir;
  config.dataDir = dir;
  try {
    const file = path.join(dir, "offers.json");
    await writeFile(file, "{");
    await assert.rejects(loadOffersSnapshot(), SyntaxError);
    assert.equal((await sql`SELECT 1 FROM settings WHERE key = 'offers.snapshot'`).length, 0);
    await writeFile(file, JSON.stringify({ freeFetchedAt: "legacy", pricesFetchedAt: null, priceSince: null, free: [], steam: [] }));
    assert.equal((await loadOffersSnapshot()).freeFetchedAt, "legacy");
    await writeFile(file, "{");
    assert.equal((await loadOffersSnapshot()).freeFetchedAt, "legacy");
  } finally { config.dataDir = originalDir; await rm(dir, { recursive: true, force: true }); }
});

test("legacy snapshot filesystem errors are propagated", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "offers-io-"));
  const originalDir = config.dataDir;
  config.dataDir = dir;
  try {
    await mkdir(path.join(dir, "offers.json"));
    await assert.rejects(loadOffersSnapshot());
    assert.equal((await sql`SELECT 1 FROM settings WHERE key = 'offers.snapshot'`).length, 0);
  } finally { config.dataDir = originalDir; await rm(dir, { recursive: true, force: true }); }
});

test("invalid legacy history fails without saving an empty snapshot", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "offers-corrupt-"));
  const originalDir = config.dataDir;
  config.dataDir = dir;
  try {
    await writeFile(path.join(dir, "offers.json"), JSON.stringify({ free: [], steam: [], steamHistory: "corrupt" }));
    await assert.rejects(loadOffersSnapshot(), /Invalid/);
    assert.equal((await sql`SELECT 1 FROM settings WHERE key = 'offers.snapshot'`).length, 0);
  } finally { config.dataDir = originalDir; await rm(dir, { recursive: true, force: true }); }
});

test("legacy unverified Steam giveaways are not published", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "offers-legacy-steam-"));
  const originalDir = config.dataDir;
  config.dataDir = dir;
  try {
    await writeFile(path.join(dir, "offers.json"), JSON.stringify({ freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, steam: [], free: [
      { store: "steam", storeName: "Steam", title: "Unverified", url: "https://store.steampowered.com/app/1/", originalPrice: null, currency: "CNY", startsAt: null, endsAt: null },
    ] }));
    assert.deepEqual((await loadOffers()).free, []);
  } finally { config.dataDir = originalDir; await rm(dir, { recursive: true, force: true }); }
});

test("Steam CNY prices never inherit an unverified legacy currency low", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "offers-currency-"));
  const originalDir = config.dataDir;
  const originalFetch = globalThis.fetch;
  config.dataDir = dir;
  const legacy = { appid: 1, title: "Game", url: "https://store.steampowered.com/app/1/", currency: "USD", normalPrice: 100, finalPrice: 10, discountPercent: 90, trackedLow: 10, trackedLowAt: "2020-01-01", isNewLow: false };
  await saveOffers({ freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, free: [], steam: [legacy], steamHistory: [legacy] });
  globalThis.fetch = async (input) => String(input).includes("GetMostPlayedGames")
    ? Response.json({ response: { ranks: [{ appid: 1 }] } })
    : Response.json({ 1: { success: true, data: { name: "Game", price_overview: { currency: "CNY", initial: 10000, final: 8000 } } } });
  try {
    await refreshSteamPrices();
    const game = (await loadOffersSnapshot()).steam[0];
    assert.equal(game.trackedLow, 8000);
    assert.equal(game.isNewLow, false);
  } finally { globalThis.fetch = originalFetch; config.dataDir = originalDir; await rm(dir, { recursive: true, force: true }); }
});

test("legacy prices of an unknown region are never published as China-region prices", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "offers-region-"));
  const originalDir = config.dataDir;
  config.dataDir = dir;
  try {
    const game = { appid: 1, title: "Game", url: "https://store.steampowered.com/app/1/", currency: "USD", normalPrice: 100, finalPrice: 50, discountPercent: 50, trackedLow: 50, trackedLowAt: "2020-01-01" };
    await writeFile(path.join(dir, "offers.json"), JSON.stringify({ freeFetchedAt: null, pricesFetchedAt: null, priceSince: "2020-01-01", free: [], steam: [game], steamHistory: [game] }));
    const snapshot = await loadOffersSnapshot();
    assert.deepEqual(snapshot.steam, []);
    assert.deepEqual(snapshot.steamHistory, []);
    assert.equal(snapshot.priceSince, null);
    assert.deepEqual((await loadOffers()).steam, []);
  } finally { config.dataDir = originalDir; await rm(dir, { recursive: true, force: true }); }
});

test("legacy unverified aggregator entries stay hidden when collection fails", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "offers-aggregator-legacy-"));
  const originalDir = config.dataDir;
  config.dataDir = dir;
  try {
    await writeFile(path.join(dir, "offers.json"), JSON.stringify({ freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, steam: [], free: [
      { store: "other", storeName: "社区聚合", title: "Unverified giveaway", url: "https://www.gamerpower.com/open/unverified", originalPrice: null, currency: "USD", startsAt: null, endsAt: null, kind: "keep", sourceNote: "GamerPower（社区聚合）" },
    ] }));
    assert.deepEqual((await loadOffers()).free, []);
  } finally { config.dataDir = originalDir; await rm(dir, { recursive: true, force: true }); }
});

test("committed snapshot remains readable when the legacy file disappears", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "offers-db-"));
  const originalDir = config.dataDir;
  config.dataDir = dir;
  try {
    await sql`DELETE FROM settings WHERE key = 'offers.snapshot'`;
    await saveOffers({ freeFetchedAt: "committed", pricesFetchedAt: null, priceSince: null, free: [], steam: [] });
    await rm(path.join(dir, "offers.json"), { force: true });
    assert.equal((await loadOffersSnapshot()).freeFetchedAt, "committed");
  } finally {
    await sql`DELETE FROM settings WHERE key = 'offers.snapshot'`;
    config.dataDir = originalDir;
    await rm(dir, { recursive: true, force: true });
  }
});

// Store calls are replaced by deterministic responses; no real service is contacted.
for (const failure of ["none", "process", "connection"] as const) test(`cross-process snapshot writers ${failure === "none" ? "serialize without lost updates" : `recover after ${failure} loss`}`, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "gamehot-offers-lock-"));
  const originalDir = config.dataDir;
  config.dataDir = dir;
  const release = path.join(dir, "release");
  const code = `
    import { existsSync } from 'node:fs';
    import { config } from '@aihot/backend/config';
    import { closeDb } from '@aihot/backend/db';
    import { updateOffers } from '@aihot/backend/publication/offers';
    config.dataDir = process.env.OFFERS_TEST_DIR;
    process.stdout.write('started\\n');
    await updateOffers(current => {
      if (process.env.OFFERS_HOLDER === '1') {
        process.stdout.write('locked\\n');
        while (!existsSync(process.env.OFFERS_RELEASE)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
        return { ...current, freeFetchedAt: 'holder' };
      }
      return { ...current, pricesFetchedAt: 'waiter' };
    });
    await closeDb();
  `;
  const child = (holder: boolean) => {
    const process_ = spawn(process.execPath, ["--input-type=module", "-e", code], {
      env: { ...process.env, OFFERS_TEST_DIR: dir, OFFERS_RELEASE: release, OFFERS_HOLDER: holder ? "1" : "0" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let errors = "";
    process_.stderr.setEncoding("utf8").on("data", (chunk: string) => { errors += chunk; });
    const lines = createInterface({ input: process_.stdout })[Symbol.asyncIterator]();
    const exited = once(process_, "exit") as Promise<[number | null, NodeJS.Signals | null]>;
    return { process_, lines, exited, errors: () => errors };
  };
  const holder = child(true);
  let waiter: ReturnType<typeof child> | undefined;
  try {
    assert.equal((await holder.lines.next()).value, "started");
    assert.equal((await holder.lines.next()).value, "locked");
    waiter = child(false);
    assert.equal((await waiter.lines.next()).value, "started");
    const deadline = Date.now() + 10_000;
    let waiting = false;
    while (Date.now() < deadline && !waiting) {
      const rows = await sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%offers.snapshot%'`;
      waiting = rows.length > 0;
      if (!waiting) await delay(25);
    }
    assert.ok(waiting, "second process must wait for the first writer");
    if (failure === "process") holder.process_.kill();
    else {
      if (failure === "connection") {
        const terminated = await sql`SELECT pg_terminate_backend(pid) FROM pg_stat_activity
          WHERE datname = current_database() AND state = 'idle in transaction' AND query LIKE '%offers.snapshot%'`;
        assert.equal(terminated.length, 1, "only the blocked holder's connection is terminated");
      }
      await writeFile(release, "go");
    }
    const [holderCode] = await holder.exited;
    if (failure === "none") assert.equal(holderCode, 0, holder.errors());
    else if (failure === "connection") assert.notEqual(holderCode, 0, "a disconnected transaction cannot commit later");
    const [waiterCode] = await waiter.exited;
    assert.equal(waiterCode, 0, waiter.errors());
    const result = await loadOffersSnapshot();
    assert.equal(result.freeFetchedAt, failure === "none" ? "holder" : null);
    assert.equal(result.pricesFetchedAt, "waiter");
  } finally {
    holder.process_.kill();
    waiter?.process_.kill();
    await holder.exited;
    if (waiter) await waiter.exited;
    config.dataDir = originalDir;
    await rm(dir, { recursive: true, force: true });
  }
});
test("a failed aggregator preserves its previous offers and reports failure", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "gamehot-offers-"));
  const originalDir = config.dataDir;
  const originalFetch = globalThis.fetch;
  config.dataDir = dir;
  const previous = { store: "xbox" as const, storeName: "Xbox", title: "Existing", url: "https://example.com/existing", originalPrice: null, currency: "USD", startsAt: null, endsAt: null, kind: "trial" as const, sourceNote: "GamerPower（社区聚合）" };
  await saveOffers({ freeFetchedAt: "2020-01-01", pricesFetchedAt: null, priceSince: null, steam: [], free: [previous] });
  globalThis.fetch = async (input) => {
    if (String(input).includes("maxprice=free")) return Response.json({ success: 1, results_html: "" });
    throw new Error("aggregator unavailable");
  };
  try {
    await assert.rejects(refreshMoreFreeOffers(), /aggregator unavailable/);
    assert.equal((await loadOffersSnapshot()).free[0]?.title, "Existing");
    assert.equal((await loadOffersSnapshot()).freeFetchedAt, "2020-01-01");
  } finally { globalThis.fetch = originalFetch; config.dataDir = originalDir; await rm(dir, { recursive: true, force: true }); }
});

test("overlapping Epic and more-free refreshes retain both sources", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "gamehot-offers-"));
  const originalDir = config.dataDir;
  const originalFetch = globalThis.fetch;
  config.dataDir = dir;
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const waiting = new Promise<void>((resolve) => { started = resolve; });
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("gamerpower")) { started(); await gate; return Response.json([]); }
    if (url.includes("freeGamesPromotions")) return Response.json({ data: { Catalog: { searchStore: { elements: [{ title: "Epic", productSlug: "epic", price: { totalPrice: { originalPrice: 100, discountPrice: 0 } }, promotions: { promotionalOffers: [{ promotionalOffers: [{ startDate: "2020-01-01", endDate: "2099-01-01" }] }] } }] } } } });
    throw new Error(`unexpected request ${url}`);
  };
  try {
    const more = refreshMoreFreeOffers();
    await waiting;
    await refreshFreeOffers();
    release();
    await more;
    assert.equal((await loadOffersSnapshot()).free[0]?.title, "Epic");
  } finally { release(); globalThis.fetch = originalFetch; config.dataDir = originalDir; await rm(dir, { recursive: true, force: true }); }
});

test("Steam price watch rejects a non-CNY response", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "gamehot-offers-"));
  const originalDir = config.dataDir;
  const originalFetch = globalThis.fetch;
  config.dataDir = dir;
  globalThis.fetch = async (input) => String(input).includes("GetMostPlayedGames")
    ? Response.json({ response: { ranks: [{ appid: 1 }] } })
    : Response.json({ 1: { success: true, data: { name: "Game", price_overview: { currency: "USD", initial: 100, final: 50 } } } });
  try { await assert.rejects(refreshSteamPrices(), /no prices/); }
  finally { globalThis.fetch = originalFetch; config.dataDir = originalDir; await rm(dir, { recursive: true, force: true }); }
});

test("invalid Epic feed does not erase the previous snapshot or mark success", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "gamehot-offers-"));
  const originalDir = config.dataDir;
  const originalFetch = globalThis.fetch;
  config.dataDir = dir;
  await saveOffers({ freeFetchedAt: "2020-01-01", pricesFetchedAt: null, priceSince: null, steam: [], free: [{ store: "epic", storeName: "Epic", title: "Existing", url: "https://example.com", originalPrice: null, currency: "CNY", startsAt: null, endsAt: null }] });
  globalThis.fetch = async () => Response.json({ error: "unavailable" });
  try {
    await assert.rejects(refreshFreeOffers(), /Epic/);
    const snapshot = await loadOffersSnapshot();
    assert.equal(snapshot.free[0]?.title, "Existing");
    assert.equal(snapshot.freeFetchedAt, "2020-01-01");
  } finally { globalThis.fetch = originalFetch; config.dataDir = originalDir; await rm(dir, { recursive: true, force: true }); }
});

test("a stale lock file from a crashed writer does not prevent refresh", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "gamehot-offers-"));
  const originalDir = config.dataDir;
  const originalFetch = globalThis.fetch;
  config.dataDir = dir;
  await saveOffers({ freeFetchedAt: "2020-01-01", pricesFetchedAt: null, priceSince: null, steam: [], free: [] });
  await writeFile(path.join(dir, "offers.json.lock"), "");
  globalThis.fetch = async () => Response.json({ data: { Catalog: { searchStore: { elements: [] } } } });
  try {
    await refreshFreeOffers();
    assert.notEqual((await loadOffersSnapshot()).freeFetchedAt, "2020-01-01");
  } finally { globalThis.fetch = originalFetch; config.dataDir = originalDir; await rm(dir, { recursive: true, force: true }); }
});

test("aggregator refresh does not mark Epic as fetched", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "gamehot-offers-"));
  const originalDir = config.dataDir;
  const originalFetch = globalThis.fetch;
  config.dataDir = dir;
  globalThis.fetch = async () => Response.json([]);
  try {
    await refreshMoreFreeOffers();
    assert.equal((await loadOffersSnapshot()).freeFetchedAt, null);
  } finally { globalThis.fetch = originalFetch; config.dataDir = originalDir; await rm(dir, { recursive: true, force: true }); }
});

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
      price_overview: { currency: "CNY", initial: 10000, final: 8000, discount_percent: 20 } } } });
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

test("unverified Steam free licenses are not published and stale entries are removed", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "gamehot-offers-"));
  const originalDir = config.dataDir;
  const originalFetch = globalThis.fetch;
  config.dataDir = dir;
  await saveOffers({ freeFetchedAt: "2026-11-17T00:00:00.000Z", pricesFetchedAt: null, priceSince: null,
    free: [
      { store: "epic", storeName: "Epic Games Store", title: "Epic survivor", url: "https://store.epicgames.com/zh-CN/p/survivor", originalPrice: 100, currency: "CNY", startsAt: null, endsAt: new Date(Date.now() + 86400_000).toISOString() },
      { store: "steam", storeName: "Steam", title: "Stale promo", url: "https://store.steampowered.com/app/999/", originalPrice: null, currency: "CNY", startsAt: null, endsAt: null },
    ], steam: [] });
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("maxprice=free")) return Response.json({ success: 1, total_count: 2, results_html:
      '<a class="search_result_row" data-ds-appid="111"><span class="title">Promo One</span></a>'
      + '<a class="search_result_row" data-ds-appid="222"><span class="title">Always Free</span></a>' });
    if (url.includes("appids=111")) return Response.json({ 111: { success: true, data: { name: "Promo One", is_free: false,
      header_image: "https://images.example.com/promo.jpg", package_groups: [{ subs: [{ is_free_license: true }] }],
      price_overview: { currency: "CNY", initial: 12000, final: 0, discount_percent: 100 } } } });
    if (url.includes("appids=222")) return Response.json({ 222: { success: true, data: { name: "Always Free", is_free: true,
      header_image: "https://images.example.com/f2p.jpg", package_groups: [{ subs: [{ is_free_license: true }] }] } } });
    if (url.includes("gamerpower")) return Response.json([]);
    throw new Error(`unexpected request ${url}`);
  };
  try {
    const result = await refreshMoreFreeOffers();
    const titles = result.free.map((offer) => offer.title);
    assert.ok(titles.includes("Epic survivor"), "epic entries survive the more-free refresh");
    assert.ok(!titles.includes("Stale promo"), "a stale steam promo is replaced, not accumulated");
    const promo = result.free.find((offer) => offer.title === "Promo One");
    assert.equal(promo, undefined, "free-license metadata does not prove permanent ownership");
    assert.ok(!titles.includes("Always Free"), "permanently free-to-play is not a giveaway");
  } finally {
    globalThis.fetch = originalFetch;
    config.dataDir = originalDir;
    await rm(dir, { recursive: true, force: true });
  }
});

test("GamerPower console and mobile giveaways are classified, deduped and labelled as aggregated", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "gamehot-offers-"));
  const originalDir = config.dataDir;
  const originalFetch = globalThis.fetch;
  config.dataDir = dir;
  await saveOffers({ freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, free: [], steam: [] });
  // GamerPower's platforms field is a display string ("PC, Steam", "Playstation 4"), not URL slugs.
  const entry = (over: Record<string, unknown>) => ({ title: "Entry", worth: "$19.99",
    image: "https://www.gamerpower.com/offers/1b/x.jpg", open_giveaway_url: "https://www.gamerpower.com/open/x",
    gamerpower_url: "https://www.gamerpower.com/x", platforms: "Playstation 5", type: "Game",
    end_date: "2099-01-15 16:00:00", status: "Active", open_gift: true, ...over });
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("maxprice=free")) return Response.json({ success: 1, total_count: 0, results_html: "" });
    if (url.includes("gamerpower")) return Response.json([
      entry({ title: "Console Game", type: "Beta", platforms: "Xbox One, Xbox Series X|S", open_giveaway_url: "https://www.gamerpower.com/open/console" }),
      entry({ title: "Switch Beta", worth: "N/A", platforms: "Nintendo Switch", type: "Beta", open_giveaway_url: "https://www.gamerpower.com/open/beta" }),
      entry({ title: "Mobile Free", worth: "$4.99", platforms: "Android, iOS", end_date: "N/A", open_giveaway_url: "https://www.gamerpower.com/open/mobile" }),
      entry({ title: "Unpriced Game", worth: "N/A", platforms: "Playstation 4", open_giveaway_url: "https://www.gamerpower.com/open/unpriced" }),
      entry({ title: "Indie Key Drop", platforms: "PC, DRM-Free", open_giveaway_url: "https://www.gamerpower.com/open/keys" }),
      entry({ title: "Epic Dupe", platforms: "PC, Epic Games Store", open_giveaway_url: "https://www.gamerpower.com/open/epic" }),
      entry({ title: "Steam Key Drop", platforms: "PC, Steam, Playstation 5", open_giveaway_url: "https://www.gamerpower.com/open/steamkey" }),
      entry({ title: "Loot Pack", platforms: "Playstation 4", type: "Loot", open_giveaway_url: "https://www.gamerpower.com/open/loot" }),
      entry({ title: "Ended", platforms: "Playstation 4", status: "Ended", open_giveaway_url: "https://www.gamerpower.com/open/ended" }),
    ]);
    throw new Error(`unexpected request ${url}`);
  };
  try {
    const result = await refreshMoreFreeOffers();
    assert.deepEqual(result.free.map((offer) => offer.title).sort(), ["Console Game", "Switch Beta"]);
    const console = result.free.find((offer) => offer.title === "Console Game");
    assert.equal(console?.store, "xbox");
    assert.equal(console?.storeName, "Xbox");
    assert.equal(console?.kind, "trial");
    assert.equal(console?.originalPrice, 1999);
    assert.equal(console?.currency, "USD");
    assert.equal(console?.endsAt, "2099-01-15T16:00:00.000Z");
    assert.equal(console?.sourceNote, "GamerPower（社区聚合）");
    assert.equal(console?.image?.url, "https://www.gamerpower.com/offers/1b/x.jpg");
    assert.equal(result.free.find((offer) => offer.title === "Switch Beta")?.kind, "trial");
    assert.ok(!result.free.some((offer) => offer.title === "Unpriced Game"), "unknown ownership is not classified as permanent");
  } finally {
    globalThis.fetch = originalFetch;
    config.dataDir = originalDir;
    await rm(dir, { recursive: true, force: true });
  }
});


test("legacy USD lows are removed on snapshot read and write, including history", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "gamehot-offers-"));
  const originalDir = config.dataDir;
  config.dataDir = dir;
  const game = { appid: 1, title: "Game", url: "https://store.steampowered.com/app/1/", currency: "CNY", normalPrice: 100, finalPrice: 50, discountPercent: 50, trackedLow: 50, trackedLowAt: "2020-01-01", usdAllTimeLow: { price: 5, at: null } };
  const snapshot = { freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, free: [], steam: [game], steamHistory: [game] };
  try {
    await writeFile(path.join(dir, "offers.json"), JSON.stringify(snapshot));
    const loaded = await loadOffersSnapshot();
    assert.equal("usdAllTimeLow" in loaded.steam[0], false);
    assert.equal("usdAllTimeLow" in loaded.steamHistory![0], false);
    await saveOffers(snapshot);
    const [row] = await sql<{ value: typeof snapshot }[]>`SELECT value FROM settings WHERE key = 'offers.snapshot'`;
    const stored = row.value;
    assert.equal(stored.steam[0].usdAllTimeLow, undefined);
    assert.equal(stored.steamHistory[0].usdAllTimeLow, undefined);
  } finally { config.dataDir = originalDir; await rm(dir, { recursive: true, force: true }); }
});

test("old snapshots without images remain readable without store requests", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "gamehot-offers-"));
  const originalDir = config.dataDir;
  const originalFetch = globalThis.fetch;
  config.dataDir = dir;
  globalThis.fetch = async () => { throw new Error("public read must not fetch"); };
  try {
    await writeFile(path.join(dir, "offers.json"), JSON.stringify({ freeFetchedAt: null, pricesFetchedAt: null, priceSince: null,
      free: [{ store: "epic", storeName: "Epic", title: "Old", url: "https://store.epicgames.com/p/old", originalPrice: null, currency: "CNY", startsAt: null, endsAt: null }],
      steam: [{ appid: 1, title: "Old Steam", url: "https://store.steampowered.com/app/1/", currency: "CNY", normalPrice: 100, finalPrice: 80, discountPercent: 20, trackedLow: 80, trackedLowAt: "2020-01-01", isNewLow: false }] }));
    const offers = await loadOffers();
    assert.equal(offers.free[0]?.image, null);
    assert.equal(offers.steam[0]?.image, null);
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
    await writeFile(path.join(dir, "offers.json"), JSON.stringify({ freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, steam: [], free: [
      { ...offer, title: "Expired", endsAt: new Date(Date.now() - 1000).toISOString() },
      { ...offer, title: "Active", endsAt: new Date(Date.now() + 86400_000).toISOString() },
    ] }));
    assert.deepEqual((await loadOffers()).free.map((game) => game.title), ["Active"]);
  } finally {
    globalThis.fetch = originalFetch;
    config.dataDir = originalDir;
    await rm(dir, { recursive: true, force: true });
  }
});

test("free offers without a kind (old snapshots) still publish as limited keep", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "gamehot-offers-"));
  const originalDir = config.dataDir;
  const originalFetch = globalThis.fetch;
  config.dataDir = dir;
  globalThis.fetch = async () => { throw new Error("public read must not fetch"); };
  try {
    await writeFile(path.join(dir, "offers.json"), JSON.stringify({ freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, steam: [], free: [
      { store: "epic", storeName: "Epic", title: "Old shape", url: "https://store.epicgames.com/p/old", originalPrice: null, currency: "CNY", startsAt: null, endsAt: new Date(Date.now() + 86400_000).toISOString() },
    ] }));
    assert.equal((await loadOffers()).free[0]?.kind, "keep");
  } finally {
    globalThis.fetch = originalFetch;
    config.dataDir = originalDir;
    await rm(dir, { recursive: true, force: true });
  }
});
