import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { gameDiscoveryServer } from "@gamesnews/game-discovery/server";
import { gameDiscoveryPages } from "@gamesnews/game-discovery/pages";
import {
  buildGameCatalog,
  gameSearchTerms,
  MAX_CATALOG_GAMES,
  normalizeGameKey,
  toGameSlug,
} from "../games.ts";
import {
  CURATED_RELEASES,
  extractAppidsFromSteamSearchHtml,
  mergeReleases,
  parseSteamReleaseItems,
} from "../releases.ts";
import { gameHubHref } from "../web/game-links.ts";
import type { PickCollectionView, RankingsResponse, ReleasesResponse, OffersResponse } from "../contracts.ts";

process.env.IMG_PROXY_SIGN_SECRET = "test-img-secret-0123456789";

test("normalizeGameKey strips editions, trademarks, punctuation and preserves sequel numerals", () => {
  assert.equal(normalizeGameKey("The Witcher 3: Wild Hunt — Complete Edition™"), "the witcher 3 wild hunt");
  assert.equal(normalizeGameKey("Elden Ring Deluxe Edition"), normalizeGameKey("Elden Ring"));
  assert.equal(normalizeGameKey("黑神话：悟空 豪华版"), normalizeGameKey("黑神话：悟空"));
  assert.equal(normalizeGameKey("Baldur's Gate® 3"), "baldurs gate 3");
  assert.notEqual(normalizeGameKey("Grand Theft Auto VI"), normalizeGameKey("Grand Theft Auto V"));
  assert.equal(normalizeGameKey("  "), "");
});

test("toGameSlug produces clean ASCII slugs with deterministic CJK fallback", () => {
  assert.equal(toGameSlug("Baldur's Gate 3"), "baldurs-gate-3");
  assert.equal(toGameSlug("Grand Theft Auto VI: Ultimate Edition"), "grand-theft-auto-vi");
  assert.equal(toGameSlug("Pokémon Legends"), "pokemon-legends");
  assert.equal(toGameSlug("黑神话：悟空", "黑神话：悟空", 2358720), "steam-2358720");
  assert.equal(toGameSlug("未命名中文作品", "未命名中文作品"), toGameSlug("未命名中文作品", "未命名中文作品"));
  assert.match(toGameSlug("未命名中文作品", "未命名中文作品"), /^game-[a-f0-9]{8}$/);
  assert.ok(toGameSlug("A Very Long Subtitle ".repeat(6)).length <= 72);
});

