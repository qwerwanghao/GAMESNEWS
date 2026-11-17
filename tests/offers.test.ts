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

test("Steam prices include the matching app's China-region Steam historical low from ITAD", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.ITAD_API_KEY;
  process.env.ITAD_API_KEY = "test-itad-key";
  const id = "018d937f-21e1-728e-86d7-9acb3c59f2bb";
  const at = "2019-06-26T03:09:50+02:00";
  const calls: string[] = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    assert.equal(url.searchParams.has("key"), false, "API keys never travel in a URL");
    if (url.pathname.includes("GetMostPlayedGames")) return Response.json({ response: { ranks: [{ appid: 620 }] } });
    if (url.pathname.includes("appdetails")) return Response.json({ 620: { success: true, data: { name: "Fixture game", price_overview: { currency: "CNY", initial: 4200, final: 2100, discount_percent: 50 } } } });
    assert.equal(new Headers(init?.headers).get("ITAD-API-Key"), "test-itad-key");
    assert.equal(init?.redirect, "error", "a redirect must not forward the API key to another origin");
    if (url.pathname === "/lookup/id/shop/61/v1") {
      assert.deepEqual(JSON.parse(String(init?.body)), ["app/620"]);
      return Response.json({ "app/620": id });
    }
    if (url.pathname === "/games/info/v2") {
      assert.equal(url.searchParams.get("id"), id);
      return Response.json({ id, appid: 620, type: "game", urls: { game: "https://isthereanydeal.com/game/portal-2/" } });
    }
    assert.equal(url.pathname, "/games/storelow/v2");
    assert.equal(url.searchParams.get("country"), "CN");
    assert.equal(url.searchParams.get("shops"), "61");
    assert.deepEqual(JSON.parse(String(init?.body)), [id]);
    return Response.json([{ id, lows: [{ shop: { id: 61, name: "Steam" }, price: { amount: 3, amountInt: 300, currency: "CNY" }, timestamp: at }] }]);
  };
  try {
    await refreshSteamPrices();
    const game = (await loadOffersSnapshot()).steam[0] as { historicalLow?: { price: number; at: string; country: string; currency: string; shop: string; source: string; checkedAt: string; url: string; coverageSince: null } };
    assert.equal(game.historicalLow?.price, 300);
    assert.equal(game.historicalLow?.at, at);
    assert.equal(game.historicalLow?.country, "CN");
    assert.equal(game.historicalLow?.currency, "CNY");
    assert.equal(game.historicalLow?.shop, "Steam");
    assert.equal(game.historicalLow?.source, "itad");
    assert.equal(game.historicalLow?.url, "https://isthereanydeal.com/game/portal-2/");
    assert.equal(game.historicalLow?.coverageSince, null, "a low's date is not the beginning of historical coverage");
    assert.ok(Number.isFinite(Date.parse(game.historicalLow?.checkedAt ?? "")));
    assert.ok(calls.includes("/games/storelow/v2"));
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.ITAD_API_KEY;
    else process.env.ITAD_API_KEY = originalKey;
  }
});

