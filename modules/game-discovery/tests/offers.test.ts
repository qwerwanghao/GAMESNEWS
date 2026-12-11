import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { sql, closeDb } from "@gamesnews/backend/db";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { after, beforeEach, test } from "node:test";
import { config } from "@gamesnews/backend/config";
import { refreshFreeOffers, refreshSteamFreeOffers, refreshSteamPrices, refreshSteamStoreLows } from "@gamesnews/game-discovery/backend/jobs/offers";
import { importLegacyOffers, loadOffers, loadOffersSnapshot, saveOffers } from "@gamesnews/game-discovery/backend/publication/offers";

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
    await assert.rejects(importLegacyOffers(), SyntaxError);
    assert.equal((await sql`SELECT 1 FROM settings WHERE key = 'offers.snapshot'`).length, 0);
    // A page read is read-only: with no snapshot stored it answers an empty page and imports nothing.
    await writeFile(file, JSON.stringify({ freeFetchedAt: "2020-01-01T00:00:00.000Z", pricesFetchedAt: null, priceSince: null, free: [], steam: [] }));
    assert.equal((await loadOffersSnapshot()).freeFetchedAt, null);
    assert.equal(await importLegacyOffers(), true);
    assert.equal((await loadOffersSnapshot()).freeFetchedAt, "2020-01-01T00:00:00.000Z");
    await writeFile(file, "{");
    assert.equal((await loadOffersSnapshot()).freeFetchedAt, "2020-01-01T00:00:00.000Z");
  } finally { config.dataDir = originalDir; await rm(dir, { recursive: true, force: true }); }
});

test("legacy snapshot filesystem errors are propagated", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "offers-io-"));
  const originalDir = config.dataDir;
  config.dataDir = dir;
  try {
    await mkdir(path.join(dir, "offers.json"));
    await assert.rejects(importLegacyOffers());
    assert.equal((await sql`SELECT 1 FROM settings WHERE key = 'offers.snapshot'`).length, 0);
  } finally { config.dataDir = originalDir; await rm(dir, { recursive: true, force: true }); }
});

test("invalid legacy history fails without saving an empty snapshot", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "offers-corrupt-"));
  const originalDir = config.dataDir;
  config.dataDir = dir;
  try {
    await writeFile(path.join(dir, "offers.json"), JSON.stringify({ free: [], steam: [], steamHistory: "corrupt" }));
    await assert.rejects(importLegacyOffers(), /Invalid/);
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
    await importLegacyOffers();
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
    await importLegacyOffers();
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
      { store: "other", storeName: "社区聚合", title: "Unverified giveaway", url: "https://www.gamerpower.com/open/unverified", originalPrice: null, currency: "USD", startsAt: null, endsAt: null },
    ] }));
    await importLegacyOffers();
    assert.deepEqual((await loadOffers()).free, []);
  } finally { config.dataDir = originalDir; await rm(dir, { recursive: true, force: true }); }
});

test("committed snapshot remains readable when the legacy file disappears", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "offers-db-"));
  const originalDir = config.dataDir;
  config.dataDir = dir;
  const committedAt = "2026-01-01T00:00:00.000Z";
  try {
    await sql`DELETE FROM settings WHERE key = 'offers.snapshot'`;
    await saveOffers({ freeFetchedAt: committedAt, pricesFetchedAt: null, priceSince: null, free: [], steam: [] });
    await rm(path.join(dir, "offers.json"), { force: true });
    assert.equal((await loadOffersSnapshot()).freeFetchedAt, committedAt);
  } finally {
    await sql`DELETE FROM settings WHERE key = 'offers.snapshot'`;
    config.dataDir = originalDir;
    await rm(dir, { recursive: true, force: true });
  }
});

