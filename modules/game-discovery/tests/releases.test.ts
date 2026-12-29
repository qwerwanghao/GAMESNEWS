import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import Fastify from "fastify";
import { beijingDate } from "@gamesnews/contracts/time";
import { closeDb, sql } from "@gamesnews/backend/db";
import { gameDiscoveryServer } from "@gamesnews/game-discovery/server";
import { discoveryEntries } from "@gamesnews/game-discovery/backend/publication/discovery";
import { loadGameDetail, loadGamesIndex } from "@gamesnews/game-discovery/backend/publication/games";
import {
  collectRuntimeRetiredKeys,
  loadReleases,
  projectReleasesSnapshot,
  saveReleasesSnapshot,
} from "@gamesnews/game-discovery/backend/publication/releases";
import { updateRankings } from "@gamesnews/game-discovery/backend/publication/rankings";
import { saveOffers } from "@gamesnews/game-discovery/backend/publication/offers";
import { translateReleaseSummaries } from "@gamesnews/game-discovery/backend/jobs/releases";
import {
  CURATED_RELEASES,
  isLowSignalReleaseTitle,
  parseSteamReleaseItems,
  resolveReleaseTitleDisplayZh,
  type ReleasesSnapshot,
} from "../releases.ts";
import { buildGameNewsMatchers } from "../news-match.ts";

process.env.IMG_PROXY_SIGN_SECRET = "test-img-secret-0123456789";

after(closeDb);
beforeEach(async () => {
  await sql`DELETE FROM settings WHERE key IN ('offers.snapshot', 'rankings.snapshot', 'releases.snapshot')`;
  await sql`DELETE FROM publications WHERE article_id LIKE 'test-hub-%'`;
  await sql`DELETE FROM articles WHERE id LIKE 'test-hub-%'`;
  await sql`DELETE FROM sources WHERE id = 'test-hub-source'`;
});

test("empty DB serves HTTP 200 for /api/site/releases, /api/site/games, valid game detail, and 404 for unknown slug", async () => {
  const app = Fastify();
  gameDiscoveryServer.http?.(app);
  try {
    const relRes = await app.inject({ url: "/api/site/releases" });
    assert.equal(relRes.statusCode, 200);
    const relJson = relRes.json();
    assert.equal(relJson.fetchedAt, null);
    assert.ok(relJson.items.length > 0, "curated releases populate empty DB");
    assert.ok(relJson.items.every((item: { slug: string }) => Boolean(item.slug)));

    const gamesRes = await app.inject({ url: "/api/site/games" });
    assert.equal(gamesRes.statusCode, 200);
    const gamesJson = gamesRes.json();
    assert.ok(gamesJson.total > 0);
    assert.ok(gamesJson.games.length <= 400);

    const firstSlug = gamesJson.games[0].slug as string;
    const detailRes = await app.inject({ url: `/api/site/games/${firstSlug}` });
    assert.equal(detailRes.statusCode, 200);
    assert.equal(detailRes.json().game.slug, firstSlug);
    assert.deepEqual(detailRes.json().game.news, []);

    const missingRes = await app.inject({ url: "/api/site/games/definitely-does-not-exist-zzz" });
    assert.equal(missingRes.statusCode, 404);
  } finally {
    await app.close();
  }
});