for (const timing of ["older", "equal"] as const) test(`overlapping ITAD refreshes retain the committed low when a delayed result has an ${timing} checkedAt`, async (t) => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.ITAD_API_KEY;
  process.env.ITAD_API_KEY = "test-itad-key";
  const id = "018d937f-21e1-728e-86d7-9acb3c59f2bb";
  const checkedA = "2026-11-17T12:00:00.000Z";
  const checkedB = timing === "older" ? "2026-11-17T12:01:00.000Z" : checkedA;
  const atB = "2020-06-26T03:09:50+02:00";
  let at = "2019-06-26T03:09:50+02:00";
  let price = 300;
  let finalPrice = 2100;
  let infoCalls = 0;
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let first: ReturnType<typeof refreshSteamPrices> | undefined;
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(checkedA) });
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname.includes("GetMostPlayedGames")) return Response.json({ response: { ranks: [{ appid: 620 }] } });
    if (url.pathname.includes("appdetails")) return Response.json({ 620: { success: true, data: { name: "Portal 2", price_overview: { currency: "CNY", initial: 4200, final: finalPrice } } } });
    if (url.pathname === "/lookup/id/shop/61/v1") return Response.json({ "app/620": id });
    if (url.pathname === "/games/storelow/v2") return Response.json([{ id, lows: [{ shop: { id: 61 }, price: { amount: price / 100, amountInt: price, currency: "CNY" }, timestamp: at }] }]);
    if (url.pathname === "/games/info/v2") {
      if (++infoCalls === 1) { started.resolve(); await release.promise; }
      return Response.json({ id, appid: 620, urls: { game: "https://isthereanydeal.com/game/portal-2/" } });
    }
    throw new Error(`unexpected request ${url}`);
  };
  const readPrices = async () => {
    const snapshot = await loadOffersSnapshot();
    return [snapshot.steam[0], snapshot.steamHistory?.[0]].map((game) => ({
      price: game?.historicalLow?.price, at: game?.historicalLow?.at, checkedAt: game?.historicalLow?.checkedAt, finalPrice: game?.finalPrice,
    }));
  };
  try {
    first = refreshSteamPrices();
    // A has read its low and checkedAt, but its app identity check cannot finish yet.
    await Promise.race([started.promise, first.then(() => assert.fail("first refresh did not wait for its app details"))]);
    t.mock.timers.setTime(Date.parse(checkedB));
    price = 200;
    at = atB;
    finalPrice = 1750;
    await refreshSteamPrices();
    const expected = { price: 200, at: atB, checkedAt: checkedB, finalPrice: 1750 };
    assert.deepEqual(await readPrices(), [expected, expected], "B commits the current and retained history before A resumes");
    release.resolve();
    await first;
    assert.deepEqual(await readPrices(), [expected, expected], "A must not overwrite B's verified record or fresh Steam price");

    // A newer provider correction may raise the low; checkedAt, not price, decides freshness.
    t.mock.timers.setTime(Date.parse("2026-11-17T12:02:00.000Z"));
    price = 400;
    at = "2021-06-26T03:09:50+02:00";
    await refreshSteamPrices();
    const corrected = { price: 400, at, checkedAt: "2026-11-17T12:02:00.000Z", finalPrice: 1750 };
    assert.deepEqual(await readPrices(), [corrected, corrected]);
  } finally {
    release.resolve();
    await Promise.allSettled([first]);
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.ITAD_API_KEY;
    else process.env.ITAD_API_KEY = originalKey;
  }
});

test("ITAD rejects inconsistent CNY minor units without losing current Steam prices", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.ITAD_API_KEY;
  process.env.ITAD_API_KEY = "test-itad-key";
  const id = "018d937f-21e1-728e-86d7-9acb3c59f2bb";
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname.includes("GetMostPlayedGames")) return Response.json({ response: { ranks: [{ appid: 620 }] } });
    if (url.pathname.includes("appdetails")) return Response.json({ 620: { success: true, data: { name: "Portal 2", price_overview: { currency: "CNY", initial: 3500, final: 1750, discount_percent: 50 } } } });
    if (url.pathname === "/lookup/id/shop/61/v1") return Response.json({ "app/620": id });
    if (url.pathname === "/games/info/v2") return Response.json({ id, appid: 620, urls: { game: "https://isthereanydeal.com/game/portal-2/" } });
    return Response.json([{ id, lows: [{ shop: { id: 61 }, price: { amount: 3, amountInt: 301, currency: "CNY" }, timestamp: "2019-06-26T03:09:50+02:00" }] }]);
  };
  try {
    await refreshSteamPrices();
    const game = (await loadOffersSnapshot()).steam[0];
    assert.equal(game.finalPrice, 1750);
    assert.equal(game.historicalLow, undefined);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.ITAD_API_KEY;
    else process.env.ITAD_API_KEY = originalKey;
  }
});

