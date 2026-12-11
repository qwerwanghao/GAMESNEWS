import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import Fastify from "fastify";
import { closeDb, sql } from "@gamesnews/backend/db";
import { GENRE_RANKINGS, RANKING_GROUPS } from "../rankings.ts";
import { refreshGenreRankings } from "@gamesnews/game-discovery/backend/jobs/rankings";
import { loadRanking, loadRankings, loadRankingsSnapshot } from "@gamesnews/game-discovery/backend/publication/rankings";
import { gameDiscoveryServer } from "@gamesnews/game-discovery/server";
import { SERVER_MODULES } from "@gamesnews/site/modules/server";
import { installModules } from "@gamesnews/backend/modules";
import { prepareSurfaceMedia } from "@gamesnews/backend/media/prepare";
import { buildApp } from "../../../apps/api/src/app.ts";
import { loadDiscoveryEntries } from "@gamesnews/backend/publication/sitemap";

process.env.IMG_PROXY_SIGN_SECRET = "test-img-secret-0123456789";

after(closeDb);
beforeEach(async () => {
  await sql`DELETE FROM settings WHERE key = 'rankings.snapshot'`;
});

test("the framework alone exposes no game discovery routes or sitemap links", async () => {
  const app = await buildApp();
  try {
    for (const url of ["/api/site/offers", "/api/site/rankings", "/api/site/rankings/action", "/api/site/picks", "/api/site/picks/tga-game-of-the-year", "/og/pages/freebies.png", "/og/pages/rankings.png", "/og/pages/picks.png"]) {
      assert.equal((await app.inject(url)).statusCode, 404, url);
    }
    const topics = (await app.inject("/api/site/topics")).json();
    assert.equal(topics.modules, undefined);
    assert.equal((await prepareSurfaceMedia("picks")).renditions, 0, "a queued module surface can be drained when the module is off");
    assert.ok(!(await loadDiscoveryEntries()).some(({ loc }) => /^\/(freebies|picks|rankings)(\/|$)/.test(loc)));
  } finally {
    await app.close();
  }
});

test("the installed module publishes directory links and adds its pages to the usual sitemap", async () => {
  installModules(SERVER_MODULES);
  const app = await buildApp();
  try {
    for (const url of ["/api/site/offers", "/api/site/rankings", "/api/site/picks", "/og/pages/freebies.png", "/og/pages/rankings.png", "/og/pages/picks.png"]) {
      assert.equal((await app.inject(url)).statusCode, 200, url);
    }
    const topics = (await app.inject("/api/site/topics")).json();
    assert.ok(topics.modules["game-discovery"].some(({ slug }: { slug: string }) => slug === "tga-game-of-the-year"));
    const sitemap = await app.inject("/sitemaps/pages.xml");
    assert.equal(sitemap.statusCode, 200);
    for (const url of ["/freebies/steam", "/rankings/action", "/picks/tga-game-of-the-year", "/picks/tga-game-of-the-year/2026", "/picks/tga-game-of-the-year/2025", "/picks/tga-game-of-the-year/2014"]) assert.ok(sitemap.body.includes(url), url);
  } finally {
    await app.close();
    installModules([]);
  }
});

test("all 20 genres belong to declared groups and have unique slugs", () => {
  assert.equal(GENRE_RANKINGS.length, 20);
  const groupKeys = new Set(RANKING_GROUPS.map((g) => g.key));
  const slugs = new Set<string>();
  for (const genre of GENRE_RANKINGS) {
    assert.ok(groupKeys.has(genre.group), `${genre.slug}: unknown group ${genre.group}`);
    assert.equal(slugs.has(genre.slug), false, `duplicate slug ${genre.slug}`);
    slugs.add(genre.slug);
    assert.ok(genre.primaryTagIds.length > 0, genre.slug);
  }
});

test("public rankings read stays pure read-only when snapshot is empty and answers HTTP API cleanly", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("public reads must not fetch"); };
  const app = Fastify();
  gameDiscoveryServer.http?.(app);
  try {
    const empty = await loadRankings();
    assert.equal(empty.fetchedAt, null);
    assert.equal(empty.genres.length, 20);
    assert.ok(empty.genres.every((g) => g.items.length === 0));
    const [row] = await sql`SELECT 1 FROM settings WHERE key = 'rankings.snapshot'`;
    assert.equal(row, undefined, "public read does not insert into settings");

    const listRes = await app.inject({ url: "/api/site/rankings" });
    assert.equal(listRes.statusCode, 200);
    assert.equal(listRes.json().genres.length, 20);

    const detailRes = await app.inject({ url: "/api/site/rankings/action" });
    assert.equal(detailRes.statusCode, 200);
    assert.equal(detailRes.json().genre.slug, "action");

    const missing = await app.inject({ url: "/api/site/rankings/unknown-genre" });
    assert.equal(missing.statusCode, 404);
  } finally {
    globalThis.fetch = originalFetch;
    await app.close();
  }
});