test("buildGameCatalog unifies across picks, offers, releases and rankings (array and record forms), resolves collisions, and enforces 400 cap", () => {
  const picks: PickCollectionView[] = [
    {
      slug: "must-play",
      kind: "editorial",
      title: "必玩清单",
      titleEn: "Must Play",
      description: "desc",
      updatedAt: "2026-12-01",
      items: [
        {
          rank: 1,
          name: "Elden Ring",
          zh: "艾尔登法环",
          platforms: ["PC", "PlayStation"],
          note: "note",
          review: { title: "Review", source: "IGN", url: "https://www.ign.com/games/elden-ring", summary: "x".repeat(90) },
        },
      ],
    },
  ];

  const offers: OffersResponse = {
    freeFetchedAt: "2026-12-28T00:00:00Z",
    pricesFetchedAt: "2026-12-28T00:00:00Z",
    priceSince: "2026-11-01",
    lowsFetchedAt: "2026-12-28T00:00:00Z",
    steamLowTotal: 1,
    free: [
      {
        store: "epic",
        storeName: "Epic Games Store",
        title: "Free Indie Hit",
        url: "https://store.epicgames.com/zh-CN/p/free-indie-hit",
        originalPrice: 4800,
        currency: "CNY",
        startsAt: null,
        endsAt: "2027-01-05T00:00:00Z",
        sourceId: "epic",
      },
      {
        store: "epic",
        storeName: "Epic Games Store",
        title: "Mystery Game 1",
        url: "https://store.epicgames.com/zh-CN/free-games",
        originalPrice: null,
        currency: "CNY",
        startsAt: "2026-12-29T00:00:00Z",
        endsAt: "2027-01-05T00:00:00Z",
        sourceId: "epic",
        mystery: true,
      },
    ],
    steam: [],
    steamLows: [
      {
        appid: 1245620,
        title: "Elden Ring Deluxe Edition",
        url: "https://store.steampowered.com/app/1245620/",
        currency: "CNY",
        normalPrice: 29800,
        finalPrice: 17880,
        discountPercent: 40,
        lowPrice: 17880,
        lowAt: "2026-11-28T00:00:00Z",
        checkedAt: "2026-12-28T00:00:00Z",
        itadId: "018d937f-21e1-728e-86d7-9acb3c59f2bb",
        itadUrl: "https://isthereanydeal.com/game/elden-ring/",
      },
    ],
  };

  const releases: ReleasesResponse = {
    fetchedAt: "2026-12-28T00:00:00Z",
    total: 2,
    items: [
      {
        slug: "alpha-collision",
        appid: 55501,
        title: "测试同名",
        titleEn: "Alpha!",
        releaseDate: "2027-03-10",
        comingSoon: true,
        platforms: ["PC"],
        source: "steam",
      },
      {
        slug: "alpha-collision-2",
        appid: 55502,
        title: "测试同名二",
        titleEn: "Alpha?",
        releaseDate: "2027-03-15",
        comingSoon: true,
        platforms: ["PC"],
        source: "steam",
      },
    ],
  };

  // Flood rankings with 450 distinct games to verify MAX_CATALOG_GAMES cap keeps picks/freebies/lows/upcoming.
  const rankings: RankingsResponse = {
    fetchedAt: "2026-12-28T00:00:00Z",
    groups: [{ key: "core", name: "核心" }],
    genres: [
      {
        slug: "action",
        label: "动作",
        labelEn: "Action",
        title: "动作榜",
        group: "core",
        description: "desc",
        sourceUrl: "https://store.steampowered.com/category/action/",
        fetchedAt: "2026-12-28T00:00:00Z",
        items: [
          {
            rank: 1,
            appid: 1245620,
            title: "艾尔登法环",
            url: "https://store.steampowered.com/app/1245620/",
            isFree: false,
            finalPrice: 17880,
            normalPrice: 29800,
            discountPercent: 40,
            currency: "CNY",
            reviewLabel: "特别好评",
            percentPositive: 92,
            reviewCount: 500000,
            releaseDate: "2022-02-25",
            image: null,
          },
          ...Array.from({ length: 440 }, (_, i) => ({
            rank: 10,
            appid: 700000 + i,
            title: `Filler Game ${i}`,
            url: `https://store.steampowered.com/app/${700000 + i}/`,
            isFree: false,
            finalPrice: 3000,
            normalPrice: 3000,
            discountPercent: 0,
            currency: "CNY" as const,
            reviewLabel: null,
            percentPositive: null,
            reviewCount: null,
            releaseDate: "2026-01-01",
            image: null,
          })),
        ],
      },
    ],
  };

  const catalog = buildGameCatalog({ picks, offers, releases, rankings });
  assert.equal(catalog.games.length, MAX_CATALOG_GAMES);
  assert.equal(catalog.summaries.length, MAX_CATALOG_GAMES);

  // Elden Ring merges across picks + steamLows + rankings into one entry!
  const elden = catalog.bySlug.get("elden-ring");
  assert.ok(elden);
  assert.equal(elden.appid, 1245620);
  assert.equal(elden.inPicks, true);
  assert.equal(elden.hasSteamLow, true);
  assert.equal(elden.inRankings, true);
  assert.equal(elden.topRank, 1);

  // Mystery Epic entry is excluded.
  assert.equal(catalog.resolveSlug({ title: "Mystery Game 1" }), undefined);
  assert.ok(catalog.resolveSlug({ title: "Free Indie Hit" }));

  // Collision disambiguation uses -<appid> deterministically.
  assert.equal(catalog.resolveSlug({ appid: 55501 }), "alpha");
  assert.equal(catalog.resolveSlug({ appid: 55502 }), "alpha-55502");

  // Record-shaped rankings.genres also works without crashing.
  const recordCatalog = buildGameCatalog({
    rankings: {
      genres: {
        rpg: {
          items: [{
            rank: 2, appid: 1086940, title: "Baldur's Gate 3", url: "https://store.steampowered.com/app/1086940/",
            isFree: false, finalPrice: 29800, normalPrice: 29800, discountPercent: 0, currency: "CNY",
            reviewLabel: null, percentPositive: 96, reviewCount: 1000, releaseDate: "2023-08-03", image: null,
          }],
        },
      },
    },
  });
  assert.equal(recordCatalog.bySlug.get("baldurs-gate-3")?.topRank, 2);
});

test("gameSearchTerms and gameHubHref filter stopwords and fall back safely", () => {
  const terms = gameSearchTerms({ title: "艾尔登法环：豪华版", titleEn: "Elden Ring: Deluxe Edition" });
  assert.ok(terms.includes("艾尔登法环"));
  assert.ok(terms.includes("Elden Ring"));
  assert.ok(!terms.includes("Deluxe Edition"));

  const generic = gameSearchTerms({ title: "游戏", titleEn: "The" });
  assert.deepEqual(generic, []);

  assert.equal(gameHubHref("elden-ring", "艾尔登法环"), "/games/elden-ring");
  assert.equal(gameHubHref(undefined, "未知游戏"), "/all?q=%E6%9C%AA%E7%9F%A5%E6%B8%B8%E6%88%8F");
});