test("public Steam history rejects invalid external records but preserves China tracking lows", async () => {
  const low = { source: "itad", country: "CN", currency: "CNY", shop: "Steam", itadId: "018d937f-21e1-728e-86d7-9acb3c59f2bb",
    price: 300, at: "2019-06-26T03:09:50+02:00", checkedAt: "2026-11-17T12:00:00Z", url: "https://isthereanydeal.com/game/portal-2/", coverageSince: null };
  const corruptions = [{ country: "US" }, { currency: "USD" }, { shop: "GOG" }, { source: "unknown" }, { price: -1 }, { price: 3.5 },
    { itadId: "not-an-id" }, { at: "invalid" }, { checkedAt: "invalid" }, { url: "https://example.com/game/portal-2/" },
    { url: "https://isthereanydeal.com/game/portal-2/?key=fixture-secret" }];
  for (const corruption of corruptions) {
    const game = { appid: 620, title: "Portal 2", url: "https://store.steampowered.com/app/620/", currency: "CNY", normalPrice: 3500,
      finalPrice: 1750, discountPercent: 50, trackedLow: 1750, trackedLowAt: "2026-11-17T12:00:00Z", historicalLow: { ...low, ...corruption } };
    await sql`INSERT INTO settings (key, value) VALUES ('offers.snapshot', ${sql.json({ freeFetchedAt: null, pricesFetchedAt: null,
      priceSince: "2026-11-17", free: [], steam: [game], steamHistory: [game] } as never)}) ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
    const publicGame = (await loadOffers()).steam[0];
    assert.equal(publicGame.historicalLow, undefined, JSON.stringify(corruption));
    assert.equal(publicGame.trackedLow, 1750);
    assert.equal((await loadOffersSnapshot()).steamHistory?.[0].historicalLow, undefined);
  }
});

test("ITAD does not attach a low belonging to a different Steam app", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.ITAD_API_KEY;
  process.env.ITAD_API_KEY = "test-itad-key";
  const id = "018d937f-21e1-728e-86d7-9acb3c59f2bb";
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname.includes("GetMostPlayedGames")) return Response.json({ response: { ranks: [{ appid: 620 }] } });
    if (url.pathname.includes("appdetails")) return Response.json({ 620: { success: true, data: { name: "Fixture game", price_overview: { currency: "CNY", initial: 3500, final: 1750, discount_percent: 50 } } } });
    if (url.pathname === "/lookup/id/shop/61/v1") return Response.json({ "app/620": id });
    if (url.pathname === "/games/info/v2") return Response.json({ id, appid: 621, urls: { game: "https://isthereanydeal.com/game/portal-2/" } });
    return Response.json([{ id, lows: [{ shop: { id: 61 }, price: { amount: 3, amountInt: 300, currency: "CNY" }, timestamp: "2019-06-26T03:09:50+02:00" }] }]);
  };
  try {
    await refreshSteamPrices();
    assert.equal((await loadOffersSnapshot()).steam[0].historicalLow, undefined);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.ITAD_API_KEY;
    else process.env.ITAD_API_KEY = originalKey;
  }
});

test("ITAD failure retains verified history and fresh Steam observations without exposing the key", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.ITAD_API_KEY;
  const key = "fixture-itad-private-key";
  process.env.ITAD_API_KEY = key;
  const historicalLow = { source: "itad", country: "CN", currency: "CNY", shop: "Steam", itadId: "018d937f-21e1-728e-86d7-9acb3c59f2bb",
    price: 300, at: "2019-06-26T03:09:50+02:00", checkedAt: "2026-11-16T12:00:00Z", url: "https://isthereanydeal.com/game/portal-2/", coverageSince: null } as const;
  const previous = { appid: 620, title: "Fixture game", url: "https://store.steampowered.com/app/620/", currency: "CNY", normalPrice: 10000,
    finalPrice: 8000, discountPercent: 20, trackedLow: 6000, trackedLowAt: "2026-11-16T12:00:00Z", historicalLow };
  await saveOffers({ freeFetchedAt: null, pricesFetchedAt: null, priceSince: "2026-11-16", free: [], steam: [previous], steamHistory: [previous] });
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname.includes("GetMostPlayedGames")) return Response.json({ response: { ranks: [{ appid: 620 }] } });
    if (url.pathname.includes("appdetails")) return Response.json({ 620: { success: true, data: { name: "Fixture game", price_overview: { currency: "CNY", initial: 10000, final: 5000, discount_percent: 50 } } } });
    throw new Error(`provider details must not be logged: ${key}`);
  };
  try {
    await assert.rejects(refreshSteamPrices(), (error: Error) => error.message === "ITAD: request failed" && !error.message.includes(key));
    const snapshot = await loadOffersSnapshot();
    assert.equal(snapshot.steam[0].finalPrice, 5000);
    assert.equal(snapshot.steam[0].trackedLow, 5000);
    assert.equal(snapshot.steam[0].isNewLow, true);
    assert.deepEqual(snapshot.steam[0].historicalLow, historicalLow);
    assert.equal(JSON.stringify(snapshot).includes(key), false);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.ITAD_API_KEY;
    else process.env.ITAD_API_KEY = originalKey;
  }
});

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

// Facts and heading/image ordering from the official 2026-10-28 RSS entry; descriptions omitted.
const psMonthlyFeed = (year = 2026, range = "from Tuesday November 3 to Monday, November 30") => `<rss xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><item>
<title>PlayStation Plus Monthly Games for November: Dead Island 2, Tomb Raider IV – VI Remastered, Monster Train 2</title>
<link>https://blog.playstation.com/${year}/10/28/playstation-plus-monthly-games-for-november-dead-island-2-tomb-raider-iv-vi-remastered-monster-train-2/</link>
<content:encoded><![CDATA[
<p>Dead Island 2, Tomb Raider IV – VI Remastered, Monster Train 2 form your PlayStation Plus Monthly Games for November, with all available to play ${range}.</p>
<div class="ps-image-modal__wrapper"><figure class="wp-block-image"><img src="https://blog.playstation.com/tachyon/2026/10/2c7339f1eb2120dc035b6cf966466b10eb243945-scaled.jpeg" width="2560" height="1440"></figure></div>
<h2 class="wp-block-heading"><strong>Dead Island 2 | PS5, PS4</strong></h2><p>Description omitted.</p>
<div class="ps-image-modal__wrapper"><figure class="wp-block-image"><img src="https://blog.playstation.com/tachyon/2026/10/e3fcf7e2648fbf2a9088abe339bbaf216adde4d6-scaled.jpeg" width="2560" height="1440"></figure></div>
<h2 class="wp-block-heading"><strong>Tomb Raider IV – VI Remastered | PS5, PS4</strong></h2><p>Description omitted.</p>
<div class="ps-image-modal__wrapper"><figure class="wp-block-image"><img src="https://blog.playstation.com/tachyon/2026/10/5142098b9fe908ee2068029a22023ae6650f04ce-scaled.jpeg" width="2560" height="1440"></figure></div>
<h2 class="wp-block-heading"><strong>Monster Train 2 | PS5</strong></h2>
<h2 class="wp-block-heading">Last chance to add the PlayStation Plus Monthly Games for October</h2>
]]></content:encoded></item></channel></rss>`;

function emptyOtherFreeSource(input: unknown): Response | null {
  if (String(input).includes("blog.playstation.com")) return new Response(psMonthlyFeed(2020));
  return null;
}

test("PS Plus monthly facts have exact edition images, US membership conditions and date-only windows", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-17T12:00:00Z") });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => String(input).includes("blog.playstation.com") ? new Response(psMonthlyFeed()) : Response.json([]);
  try {
    await refreshMoreFreeOffers();
    const data = await loadOffers();
    const ps = data.free.filter(offer => offer.sourceId === "playstation-plus");
    assert.deepEqual(ps.map(offer => offer.title), ["Dead Island 2", "Tomb Raider IV – VI Remastered", "Monster Train 2"]);
    assert.equal(new Set(ps.map(offer => offer.image?.url)).size, 3);
    for (const offer of ps) {
      assert.equal(offer.kind, "perk");
      assert.equal(offer.region, "US");
      assert.equal(offer.startsOn, "2026-11-03");
      assert.equal(offer.endsOn, "2026-11-30");
      assert.equal(offer.startsAt, null);
      assert.equal(offer.endsAt, null);
      assert.equal(offer.originalPrice, null);
      assert.match(offer.condition ?? "", /有效订阅期间/);
      assert.match(offer.condition ?? "", /美服/);
      assert.equal(offer.image?.sourceUrl, offer.sourceUrl);
    }
    t.mock.timers.setTime(Date.parse("2026-11-29T10:00:00Z"));
    assert.equal((await loadOffers()).free.length, 0, "unknown final-day cutoff is not advertised as currently claimable");
    assert.equal((await loadOffers()).freeSources?.find(source => source.id === "playstation-plus")?.count, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("retired FreeToGame rows are hidden from database and legacy-file snapshots", async () => {
  const base = { store: "other", storeName: "PC", title: "Legacy", url: "https://example.com/game", originalPrice: null, currency: "USD", startsAt: null, endsAt: null, kind: "f2p" };
  const snapshot = { freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, steam: [],
    free: [{ ...base, sourceId: "freetogame" }, { ...base, title: "Other F2P", sourceId: "gamerpower" }],
    freeSources: [{ id: "freetogame", count: 354 }, { id: "gamerpower", count: 1 }] };
  const dir = await mkdtemp(path.join(tmpdir(), "offers-retired-"));
  const originalDir = config.dataDir;
  config.dataDir = dir;
  try {
    await sql`INSERT INTO settings (key, value) VALUES ('offers.snapshot', ${sql.json(snapshot as never)})`;
    assert.deepEqual((await loadOffers()).free.map(offer => offer.title), ["Other F2P"]);
    assert.deepEqual((await loadOffersSnapshot()).freeSources?.map(source => source.id), ["gamerpower"]);
    await sql`DELETE FROM settings WHERE key = 'offers.snapshot'`;
    await writeFile(path.join(dir, "offers.json"), JSON.stringify(snapshot));
    assert.deepEqual((await loadOffersSnapshot()).free.map(offer => offer.title), ["Other F2P"]);
    const [row] = await sql`SELECT value FROM settings WHERE key = 'offers.snapshot'`;
    assert.deepEqual(row.value.freeSources.map((source: { id: string }) => source.id), ["gamerpower"]);
  } finally { config.dataDir = originalDir; await rm(dir, { recursive: true, force: true }); }
});

test("FreeToGame cleanup defaults to dry-run and deletes only its 354 rows and source metadata", async () => {
  const base = { store: "other", storeName: "PC", title: "Legacy", url: "https://example.com/game", originalPrice: null, currency: "USD", startsAt: null, endsAt: null, kind: "f2p" };
  const survivor = { ...base, title: "Other F2P", sourceId: "gamerpower" };
  const source = { id: "gamerpower", count: 1, custom: "preserved" };
  const snapshot = { freeFetchedAt: "unchanged", pricesFetchedAt: "unchanged", priceSince: "2020-01-01",
    steam: [{ appid: 1, custom: "do not normalize prices" }], steamHistory: [{ appid: 2 }], extra: { preserve: true },
    free: [survivor, ...Array.from({ length: 354 }, (_, index) => ({ ...base, title: `Retired ${index}`, sourceId: "freetogame" }))],
    freeSources: [source, { id: "freetogame", count: 354 }] };
  const read = async () => (await sql`SELECT value FROM settings WHERE key = 'offers.snapshot'`)[0]?.value;
  const run = async (...args: string[]) => {
    const child = spawn(process.execPath, ["scripts/remove-freetogame.ts", ...args], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let errors = "";
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.on("data", chunk => { errors += chunk; });
    const [code] = await once(child, "exit");
    assert.equal(code, 0, errors);
    return JSON.parse(output);
  };
  await sql`INSERT INTO settings (key, value) VALUES ('offers.snapshot', ${sql.json(snapshot as never)})`;
  try {
    const dry = await run();
    assert.equal(dry.mode, "dry-run");
    assert.equal(dry.removedOffers, 354);
    assert.equal(dry.removedSources, 1);
    assert.deepEqual(await read(), snapshot);
    const applied = await run("--apply");
    assert.equal(applied.mode, "apply");
    assert.equal(applied.removedOffers, 354);
    assert.deepEqual(await read(), { ...snapshot, free: [survivor], freeSources: [source] });
    assert.equal((await run("--apply")).removedOffers, 0, "cleanup is idempotent");
    await sql`DELETE FROM settings WHERE key = 'offers.snapshot'`;
    assert.equal((await run("--apply")).found, false);
    assert.equal(await read(), undefined, "cleanup must not import or initialize a missing snapshot");
  } finally { await sql`DELETE FROM settings WHERE key = 'offers.snapshot'`; }
});

test("refresh no longer contacts the retired FreeToGame service", async () => {
  const originalFetch = globalThis.fetch;
  const hosts: string[] = [];
  globalThis.fetch = async input => {
    const host = new URL(String(input)).hostname;
    hosts.push(host);
    if (host === "blog.playstation.com") return new Response(psMonthlyFeed(2020));
    if (host === "www.gamerpower.com") return Response.json([]);
    throw new Error(`retired or unexpected service: ${host}`);
  };
  try {
    await refreshMoreFreeOffers();
    assert.deepEqual(hosts.sort(), ["blog.playstation.com", "www.gamerpower.com"]);
  } finally { globalThis.fetch = originalFetch; }
});

test("GamerPower HTTP 201 is a successful empty source, not a failure or a reason to clear other sources", async () => {
  const originalFetch = globalThis.fetch;
  const base = { store: "xbox" as const, storeName: "Xbox", originalPrice: null, currency: "USD", startsAt: null, endsAt: null, kind: "trial" as const };
  await saveOffers({ freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, steam: [], free: [
    { ...base, title: "Old aggregator", url: "https://www.gamerpower.com/old", sourceNote: "GamerPower（社区聚合）" },
    { ...base, title: "Independent source", url: "https://example.com/other", sourceId: "epic" },
  ] });
  globalThis.fetch = async (input) => emptyOtherFreeSource(input) ?? Response.json({ status: 201, status_message: "No active giveaways" }, { status: 201 });
  try {
    await refreshMoreFreeOffers();
    assert.deepEqual((await loadOffersSnapshot()).free.map(offer => offer.title), ["Independent source"]);
  } finally { globalThis.fetch = originalFetch; }
});

test("GamerPower keeps timezone-free deadlines as dates and never lets Active override an ended window", async (t) => {
  const originalFetch = globalThis.fetch;
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-17T12:00:00Z") });
  const entry = (title: string, end_date: string, type = "Beta") => ({ title, end_date, status: "Active", type,
    platforms: "Nintendo Switch", image: "https://www.gamerpower.com/offers/beta.jpg",
    gamerpower_url: `https://www.gamerpower.com/${title}`, open_giveaway_url: `https://www.gamerpower.com/open/${title}` });
  globalThis.fetch = async (input) => emptyOtherFreeSource(input) ?? Response.json([
    entry("Unknown-zone", "2026-11-20 16:00:00"), entry("Explicit-zone", "2026-11-20T16:00:00+02:00"),
    entry("Ended-instant", "2026-11-16T16:00:00Z"), entry("Ended-date", "2026-11-16 16:00:00"),
    entry("End-day-unknown", "2026-11-17 23:59:59"), entry("Software-service", "N/A", "Early Access"),
    entry("Ownership-unknown", "N/A", "Game"),
  ]);
  try {
    await refreshMoreFreeOffers();
    const free = (await loadOffers()).free;
    assert.deepEqual(free.map(offer => offer.title).sort(), ["Explicit-zone", "Unknown-zone"]);
    const unknown = free.find(offer => offer.title === "Unknown-zone")!;
    assert.equal(unknown.endsAt, null);
    assert.equal(unknown.endsOn, "2026-11-20");
    assert.equal(unknown.rawEndDate, "2026-11-20 16:00:00");
    assert.equal(free.find(offer => offer.title === "Explicit-zone")?.endsAt, "2026-11-20T14:00:00.000Z");
    assert.equal(unknown.sourceUrl, "https://www.gamerpower.com/Unknown-zone");
  } finally { globalThis.fetch = originalFetch; }
});

test("PS Plus ignores already-ended announcements before inspecting retired markup", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-17T12:00:00Z") });
  const originalFetch = globalThis.fetch;
  const old = psMonthlyFeed(2020).replace(/h2/g, "h3");
  globalThis.fetch = async input => String(input).includes("blog.playstation.com") ? new Response(old) : Response.json([]);
  try {
    await refreshMoreFreeOffers();
    assert.deepEqual((await loadOffers()).free, []);
    assert.equal((await loadOffers()).freeSources?.find(source => source.id === "playstation-plus")?.status, "ok");
  } finally { globalThis.fetch = originalFetch; }
});