// Store calls are replaced by deterministic responses; no real service is contacted.
for (const failure of ["none", "process", "connection"] as const) test(`cross-process snapshot writers ${failure === "none" ? "serialize without lost updates" : `recover after ${failure} loss`}`, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "gamesnews-offers-lock-"));
  const originalDir = config.dataDir;
  config.dataDir = dir;
  const release = path.join(dir, "release");
  const code = `
    import { existsSync } from 'node:fs';
    import { config } from '@gamesnews/backend/config';
    import { closeDb } from '@gamesnews/backend/db';
    import { updateOffers } from '@gamesnews/game-discovery/backend/publication/offers';
    config.dataDir = process.env.OFFERS_TEST_DIR;
    process.stdout.write('started\\n');
    await updateOffers(current => {
      if (process.env.OFFERS_HOLDER === '1') {
        process.stdout.write('locked\\n');
        while (!existsSync(process.env.OFFERS_RELEASE)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
        return { ...current, freeFetchedAt: '2026-01-01T00:00:00.000Z' };
      }
      return { ...current, pricesFetchedAt: '2026-01-02T00:00:00.000Z' };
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
    assert.equal(result.freeFetchedAt, failure === "none" ? "2026-01-01T00:00:00.000Z" : null);
    assert.equal(result.pricesFetchedAt, "2026-01-02T00:00:00.000Z");
  } finally {
    holder.process_.kill();
    waiter?.process_.kill();
    await holder.exited;
    if (waiter) await waiter.exited;
    config.dataDir = originalDir;
    await rm(dir, { recursive: true, force: true });
  }
});


test("Steam price watch rejects mismatched region currencies and non-CNY/USD responses", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "gamesnews-offers-"));
  const originalDir = config.dataDir;
  const originalFetch = globalThis.fetch;
  config.dataDir = dir;
  // Returns USD regardless of cc -> CN rejects it, US accepts it; then EUR for both -> both fail.
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("GetMostPlayedGames")) return Response.json({ response: { ranks: [{ appid: 1 }] } });
    return Response.json({ 1: { success: true, data: { name: "Game", price_overview: { currency: "USD", initial: 100, final: 50, discount_percent: 50 } } } });
  };
  try {
    const snap = await refreshSteamPrices();
    assert.deepEqual(snap.steam, [], "CN rejects USD prices");
    assert.equal(snap.en?.steam.length, 1, "US accepts USD prices");
    assert.equal(snap.en?.steam[0]?.currency, "USD");

    globalThis.fetch = async (input) => String(input).includes("GetMostPlayedGames")
      ? Response.json({ response: { ranks: [{ appid: 1 }] } })
      : Response.json({ 1: { success: true, data: { name: "Game", price_overview: { currency: "EUR", initial: 100, final: 50 } } } });
    await assert.rejects(refreshSteamPrices(), /no prices/);
  } finally { globalThis.fetch = originalFetch; config.dataDir = originalDir; await rm(dir, { recursive: true, force: true }); }
});

test("invalid Epic feed does not erase the previous snapshot or mark success", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "gamesnews-offers-"));
  const originalDir = config.dataDir;
  const originalFetch = globalThis.fetch;
  config.dataDir = dir;
  await saveOffers({ freeFetchedAt: "2020-01-01", pricesFetchedAt: null, priceSince: null, steam: [], free: [{ store: "epic", storeName: "Epic", title: "Existing", url: "https://store.epicgames.com/p/existing", originalPrice: null, currency: "CNY", startsAt: null, endsAt: null }] });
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
  const dir = await mkdtemp(path.join(tmpdir(), "gamesnews-offers-"));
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

test("official game images are stored raw and projected only on public reads", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "gamesnews-offers-"));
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
  const dir = await mkdtemp(path.join(tmpdir(), "gamesnews-offers-"));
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
  const dir = await mkdtemp(path.join(tmpdir(), "gamesnews-offers-"));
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
  const dir = await mkdtemp(path.join(tmpdir(), "gamesnews-offers-"));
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
  const dir = await mkdtemp(path.join(tmpdir(), "gamesnews-offers-"));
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

test("legacy USD lows are removed on snapshot read and write, including history", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "gamesnews-offers-"));
  const originalDir = config.dataDir;
  config.dataDir = dir;
  const game = { appid: 1, title: "Game", url: "https://store.steampowered.com/app/1/", currency: "CNY", normalPrice: 100, finalPrice: 50, discountPercent: 50, trackedLow: 50, trackedLowAt: "2020-01-01", usdAllTimeLow: { price: 5, at: null } };
  const snapshot = { freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, free: [], steam: [game], steamHistory: [game] };
  try {
    await writeFile(path.join(dir, "offers.json"), JSON.stringify(snapshot));
    await importLegacyOffers();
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
  const dir = await mkdtemp(path.join(tmpdir(), "gamesnews-offers-"));
  const originalDir = config.dataDir;
  const originalFetch = globalThis.fetch;
  config.dataDir = dir;
  globalThis.fetch = async () => { throw new Error("public read must not fetch"); };
  try {
    await writeFile(path.join(dir, "offers.json"), JSON.stringify({ freeFetchedAt: null, pricesFetchedAt: null, priceSince: null,
      free: [{ store: "epic", storeName: "Epic", title: "Old", url: "https://store.epicgames.com/p/old", originalPrice: null, currency: "CNY", startsAt: null, endsAt: null }],
      steam: [{ appid: 1, title: "Old Steam", url: "https://store.steampowered.com/app/1/", currency: "CNY", normalPrice: 100, finalPrice: 80, discountPercent: 20, trackedLow: 80, trackedLowAt: "2020-01-01", isNewLow: false }] }));
    await importLegacyOffers();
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
  const dir = await mkdtemp(path.join(tmpdir(), "gamesnews-offers-"));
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
    await importLegacyOffers();
    assert.deepEqual((await loadOffers()).free.map((game) => game.title), ["Active"]);
  } finally {
    globalThis.fetch = originalFetch;
    config.dataDir = originalDir;
    await rm(dir, { recursive: true, force: true });
  }
});

test("Steam store lows keep top-seller order and accept only CNY games at or below the exact Steam low", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.ITAD_API_KEY;
  process.env.ITAD_API_KEY = "test-itad-key";
  const id1 = "018d937f-21e1-728e-86d7-9acb3c59f2bb";
  const id2 = "018d937f-2997-7131-b8b9-7c8af4825fa8";
  const id3 = "018d937f-2997-7131-b8b9-7c8af4825fa9";
  const row = (appid: number, title: string, pct: number, final: number, original: number, currency = "¥") =>
    `<a class="search_result_row" data-ds-appid="${appid}"><span class="title">${title}</span>`
    + `<span class="discount_pct">-${pct}%</span><div class="discount_original_price">${currency}${(original / 100).toFixed(2)}</div>`
    + `<div class="discount_final_price">${currency}${(final / 100).toFixed(2)}</div>`
    + `<div class="search_price_discount_combined" data-price-final="${final}"></div>`
    + `<img src="https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appid}/capsule.jpg"></a>`;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.includes("search/results")) {
      assert.equal(url.searchParams.get("filter"), "topsellers");
      return Response.json({ total_count: 4, results_html: row(444, "Top Seller", 20, 8000, 10000) + row(111, "Deal One", 90, 1000, 10000)
        + row(222, "Above Low", 50, 5000, 10000) + row(333, "Dollar Row", 90, 1000, 10000, "$") });
    }
    assert.equal(new Headers(init?.headers).get("ITAD-API-Key"), "test-itad-key");
    if (url.pathname === "/lookup/id/shop/61/v1") return Response.json({ "app/111": id1, "app/222": id2, "app/444": id3 });
    if (url.pathname === "/games/storelow/v2") {
      assert.equal(url.searchParams.get("country"), "CN");
      assert.equal(url.searchParams.get("shops"), "61");
      return Response.json([
        { id: id1, lows: [{ shop: { id: 61 }, price: { amount: 10, amountInt: 1000, currency: "CNY" }, timestamp: "2026-01-01T00:00:00Z" }] },
        { id: id2, lows: [{ shop: { id: 61 }, price: { amount: 40, amountInt: 4000, currency: "CNY" }, timestamp: "2026-01-01T00:00:00Z" }] },
        { id: id3, lows: [{ shop: { id: 61 }, price: { amount: 80, amountInt: 8000, currency: "CNY" }, timestamp: "2026-01-01T00:00:00Z" }] },
      ]);
    }
    throw new Error(`unexpected request ${url}`);
  };
  try {
    const snapshot = await refreshSteamStoreLows();
    assert.equal(snapshot.steamLowTotal, 2);
    assert.equal(snapshot.steamLows?.length, 2);
    const deal = snapshot.steamLows![1]!;
    assert.equal(deal.appid, 111);
    assert.equal(deal.title, "Deal One");
    assert.equal(deal.currency, "CNY");
    assert.equal(deal.finalPrice, 1000);
    assert.equal(deal.lowPrice, 1000);
    assert.equal(deal.lowAt, "2026-01-01T00:00:00Z");
    assert.equal(deal.itadId, id1);
    assert.equal(deal.itadUrl, `https://isthereanydeal.com/game/${id1}/`);
    assert.ok(deal.image?.url.includes("/111/"));
    assert.ok(snapshot.lowsFetchedAt && Number.isFinite(Date.parse(snapshot.lowsFetchedAt)));
    assert.deepEqual((await loadOffers()).steamLows.map((entry) => entry.appid), [444, 111]);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.ITAD_API_KEY;
    else process.env.ITAD_API_KEY = originalKey;
  }
});