test("refreshGenreRankings parses top-10 Steam games in both CN/CNY and US/USD, filters noise, and persists snapshot", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const parsed = new URL(String(input));
    const query = JSON.parse(parsed.searchParams.get("input_json")!);
    const isUs = query.context?.country_code === "US";
    const firstGroup = query.query.filters.tagids_must_match[0].tagids as number[];
    const genre = GENRE_RANKINGS.find((g) => g.mustTagIds[0]!.every((t, idx) => firstGroup[idx] === t))!;
    const primary = genre.primaryTagIds[0]!;
    const items = [
      // Filtered out: coming soon
      { appid: 9001, type: 0, name: "Unreleased", tagids: [primary], release: { is_coming_soon: true }, is_free: true },
      // Filtered out: subscription pass (EA Play)
      {
        appid: 1289670, type: 0, name: "EA Play", tagids: [primary],
        release: { is_coming_soon: false },
        best_purchase_option: { final_price_in_cents: "3800", formatted_final_price: isUs ? "$38.00" : "¥38.00", package_group: "subscriptions", recurrence_info: { packageid: 1 } },
      },
      // Filtered out: adult tag in top 3
      { appid: 9002, type: 0, name: "Adult", tagids: [12095, primary], release: { is_coming_soon: false }, is_free: true },
      // Filtered out: wrong-region currency
      {
        appid: 9003, type: 0, name: "Wrong Currency Game", tagids: [primary], release: { is_coming_soon: false },
        best_purchase_option: { final_price_in_cents: "1999", formatted_final_price: isUs ? "¥19.99" : "$19.99" },
      },
      // Filtered out: primary tag outside primaryTopN
      { appid: 9004, type: 0, name: "Off Genre", tagids: [1, 2, 3, 4, 5, 6, 7, 8, primary], release: { is_coming_soon: false }, is_free: true },
      // Valid #1 free game
      {
        appid: 730, type: 0, name: `${isUs ? genre.labelEn : genre.label} Free Top`, tagids: [primary],
        release: { is_coming_soon: false, steam_release_date: 1700000000 }, is_free: true,
        assets: { asset_url_format: "steam/apps/730/${FILENAME}", header: isUs ? "header.jpg" : "header_schinese.jpg" },
        reviews: { summary_filtered: { review_count: 12000, percent_positive: 94, review_score_label: isUs ? "Very Positive" : "特别好评" } },
      },
      // Valid #2..#12 paid discounted native-currency games
      ...Array.from({ length: 11 }, (_, idx) => {
        const appid = 10000 + idx;
        const price = isUs ? 1500 + idx * 100 : 5000 + idx * 100;
        return {
          appid, type: 0, name: `${isUs ? genre.labelEn : genre.label} Game ${idx + 2}`, tagids: [primary],
          release: { is_coming_soon: false, steam_release_date: 1750000000 },
          best_purchase_option: {
            final_price_in_cents: String(price),
            original_price_in_cents: "10000",
            formatted_final_price: `${isUs ? "$" : "¥"}${(price / 100).toFixed(2)}`,
            discount_pct: 50 - idx,
            package_group: "default",
          },
          assets: { asset_url_format: `steam/apps/${appid}/\${FILENAME}`, header: "header.jpg" },
          reviews: { summary_filtered: { review_count: 500 + idx, percent_positive: 88, review_score_label: "特别好评" } },
        };
      }),
    ];
    return Response.json({ response: { store_items: items } });
  };

  const app = Fastify();
  gameDiscoveryServer.http?.(app);
  try {
    const snap = await refreshGenreRankings({ pauseMs: 0, retryDelayMs: 0 });
    assert.ok(snap.fetchedAt);
    assert.ok(snap.fetchedAtEn);
    assert.equal(Object.keys(snap.genres).length, 20);
    const action = snap.genres.action!;
    assert.equal(action.items.length, 10);
    assert.equal(action.items[0]!.rank, 1);
    assert.equal(action.items[0]!.isFree, true);
    assert.equal(action.items[0]!.finalPrice, null);
    assert.equal(action.items[1]!.rank, 2);
    assert.equal(action.items[1]!.isFree, false);
    assert.equal(action.items[1]!.currency, "CNY");
    assert.equal(action.items[1]!.finalPrice, 5000);
    assert.equal(action.items[1]!.normalPrice, 10000);
    assert.equal(action.items[1]!.discountPercent, 50);
    assert.equal(action.itemsEn?.length, 10);
    assert.equal(action.itemsEn?.[1]?.currency, "USD");
    assert.equal(action.itemsEn?.[1]?.finalPrice, 1500);
    assert.equal(action.itemsEn?.[1]?.reviewLabel, "Very Positive");

    // Public API returns signed image proxies without touching fetch
    globalThis.fetch = async () => { throw new Error("public reads must not fetch"); };
    const apiAction = await loadRanking("action");
    assert.ok(apiAction);
    assert.equal(apiAction.genre.items.length, 10);
    assert.equal(apiAction.genre.itemsEn?.length, 10);
    assert.equal(apiAction.genre.itemsByLang?.en.length, 10);
    assert.equal(apiAction.genre.itemsByLang?.zh.length, 10);
    assert.equal(apiAction.genre.labelEn, "Action");
    assert.match(apiAction.genre.items[0]!.image?.url ?? "", /\/api\/img-proxy\?/);

    const detail = await app.inject({ url: "/api/site/rankings/rpg" });
    assert.equal(detail.statusCode, 200);
    const cached = await app.inject({ url: "/api/site/rankings/rpg", headers: { "if-none-match": detail.headers.etag! } });
    assert.equal(cached.statusCode, 304);
  } finally {
    globalThis.fetch = originalFetch;
    await app.close();
  }
});