test("Epic reports its own failed refresh and retains its last successful time", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ data: { Catalog: { searchStore: { elements: [] } } } });
  try {
    await refreshFreeOffers();
    const before = (await loadOffers()).freeSources?.find(source => source.id === "epic");
    assert.equal(before?.status, "ok");
    assert.ok(before?.fetchedAt);
    globalThis.fetch = async () => Response.json({}, { status: 429 });
    await assert.rejects(refreshFreeOffers(), /429/);
    const after = (await loadOffers()).freeSources?.find(source => source.id === "epic");
    assert.equal(after?.status, "error");
    assert.equal(after?.fetchedAt, before?.fetchedAt);
  } finally { globalThis.fetch = originalFetch; }
});

test("GamerPower malformed array rows preserve valid prior records and independent successful sources", async () => {
  const originalFetch = globalThis.fetch;
  await saveOffers({ freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, steam: [], free: [
    { store: "xbox", storeName: "Xbox", title: "Existing trial", url: "https://www.gamerpower.com/old", originalPrice: null, currency: "USD", startsAt: null, endsAt: null, kind: "trial", sourceId: "gamerpower" },
  ] });
  globalThis.fetch = async input => emptyOtherFreeSource(input) ?? Response.json([{ unexpected: "bad schema" }]);
  try {
    await assert.rejects(refreshMoreFreeOffers(), /GamerPower.*invalid/);
    assert.equal((await loadOffers()).free[0]?.title, "Existing trial");
    assert.equal((await loadOffers()).freeSources?.find(source => source.id === "gamerpower")?.status, "error");
  } finally { globalThis.fetch = originalFetch; }
});