test("dual-region offers fetch US/USD/EN and CN/CNY/ZH independently with single-region failure isolation", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.ITAD_API_KEY;
  process.env.ITAD_API_KEY = "test-itad-key";
  const id1 = "018d937f-21e1-728e-86d7-9acb3c59f2bb";
  let failUs = false;
  let failCn = false;
  const future = new Date(Date.now() + 86_400_000).toISOString();
  const futureSec = Math.floor(Date.now() / 1000) + 3 * 86400;
  const row = (appid: number, title: string, pct: number, final: number, original: number, currency: string) =>
    `<a class="search_result_row" data-ds-appid="${appid}"><span class="title">${title}</span>`
    + `<span class="discount_pct">-${pct}%</span><div class="discount_original_price">${currency}${(original / 100).toFixed(2)}</div>`
    + `<div class="discount_final_price">${currency}${(final / 100).toFixed(2)}</div>`
    + `<div class="search_price_discount_combined" data-price-final="${final}"></div>`
    + `<img src="https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appid}/capsule.jpg"></a>`;

  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    const isUs = url.searchParams.get("country") === "US" || url.searchParams.get("cc") === "us"
      || (url.searchParams.get("input_json")?.includes('"US"') ?? false);
    const isCn = url.searchParams.get("country") === "CN" || url.searchParams.get("cc") === "cn"
      || (url.searchParams.get("input_json")?.includes('"CN"') ?? false);
    if ((isUs && failUs) || (isCn && failCn)) {
      if (url.pathname.includes("search/results")) return Response.json({ total_count: 1, results_html: "" });
      return new Response("region down", { status: 503 });
    }

    if (url.pathname.includes("freeGamesPromotions")) {
      return Response.json({
        data: {
          Catalog: {
            searchStore: {
              elements: [{
                title: isUs ? "Epic US Game" : "Epic 国区游戏",
                productSlug: "epic-dual",
                price: { totalPrice: { originalPrice: isUs ? 1999 : 6800, discountPrice: 0, currencyCode: isUs ? "USD" : "CNY" } },
                promotions: { promotionalOffers: [{ promotionalOffers: [{ startDate: "2020-01-01T00:00:00Z", endDate: future }] }] },
              }],
            },
          },
        },
      });
    }
    if (url.pathname.includes("GetMostPlayedGames")) return Response.json({ response: { ranks: [{ appid: 620 }] } });
    if (url.pathname.includes("appdetails")) {
      return Response.json({
        620: {
          success: true,
          data: {
            name: isUs ? "Portal 2 US" : "传送门 2",
            price_overview: { currency: isUs ? "USD" : "CNY", initial: isUs ? 999 : 4200, final: isUs ? 199 : 840, discount_percent: 80 },
          },
        },
      });
    }
    if (url.pathname.includes("search/results") && url.searchParams.get("maxprice") === "free") {
      return Response.json({
        total_count: 1,
        results_html: row(101, isUs ? "Free US" : "限免国区", 100, 0, isUs ? 1499 : 5800, isUs ? "$" : "¥"),
      });
    }
    if (url.pathname.includes("IStoreBrowseService")) {
      return Response.json({
        response: {
          store_items: [{
            appid: 101, type: 0, name: isUs ? "Free US" : "限免国区",
            best_purchase_option: {
              packageid: 5001, final_price_in_cents: "0", original_price_in_cents: isUs ? "1499" : "5800",
              formatted_final_price: isUs ? "$0.00" : "¥0.00", formatted_original_price: isUs ? "$14.99" : "¥58.00",
              is_free_to_keep: true, free_to_keep_ends: futureSec,
            },
          }],
        },
      });
    }
    if (url.pathname.includes("search/results")) {
      return Response.json({
        total_count: 1,
        results_html: row(620, isUs ? "Portal 2 US" : "传送门 2", 80, isUs ? 199 : 840, isUs ? 999 : 4200, isUs ? "$" : "¥"),
      });
    }
    if (url.pathname === "/lookup/id/shop/61/v1") return Response.json({ "app/620": id1 });
    if (url.pathname === "/games/info/v2") return Response.json({ id: id1, appid: 620, urls: { game: "https://isthereanydeal.com/game/portal-2/" } });
    if (url.pathname === "/games/storelow/v2") {
      const country = url.searchParams.get("country");
      return Response.json([{
        id: id1,
        lows: [{
          shop: { id: 61 },
          price: country === "US" ? { amount: 1.99, amountInt: 199, currency: "USD" } : { amount: 8.4, amountInt: 840, currency: "CNY" },
          timestamp: "2026-01-01T00:00:00Z",
        }],
      }]);
    }
    throw new Error(`unexpected request ${url}`);
  };
  try {
    await refreshFreeOffers();
    await refreshSteamFreeOffers();
    await refreshSteamPrices();
    await refreshSteamStoreLows();
    const both = await loadOffers();
    assert.equal(both.regions?.zh.free[0]?.url, "https://store.epicgames.com/zh-CN/p/epic-dual");
    assert.equal(both.regions?.en.free[0]?.url, "https://store.epicgames.com/en-US/p/epic-dual");
    assert.equal(both.regions?.en.free.find((f) => f.sourceId === "steam")?.currency, "USD");
    assert.equal(both.regions?.zh.free.find((f) => f.sourceId === "steam")?.currency, "CNY");
    assert.equal(both.regions?.en.steam[0]?.currency, "USD");
    assert.equal(both.regions?.en.steam[0]?.historicalLow?.country, "US");
    assert.equal(both.regions?.zh.steam[0]?.currency, "CNY");
    assert.equal(both.regions?.zh.steam[0]?.historicalLow?.country, "CN");
    assert.equal(both.regions?.en.steamLows[0]?.currency, "USD");
    assert.equal(both.regions?.zh.steamLows[0]?.currency, "CNY");

    // US fails while CN succeeds: US retains prior snapshot & marks error, CN stays healthy.
    failUs = true;
    await refreshFreeOffers();
    await refreshSteamPrices();
    await refreshSteamStoreLows();
    const afterUsFail = await loadOffers();
    assert.equal(afterUsFail.regions?.en.free.length, 2, "US retains previous free offers");
    assert.equal(afterUsFail.regions?.en.freeSources?.find((s) => s.id === "epic")?.status, "error");
    assert.equal(afterUsFail.regions?.en.steam[0]?.currency, "USD", "US retains previous Steam prices");
    assert.equal(afterUsFail.regions?.en.steamLows[0]?.currency, "USD", "US retains previous Steam lows");
    assert.equal(afterUsFail.regions?.zh.freeSources?.find((s) => s.id === "epic")?.status, "ok");

    // CN fails while US succeeds: CN retains prior snapshot & marks error, US updates cleanly.
    failUs = false;
    failCn = true;
    await refreshFreeOffers();
    await refreshSteamPrices();
    await refreshSteamStoreLows();
    const afterCnFail = await loadOffers();
    assert.equal(afterCnFail.regions?.zh.free.length, 2, "CN retains previous free offers");
    assert.equal(afterCnFail.regions?.zh.freeSources?.find((s) => s.id === "epic")?.status, "error");
    assert.equal(afterCnFail.regions?.zh.steam[0]?.currency, "CNY");
    assert.equal(afterCnFail.regions?.en.freeSources?.find((s) => s.id === "epic")?.status, "ok");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.ITAD_API_KEY;
    else process.env.ITAD_API_KEY = originalKey;
  }
});