test("Steam release parsing and curated deduplication sort cleanly", () => {
  const html = `
    <a class="search_result_row" data-ds-appid="1001"></a>
    <a class="search_result_row" data-ds-appid="1001"></a>
    <a class="search_result_row" data-ds-appid="1002"></a>
    <a class="search_result_row" data-ds-appid="not-an-id"></a>
  `;
  assert.deepEqual(extractAppidsFromSteamSearchHtml(html), [1001, 1002]);

  const nowMs = Date.parse("2026-12-28T00:00:00Z");
  const parsed = parseSteamReleaseItems(
    [
      {
        appid: 1001, type: 0, name: "未来冒险", is_coming_soon: true,
        release: { is_coming_soon: true, steam_release_date: Math.floor(Date.parse("2027-02-14T00:00:00Z") / 1000) },
        platforms: { windows: true, mac: true },
        basic_info: { short_description: "中文简介", developers: [{ name: "Dev A" }] },
        assets: { asset_url_format: "steam/apps/1001/${FILENAME}", header: "header.jpg" },
      },
      {
        appid: 1002, type: 0, name: "过时时间戳", is_coming_soon: true,
        release: { is_coming_soon: true, steam_release_date: Math.floor(Date.parse("2025-01-01T00:00:00Z") / 1000), custom_release_date_message: "2027" },
        platforms: { windows: true },
      },
      {
        appid: 1003, type: 0, name: "Adult Blocked", content_descriptorids: [3], is_coming_soon: true,
      },
      {
        appid: 1004, type: 0, name: "Phantom Blade Zero", is_coming_soon: true,
        release: { is_coming_soon: true, custom_release_date_message: "TBA" },
        platforms: { windows: true },
        assets: { asset_url_format: "steam/apps/1004/${FILENAME}", header: "header.jpg" },
      },
    ],
    [
      {
        appid: 1001, type: 0, name: "Future Adventure", is_coming_soon: true,
        basic_info: { short_description: "EN summary", developers: [{ name: "Dev A" }] },
      },
      { appid: 1002, type: 0, name: "Past Stamp Game", is_coming_soon: true },
      { appid: 1004, type: 0, name: "Phantom Blade Zero", is_coming_soon: true },
    ],
    nowMs,
  );

  assert.equal(parsed.length, 3);
  assert.equal(parsed[0]!.releaseDate, "2027-02-14");
  assert.equal(parsed[0]!.titleEn, "Future Adventure");
  assert.equal(parsed[1]!.releaseDate, null, "past timestamp on coming-soon game is cleared");
  assert.equal(parsed[1]!.releaseWindow, "2027");

  const merged = mergeReleases(
    [
      ...parsed,
      {
        appid: 2001, title: "Old Release", titleEn: "Old Release", releaseDate: "2026-09-01",
        comingSoon: false, platforms: ["PC"], source: "steam",
      },
      {
        appid: 2002, title: "Recent Hit", titleEn: "Recent Hit", releaseDate: "2026-12-20",
        comingSoon: false, platforms: ["PC"], source: "steam",
      },
    ],
    CURATED_RELEASES.map((c) => ({ ...c, platforms: [...c.platforms] })),
    nowMs,
  );

  assert.equal(merged.some((m) => m.title === "Old Release"), false, "releases older than 45 days are excluded");
  const pbz = merged.filter((m) => (m.titleEn ?? m.title) === "Phantom Blade Zero");
  assert.equal(pbz.length, 1, "Steam and curated Phantom Blade Zero deduplicate cleanly");
  assert.equal(pbz[0]!.title, "影之刃零", "curated Chinese title preserved");
  assert.ok(pbz[0]!.platforms.includes("PC") && pbz[0]!.platforms.includes("PlayStation"));
  assert.equal(merged[0]!.releaseDate, "2027-02-14", "dated upcoming sorts first");
  assert.equal(merged.at(-1)!.title, "Recent Hit", "recent releases sort after upcoming");
});

test("pages destination maps /releases, /games, and /games/:slug and picks API exposes matching slugs", async () => {
  assert.equal(gameDiscoveryPages.destination(new URL("https://site.example/releases"), "/releases"), "releases/");
  assert.equal(gameDiscoveryPages.destination(new URL("https://site.example/games"), "/games"), "games/");
  assert.equal(gameDiscoveryPages.destination(new URL("https://site.example/games/elden-ring"), "/games/elden-ring"), "games/elden-ring/");
  assert.equal(gameDiscoveryPages.backRoutes?.["发售日历"], "releases/");
  assert.equal(gameDiscoveryPages.backRoutes?.["游戏库"], "games/");

  const app = Fastify();
  gameDiscoveryServer.http?.(app);
  try {
    const res = await app.inject({ url: "/api/site/picks" });
    assert.equal(res.statusCode, 200);
    const picks = res.json().picks as PickCollectionView[];
    const expected = buildGameCatalog({ picks });
    for (const pick of picks) {
      for (const year of pick.years ?? []) {
        assert.equal(year.slug, expected.resolveSlug({ title: year.winnerZh ?? year.winner, titleEn: year.winner }));
        for (const nominee of year.nominees) {
          assert.equal(nominee.slug, expected.resolveSlug({ title: nominee.zh ?? nominee.name, titleEn: nominee.name }));
        }
      }
      for (const item of pick.items ?? []) {
        assert.equal(item.slug, expected.resolveSlug({ title: item.zh ?? item.name, titleEn: item.name }));
      }
    }
  } finally {
    await app.close();
  }
});