for (const invalid of ["not-a-date", "2026-02-31 12:00:00", "2026-11-20 99:00:00"]) test(`GamerPower malformed deadline ${invalid} fails without erasing its previous source`, async () => {
  const originalFetch = globalThis.fetch;
  await saveOffers({ freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, steam: [], free: [
    { store: "xbox", storeName: "Xbox", title: "Prior trial", url: "https://www.gamerpower.com/old", originalPrice: null, currency: "USD", startsAt: null, endsAt: null, kind: "trial", sourceId: "gamerpower" },
  ] });
  globalThis.fetch = async input => emptyOtherFreeSource(input) ?? Response.json([{ title: "Bad date", type: "Beta", status: "Active", platforms: "Xbox One", end_date: invalid, gamerpower_url: "https://www.gamerpower.com/bad" }]);
  try {
    await assert.rejects(refreshMoreFreeOffers(), /GamerPower.*deadline/);
    assert.equal((await loadOffers()).free[0]?.title, "Prior trial");
  } finally { globalThis.fetch = originalFetch; }
});

test("PS Plus fails closed when an edition image disappears rather than borrowing another game's artwork", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-17T12:00:00Z") });
  const originalFetch = globalThis.fetch;
  let body = psMonthlyFeed();
  globalThis.fetch = async input => String(input).includes("blog.playstation.com") ? new Response(body) : Response.json([]);
  try {
    await refreshMoreFreeOffers();
    const lastSuccess = (await loadOffers()).freeSources?.find(source => source.id === "playstation-plus")?.fetchedAt;
    body = body.replace(/<div class="ps-image-modal__wrapper"><figure class="wp-block-image"><img src="https:\/\/blog.playstation.com\/tachyon\/2026\/10\/e3fcf7e2648fbf2a9088abe339bbaf216adde4d6-scaled.jpeg"[^]*?<\/div>/, "");
    await assert.rejects(refreshMoreFreeOffers(), /artwork/);
    const data = await loadOffers();
    assert.equal(data.free.filter(offer => offer.sourceId === "playstation-plus").length, 3);
    assert.equal(data.freeSources?.find(source => source.id === "playstation-plus")?.status, "error");
    assert.equal(data.freeSources?.find(source => source.id === "playstation-plus")?.fetchedAt, lastSuccess);
  } finally { globalThis.fetch = originalFetch; }
});