test("Steam store lows preserve the previous verified list when Steam fails", async () => {
  const previous = { appid: 111, title: "Verified", url: "https://store.steampowered.com/app/111/", currency: "CNY" as const,
    normalPrice: 10000, finalPrice: 1000, discountPercent: 90, lowPrice: 1000, lowAt: "2026-01-01T00:00:00Z",
    checkedAt: "2026-01-02T00:00:00Z", itadId: "018d937f-21e1-728e-86d7-9acb3c59f2bb", itadUrl: "https://isthereanydeal.com/game/018d937f-21e1-728e-86d7-9acb3c59f2bb/" };
  await saveOffers({ freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, steamLows: [previous], lowsFetchedAt: "2026-01-02T00:00:00Z", free: [], steam: [] });
  assert.deepEqual((await loadOffers()).steamLows, [], "a legacy discount-ranked snapshot must not be presented as hot sellers");
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.ITAD_API_KEY;
  process.env.ITAD_API_KEY = "test-itad-key";
  globalThis.fetch = async () => Response.json({ total_count: 1, results_html: "" });
  try {
    await assert.rejects(refreshSteamStoreLows(), /Steam/);
    assert.deepEqual((await loadOffersSnapshot()).steamLows?.map((entry) => entry.appid), [111]);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.ITAD_API_KEY;
    else process.env.ITAD_API_KEY = originalKey;
  }
});