test("partial Steam failures preserve prior genre snapshot and report error", async () => {
  const originalFetch = globalThis.fetch;
  let failRpg = false;
  globalThis.fetch = async (input) => {
    const parsed = new URL(String(input));
    const query = JSON.parse(parsed.searchParams.get("input_json")!);
    const firstGroup = query.query.filters.tagids_must_match[0].tagids as number[];
    const genre = GENRE_RANKINGS.find((g) => g.mustTagIds[0]!.every((t, idx) => firstGroup[idx] === t))!;
    if (failRpg && genre.slug === "rpg") {
      return new Response("upstream down", { status: 502 });
    }
    const primary = genre.primaryTagIds[0]!;
    return Response.json({
      response: {
        store_items: [{
          appid: 20000, type: 0, name: `Initial ${genre.label}`, tagids: [primary],
          release: { is_coming_soon: false }, is_free: true,
        }],
      },
    });
  };
  try {
    await refreshGenreRankings({ pauseMs: 0, retryDelayMs: 0 });
    failRpg = true;
    await assert.rejects(
      refreshGenreRankings({ pauseMs: 0, retryDelayMs: 0 }),
      /incomplete \(19\/20\): Steam genre rpg: HTTP 502/,
    );
    const saved = await loadRankingsSnapshot();
    assert.equal(saved.genres.rpg?.items[0]?.title, "Initial 角色扮演", "failed genre keeps previous snapshot");
    assert.equal(saved.genres.action?.items[0]?.title, "Initial 动作", "healthy genres still updated");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("single-region rankings failure preserves failed region snapshot while updating healthy region", async () => {
  const originalFetch = globalThis.fetch;
  let failUs = false;
  let failCn = false;
  let pass = 1;
  globalThis.fetch = async (input) => {
    const parsed = new URL(String(input));
    const query = JSON.parse(parsed.searchParams.get("input_json")!);
    const isUs = query.context?.country_code === "US";
    if ((isUs && failUs) || (!isUs && failCn)) return new Response("region down", { status: 503 });
    const firstGroup = query.query.filters.tagids_must_match[0].tagids as number[];
    const genre = GENRE_RANKINGS.find((g) => g.mustTagIds[0]!.every((t, idx) => firstGroup[idx] === t))!;
    const primary = genre.primaryTagIds[0]!;
    return Response.json({
      response: {
        store_items: [{
          appid: 20000 + pass,
          type: 0,
          name: `${isUs ? "US" : "CN"} ${genre.slug} p${pass}`,
          tagids: [primary],
          release: { is_coming_soon: false },
          is_free: true,
        }],
      },
    });
  };
  try {
    await refreshGenreRankings({ pauseMs: 0, retryDelayMs: 0 });
    pass = 2;
    failUs = true;
    await refreshGenreRankings({ pauseMs: 0, retryDelayMs: 0 });
    const afterUsFail = await loadRankingsSnapshot();
    assert.equal(afterUsFail.genres.action?.items[0]?.title, "CN action p2");
    assert.equal(afterUsFail.genres.action?.itemsEn?.[0]?.title, "US action p1");

    pass = 3;
    failUs = false;
    failCn = true;
    await refreshGenreRankings({ pauseMs: 0, retryDelayMs: 0 });
    const afterCnFail = await loadRankingsSnapshot();
    assert.equal(afterCnFail.genres.action?.items[0]?.title, "CN action p2");
    assert.equal(afterCnFail.genres.action?.itemsEn?.[0]?.title, "US action p3");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