test("PS Plus resolves December announcements into next January without resetting history to the current month", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-01T12:00:00Z") });
  const originalFetch = globalThis.fetch;
  const body = psMonthlyFeed(2026, "from Tuesday January 5 until Monday February 1")
    .replaceAll("for November", "for January").replace("/2026/10/28/", "/2026/12/29/");
  globalThis.fetch = async input => String(input).includes("blog.playstation.com") ? new Response(body) : Response.json([]);
  try {
    await refreshMoreFreeOffers();
    const free = (await loadOffers()).free;
    assert.equal(free.length, 3);
    assert.ok(free.every(offer => offer.startsOn === "2027-01-05" && offer.endsOn === "2027-02-01"));
    t.mock.timers.setTime(Date.parse("2027-03-01T12:00:00Z"));
    await refreshMoreFreeOffers();
    assert.deepEqual((await loadOffers()).free, []);
  } finally { globalThis.fetch = originalFetch; }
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
    if (emptyOtherFreeSource(input)) return emptyOtherFreeSource(input)!;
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
    assert.equal(snapshot.freeSources?.find(source => source.id === "epic")?.fetchedAt, "2020-01-01", "legacy Epic's real last success remains available after the first failed refresh");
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
  globalThis.fetch = async (input) => emptyOtherFreeSource(input) ?? Response.json([]);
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
    if (emptyOtherFreeSource(input)) return emptyOtherFreeSource(input)!;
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
    if (emptyOtherFreeSource(input)) return emptyOtherFreeSource(input)!;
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
    assert.equal(console?.endsAt, null);
    assert.equal(console?.endsOn, "2099-01-15");
    assert.equal(console?.rawEndDate, "2099-01-15 16:00:00");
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