test("retire-offer-sources removes only retired free sources and preserves Steam state", async () => {
  const retired = { store: "other" as const, storeName: "Other", title: "Retired", url: "https://example.com/retired", originalPrice: null, currency: "USD", startsAt: null, endsAt: null };
  const epic = { store: "epic" as const, storeName: "Epic Games Store", title: "Epic survivor", url: "https://store.epicgames.com/p/survivor", originalPrice: 100, currency: "CNY", startsAt: null, endsAt: "2099-01-01T00:00:00.000Z", sourceId: "epic" as const };
  const steamFree = { store: "steam" as const, storeName: "Steam", title: "Steam survivor", url: "https://store.steampowered.com/app/555/", originalPrice: 6800, currency: "CNY", startsAt: null, endsAt: "2099-01-02T00:00:00.000Z", sourceId: "steam" as const };
  const unverifiedSteam = { store: "steam" as const, storeName: "Steam", title: "Legacy unverified steam", url: "https://store.steampowered.com/app/556/", originalPrice: null, currency: "CNY", startsAt: null, endsAt: null };
  const game = { appid: 1, title: "Steam game", url: "https://store.steampowered.com/app/1/", currency: "CNY", normalPrice: 100, finalPrice: 50, discountPercent: 50, trackedLow: 50, trackedLowAt: "2020-01-01" };
  const snapshot = { freeFetchedAt: "2026-01-01T00:00:00.000Z", pricesFetchedAt: "2026-01-01T00:00:00.000Z", priceSince: "2020-01-01",
    free: [epic, steamFree, unverifiedSteam, { ...retired, sourceId: "playstation-plus" }, { ...retired, sourceId: "gamerpower" }, { ...retired, sourceId: "freetogame" }, retired],
    freeSources: [{ id: "epic", name: "Epic", url: "https://store.epicgames.com/", checkedAt: "2026-01-01T00:00:00.000Z", fetchedAt: "2026-01-01T00:00:00.000Z", status: "ok", count: 1 },
      { id: "steam", name: "Steam", url: "https://store.steampowered.com/", checkedAt: "2026-01-01T00:00:00.000Z", fetchedAt: "2026-01-01T00:00:00.000Z", status: "ok", count: 1 },
      { id: "playstation-plus", name: "PS", url: "https://example.com", checkedAt: "2026-01-01T00:00:00.000Z", fetchedAt: null, status: "ok", count: 1 },
      { id: "gamerpower", name: "GP", url: "https://example.com", checkedAt: "2026-01-01T00:00:00.000Z", fetchedAt: null, status: "ok", count: 1 }],
    steam: [game], steamHistory: [game] };
  const read = async () => (await sql`SELECT value FROM settings WHERE key = 'offers.snapshot'`)[0]?.value;
  const run = async (...args: string[]) => {
    const child = spawn(process.execPath, ["scripts/retire-offer-sources.ts", ...args], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
    let output = ""; let errors = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { errors += chunk; });
    const [code] = await once(child, "exit");
    assert.equal(code, 0, errors);
    return JSON.parse(output);
  };
  await sql`INSERT INTO settings (key, value) VALUES ('offers.snapshot', ${sql.json(snapshot as never)}) ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
  try {
    const dry = await run();
    assert.equal(dry.mode, "dry-run");
    assert.equal(dry.removedOffers, 5);
    assert.equal(dry.removedSources, 2);
    assert.equal(dry.remainingOffers, 2);
    assert.equal(dry.steamUnchanged, true);
    assert.deepEqual(await read(), snapshot);
    const applied = await run("--apply");
    assert.equal(applied.mode, "apply");
    assert.equal(applied.removedOffers, 5);
    const stored = await read();
    assert.deepEqual(stored.free.map((offer: { title: string }) => offer.title), ["Epic survivor", "Steam survivor"]);
    assert.deepEqual(stored.freeSources.map((source: { id: string }) => source.id), ["epic", "steam"]);
    assert.deepEqual(stored.steam, [game]);
    assert.equal((await run("--apply")).removedOffers, 0, "cleanup is idempotent");
  } finally { await sql`DELETE FROM settings WHERE key = 'offers.snapshot'`; }
});

test("Steam -100% giveaway collector verifies base games, CNY prices, non-trial status, and deadlines", async () => {
  const originalFetch = globalThis.fetch;
  const originalSecret = process.env.IMG_PROXY_SIGN_SECRET;
  process.env.IMG_PROXY_SIGN_SECRET = "test-img-secret-0123456789";
  const futureA = Math.floor(Date.now() / 1000) + 3 * 86400;
  const futureB = Math.floor(Date.now() / 1000) + 5 * 86400;
  const epicEnd = new Date((futureA + 86400) * 1000).toISOString();
  const past = Math.floor(Date.now() / 1000) - 3600;
  const requests: string[] = [];

  const searchRow = (appid: number | string, pct: number, final: number, origText: string) =>
    `<a class="search_result_row" data-ds-appid="${appid}"><span class="title">App ${appid}</span>`
    + `<span class="discount_pct">-${pct}%</span><div class="discount_original_price">${origText}</div>`
    + `<div data-price-final="${final}"></div>`
    + `<img src="https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appid}/capsule.jpg"></a>`;

  let mode: "empty" | "mixed" | "error" = "empty";
  globalThis.fetch = async (input) => {
    const url = String(input);
    requests.push(url);
    if (url.includes("freeGamesPromotions")) {
      return Response.json({
        data: { Catalog: { searchStore: { elements: [{
          title: "Epic Game", productSlug: "epic-game",
          price: { totalPrice: { originalPrice: 9900, discountPrice: 0, currencyCode: "CNY" } },
          promotions: { promotionalOffers: [{ promotionalOffers: [{ startDate: "2020-01-01T00:00:00Z", endDate: epicEnd }] }] },
        }] } } },
      });
    }
    if (mode === "error") return new Response("unavailable", { status: 503 });
    if (mode === "empty") return Response.json({ total_count: 0, results_html: "<!-- empty -->" });
    if (url.includes("search/results")) {
      return Response.json({
        total_count: 10,
        results_html: [
          searchRow(101, 100, 0, "¥68.00"),
          searchRow(102, 100, 0, "¥42.00"),
          searchRow(103, 100, 0, "¥50.00"),
          searchRow(104, 100, 0, "¥50.00"),
          searchRow(105, 100, 0, "¥50.00"),
          searchRow(106, 100, 0, "¥50.00"),
          searchRow(107, 100, 0, "¥50.00"),
          searchRow(108, 100, 0, "$9.99"),
          searchRow(109, 100, 0, ""),
          searchRow(110, 100, 0, "¥50.00"),
          searchRow(111, 100, 0, "¥50.00"),
          searchRow("1,2", 100, 0, "¥99.00"),
          searchRow(112, 90, 500, "¥50.00"),
        ].join(""),
      });
    }
    assert.ok(url.includes("IStoreBrowseService/GetItems/v1/"));
    return Response.json({
      response: {
        store_items: [
          // 101: valid is_free_to_keep using free_to_keep_base_package for CNY original price
          {
            appid: 101, type: 0, name: "Verified FreeToKeep",
            assets: { asset_url_format: "steam/apps/101/${FILENAME}", header_2x: "header_2x.jpg" },
            best_purchase_option: {
              packageid: 5001, final_price_in_cents: "0", formatted_final_price: "¥0.00",
              is_free_to_keep: true, free_to_keep_ends: futureB, free_to_keep_base_package: 5002,
            },
            purchase_options: [{
              packageid: 5002, final_price_in_cents: "6800", formatted_final_price: "¥68.00",
            }],
          },
          // 102: valid 100% discount with active_discounts[].discount_end_date
          {
            appid: 102, type: 0, name: "Verified 100% Discount",
            best_purchase_option: {
              packageid: 5003, final_price_in_cents: "0", original_price_in_cents: "4200",
              formatted_final_price: "¥0.00", formatted_original_price: "¥42.00", discount_pct: 100,
              active_discounts: [{ discount_end_date: futureA }],
            },
          },
          // 103: rejected - permanent F2P
          {
            appid: 103, type: 0, name: "Permanent F2P", is_free: true,
            best_purchase_option: { packageid: 5004, final_price_in_cents: "0", discount_pct: 100, active_discounts: [{ discount_end_date: futureA }] },
          },
          // 104: rejected - active free weekend trial
          {
            appid: 104, type: 0, name: "Free Weekend Trial", free_weekend: { start_time: past, end_time: futureA },
            best_purchase_option: { packageid: 5005, final_price_in_cents: "0", original_price_in_cents: "5000", formatted_original_price: "¥50.00", discount_pct: 100, active_discounts: [{ discount_end_date: futureA }] },
          },
          // 105: rejected - is_free_license (Friend's Pass)
          {
            appid: 105, type: 0, name: "Friend Pass",
            best_purchase_option: { packageid: 5006, final_price_in_cents: "0", is_free_to_keep: true, is_free_license: true, free_to_keep_ends: futureA },
          },
          // 106: rejected - DLC (type !== 0)
          {
            appid: 106, type: 4, name: "Free DLC",
            best_purchase_option: { packageid: 5007, final_price_in_cents: "0", is_free_to_keep: true, free_to_keep_ends: futureA },
          },
          // 107: rejected - subscription / bundle
          {
            appid: 107, type: 0, name: "Subscription Offer",
            best_purchase_option: { packageid: 5008, final_price_in_cents: "0", is_free_to_keep: true, free_to_keep_ends: futureA, package_group: "subscriptions" },
          },
          // 108: rejected - foreign currency original price
          {
            appid: 108, type: 0, name: "USD Offer",
            best_purchase_option: { packageid: 5009, final_price_in_cents: "0", original_price_in_cents: "999", formatted_final_price: "$0.00", formatted_original_price: "$9.99", is_free_to_keep: true, free_to_keep_ends: futureA },
          },
          // 109: rejected - missing original price
          {
            appid: 109, type: 0, name: "Missing Price",
            best_purchase_option: { packageid: 5010, final_price_in_cents: "0", formatted_final_price: "¥0.00", is_free_to_keep: true, free_to_keep_ends: futureA },
          },
          // 110: rejected - missing deadline
          {
            appid: 110, type: 0, name: "Missing Deadline",
            best_purchase_option: { packageid: 5011, final_price_in_cents: "0", original_price_in_cents: "5000", formatted_original_price: "¥50.00", is_free_to_keep: true },
          },
          // 111: rejected - expired deadline
          {
            appid: 111, type: 0, name: "Expired Deadline",
            best_purchase_option: { packageid: 5012, final_price_in_cents: "0", original_price_in_cents: "5000", formatted_original_price: "¥50.00", is_free_to_keep: true, free_to_keep_ends: past },
          },
        ],
      },
    });
  };

  try {
    await refreshFreeOffers();
    const emptySnap = await refreshSteamFreeOffers();
    assert.equal(requests.filter((u) => u.includes("IStoreBrowseService")).length, 0, "empty search skips browse lookup");
    assert.equal(emptySnap.free.length, 1);
    assert.equal(emptySnap.freeSources?.find((s) => s.id === "steam")?.status, "ok");
    assert.equal(emptySnap.freeSources?.find((s) => s.id === "steam")?.count, 0);

    mode = "mixed";
    const mixedSnap = await refreshSteamFreeOffers();
    assert.deepEqual(mixedSnap.free.map((o) => [o.sourceId, o.title]), [
      ["steam", "Verified 100% Discount"],
      ["epic", "Epic Game"],
      ["steam", "Verified FreeToKeep"],
    ]);
    const steamOffer1 = mixedSnap.free.find((o) => o.title === "Verified FreeToKeep")!;
    assert.equal(steamOffer1.originalPrice, 6800);
    assert.equal(steamOffer1.currency, "CNY");
    assert.equal(steamOffer1.url, "https://store.steampowered.com/app/101/");
    assert.ok(steamOffer1.image?.url.includes("/steam/apps/101/header_2x.jpg"));
    assert.equal(mixedSnap.freeSources?.find((s) => s.id === "steam")?.count, 2);

    const published = await loadOffers();
    assert.equal(published.free.length, 3);

    mode = "error";
    await assert.rejects(refreshSteamFreeOffers(), /HTTP 503/);
    const afterError = await loadOffersSnapshot();
    assert.equal(afterError.free.length, 3, "error preserves still-valid Steam and Epic giveaways");
    assert.equal(afterError.freeSources?.find((s) => s.id === "steam")?.status, "error");
    assert.equal(afterError.freeSources?.find((s) => s.id === "epic")?.status, "ok");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalSecret === undefined) delete process.env.IMG_PROXY_SIGN_SECRET;
    else process.env.IMG_PROXY_SIGN_SECRET = originalSecret;
  }
});

// A stored row is read against this version's shape: the store's own address, whole prices, a valid low.
// One bad row is left out; a page still answers with the rows that are valid.
test("stored offers are checked against their store's address and shape, one bad row isolated", async () => {
  const game = { appid: 620, title: "Portal 2", url: "https://store.steampowered.com/app/620/", currency: "CNY", normalPrice: 3500,
    finalPrice: 1750, discountPercent: 50, trackedLow: 1750, trackedLowAt: "2026-11-17T12:00:00Z" };
  const offer = { store: "epic", storeName: "Epic Games Store", title: "Free", url: "https://store.epicgames.com/zh-CN/p/free",
    originalPrice: 100, currency: "CNY", startsAt: null, endsAt: new Date(Date.now() + 86_400_000).toISOString(), sourceId: "epic" };
  await sql`INSERT INTO settings (key, value) VALUES ('offers.snapshot', ${sql.json({
    version: 2, freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, steamLowTotal: 0, lowsFetchedAt: null, steamLows: [],
    steam: [game, { ...game, appid: 621, url: "https://evil.example/app/621/" }, { ...game, appid: 622, url: "ftp://store.steampowered.com/app/622/" },
      { ...game, appid: 623, currency: "USD" }, { ...game, appid: 624, finalPrice: 9999 },
      { ...game, appid: 625, url: "http://store.steampowered.com/app/625/" }],
    free: [offer, { ...offer, title: "Elsewhere", url: "https://example.com/p/free" }, { ...offer, title: "" },
      { ...offer, title: "Unencrypted", url: "http://store.epicgames.com/zh-CN/p/free" }],
  } as never)}) ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
  const offers = await loadOffers();
  assert.deepEqual(offers.steam.map((entry) => entry.appid), [620], "only the row on the store's own https address survives");
  assert.deepEqual(offers.free.map((entry) => entry.title), ["Free"]);
});