test("loadGameDetail and loadReleases obey listedCondition and extract priceHistory from steamHistory", async () => {
  await sql`
    INSERT INTO sources (id, name, kind)
    VALUES ('test-hub-source', 'Test Game Wire', 'rss')
    ON CONFLICT (id) DO NOTHING`;

  const now = new Date();
  const earlier = new Date(now.getTime() - 3600_000);
  const fixtures = [
    { id: "test-hub-pub-1", visibility: "public", eligible: true, selected: true, visibleAfter: earlier, title: "Elden Ring Shadow Patch Released" },
    { id: "test-hub-pub-2", visibility: "withdrawn", eligible: true, selected: false, visibleAfter: earlier, title: "Elden Ring Withdrawn Draft" },
    { id: "test-hub-pub-3", visibility: "public", eligible: false, selected: false, visibleAfter: earlier, title: "Elden Ring Ineligible Item" },
  ];

  for (const fx of fixtures) {
    await sql`
      INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at)
      VALUES (${fx.id}, 'test-hub-source', ${fx.id}, ${`https://example.com/${fx.id}`}, ${fx.title}, ${earlier}, ${earlier})`;
    await sql`
      INSERT INTO publications (
        article_id, visibility, eligible, selected, title, summary, category,
        source_id, channel, url, discovered_at, timeline_at, sort_at, visible_after, search_text
      ) VALUES (
        ${fx.id}, ${fx.visibility}, ${fx.eligible}, ${fx.selected}, ${fx.title},
        'Patch notes summary', 'update', 'test-hub-source', 'news',
        ${`https://example.com/${fx.id}`}, ${earlier}, ${earlier}, ${earlier}, ${fx.visibleAfter},
        ${fx.title.toLowerCase()}
      )`;
  }

  await saveOffers({
    freeFetchedAt: null,
    pricesFetchedAt: "2026-12-28T00:00:00Z",
    priceSince: "2026-11-01",
    free: [],
    steam: [
      {
        appid: 1245620,
        title: "Elden Ring",
        url: "https://store.steampowered.com/app/1245620/",
        currency: "CNY",
        normalPrice: 29800,
        finalPrice: 17880,
        discountPercent: 40,
        trackedLow: 17880,
        trackedLowAt: "2026-12-20T00:00:00Z",
      },
    ],
    steamHistory: [
      {
        appid: 1245620,
        title: "Elden Ring",
        url: "https://store.steampowered.com/app/1245620/",
        currency: "CNY",
        normalPrice: 29800,
        finalPrice: 20860,
        discountPercent: 30,
        trackedLow: 19800,
        trackedLowAt: "2026-11-15T00:00:00Z",
        historicalLow: {
          source: "itad",
          country: "CN",
          currency: "CNY",
          shop: "Steam",
          itadId: "018d937f-21e1-728e-86d7-9acb3c59f2bb",
          price: 17880,
          at: "2026-10-01T00:00:00Z",
          checkedAt: "2026-12-28T00:00:00Z",
          url: "https://isthereanydeal.com/game/elden-ring/",
          coverageSince: null,
        },
      },
    ],
  });

  await saveReleasesSnapshot({
    fetchedAt: now.toISOString(),
    items: [
      {
        appid: 1245620,
        title: "艾尔登法环",
        titleEn: "Elden Ring",
        releaseDate: beijingDate(now.getTime()),
        comingSoon: false,
        platforms: ["PC"],
        source: "steam",
        image: null,
      },
    ],
  });

  const detail = await loadGameDetail("elden-ring");
  assert.ok(detail);
  assert.deepEqual(detail.game.news.map((n) => n.id), ["test-hub-pub-1"]);
  assert.ok(detail.game.priceHistory.length >= 2, "priceHistory includes recorded points");

  const releases = await loadReleases(now.getTime());
  const erRelease = releases.items.find((i) => i.appid === 1245620);
  assert.ok(erRelease);
  assert.equal(erRelease.relatedNewsCount, 1);

  const index = await loadGamesIndex();
  const entries = await discoveryEntries();
  assert.ok(entries.some((e) => e.loc === "/releases"));
  assert.ok(entries.some((e) => e.loc === "/games"));
  assert.ok(entries.some((e) => e.loc === `/games/${index.games[0]!.slug}`));
});

test("curated releases exclude released 2026 titles and attach verified official covers from game-images.json", () => {
  const titles = CURATED_RELEASES.map((c) => c.titleEn);
  assert.equal(titles.includes("Phantom Blade Zero"), false);
  assert.equal(titles.includes("Subnautica 2"), false);
  assert.equal(titles.includes("Gears of War: E-Day"), false);

  const projected = projectReleasesSnapshot({ fetchedAt: null, items: [] }, Date.parse("2026-12-29T00:00:00Z"));
  assert.equal(projected.items.length, CURATED_RELEASES.length);
  for (const item of projected.items) {
    assert.ok(item.image?.url, `expected official cover image for curated item ${item.titleEn}`);
    assert.equal(item.highSignal, true);
  }
});

test("translateReleaseSummaries reuses sha256 cache, skips when disabled, tolerates errors, and ZH projection never leaks English", async () => {
  const enDesc = "Explore a sunken alien metropolis with adaptive co-op expeditions.";
  const items = [
    {
      appid: 880001,
      title: "Sunken City",
      titleEn: "Sunken City",
      releaseDate: "2027-02-14",
      comingSoon: true,
      platforms: ["PC"],
      source: "steam" as const,
      summary: enDesc,
      summaryEn: enDesc,
      image: null,
    },
    {
      appid: 880002,
      title: "中文原名",
      titleEn: "Native Zh Game",
      releaseDate: "2027-03-01",
      comingSoon: true,
      platforms: ["PC"],
      source: "steam" as const,
      summary: "一段原生简体中文简介。",
      summaryEn: "A native Chinese summary.",
      image: null,
    },
  ];
  const emptySnapshot: ReleasesSnapshot = { fetchedAt: null, items: [] };

  // Disabled skips cleanly with zero model calls.
  let callCount = 0;
  const skipped = await translateReleaseSummaries(items, emptySnapshot, {
    modelCallsEnabled: false,
    callTurn: async () => {
      callCount++;
      return { content: JSON.stringify({ translations: {} }) };
    },
  });
  assert.equal(callCount, 0);
  const projectedSkipped = projectReleasesSnapshot({ fetchedAt: "2026-12-29T00:00:00Z", items: skipped }, Date.parse("2026-12-29T00:00:00Z"));
  const enOnlyProj = projectedSkipped.items.find((i) => i.appid === 880001)!;
  assert.equal(enOnlyProj.summary, null, "untranslated English summary must not leak into ZH summary");
  assert.equal(enOnlyProj.summaryEn, enDesc);
  assert.equal(enOnlyProj.summarySource, "en");
  const nativeProj = projectedSkipped.items.find((i) => i.appid === 880002)!;
  assert.equal(nativeProj.summary, "一段原生简体中文简介。");
  assert.equal(nativeProj.summarySource, "native");

  // Enabled translates untranslated English entries once with harness options and converts Traditional -> Simplified.
  const seenOpts: Array<{ purpose: string; json?: boolean; omitReasoningHeadroom?: boolean; promptVersion: string }> = [];
  const translated = await translateReleaseSummaries(items, emptySnapshot, {
    modelCallsEnabled: true,
    model: async () => "test-model",
    callTurn: async (opts) => {
      callCount++;
      seenOpts.push({
        purpose: opts.purpose,
        json: opts.json,
        omitReasoningHeadroom: opts.omitReasoningHeadroom,
        promptVersion: opts.promptVersion,
      });
      return {
        content: JSON.stringify({
          translations: { "880001": "探索沉沒的異星都市，支援動態合作遠征。" },
        }),
      };
    },
  });
  assert.equal(callCount, 1);
  assert.deepEqual(seenOpts[0], {
    purpose: "release_summary_translate",
    json: true,
    omitReasoningHeadroom: true,
    promptVersion: "release-summary-zh-v1",
  });
  assert.equal(translated[0]!.summaryZhTranslated, "探索沉没的异星都市，支援动态合作远征。");
  assert.ok(translated[0]!.summaryEnHash);

  const projectedTranslated = projectReleasesSnapshot({ fetchedAt: "2026-12-29T00:00:00Z", items: translated }, Date.parse("2026-12-29T00:00:00Z"));
  const tItem = projectedTranslated.items.find((i) => i.appid === 880001)!;
  assert.equal(tItem.summary, "探索沉没的异星都市，支援动态合作远征。");
  assert.equal(tItem.summaryEn, enDesc);
  assert.equal(tItem.summarySource, "translated");

  // Cache reuse: identical source text invokes zero LLM calls.
  const cached = await translateReleaseSummaries(items, { fetchedAt: "2026-12-29T00:00:00Z", items: translated }, {
    modelCallsEnabled: true,
    model: async () => "test-model",
    callTurn: async () => {
      callCount++;
      return { content: "{}" };
    },
  });
  assert.equal(callCount, 1, "cache hit must avoid repeat LLM call");
  assert.equal(cached[0]!.summaryZhTranslated, translated[0]!.summaryZhTranslated);

  // Error tolerance: model failure never throws or blocks refresh.
  const failed = await translateReleaseSummaries(items, emptySnapshot, {
    modelCallsEnabled: true,
    model: async () => "test-model",
    callTurn: async () => {
      throw new Error("provider down");
    },
  });
  assert.equal(failed[0]!.summaryZhTranslated, undefined);
});

test("adult tag filtering, spam filtering, and Japanese kana display title fallback behave safely", () => {
  // Keep legitimate games safe (including Foo-Demo-Day, DLC Quest, Frostpunk, GHOST).
  for (const keep of ["Foo-Demo-Day", "DLC Quest", "Frostpunk", "GHOST"]) {
    assert.equal(isLowSignalReleaseTitle(keep, keep), false, `must keep ${keep}`);
  }
  for (const drop of ["Sex with Hitler", "Cool Game Hentai Patch", "Game Deluxe Edition Upgrade", "游戏 成人补丁", "游戏 预购奖励"]) {
    assert.equal(isLowSignalReleaseTitle(drop, drop), true, `must drop ${drop}`);
  }

  // Japanese kana titles fall back to clean Latin titleEn for ZH display; Chinese titles with ・ stay untouched.
  assert.equal(resolveReleaseTitleDisplayZh("リサイクルショップ回向", "RecycleShopECO"), "RecycleShopECO");
  assert.equal(resolveReleaseTitleDisplayZh("ティア表人狼", "Tier List Werewolf"), "Tier List Werewolf");
  assert.equal(resolveReleaseTitleDisplayZh("Fate・Grand Order", "Fate/Grand Order"), undefined);
  assert.equal(resolveReleaseTitleDisplayZh("艾尔登法环", "Elden Ring"), undefined);

  const nowMs = Date.parse("2026-12-29T00:00:00Z");
  const futureSec = Math.floor(Date.parse("2027-02-01T00:00:00Z") / 1000);
  const parsed = parseSteamReleaseItems(
    [
      { appid: 990001, type: 0, name: "Adult Top Tag", tagids: [12095, 19], is_coming_soon: true, release: { is_coming_soon: true, steam_release_date: futureSec } },
      { appid: 990002, type: 0, name: "Hentai Tag", tagids: [19, 21, 597, 9130], is_coming_soon: true, release: { is_coming_soon: true, steam_release_date: futureSec } },
      { appid: 990003, type: 0, name: "Mainstream RPG", tagids: [122, 19, 21, 1695, 12095], is_coming_soon: true, release: { is_coming_soon: true, steam_release_date: futureSec } },
    ],
    [],
    nowMs,
  );
  assert.deepEqual(parsed.map((p) => p.appid), [990003]);
});

test("runtime retirement suppresses curated titles present in rankings or discounted offers", async () => {
  const nowMs = Date.parse("2026-12-29T00:00:00Z");
  await updateRankings((curr) => ({
    ...curr,
    fetchedAt: "2026-12-29T00:00:00Z",
    genres: {
      action: {
        fetchedAt: "2026-12-29T00:00:00Z",
        items: [
          {
            rank: 1,
            appid: 995501,
            title: "OD",
            url: "https://store.steampowered.com/app/995501/",
            isFree: false,
            finalPrice: 19800,
            normalPrice: 19800,
            discountPercent: 0,
            currency: "CNY",
            reviewLabel: "特别好评",
            percentPositive: 90,
            reviewCount: 1200,
            releaseDate: "2026-10-10",
            image: null,
          },
        ],
      },
    },
  }));

  await saveOffers({
    freeFetchedAt: null,
    pricesFetchedAt: "2026-12-29T00:00:00Z",
    priceSince: "2026-11-01",
    free: [],
    steam: [
      {
        appid: 388860,
        title: "Judas",
        url: "https://store.steampowered.com/app/388860/",
        currency: "CNY",
        normalPrice: 29800,
        finalPrice: 23840,
        discountPercent: 20,
        trackedLow: 23840,
        trackedLowAt: "2026-12-29T00:00:00Z",
      },
    ],
  });

  const extraRetired = collectRuntimeRetiredKeys(
    {
      fetchedAt: "2026-12-29T00:00:00Z",
      genres: {
        action: {
          fetchedAt: "2026-12-29T00:00:00Z",
          items: [
            {
              rank: 1,
              appid: 1340720,
              title: "State of Decay 3",
              url: "https://store.steampowered.com/app/1340720/",
              isFree: false,
              finalPrice: 19800,
              normalPrice: 19800,
              discountPercent: 0,
              currency: "CNY",
              reviewLabel: null,
              percentPositive: null,
              reviewCount: null,
              releaseDate: "2027-03-02",
              image: null,
            },
          ],
        },
      },
    },
    null,
    "2026-12-29",
  );
  assert.equal(extraRetired.has("appid:1340720"), false, "future pre-order in rankings must not be retired");

  const loaded = await loadReleases(nowMs);
  assert.equal(loaded.items.some((i) => i.titleEn === "OD"), false, "released OD in rankings must be suppressed");
  assert.equal(loaded.items.some((i) => i.titleEn === "Judas"), false, "discounted Judas in offers must be suppressed");
  assert.equal(loaded.items.some((i) => i.titleEn === "Physint"), true, "unreleased Physint stays visible");
  assert.equal(loaded.items.find((i) => i.titleEn === "Physint")?.highSignal, true);
});

test("countRelatedNews uses news-match SQL regex without search_text false positives", async () => {
  await sql`
    INSERT INTO sources (id, name, kind)
    VALUES ('test-hub-source', 'Test Game Wire', 'rss')
    ON CONFLICT (id) DO NOTHING`;

  const now = new Date();
  const earlier = new Date(now.getTime() - 3600_000);
  const fixtures = [
    {
      id: "test-hub-nm-1",
      title: "Exodus 新预告片定档 2027 年 4 月",
      summary: "Archetype Entertainment 公布新演示",
      searchText: "exodus",
    },
    {
      id: "test-hub-nm-2",
      title: "显卡驱动更新说明",
      summary: "优化多款大作帧率",
      searchText: "exodus physint 巫师 iv",
    },
    {
      id: "test-hub-nm-3",
      title: "《Physint》公布主演阵容",
      summary: "小岛秀夫新作最新进展",
      searchText: "unrelated",
    },
  ];
  for (const fx of fixtures) {
    await sql`
      INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at)
      VALUES (${fx.id}, 'test-hub-source', ${fx.id}, ${`https://example.com/${fx.id}`}, ${fx.title}, ${earlier}, ${earlier})`;
    await sql`
      INSERT INTO publications (
        article_id, visibility, eligible, selected, title, summary, category,
        source_id, channel, url, discovered_at, timeline_at, sort_at, visible_after, search_text
      ) VALUES (
        ${fx.id}, 'public', true, true, ${fx.title}, ${fx.summary}, 'update',
        'test-hub-source', 'news', ${`https://example.com/${fx.id}`},
        ${earlier}, ${earlier}, ${earlier}, ${earlier}, ${fx.searchText}
      )`;
  }

  // Sanity-check news-match pure matcher alignment.
  assert.equal(buildGameNewsMatchers({ title: "Physint", titleEn: "Physint" }).matchesText("《Physint》公布主演阵容"), true);
  assert.equal(buildGameNewsMatchers({ title: "Exodus", titleEn: "Exodus" }).matchesText("mass exodus of developers"), false);

  const releases = await loadReleases(now.getTime());
  const physint = releases.items.find((i) => i.titleEn === "Physint");
  assert.ok(physint);
  assert.equal(physint.relatedNewsCount, 1);
  assert.equal(physint.highSignal, true);
  const witcher4 = releases.items.find((i) => i.titleEn === "The Witcher IV");
  assert.ok(witcher4);
  assert.equal(witcher4.relatedNewsCount, 0, "search_text-only hit must not be counted");
});