test("a snapshot this version cannot read answers an empty page and is never replaced by a read", async () => {
  const store = (value: unknown) => sql`INSERT INTO settings (key, value) VALUES ('offers.snapshot', ${sql.json(value as never)})
    ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
  // A field present with the wrong type, and a version from the future: both are refused, not guessed at.
  for (const value of [{ free: [], steam: [], freeSources: "epic" }, { version: 999, free: [], steam: [] }]) {
    await store(value);
    await assert.rejects(loadOffersSnapshot(), /Invalid/);
    assert.deepEqual(await loadOffers(), { freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, lowsFetchedAt: null, steamLowTotal: 0, free: [], steam: [], steamLows: [] });
    const [row] = await sql<{ value: unknown }[]>`SELECT value FROM settings WHERE key = 'offers.snapshot'`;
    assert.deepEqual(row!.value, value, "a read never rewrites the snapshot");
  }
});

test("a transient price failure keeps the tracked game and records a partial reading", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.ITAD_API_KEY;
  delete process.env.ITAD_API_KEY;
  const kept = { appid: 2, title: "Tracked", url: "https://store.steampowered.com/app/2/", currency: "CNY", normalPrice: 1000,
    finalPrice: 900, discountPercent: 10, trackedLow: 800, trackedLowAt: "2026-01-01T00:00:00Z" };
  await saveOffers({ freeFetchedAt: null, pricesFetchedAt: "2026-01-01T00:00:00Z", priceSince: "2026-01-01", free: [], steam: [], steamHistory: [kept] });
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname.includes("GetMostPlayedGames")) return Response.json({ response: { ranks: [{ appid: 1 }, { appid: 2 }] } });
    if (url.searchParams.get("appids") === "1") return Response.json({ 1: { success: true, data: { name: "Fresh", price_overview: { currency: "CNY", initial: 2000, final: 1000, discount_percent: 50 } } } });
    return new Response("upstream down", { status: 503 });
  };
  try {
    const snapshot = await refreshSteamPrices();
    const tracked = snapshot.steam.find((entry) => entry.appid === 2)!;
    assert.equal(tracked.trackedLow, 800, "the unread game keeps its observation");
    assert.equal(tracked.trackedLowAt, "2026-01-01T00:00:00Z");
    assert.deepEqual(snapshot.steam.map((entry) => entry.appid).sort(), [1, 2], "one success does not replace the list");
    assert.equal(snapshot.pricesStatus?.status, "partial");
    assert.deepEqual([snapshot.pricesStatus?.read, snapshot.pricesStatus?.kept, snapshot.pricesStatus?.delisted], [1, 1, 0]);
    assert.deepEqual(snapshot.pricesStatus?.failed.map((entry) => entry.appid), [2]);
    assert.match(snapshot.pricesStatus?.failed[0]!.error ?? "", /HTTP 503/);
    assert.ok(Number.isFinite(Date.parse(snapshot.pricesStatus!.at)));
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.ITAD_API_KEY; else process.env.ITAD_API_KEY = originalKey;
  }
});

test("Epic Vault mystery giveaways and active $0 Vault titles are captured while non-Vault F2P games stay excluded", async () => {
  const originalFetch = globalThis.fetch;
  const now = Date.now();
  const futureStart = new Date(now + 3 * 86_400_000).toISOString();
  const futureEnd = new Date(now + 4 * 86_400_000).toISOString();
  const activeStart = new Date(now - 86_400_000).toISOString();
  const activeEnd = new Date(now + 6 * 86_400_000).toISOString();
  globalThis.fetch = async (input) => {
    const isUs = String(input).includes("country=US");
    return Response.json({
      data: {
        Catalog: {
          searchStore: {
            elements: [
              {
                title: "Mystery Game 2 - Holiday Sale 2026",
                productSlug: "[]",
                urlSlug: "holidaysale-mysterygame2-2026",
                customAttributes: [
                  { key: "com.epicgames.app.freegames.vault.close", value: "true" },
                  { key: "com.epicgames.app.freegames.vault.slug", value: "free-games" },
                ],
                keyImages: [
                  { type: "VaultClosed", url: "https://cdn1.epicgames.com/vault-closed.jpg", width: 1200, height: 675 },
                ],
                price: { totalPrice: { originalPrice: 0, discountPrice: 0, currencyCode: isUs ? "USD" : "CNY" } },
                promotions: {
                  upcomingPromotionalOffers: [{
                    promotionalOffers: [{
                      startDate: futureStart,
                      endDate: futureEnd,
                      discountSetting: { discountType: "PERCENTAGE", discountPercentage: 0 },
                    }],
                  }],
                },
              },
              ...(isUs ? [{
                title: "Skull and Bones Deluxe Edition",
                productSlug: "skull-and-bones--deluxe-edition",
                urlSlug: "holidaysale-mysterygame1-2026",
                customAttributes: [{ key: "com.epicgames.app.freegames.vault.slug", value: "skull-and-bones" }],
                keyImages: [{ type: "OfferImageWide", url: "https://cdn1.epicgames.com/snb.jpg", width: 2560, height: 1440 }],
                price: { totalPrice: { originalPrice: 0, discountPrice: 0, currencyCode: "USD" } },
                promotions: {
                  promotionalOffers: [{
                    promotionalOffers: [{
                      startDate: activeStart,
                      endDate: activeEnd,
                      discountSetting: { discountType: "PERCENTAGE", discountPercentage: 0 },
                    }],
                  }],
                },
              }] : []),
              {
                title: "Always Free MMO",
                productSlug: "always-free-mmo",
                price: { totalPrice: { originalPrice: 0, discountPrice: 0, currencyCode: isUs ? "USD" : "CNY" } },
                promotions: { promotionalOffers: [{ promotionalOffers: [{ startDate: activeStart, endDate: activeEnd }] }] },
              },
            ],
          },
        },
      },
    });
  };
  try {
    await refreshFreeOffers();
    const publicOffers = await loadOffers();
    const zhMystery = publicOffers.regions?.zh.free.find((o) => o.title === "Mystery Game 2 - Holiday Sale 2026");
    assert.ok(zhMystery);
    assert.equal(zhMystery.mystery, true);
    assert.equal(zhMystery.originalPrice, null);
    assert.equal(zhMystery.url, "https://store.epicgames.com/zh-CN/free-games");
    assert.equal(zhMystery.startsAt, futureStart);
    assert.equal(publicOffers.regions?.zh.free.some((o) => o.title === "Always Free MMO"), false);

    const enFree = publicOffers.regions?.en.free ?? [];
    assert.deepEqual(enFree.map((o) => o.title), ["Skull and Bones Deluxe Edition", "Mystery Game 2 - Holiday Sale 2026"]);
    assert.equal(enFree[0]!.url, "https://store.epicgames.com/en-US/p/skull-and-bones--deluxe-edition");
    assert.equal(enFree[0]!.originalPrice, null);
    assert.equal(enFree[0]!.mystery, undefined);
    assert.equal(enFree[1]!.mystery, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
