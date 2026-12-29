import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { gameDiscoveryServer } from "@gamesnews/game-discovery/server";
import { gameDiscoveryPages } from "@gamesnews/game-discovery/pages";
import {
  buildGameCatalog,
  extractEpicProductKey,
  gameSearchTerms,
  MAX_CATALOG_GAMES,
  normalizeGameKey,
  sortGamesForDisplay,
  toGameSlug,
} from "../games.ts";
import {
  compatibleStoreUrl,
  isGameUpcoming,
  isUpcomingFreebie,
  nextFreebieTransitionMs,
  normalizeGameSearchText,
  regionSummaryFor,
  sortGamesForDisplay as browserSortGamesForDisplay,
} from "../games-sort.ts";
import {
  collectRetiredCuratedKeys,
  collectRetiredFromStoredItems,
  CURATED_RELEASES,
  curatedIdentityKey,
  extractAppidsFromSteamSearchHtml,
  interleaveUniqueAppids,
  isLowSignalReleaseTitle,
  mergeReleases,
  mergeRetiredCuratedKeys,
  parseSteamReleaseItems,
  RELEASES_SOURCE,
  sortReleases,
  steamSearchUrl,
  strictReleaseTitleKey,
  type SteamBrowseReleaseItem,
} from "../releases.ts";
import { collectSteamReleases } from "../backend/jobs/releases.ts";
import { projectReleasesSnapshot } from "../backend/publication/releases.ts";
import { expandedGameSearchPatterns, extractPriceHistoryForRegion } from "../backend/publication/games.ts";
import { coverMonogram, describePriceTrend } from "../web/game-display.ts";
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
        appid: 1005, type: 0, name: "近期过期仍标即将发售", is_coming_soon: true,
        release: { is_coming_soon: true, steam_release_date: Math.floor(Date.parse("2026-12-20T00:00:00Z") / 1000) },
        platforms: { windows: true },
      },
      {
        appid: 1006, type: 0, name: "北京当天发售", is_coming_soon: true,
        release: { is_coming_soon: true, steam_release_date: Math.floor(Date.parse("2026-12-27T17:00:00Z") / 1000) },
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
      { appid: 1005, type: 0, name: "Recent Stale Upcoming", is_coming_soon: true },
      { appid: 1006, type: 0, name: "Today Launch", is_coming_soon: true },
      { appid: 1004, type: 0, name: "Phantom Blade Zero", is_coming_soon: true },
      {
        appid: 1007, type: 0, name: "EN Only Launch", is_coming_soon: true,
        release: { is_coming_soon: true, steam_release_date: Math.floor(Date.parse("2027-03-01T00:00:00Z") / 1000) },
      },
      {
        appid: 1008, type: 0, name: "EN Adult Blocked", content_descriptorids: [4], is_coming_soon: true,
      },
    ],
    nowMs,
  );

  // 1002 (2025-01-01) flips comingSoon=false and is outside the 45-day recent window; 1003 & 1008 are adult-blocked.
  assert.equal(parsed.some((p) => p.appid === 1002), false, "expired >45d item does not enter recent bucket");
  assert.equal(parsed.some((p) => p.appid === 1003 || p.appid === 1008), false, "both ZH and EN adult descriptors blocked");
  const item1001 = parsed.find((p) => p.appid === 1001)!;
  assert.equal(item1001.releaseDate, "2027-02-14");
  assert.equal(item1001.titleEn, "Future Adventure");
  const item1005 = parsed.find((p) => p.appid === 1005)!;
  assert.equal(item1005.comingSoon, false, "recent past release flips comingSoon=false");
  assert.equal(item1005.releaseDate, "2026-12-20", "releaseDate is preserved instead of wiped to null/TBA");
  assert.equal(item1005.releaseWindow, null, "expired item does not invent TBA");
  const item1006 = parsed.find((p) => p.appid === 1006)!;
  assert.equal(item1006.releaseDate, "2026-12-28", "UTC 17:00 on 2026-12-27 is Beijing 2026-12-28");
  assert.equal(item1006.comingSoon, true, "same Beijing day (=== today) does not flip comingSoon");
  assert.ok(parsed.some((p) => p.appid === 1007), "EN-only browse item is retained via zh/en union");

  const merged = mergeReleases<{
    slug?: string;
    appid?: number | null;
    title: string;
    titleEn?: string;
    releaseDate: string | null;
    releaseWindow?: string | null;
    comingSoon: boolean;
    platforms: string[];
    source: "steam" | "curated";
    relatedNewsCount?: number;
  }>(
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
  assert.equal(merged[0]!.releaseDate, "2026-12-28", "same-day upcoming sorts ahead of 2027-02-14");
  assert.equal(merged.some((m) => m.title === "Recent Hit"), true, "recent releases remain visible");
  assert.equal(merged.at(-1)!.comingSoon, false, "recent releases sort after upcoming");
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

test("buildGameCatalog merges picks and Steam offers across CJK spacing differences and isolates zh/en prices", () => {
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
          name: "Cyberpunk 2077",
          zh: "赛博朋克2077",
          platforms: ["PC", "PlayStation"],
          note: "note",
          review: { title: "Review", source: "IGN", url: "https://www.ign.com/games/cyberpunk-2077", summary: "s" },
        },
        {
          rank: 2,
          name: "Forza Horizon 5",
          zh: "极限竞速地平线5",
          platforms: ["PC", "Xbox"],
          note: "note",
          review: { title: "Review", source: "IGN", url: "https://www.ign.com/games/forza-horizon-5", summary: "s" },
        },
      ],
    },
  ];
  const offers: OffersResponse = {
    freeFetchedAt: null,
    pricesFetchedAt: "2026-12-28T00:00:00Z",
    priceSince: "2026-11-01",
    lowsFetchedAt: "2026-12-28T00:00:00Z",
    steamLowTotal: 1,
    free: [],
    steam: [],
    steamLows: [
      {
        appid: 1091500,
        title: "赛博朋克 2077",
        url: "https://store.steampowered.com/app/1091500/",
        currency: "CNY",
        normalPrice: 29800,
        finalPrice: 8940,
        discountPercent: 70,
        lowPrice: 8940,
        lowAt: "2026-11-28T00:00:00Z",
        checkedAt: "2026-12-28T00:00:00Z",
        itadId: "cp2077-cn",
        itadUrl: "https://isthereanydeal.com/game/cyberpunk-2077/",
      },
    ],
    regions: {
      zh: {
        freeFetchedAt: null,
        pricesFetchedAt: "2026-12-28T00:00:00Z",
        priceSince: "2026-11-01",
        lowsFetchedAt: "2026-12-28T00:00:00Z",
        steamLowTotal: 1,
        free: [],
        steam: [],
        steamLows: [
          {
            appid: 1091500,
            title: "赛博朋克 2077",
            url: "https://store.steampowered.com/app/1091500/",
            currency: "CNY",
            normalPrice: 29800,
            finalPrice: 8940,
            discountPercent: 70,
            lowPrice: 8940,
            lowAt: "2026-11-28T00:00:00Z",
            checkedAt: "2026-12-28T00:00:00Z",
            itadId: "cp2077-cn",
            itadUrl: "https://isthereanydeal.com/game/cyberpunk-2077/",
          },
        ],
      },
      en: {
        freeFetchedAt: null,
        pricesFetchedAt: "2026-12-28T00:00:00Z",
        priceSince: "2026-11-01",
        lowsFetchedAt: "2026-12-28T00:00:00Z",
        steamLowTotal: 2,
        free: [],
        steam: [],
        steamLows: [
          {
            appid: 1091500,
            title: "Cyberpunk 2077",
            url: "https://store.steampowered.com/app/1091500/",
            currency: "USD",
            normalPrice: 5999,
            finalPrice: 1799,
            discountPercent: 70,
            lowPrice: 1799,
            lowAt: "2026-11-28T00:00:00Z",
            checkedAt: "2026-12-28T00:00:00Z",
            itadId: "cp2077-en",
            itadUrl: "https://isthereanydeal.com/game/cyberpunk-2077/",
          },
          {
            appid: 2909400,
            title: "Final Fantasy VII Rebirth",
            url: "https://store.steampowered.com/app/2909400/",
            currency: "USD",
            normalPrice: 4999,
            finalPrice: 749,
            discountPercent: 85,
            lowPrice: 749,
            lowAt: "2026-11-18T00:00:00Z",
            checkedAt: "2026-12-28T00:00:00Z",
            itadId: "ff7r-en",
            itadUrl: "https://isthereanydeal.com/game/ff7-rebirth/",
          },
        ],
      },
    },
  };
  const nowMs = Date.parse("2026-12-28T00:00:00Z");
  const releases: ReleasesResponse = {
    fetchedAt: "2026-12-28T00:00:00Z",
    total: 2,
    items: [
      {
        slug: "forza-horizon-5",
        appid: 1551360,
        title: "极限竞速：地平线 5",
        titleEn: "Forza Horizon 5",
        releaseDate: "2021-11-09",
        comingSoon: true,
        platforms: ["PC"],
        source: "steam",
      },
      {
        slug: "phantom-blade-zero",
        appid: 4115450,
        title: "影之刃零",
        titleEn: "Phantom Blade Zero",
        releaseDate: "2026-10-29",
        comingSoon: true,
        platforms: ["PC", "PlayStation"],
        source: "steam",
      },
    ],
  };

  const catalog = buildGameCatalog({ picks, offers, releases }, nowMs);
  assert.equal(normalizeGameKey("赛博朋克 2077"), normalizeGameKey("赛博朋克2077"));
  assert.equal(catalog.bySlug.get("cyberpunk-2077-1091500"), undefined, "Cyberpunk 2077 must not split into two hubs");
  const cp = catalog.bySlug.get("cyberpunk-2077");
  assert.ok(cp);
  assert.equal(cp.appid, 1091500);
  assert.equal(cp.inPicks, true);
  assert.equal(cp.regions?.zh.currency, "CNY");
  assert.equal(cp.regions?.zh.finalPrice, 8940);
  assert.equal(cp.regions?.en.currency, "USD");
  assert.equal(cp.regions?.en.finalPrice, 1799);

  const fh5 = catalog.bySlug.get("forza-horizon-5");
  assert.ok(fh5);
  assert.equal(fh5.appid, 1551360);
  assert.equal(fh5.comingSoon, false, "past release date clears stale comingSoon");

  const ff7 = catalog.bySlug.get("final-fantasy-vii-rebirth");
  assert.ok(ff7);
  assert.equal(ff7.hasSteamLow, false, "top-level zh fields must not leak US USD low");
  assert.equal(ff7.finalPrice, null);
  assert.equal(ff7.currency, null);
  assert.equal(ff7.regions?.zh.hasSteamLow, false);
  assert.equal(ff7.regions?.en.hasSteamLow, true);
  assert.equal(ff7.regions?.en.currency, "USD");

  const pbz = catalog.bySlug.get("phantom-blade-zero");
  assert.ok(pbz);
  assert.equal(pbz.comingSoon, false, "2026-10-29 is already past 2026-12-28");

  const orderedZh = sortGamesForDisplay(catalog.summaries, "zh", "2026-12-28");
  assert.equal(orderedZh[0]!.slug, "cyberpunk-2077", "CNY historical low sorts ahead of unpriced items in zh");
  const orderedEn = sortGamesForDisplay(catalog.summaries, "en", "2026-12-28");
  assert.equal(orderedEn[0]!.slug, "final-fantasy-vii-rebirth", "higher-discount USD historical low sorts first in en");
});

test("release signal filter drops low-signal entries, clears stale comingSoon, and sorts by related news then curated", () => {
  assert.equal(isLowSignalReleaseTitle("Cool Game: Prologue", "Cool Game: Prologue"), true);
  assert.equal(isLowSignalReleaseTitle("冒险序章", "Adventure"), true);
  assert.equal(isLowSignalReleaseTitle("Awesome Game Demo", "Awesome Game Demo"), true);
  assert.equal(isLowSignalReleaseTitle("Epic Soundtrack", "Epic Soundtrack"), true);
  assert.equal(isLowSignalReleaseTitle("影之刃零", "Phantom Blade Zero"), false);

  const nowMs = Date.parse("2026-12-28T00:00:00Z");
  const merged = mergeReleases<{
    slug?: string;
    appid?: number | null;
    title: string;
    titleEn?: string;
    releaseDate: string | null;
    releaseWindow?: string | null;
    comingSoon: boolean;
    platforms: string[];
    source: "steam" | "curated";
    relatedNewsCount?: number;
  }>(
    [
      {
        appid: 3001, title: "Demo Title", titleEn: "Cool Demo", releaseDate: "2027-01-10",
        comingSoon: true, platforms: ["PC"], source: "steam",
      },
      {
        appid: 3002, title: "已过期仍标即将发售", titleEn: "Stale Coming Soon", releaseDate: "2026-12-10",
        comingSoon: true, platforms: ["PC"], source: "steam",
      },
      {
        appid: 3003, title: "普通新游", titleEn: "Regular Steam", releaseDate: "2027-02-01",
        comingSoon: true, platforms: ["PC"], source: "steam", relatedNewsCount: 0,
      },
      {
        appid: 3004, title: "热点报道新游", titleEn: "Covered Steam", releaseDate: "2027-02-15",
        comingSoon: true, platforms: ["PC"], source: "steam", relatedNewsCount: 3,
      },
    ],
    [
      {
        appid: null, title: "官方前瞻大作", titleEn: "Major Curated", releaseDate: null, releaseWindow: "TBA",
        comingSoon: true, platforms: ["PlayStation"], source: "curated",
      },
    ],
    nowMs,
  );
  assert.equal(merged.some((m) => m.appid === 3001), false, "Demo filtered out");
  assert.equal(merged[0]!.appid, 3004, "upcoming release with related news sorts before zero-news entry");
  const stale = merged.find((m) => m.appid === 3002);
  assert.ok(stale);
  assert.equal(stale.comingSoon, false, "past releaseDate flips comingSoon to false");
});

test("buildGameCatalog triggers absorb across split freebies, protects distinct picks from bridge corruption, and merges Epic offers by product key", () => {
  const offers: OffersResponse = {
    freeFetchedAt: "2026-12-28T00:00:00Z",
    pricesFetchedAt: null,
    priceSince: null,
    lowsFetchedAt: null,
    steamLowTotal: 0,
    free: [
      {
        store: "steam", storeName: "Steam", title: "双人成行",
        url: "https://store.steampowered.com/app/1426210/", originalPrice: 19800,
        currency: "CNY", startsAt: null, endsAt: "2027-01-05T00:00:00Z", sourceId: "steam",
      },
      {
        store: "epic", storeName: "Epic Games Store", title: "心跳文学部 Plus",
        url: "https://store.epicgames.com/zh-CN/p/doki-doki-literature-club-plus", originalPrice: 5000,
        currency: "CNY", startsAt: null, endsAt: "2027-01-05T00:00:00Z", sourceId: "epic",
      },
    ],
    steam: [],
    steamLows: [],
    regions: {
      zh: {
        freeFetchedAt: "2026-12-28T00:00:00Z", pricesFetchedAt: null, priceSince: null,
        lowsFetchedAt: null, steamLowTotal: 0, steam: [], steamLows: [],
        free: [
          {
            store: "steam", storeName: "Steam", title: "双人成行",
            url: "https://store.steampowered.com/app/1426210/", originalPrice: 19800,
            currency: "CNY", startsAt: null, endsAt: "2027-01-05T00:00:00Z", sourceId: "steam",
          },
          {
            store: "epic", storeName: "Epic Games Store", title: "心跳文学部 Plus",
            url: "https://store.epicgames.com/zh-CN/p/doki-doki-literature-club-plus", originalPrice: 5000,
            currency: "CNY", startsAt: null, endsAt: "2027-01-05T00:00:00Z", sourceId: "epic",
          },
        ],
      },
      en: {
        freeFetchedAt: "2026-12-28T00:00:00Z", pricesFetchedAt: null, priceSince: null,
        lowsFetchedAt: null, steamLowTotal: 0, steam: [], steamLows: [],
        free: [
          {
            store: "steam", storeName: "Steam", title: "It Takes Two",
            url: "https://store.steampowered.com/app/1426210/", originalPrice: 3999,
            currency: "USD", startsAt: null, endsAt: "2027-01-05T00:00:00Z", sourceId: "steam",
          },
          {
            store: "epic", storeName: "Epic Games Store", title: "Doki Doki Literature Club Plus",
            url: "https://store.epicgames.com/en-US/p/doki-doki-literature-club-plus", originalPrice: 1499,
            currency: "USD", startsAt: null, endsAt: "2027-01-05T00:00:00Z", sourceId: "epic",
          },
        ],
      },
    },
  };

  // Two split entries ("双人成行" without appid via custom non-steam url, and "It Takes Two" in en) get absorbed by rankings.
  const absorbOffers: OffersResponse = {
    ...offers,
    free: [
      { ...offers.free[0]!, store: "gog", url: "https://www.gog.com/game/zh-only" },
      offers.free[1]!,
    ],
    regions: {
      zh: {
        ...offers.regions!.zh,
        free: [
          { ...offers.regions!.zh.free[0]!, store: "gog", url: "https://www.gog.com/game/zh-only" },
          offers.regions!.zh.free[1]!,
        ],
      },
      en: {
        ...offers.regions!.en,
        free: [
          { ...offers.regions!.en.free[0]!, store: "gog", url: "https://www.gog.com/game/en-only" },
          offers.regions!.en.free[1]!,
        ],
      },
    },
  };

  const rankings: RankingsResponse = {
    fetchedAt: "2026-12-28T00:00:00Z",
    groups: [{ key: "core", name: "核心" }],
    genres: [
      {
        slug: "coop", label: "合作", labelEn: "Co-op", title: "合作榜", group: "core",
        description: "desc", sourceUrl: "https://store.steampowered.com/", fetchedAt: "2026-12-28T00:00:00Z",
        items: [{
          rank: 1, appid: 1426210, title: "双人成行", url: "https://store.steampowered.com/app/1426210/",
          isFree: false, finalPrice: 9900, normalPrice: 19800, discountPercent: 50, currency: "CNY",
          reviewLabel: null, percentPositive: 95, reviewCount: 1000, releaseDate: "2021-03-26", image: null,
        }],
        itemsEn: [{
          rank: 1, appid: 1426210, title: "It Takes Two", url: "https://store.steampowered.com/app/1426210/",
          isFree: false, finalPrice: 1999, normalPrice: 3999, discountPercent: 50, currency: "USD",
          reviewLabel: null, percentPositive: 95, reviewCount: 1000, releaseDate: "2021-03-26", image: null,
        }],
      },
    ],
  };

  const picks: PickCollectionView[] = [
    {
      slug: "must-play", kind: "editorial", title: "必玩", description: "desc", updatedAt: "2026-12-01",
      items: [
        {
          rank: 1, name: "Elden Ring", zh: "艾尔登法环", note: "n",
          review: { title: "Review", source: "IGN", url: "https://www.ign.com/games/elden-ring", summary: "s" },
        },
        {
          rank: 2, name: "Sekiro", zh: "只狼", note: "n",
          review: { title: "Review", source: "IGN", url: "https://www.ign.com/games/sekiro", summary: "s" },
        },
      ],
    },
  ];
  const bridgeReleases: ReleasesResponse = {
    fetchedAt: "2026-12-28T00:00:00Z",
    total: 1,
    items: [
      {
        slug: "bad-bridge", appid: 999888, title: "艾尔登法环", titleEn: "Sekiro",
        releaseDate: "2027-01-01", comingSoon: true, platforms: ["PC"], source: "steam",
      },
    ],
  };

  const catalog = buildGameCatalog({ picks, offers: absorbOffers, rankings, releases: bridgeReleases });

  // Secondary absorb merged the two split freebies via bilingual rankings entry.
  const itt = catalog.bySlug.get("it-takes-two");
  assert.ok(itt, "split zh/en freebies absorb into one unified hub");
  assert.equal(itt.appid, 1426210);
  assert.equal(itt.regions?.zh.hasFreebie, true);
  assert.equal(itt.regions?.en.hasFreebie, true);
  assert.equal(itt.regions?.zh.storeUrl, "https://www.gog.com/game/zh-only");
  assert.equal(itt.regions?.en.storeUrl, "https://www.gog.com/game/en-only");

  // Epic localized titles merged into one hub via locale-stripped product key.
  assert.equal(extractEpicProductKey("https://store.epicgames.com/zh-CN/p/doki-doki-literature-club-plus"), "epic:doki-doki-literature-club-plus");
  assert.equal(extractEpicProductKey("https://store.epicgames.com/en-US/p/doki-doki-literature-club-plus/home"), "epic:doki-doki-literature-club-plus");
  assert.equal(extractEpicProductKey("https://store.epicgames.com/zh-CN/free-games"), null);
  const ddlc = catalog.bySlug.get("doki-doki-literature-club-plus");
  assert.ok(ddlc, "Epic dual-region titles merge via epic:<slug>");
  assert.equal(ddlc.regions?.zh.storeUrl, "https://store.epicgames.com/zh-CN/p/doki-doki-literature-club-plus");
  assert.equal(ddlc.regions?.en.storeUrl, "https://store.epicgames.com/en-US/p/doki-doki-literature-club-plus");
  assert.equal(catalog.resolveSlug({ title: "完全不同的别名", url: "https://store.epicgames.com/en-US/p/doki-doki-literature-club-plus" }), "doki-doki-literature-club-plus");

  // Mismatched bridge record must NOT collapse two distinct curated picks.
  assert.ok(catalog.bySlug.get("elden-ring"), "Elden Ring pick slug stays intact");
  assert.ok(catalog.bySlug.get("sekiro"), "Sekiro pick slug stays intact");
  assert.equal(catalog.bySlug.get("elden-ring")?.appid, null, "conflicting bridge does not attach wrong appid");
  assert.equal(catalog.bySlug.get("sekiro")?.appid, null, "conflicting bridge does not attach wrong appid");
});

test("resolveSlug rejects conflicting known appid after 400-game truncation and drops ambiguous title keys", () => {
  const rankings: RankingsResponse = {
    fetchedAt: "2026-12-28T00:00:00Z",
    groups: [{ key: "core", name: "核心" }],
    genres: [{
      slug: "action", label: "动作", title: "动作榜", group: "core", description: "d",
      sourceUrl: "https://store.steampowered.com/", fetchedAt: "2026-12-28T00:00:00Z",
      items: [
        {
          rank: 1, appid: 800001, title: "Twin Name", url: "https://store.steampowered.com/app/800001/",
          isFree: false, finalPrice: 1000, normalPrice: 1000, discountPercent: 0, currency: "CNY",
          reviewLabel: null, percentPositive: null, reviewCount: null, releaseDate: "2026-01-01", image: null,
        },
        ...Array.from({ length: MAX_CATALOG_GAMES }, (_, i) => ({
          rank: 10, appid: 810000 + i, title: `Pad Game ${i}`, url: `https://store.steampowered.com/app/${810000 + i}/`,
          isFree: false, finalPrice: 1000, normalPrice: 1000, discountPercent: 0, currency: "CNY" as const,
          reviewLabel: null, percentPositive: null, reviewCount: null, releaseDate: "2026-01-01", image: null,
        })),
        {
          rank: 10, appid: 800002, title: "Twin Name", url: "https://store.steampowered.com/app/800002/",
          isFree: false, finalPrice: 1000, normalPrice: 1000, discountPercent: 0, currency: "CNY",
          reviewLabel: null, percentPositive: null, reviewCount: null, releaseDate: "2026-01-01", image: null,
        },
      ],
    }],
  };

  const truncatedCatalog = buildGameCatalog({ rankings });
  assert.equal(truncatedCatalog.resolveSlug({ appid: 800001, title: "Twin Name" }), "twin-name");
  assert.equal(truncatedCatalog.resolveSlug({ appid: 800002, title: "Twin Name" }), undefined, "known truncated appid must not collide onto kept appid");
  assert.equal(truncatedCatalog.resolveSlug({ url: "https://store.steampowered.com/app/800002/", title: "Twin Name" }), undefined, "URL-derived truncated appid must not collide");

  // When both live in the catalog, lookup without appid must treat the shared key as ambiguous.
  const keptBoth = buildGameCatalog({
    rankings: {
      ...rankings,
      genres: [{
        ...rankings.genres[0]!,
        items: [rankings.genres[0]!.items[0]!, rankings.genres[0]!.items.at(-1)!],
      }],
    },
  });
  assert.equal(keptBoth.resolveSlug({ title: "Twin Name" }), undefined, "ambiguous title key resolves to undefined");
  assert.equal(keptBoth.resolveSlug({ appid: 800002 }), "twin-name-800002");
});

test("release calendar prevents month inversion, suppresses expired curated entries, and buckets Steam items after detail filtering", () => {
  const nowMs = Date.parse("2026-12-28T00:00:00Z"); // Beijing 2026-12-28; cutoff = 2026-11-13
  const sorted = sortReleases([
    { appid: 1, title: "七月热点", titleEn: "July Covered", releaseDate: "2027-07-01", comingSoon: true, source: "steam", relatedNewsCount: 5 },
    { appid: 2, title: "一月冷门", titleEn: "January Quiet", releaseDate: "2027-01-20", comingSoon: true, source: "steam", relatedNewsCount: 0 },
    { appid: 3, title: "一月热点", titleEn: "January Covered", releaseDate: "2027-01-28", comingSoon: true, source: "steam", relatedNewsCount: 2 },
  ]);
  assert.deepEqual(sorted.map((s) => s.appid), [3, 2, 1], "months stay ascending (Jan before Jul) while news boosts inside the same month");

  // Expired Steam release (>45 days) suppresses curated Phantom Blade Zero instead of resurrecting it as TBA.
  const merged = mergeReleases(
    [
      { appid: 4115450, title: "影之刃零", titleEn: "Phantom Blade Zero", releaseDate: "2026-10-29", comingSoon: true, platforms: ["PC"], source: "steam" },
      { appid: 5001, title: "刚好45天", titleEn: "Exact Cutoff", releaseDate: "2026-11-13", comingSoon: false, platforms: ["PC"], source: "steam" },
      { appid: 5002, title: "超46天", titleEn: "Past Cutoff", releaseDate: "2026-11-12", comingSoon: false, platforms: ["PC"], source: "steam" },
      { appid: 5003, title: "无日期已发售", titleEn: "Undated Released", releaseDate: null, comingSoon: false, platforms: ["PC"], source: "steam" },
      { appid: 5004, title: "未来已标发售", titleEn: "Future Not Coming Soon", releaseDate: "2027-01-10", comingSoon: false, platforms: ["PC"], source: "steam" },
    ],
    CURATED_RELEASES.map((c) => ({ ...c, platforms: [...c.platforms] })),
    nowMs,
  );
  assert.equal(merged.some((m) => m.titleEn === "Phantom Blade Zero"), false, "expired Steam Phantom Blade Zero suppresses curated TBA resurrection");
  assert.equal(merged.some((m) => m.appid === 5001), true, "exact 45-day cutoff (2026-11-13) stays in recent window");
  assert.equal(merged.some((m) => m.appid === 5002), false, "46 days ago (2026-11-12) drops out");
  assert.equal(merged.some((m) => m.appid === 5003), false, "released item with null date drops out");
  assert.equal(merged.some((m) => m.appid === 5004), false, "future item with comingSoon=false drops out");

  // Interleave prevents ZH from starving EN; bucketing caps apply after filtering out old/noise entries.
  assert.deepEqual(interleaveUniqueAppids([1, 2, 3], [2, 10, 20, 30]), [1, 2, 10, 3, 20, 30]);
  const noisyOld = Array.from({ length: 30 }, (_, i) => ({
    appid: 60000 + i, type: 0, name: `Old Game ${i}`, is_coming_soon: false,
    release: { is_coming_soon: false, steam_release_date: Math.floor(Date.parse("2025-05-01T00:00:00Z") / 1000) },
  }));
  const validUpcoming = Array.from({ length: 50 }, (_, i) => ({
    appid: 61000 + i, type: 0, name: `Upcoming Game ${i}`, is_coming_soon: true,
    release: { is_coming_soon: true, steam_release_date: Math.floor(Date.parse("2027-02-01T00:00:00Z") / 1000) },
  }));
  const validRecent = Array.from({ length: 30 }, (_, i) => ({
    appid: 62000 + i, type: 0, name: `Recent Game ${i}`, is_coming_soon: false,
    release: { is_coming_soon: false, steam_release_date: Math.floor(Date.parse("2026-12-20T00:00:00Z") / 1000) },
  }));
  const bucketed = parseSteamReleaseItems([...noisyOld, ...validUpcoming, ...validRecent], [], nowMs);
  assert.equal(bucketed.filter((i) => i.comingSoon).length, RELEASES_SOURCE.maxUpcomingSteamItems);
  assert.equal(bucketed.filter((i) => !i.comingSoon).length, RELEASES_SOURCE.maxRecentSteamItems);
});

test("isLowSignalReleaseTitle keeps real games while filtering tight hyphens, traditional and Play Test noise", () => {
  for (const keep of ["DLC Quest", "Foo：DLC Quest", "试玩具", "Frostpunk", "GHOST", "DemoMan", "影之刃零"]) {
    assert.equal(isLowSignalReleaseTitle(keep, keep), false, `must not filter ${keep}`);
  }
  for (const drop of [
    "Foo-Demo", "Foo-OST", "Foo: Soundtrack", "Foo Demo", "Foo Play Test",
    "Foo: Prologue", "Foo (DLC)", "Foo Season Pass", "遊戲試玩版",
    "冒险 試玩", "某某原聲帶", "某某 美術集", "某某 設定集", "某某 擴充票", "冒險序章",
    "Cool Game Play Test", "Cool Game: Prologue", "Awesome Game Demo", "Epic Soundtrack",
  ]) {
    assert.equal(isLowSignalReleaseTitle(drop, drop), true, `must filter ${drop}`);
  }
});

test("describePriceTrend distinguishes two distinct prices, coverMonogram handles emoji and mixed Han, and games-sort helpers stay consistent", () => {
  const twoDiffZh = describePriceTrend(
    [
      { at: "2026-12-20T00:00:00Z", price: 900, discountPercent: 50 },
      { at: "2026-12-27T00:00:00Z", price: 1200, discountPercent: 33 },
    ],
    "CNY",
    "zh",
  );
  assert.equal(twoDiffZh.mode, "two-point");
  assert.ok(twoDiffZh.label.includes("2026-12-20") && twoDiffZh.label.includes("9.00") && twoDiffZh.label.includes("12.00"));
  assert.ok(twoDiffZh.label.includes("→"));
  assert.equal(twoDiffZh.message, "已记录 2 个价格点，持续跟踪中");

  const twoEqualZh = describePriceTrend(
    [
      { at: "2026-12-20T00:00:00Z", price: 1200, discountPercent: 0 },
      { at: "2026-12-27T00:00:00Z", price: 1200, discountPercent: 0 },
    ],
    "CNY",
    "zh",
  );
  assert.equal(twoEqualZh.mode, "flat");
  assert.equal(twoEqualZh.message, "价格暂无波动，持续跟踪中");

  const noCurrency = describePriceTrend(
    [
      { at: "2026-12-20T00:00:00Z", price: 900, discountPercent: 50 },
      { at: "2026-12-27T00:00:00Z", price: 1200, discountPercent: 33 },
    ],
    null,
    "zh",
  );
  assert.deepEqual(noCurrency, { mode: "hidden" });

  assert.equal(coverMonogram("🎮 Star"), "ST");
  assert.equal(coverMonogram("🎮 Star Wars"), "SW");
  assert.equal(coverMonogram("A 星露谷"), "星露");
  assert.equal(coverMonogram("Star 影之刃"), "ST");
  assert.equal(coverMonogram("影之刃 Zero"), "影之");

  // Midnight boundary consistency between isGameUpcoming and browserSortGamesForDisplay.
  assert.equal(isGameUpcoming({ comingSoon: true, releaseDate: "2026-12-27" }, "2026-12-28"), false);
  assert.equal(isGameUpcoming({ comingSoon: true, releaseDate: "2026-12-28" }, "2026-12-28"), true);
  assert.equal(isGameUpcoming({ comingSoon: true, releaseDate: null }, "2026-12-28"), true);
  const sorted = browserSortGamesForDisplay([
    { slug: "past", title: "已发售", titleEn: "Released Yesterday", platforms: [], genres: [], genresEn: [], comingSoon: true, releaseDate: "2026-12-27" },
    { slug: "today", title: "今日发售", titleEn: "Today Launch", platforms: [], genres: [], genresEn: [], comingSoon: true, releaseDate: "2026-12-28" },
  ], "zh", "2026-12-28");
  assert.deepEqual(sorted.map((g) => g.slug), ["today", "past"], "explicit asOfDay controls upcoming bucket consistently");

  // Upcoming freebie boundary helper.
  const baseNow = Date.parse("2026-12-28T12:00:00Z");
  assert.equal(isUpcomingFreebie("2026-12-28T12:00:01Z", baseNow), true);
  assert.equal(isUpcomingFreebie("2026-12-28T12:00:00Z", baseNow), false);
  assert.equal(isUpcomingFreebie("2026-12-28T11:59:59Z", baseNow), false);
  assert.equal(isUpcomingFreebie(null, baseNow), false);
  assert.equal(isUpcomingFreebie("2026-12-29T00:00:00Z", Number.NaN), false);

  // Legacy uncurrencied summary guard: never leak freebie, lows, or numeric prices without matching currency on either region.
  for (const lang of ["zh", "en"] as const) {
    const legacyNoCurrency = regionSummaryFor({
      slug: "legacy", title: "Legacy", titleEn: "Legacy", platforms: [], genres: [], genresEn: [],
      hasFreebie: true, hasSteamLow: true, discountPercent: 50, finalPrice: 1500, normalPrice: 3000, currency: null,
    }, lang);
    assert.equal(legacyNoCurrency.hasFreebie, false);
    assert.equal(legacyNoCurrency.hasSteamLow, false);
    assert.equal(legacyNoCurrency.discountPercent, null);
    assert.equal(legacyNoCurrency.finalPrice, null);
    assert.equal(legacyNoCurrency.normalPrice, null);
    assert.equal(legacyNoCurrency.currency, null);
  }
  const legacyUsd = regionSummaryFor({
    slug: "legacy-usd", title: "Legacy USD", titleEn: "Legacy USD", platforms: [], genres: [], genresEn: [],
    hasFreebie: true, hasSteamLow: true, discountPercent: 50, finalPrice: 1500, normalPrice: 3000, currency: "USD",
  }, "zh");
  assert.equal(legacyUsd.hasFreebie, false);
  assert.equal(legacyUsd.hasSteamLow, false);
  assert.equal(legacyUsd.finalPrice, null);
});

test("retired curated keys prevent resurrection across refreshes even after leaving Steam's recent list", () => {
  const nowMs = Date.parse("2026-12-28T00:00:00Z"); // Beijing 2026-12-28
  const pbzPastSec = Math.floor(Date.parse("2026-10-29T00:00:00Z") / 1000);
  const judasTodaySec = Math.floor(Date.parse("2026-12-28T00:00:00Z") / 1000);
  const adultBlockedSec = Math.floor(Date.parse("2026-10-20T00:00:00Z") / 1000);

  const zhItems: SteamBrowseReleaseItem[] = [
    {
      appid: 4115450, type: 0, name: "影之刃零", is_coming_soon: false,
      release: { is_coming_soon: false, steam_release_date: pbzPastSec },
    },
    {
      appid: 910001, type: 0, name: "Judas",
      release: { is_coming_soon: false, steam_release_date: judasTodaySec },
    },
    // Adult-flagged item and type!==0 item must NOT retire matching curated entries.
    {
      appid: 910002, type: 0, name: "OD", content_descriptorids: [3], is_coming_soon: false,
      release: { is_coming_soon: false, steam_release_date: adultBlockedSec },
    },
    {
      appid: 910003, type: 1, name: "Exodus", is_coming_soon: false,
      release: { is_coming_soon: false, steam_release_date: adultBlockedSec },
    },
    // Low-signal DLC entry must NOT retire Witcher IV.
    {
      appid: 910004, type: 0, name: "The Witcher IV: Soundtrack", is_coming_soon: false,
      release: { is_coming_soon: false, steam_release_date: adultBlockedSec },
    },
  ];
  const enItems: SteamBrowseReleaseItem[] = [
    { appid: 4115450, type: 0, name: "Phantom Blade Zero" },
    { appid: 910001, type: 0, name: "Judas" },
    { appid: 910002, type: 0, name: "OD" },
    { appid: 910003, type: 0, name: "Exodus" },
    { appid: 910004, type: 0, name: "The Witcher IV: Soundtrack" },
  ];

  const retired = collectRetiredCuratedKeys(zhItems, enItems, CURATED_RELEASES, nowMs);
  assert.ok(retired.includes("curated:phantom blade zero"));
  assert.ok(retired.includes("curated:judas"));
  assert.ok(!retired.includes("curated:od"), "adult-flagged item must not retire curated entry");
  assert.ok(!retired.includes("curated:exodus"), "non-game type in zh must not retire curated entry");
  assert.ok(!retired.includes("curated:the witcher iv"), "low-signal title must not retire curated entry");

  // Refresh 1 saved retiredCuratedKeys; Refresh 2 no longer sees Phantom Blade Zero in Steam's list.
  const secondRefreshSnapshot = {
    fetchedAt: "2027-01-15T00:00:00Z",
    items: [],
    retiredCuratedKeys: [...new Set([...retired, ...collectRetiredCuratedKeys([], [], CURATED_RELEASES, nowMs)])],
  };
  const projected = projectReleasesSnapshot(secondRefreshSnapshot, Date.parse("2027-01-15T00:00:00Z"));
  assert.equal(projected.items.some((i) => i.titleEn === "Phantom Blade Zero"), false, "retired curated PBZ stays suppressed");
  assert.equal(projected.items.some((i) => i.titleEn === "Judas"), false, "retired curated Judas stays suppressed");
  assert.equal(projected.items.some((i) => i.titleEn === "OD"), true, "non-retired curated OD stays visible");
  assert.equal(projected.items.some((i) => i.titleEn === "Exodus"), true, "non-retired curated Exodus stays visible");
});

test("parseSteamReleaseItems interleaves ZH/EN fairly, avoids empty zh.release shadowing, enforces cross-region type, and paginates recent search", async () => {
  assert.equal(steamSearchUrl("upcoming", "zh", 0), RELEASES_SOURCE.popularComingSoonZh);
  assert.equal(steamSearchUrl("upcoming", "en", 0), RELEASES_SOURCE.popularComingSoonEn);
  assert.equal(steamSearchUrl("recent", "zh", 0), RELEASES_SOURCE.recentReleasesZh);
  assert.equal(steamSearchUrl("recent", "en", 0), RELEASES_SOURCE.recentReleasesEn);

  const nowMs = Date.parse("2026-12-28T00:00:00Z");
  const futureSec = Math.floor(Date.parse("2027-02-10T00:00:00Z") / 1000);
  // 50 ZH-only upcoming games must not starve EN-only upcoming games when interleaving.
  const zhOnlyUpcoming: SteamBrowseReleaseItem[] = Array.from({ length: 50 }, (_, i) => ({
    appid: 70000 + i, type: 0, name: `中文即将发售 ${i}`, is_coming_soon: true,
    release: { is_coming_soon: true, steam_release_date: futureSec },
  }));
  const enOnlyUpcoming: SteamBrowseReleaseItem[] = [
    {
      appid: 79001, type: 0, name: "EN Only Spotlight",
      release: { is_coming_soon: true, steam_release_date: futureSec, custom_release_date_message: "Q1 2027" },
    },
    // Empty zh.release = {} must NOT shadow en.release.is_coming_soon / steam_release_date / custom_release_date_message.
    {
      appid: 79002, type: 0, name: "Shadow Test EN",
      release: { is_coming_soon: true, steam_release_date: futureSec, custom_release_date_message: "Spring 2027" },
    },
    // Cross-region type !== 0 must drop even when the other region reports type === 0.
    { appid: 79003, type: 1, name: "EN Says DLC", is_coming_soon: true, release: { steam_release_date: futureSec } },
    { appid: 79004, type: 0, name: "ZH Says DLC", is_coming_soon: true, release: { steam_release_date: futureSec } },
  ];
  const parsed = parseSteamReleaseItems(
    [
      ...zhOnlyUpcoming,
      { appid: 79002, type: 0, name: "空 release 占位", release: {} },
      { appid: 79003, type: 0, name: "中文误标本体", is_coming_soon: true, release: { steam_release_date: futureSec } },
      { appid: 79004, type: 1, name: "中文标DLC", is_coming_soon: true, release: { steam_release_date: futureSec } },
    ],
    enOnlyUpcoming,
    nowMs,
  );
  assert.ok(parsed.some((i) => i.appid === 79001), "interleaving keeps EN-only game inside 45-item upcoming cap");
  const shadow = parsed.find((i) => i.appid === 79002);
  assert.ok(shadow, "empty zh.release must not shadow en.release.is_coming_soon");
  assert.equal(shadow.comingSoon, true);
  assert.equal(shadow.releaseDate, "2027-02-10");
  assert.equal(shadow.releaseWindow, "Spring 2027");
  assert.equal(parsed.some((i) => i.appid === 79003 || i.appid === 79004), false, "cross-region type !== 0 dropped");

  // collectSteamReleases fetches start=35 when 17 initial recent candidates turn out to be preorders.
  const searchCalls: string[] = [];
  const upcomingIds = Array.from({ length: 45 }, (_, i) => 1000 + i);
  const recentPage0 = Array.from({ length: 35 }, (_, i) => 2000 + i);
  const recentPage1 = Array.from({ length: 35 }, (_, i) => 3000 + i);
  const recentSec = Math.floor(Date.parse("2026-12-22T00:00:00Z") / 1000);
  const preorderSet = new Set(recentPage0.slice(0, 17));
  const collected = await collectSteamReleases({
    signal: new AbortController().signal,
    pauseMs: 0,
    fetchSearchAppids: async (url) => {
      searchCalls.push(url);
      if (url === steamSearchUrl("upcoming", "zh", 0) || url === steamSearchUrl("upcoming", "en", 0)) return upcomingIds;
      if (url === steamSearchUrl("recent", "zh", 0) || url === steamSearchUrl("recent", "en", 0)) return recentPage0;
      if (url === steamSearchUrl("recent", "zh", 35) || url === steamSearchUrl("recent", "en", 35)) return recentPage1;
      return [];
    },
    fetchBrowseItems: async (appids) => appids.map((appid) => {
      if (appid < 2000 || preorderSet.has(appid)) {
        return {
          appid, type: 0, name: `Upcoming ${appid}`, is_coming_soon: true,
          release: { is_coming_soon: true, steam_release_date: futureSec },
        };
      }
      return {
        appid, type: 0, name: `Recent ${appid}`, is_coming_soon: false,
        release: { is_coming_soon: false, steam_release_date: recentSec },
      };
    }),
  }, nowMs);
  assert.ok(searchCalls.includes(steamSearchUrl("recent", "zh", 35)), "must paginate recent ZH search to start=35");
  assert.ok(searchCalls.includes(steamSearchUrl("recent", "en", 35)), "must paginate recent EN search to start=35");
  assert.equal(collected.items.filter((i) => !i.comingSoon).length, RELEASES_SOURCE.maxRecentSteamItems);
});

test("buildGameCatalog keeps pick-bridge isolation persistent, flags pre-truncation ambiguity, rejects conflicting bilingual keys, and isolates distinct Epic products", () => {
  const picks: PickCollectionView[] = [
    {
      slug: "must-play", kind: "editorial", title: "必玩", description: "desc", updatedAt: "2026-12-01",
      items: [
        {
          rank: 1, name: "Elden Ring", zh: "艾尔登法环", note: "n",
          review: { title: "Review", source: "IGN", url: "https://www.ign.com/games/elden-ring", summary: "s" },
        },
        {
          rank: 2, name: "Sekiro", zh: "只狼", note: "n",
          review: { title: "Review", source: "IGN", url: "https://www.ign.com/games/sekiro", summary: "s" },
        },
      ],
    },
  ];
  const bridgeReleases: ReleasesResponse = {
    fetchedAt: "2026-12-28T00:00:00Z",
    total: 1,
    items: [
      {
        slug: "bad-bridge", appid: 999888, title: "艾尔登法环", titleEn: "Sekiro",
        releaseDate: "2027-01-01", comingSoon: true, platforms: ["PC"], source: "steam",
      },
    ],
  };
  // A later single-pick ranking row sharing appid 999888 must NOT pull the isolated entry into Elden Ring.
  const rankingsAfterBridge: RankingsResponse = {
    fetchedAt: "2026-12-28T00:00:00Z",
    groups: [{ key: "core", name: "核心" }],
    genres: [{
      slug: "action", label: "动作", title: "动作榜", group: "core", description: "d",
      sourceUrl: "https://store.steampowered.com/", fetchedAt: "2026-12-28T00:00:00Z",
      items: [
        {
          rank: 1, appid: 999888, title: "艾尔登法环", url: "https://store.steampowered.com/app/999888/",
          isFree: false, finalPrice: 1000, normalPrice: 1000, discountPercent: 0, currency: "CNY",
          reviewLabel: null, percentPositive: null, reviewCount: null, releaseDate: "2027-01-01", image: null,
        },
        // Pre-truncation title ambiguity: #1 and #401+ share "Truncated Twin".
        {
          rank: 1, appid: 880001, title: "Truncated Twin", url: "https://store.steampowered.com/app/880001/",
          isFree: false, finalPrice: 1000, normalPrice: 1000, discountPercent: 0, currency: "CNY",
          reviewLabel: null, percentPositive: null, reviewCount: null, releaseDate: "2026-01-01", image: null,
        },
        ...Array.from({ length: MAX_CATALOG_GAMES }, (_, i) => ({
          rank: 10, appid: 890000 + i, title: `Pad ${i}`, url: `https://store.steampowered.com/app/${890000 + i}/`,
          isFree: false, finalPrice: 1000, normalPrice: 1000, discountPercent: 0, currency: "CNY" as const,
          reviewLabel: null, percentPositive: null, reviewCount: null, releaseDate: "2026-01-01", image: null,
        })),
        {
          rank: 10, appid: 880002, title: "Truncated Twin", url: "https://store.steampowered.com/app/880002/",
          isFree: false, finalPrice: 1000, normalPrice: 1000, discountPercent: 0, currency: "CNY",
          reviewLabel: null, percentPositive: null, reviewCount: null, releaseDate: "2026-01-01", image: null,
        },
      ],
    }],
  };
  const epicOffers: OffersResponse = {
    freeFetchedAt: "2026-12-28T00:00:00Z", pricesFetchedAt: null, priceSince: null,
    lowsFetchedAt: null, steamLowTotal: 0, steam: [], steamLows: [],
    free: [
      {
        store: "epic", storeName: "Epic Games Store", title: "Shared Epic Title",
        url: "https://store.epicgames.com/zh-CN/p/ab", originalPrice: 1000, currency: "CNY",
        startsAt: null, endsAt: "2027-01-05T00:00:00Z", sourceId: "epic",
      },
    ],
    regions: {
      zh: {
        freeFetchedAt: "2026-12-28T00:00:00Z", pricesFetchedAt: null, priceSince: null,
        lowsFetchedAt: null, steamLowTotal: 0, steam: [], steamLows: [],
        free: [{
          store: "epic", storeName: "Epic Games Store", title: "Shared Epic Title",
          url: "https://store.epicgames.com/zh-CN/p/ab", originalPrice: 1000, currency: "CNY",
          startsAt: null, endsAt: "2027-01-05T00:00:00Z", sourceId: "epic",
        }],
      },
      en: {
        freeFetchedAt: "2026-12-28T00:00:00Z", pricesFetchedAt: null, priceSince: null,
        lowsFetchedAt: null, steamLowTotal: 0, steam: [], steamLows: [],
        free: [{
          store: "epic", storeName: "Epic Games Store", title: "Shared Epic Title",
          url: "https://store.epicgames.com/en-US/p/cd", originalPrice: 999, currency: "USD",
          startsAt: null, endsAt: "2027-01-05T00:00:00Z", sourceId: "epic",
        }],
      },
    },
  };

  const catalog = buildGameCatalog({ picks, releases: bridgeReleases, rankings: rankingsAfterBridge, offers: epicOffers });
  assert.equal(catalog.bySlug.get("elden-ring")?.appid, null, "later single-pick ranking row must not merge isolated bridge into pick");
  assert.equal(catalog.bySlug.get("sekiro")?.appid, null);
  assert.equal(catalog.resolveSlug({ title: "Elden Ring", titleEn: "Sekiro" }), undefined, "mutually-exclusive bilingual keys must fail closed");
  assert.equal(catalog.resolveSlug({ title: "Truncated Twin" }), undefined, "pre-truncation title collision stays ambiguous");
  assert.equal(catalog.resolveSlug({ appid: 880001, title: "Truncated Twin" }), "truncated-twin");
  assert.equal(catalog.resolveSlug({ appid: 880002, title: "Truncated Twin" }), undefined);

  const abSlug = catalog.resolveSlug({ url: "https://store.epicgames.com/zh-CN/p/ab", title: "Shared Epic Title" });
  const cdSlug = catalog.resolveSlug({ url: "https://store.epicgames.com/en-US/p/cd", title: "Shared Epic Title" });
  assert.ok(abSlug && cdSlug && abSlug !== cdSlug, "distinct Epic keys /p/ab and /p/cd must not merge");
  assert.equal(catalog.resolveSlug({ title: "Shared Epic Title" }), undefined, "shared Epic title without key is ambiguous");
  assert.equal(catalog.resolveSlug({ url: "https://store.epicgames.com/en-US/p/other", title: "Shared Epic Title" }), undefined);
});

test("extractPriceHistoryForRegion avoids stamping fetchedAt on failed retained rows or steamHistory and buckets by Beijing date", () => {
  const history = extractPriceHistoryForRegion(
    { appid: 1245620, steamLow: null, regions: undefined },
    {
      freeFetchedAt: null,
      pricesFetchedAt: "2026-12-28T10:00:00Z",
      priceSince: "2026-11-01",
      free: [],
      steam: [
        {
          appid: 1245620, title: "Elden Ring", url: "https://store.steampowered.com/app/1245620/",
          currency: "CNY", normalPrice: 29800, finalPrice: 17880, discountPercent: 40,
          trackedLow: 17880, trackedLowAt: "2026-12-27T17:00:00Z", // Beijing 2026-12-28 01:00
        },
      ],
      steamHistory: [
        {
          appid: 1245620, title: "Elden Ring", url: "https://store.steampowered.com/app/1245620/",
          currency: "CNY", normalPrice: 29800, finalPrice: 9900, discountPercent: 67,
          trackedLow: 19800, trackedLowAt: "2026-12-27T10:00:00Z", // Beijing 2026-12-27 18:00
          historicalLow: {
            source: "itad", country: "CN", currency: "CNY", shop: "Steam",
            itadId: "018d937f-21e1-728e-86d7-9acb3c59f2bb", price: 14900,
            at: "2026-11-01T00:00:00Z", checkedAt: "2026-12-28T00:00:00Z",
            url: "https://isthereanydeal.com/game/elden-ring/", coverageSince: null,
          },
        },
      ],
    },
    "zh",
  );
  // 2026-11-01 (historicalLow), 2026-12-27 (Beijing day from history trackedLowAt), 2026-12-28 (latest: fetchedAt 10:00Z beats 17:00Z/01:00+08).
  // Old history finalPrice (9900) must NEVER be stamped with pricesFetchedAt (2026-12-28T10:00:00Z).
  assert.deepEqual(history.map((p) => p.price), [14900, 19800, 17880]);
  assert.equal(history.some((p) => p.price === 9900), false, "steamHistory finalPrice is not stamped with current pricesFetchedAt");

  // Failed retained row must NOT get stamped with current pricesFetchedAt, while preserving timestamped lows.
  const failedHistory = extractPriceHistoryForRegion(
    { appid: 1245620, steamLow: null, regions: undefined },
    {
      freeFetchedAt: null,
      pricesFetchedAt: "2026-12-28T10:00:00Z",
      priceSince: "2026-11-01",
      free: [],
      pricesStatus: {
        at: "2026-12-28T10:00:00Z",
        status: "partial",
        read: 0,
        delisted: 0,
        kept: 1,
        failed: [{ appid: 1245620, error: "timeout" }],
      },
      steam: [
        {
          appid: 1245620, title: "Elden Ring", url: "https://store.steampowered.com/app/1245620/",
          currency: "CNY", normalPrice: 29800, finalPrice: 11111, discountPercent: 63,
          trackedLow: 17880, trackedLowAt: "2026-12-20T00:00:00Z",
          historicalLow: {
            source: "itad", country: "CN", currency: "CNY", shop: "Steam",
            itadId: "018d937f-21e1-728e-86d7-9acb3c59f2bb", price: 14900,
            at: "2026-11-01T00:00:00Z", checkedAt: "2026-12-20T00:00:00Z",
            url: "https://isthereanydeal.com/game/elden-ring/", coverageSince: null,
          },
        },
      ],
    },
    "zh",
  );
  assert.deepEqual(failedHistory.map((p) => p.price), [14900, 17880]);
  assert.equal(failedHistory.some((p) => p.price === 11111), false, "failed retained row finalPrice must not receive fetchedAt");

  // Back-to-full-price history (only steamHistory remains) still yields valid points so priceHistoryCurrency can drive rendering.
  const fullPriceHistory = extractPriceHistoryForRegion(
    { appid: 1245620, steamLow: null, regions: undefined },
    {
      freeFetchedAt: null,
      pricesFetchedAt: "2026-12-28T10:00:00Z",
      priceSince: "2026-11-01",
      free: [],
      steam: [],
      steamHistory: [
        {
          appid: 1245620, title: "Elden Ring", url: "https://store.steampowered.com/app/1245620/",
          currency: "CNY", normalPrice: 29800, finalPrice: 29800, discountPercent: 0,
          trackedLow: 17880, trackedLowAt: "2026-12-20T00:00:00Z",
          historicalLow: {
            source: "itad", country: "CN", currency: "CNY", shop: "Steam",
            itadId: "018d937f-21e1-728e-86d7-9acb3c59f2bb", price: 14900,
            at: "2026-11-01T00:00:00Z", checkedAt: "2026-12-20T00:00:00Z",
            url: "https://isthereanydeal.com/game/elden-ring/", coverageSince: null,
          },
        },
      ],
    },
    "zh",
  );
  assert.deepEqual(fullPriceHistory.map((p) => p.price), [14900, 17880]);

  const patterns = expandedGameSearchPatterns({ title: "傳說對決", titleEn: "Arena of Valor" });
  assert.ok(patterns.includes("%传说对决%"), "Traditional search term is simplified");
  assert.ok(patterns.includes("%傳說對決%"), "original Traditional term differing from simplified is retained");
});

test("strict curated retirement guards missing/conflicted comingSoon, Remastered titles, appid-scoped matching, and legacy migration", () => {
  const nowMs = Date.parse("2026-12-28T00:00:00Z"); // Beijing 2026-12-28
  const pastSec = Math.floor(Date.parse("2026-12-01T00:00:00Z") / 1000);
  const todaySec = Math.floor(Date.parse("2026-12-28T00:00:00Z") / 1000);

  assert.notEqual(strictReleaseTitleKey("Judas Remastered"), strictReleaseTitleKey("Judas"));
  assert.equal(strictReleaseTitleKey("Judas™"), "judas");
  assert.equal(curatedIdentityKey({ appid: 42, title: "Demo", titleEn: "Demo" }), "appid:42");
  assert.equal(curatedIdentityKey({ appid: null, title: "犹大", titleEn: "Judas" }), "curated:judas");

  const customCurated = [
    { appid: null, title: "犹大", titleEn: "Judas", releaseDate: null, releaseWindow: "TBA", comingSoon: true, platforms: ["PC"], source: "curated" as const },
    { appid: null, title: "缺失标记", titleEn: "Missing Flag", releaseDate: null, releaseWindow: "TBA", comingSoon: true, platforms: ["PC"], source: "curated" as const },
    { appid: null, title: "显式未发售", titleEn: "Explicit True", releaseDate: null, releaseWindow: "TBA", comingSoon: true, platforms: ["PC"], source: "curated" as const },
    { appid: null, title: "双区冲突", titleEn: "Region Conflict", releaseDate: null, releaseWindow: "TBA", comingSoon: true, platforms: ["PC"], source: "curated" as const },
    { appid: 777, title: "绑定AppID", titleEn: "Bound App", releaseDate: null, releaseWindow: "TBA", comingSoon: true, platforms: ["PC"], source: "curated" as const },
  ];

  const zhItems: SteamBrowseReleaseItem[] = [
    // Remastered edition must NOT retire base "Judas".
    { appid: 1, type: 0, name: "Judas Remastered", is_coming_soon: false, release: { steam_release_date: pastSec } },
    // Missing is_coming_soon in both regions must NOT retire even when releaseDate is in the past.
    { appid: 2, type: 0, name: "Missing Flag", release: { steam_release_date: pastSec } },
    // Explicit is_coming_soon: true must NOT retire even when releaseDate is in the past.
    { appid: 3, type: 0, name: "Explicit True", is_coming_soon: true, release: { steam_release_date: pastSec } },
    // Region conflict (zh false vs en true) must NOT retire.
    { appid: 4, type: 0, name: "Region Conflict", is_coming_soon: false, release: { steam_release_date: pastSec } },
    // Title matches "Bound App" but different appid must NOT retire curated entry with appid: 777.
    { appid: 778, type: 0, name: "Bound App", is_coming_soon: false, release: { steam_release_date: todaySec } },
  ];
  const enItems: SteamBrowseReleaseItem[] = [
    { appid: 1, type: 0, name: "Judas Remastered", is_coming_soon: false, release: { steam_release_date: pastSec } },
    { appid: 2, type: 0, name: "Missing Flag", release: { steam_release_date: pastSec } },
    { appid: 3, type: 0, name: "Explicit True", release: { steam_release_date: pastSec } },
    { appid: 4, type: 0, name: "Region Conflict", is_coming_soon: true, release: { steam_release_date: pastSec } },
    { appid: 778, type: 0, name: "Bound App", is_coming_soon: false, release: { steam_release_date: todaySec } },
  ];

  assert.deepEqual(collectRetiredCuratedKeys(zhItems, enItems, customCurated, nowMs), []);

  // Matching appid + unambiguous released flag retires by appid:<id>.
  assert.deepEqual(
    collectRetiredCuratedKeys(
      [{ appid: 777, type: 0, name: "Renamed", is_coming_soon: false, release: { steam_release_date: todaySec } }],
      [],
      customCurated,
      nowMs,
    ),
    ["appid:777"],
  );

  // mergeReleases skips by raw legacy title key ONLY when curated.appid is absent.
  const mergedWithRawKey = mergeReleases([], customCurated, nowMs, new Set(["judas", "bound app"]));
  assert.equal(mergedWithRawKey.some((i) => i.titleEn === "Judas"), false);
  assert.equal(mergedWithRawKey.some((i) => i.titleEn === "Bound App"), true);

  // Legacy migration from snapshot lacking retiredCuratedKeys.
  const legacyItems = [
    { appid: 4115450, title: "影之刃零", titleEn: "Phantom Blade Zero", releaseDate: "2026-10-29", comingSoon: false, platforms: ["PC"], source: "steam" as const },
    { appid: 9001, title: "Judas Remastered", titleEn: "Judas Remastered", releaseDate: "2026-12-01", comingSoon: false, platforms: ["PC"], source: "steam" as const },
    { appid: 9002, title: "OD", titleEn: "OD", releaseDate: "2026-12-01", comingSoon: true, platforms: ["PC"], source: "steam" as const },
    { appid: 777, title: "Bound App", titleEn: "Bound App", releaseDate: "2026-12-28", comingSoon: false, platforms: ["PC"], source: "steam" as const },
  ];
  assert.deepEqual(
    collectRetiredFromStoredItems(legacyItems, [...CURATED_RELEASES, ...customCurated], nowMs),
    ["appid:777", "curated:phantom blade zero"],
  );
  const mergedKeys = mergeRetiredCuratedKeys(
    { fetchedAt: "2026-12-20T00:00:00Z", items: legacyItems },
    [{ appid: 910001, type: 0, name: "Judas", is_coming_soon: false, release: { steam_release_date: todaySec } }],
    [],
    [...CURATED_RELEASES, ...customCurated],
    nowMs,
  );
  assert.deepEqual(mergedKeys, ["appid:777", "curated:judas", "curated:phantom blade zero"]);
  // When retiredCuratedKeys already exists (even if empty), migration does not run again.
  assert.deepEqual(
    mergeRetiredCuratedKeys(
      { fetchedAt: "2026-12-20T00:00:00Z", items: legacyItems, retiredCuratedKeys: [] },
      [],
      [],
      [...CURATED_RELEASES, ...customCurated],
      nowMs,
    ),
    [],
  );
});

test("collectSteamReleases tracks exhausted search pages and preserves initial batch on backfill failures", async () => {
  const nowMs = Date.parse("2026-12-28T00:00:00Z");
  const futureSec = Math.floor(Date.parse("2027-02-10T00:00:00Z") / 1000);
  const recentSec = Math.floor(Date.parse("2026-12-22T00:00:00Z") / 1000);

  // 1. Exhausted flag prevents paging to start=70 on round 1 when start=35 returns empty arrays.
  const searchCalls: string[] = [];
  const upcomingIds = Array.from({ length: 46 }, (_, i) => 1000 + i);
  const recentIds = Array.from({ length: 25 }, (_, i) => 2000 + i);
  const exhaustedResult = await collectSteamReleases({
    signal: new AbortController().signal,
    pauseMs: 0,
    fetchSearchAppids: async (url) => {
      searchCalls.push(url);
      if (url === steamSearchUrl("upcoming", "zh", 0) || url === steamSearchUrl("upcoming", "en", 0)) return upcomingIds;
      if (url === steamSearchUrl("recent", "zh", 0) || url === steamSearchUrl("recent", "en", 0)) return recentIds;
      return [];
    },
    fetchBrowseItems: async (appids) => appids.map((appid) => {
      if (appid === 1000 || (appid >= 2000 && appid < 2005)) {
        return { appid, type: 0, name: `Blocked ${appid}`, content_descriptorids: [3], is_coming_soon: appid < 2000 };
      }
      const upcoming = appid < 2000;
      return {
        appid, type: 0, name: `Game ${appid}`, is_coming_soon: upcoming,
        release: { is_coming_soon: upcoming, steam_release_date: upcoming ? futureSec : recentSec },
      };
    }),
  }, nowMs);
  assert.ok(searchCalls.includes(steamSearchUrl("recent", "zh", 35)));
  assert.equal(searchCalls.some((u) => u.includes("start=70")), false, "exhausted recent search must never page to start=70");
  assert.equal(exhaustedResult.items.filter((i) => i.comingSoon).length, 45, "pooled upcoming item 1045 fills cap without extra search");
  assert.equal(exhaustedResult.items.filter((i) => !i.comingSoon).length, 20);

  // 2. Transient error during optional backfill search page keeps the initial valid batch.
  const searchErrResult = await collectSteamReleases({
    signal: new AbortController().signal,
    pauseMs: 0,
    fetchSearchAppids: async (url) => {
      if (url === steamSearchUrl("upcoming", "zh", 0) || url === steamSearchUrl("upcoming", "en", 0)) return upcomingIds.slice(0, 45);
      if (url === steamSearchUrl("recent", "zh", 0) || url === steamSearchUrl("recent", "en", 0)) return recentIds;
      throw new Error("backfill search timeout");
    },
    fetchBrowseItems: async (appids) => appids.map((appid) => {
      if (appid >= 2000 && appid < 2005) {
        return { appid, type: 0, name: `Blocked ${appid}`, content_descriptorids: [3], is_coming_soon: false };
      }
      const upcoming = appid < 2000;
      return {
        appid, type: 0, name: `Game ${appid}`, is_coming_soon: upcoming,
        release: { is_coming_soon: upcoming, steam_release_date: upcoming ? futureSec : recentSec },
      };
    }),
  }, nowMs);
  assert.equal(searchErrResult.items.filter((i) => i.comingSoon).length, 45);
  assert.equal(searchErrResult.items.filter((i) => !i.comingSoon).length, 20);

  // 3. Transient error during optional backfill browse fetch keeps the initial valid batch.
  const browseErrResult = await collectSteamReleases({
    signal: new AbortController().signal,
    pauseMs: 0,
    fetchSearchAppids: async (url) => {
      if (url === steamSearchUrl("upcoming", "zh", 0) || url === steamSearchUrl("upcoming", "en", 0)) return upcomingIds.slice(0, 45);
      if (url === steamSearchUrl("recent", "zh", 0) || url === steamSearchUrl("recent", "en", 0)) return [...recentIds, 2025];
      return [];
    },
    fetchBrowseItems: async (appids) => {
      if (appids.includes(2025)) throw new Error("backfill browse timeout");
      return appids.map((appid) => {
        if (appid >= 2000 && appid < 2005) {
          return { appid, type: 0, name: `Blocked ${appid}`, content_descriptorids: [3], is_coming_soon: false };
        }
        const upcoming = appid < 2000;
        return {
          appid, type: 0, name: `Game ${appid}`, is_coming_soon: upcoming,
          release: { is_coming_soon: upcoming, steam_release_date: upcoming ? futureSec : recentSec },
        };
      });
    },
  }, nowMs);
  assert.equal(browseErrResult.items.filter((i) => i.comingSoon).length, 45);
  assert.equal(browseErrResult.items.filter((i) => !i.comingSoon).length, 20);
});

test("buildGameCatalog isolates pre-existing un-picked appid 99 on multi-pick conflict and cross-checks strong IDs in resolveSlug", () => {
  const picks: PickCollectionView[] = [
    {
      slug: "must-play", kind: "editorial", title: "必玩", description: "desc", updatedAt: "2026-12-01",
      items: [
        {
          rank: 1, name: "Elden Ring", zh: "艾尔登法环", note: "n",
          review: { title: "Review", source: "IGN", url: "https://www.ign.com/games/elden-ring", summary: "s" },
        },
        {
          rank: 2, name: "Sekiro", zh: "只狼", note: "n",
          review: { title: "Review", source: "IGN", url: "https://www.ign.com/games/sekiro", summary: "s" },
        },
      ],
    },
  ];
  const offers: OffersResponse = {
    freeFetchedAt: "2026-12-28T00:00:00Z", pricesFetchedAt: null, priceSince: null,
    lowsFetchedAt: null, steamLowTotal: 0, steam: [], steamLows: [],
    free: [
      {
        store: "steam", storeName: "Steam", title: "Preexisting Unpicked",
        url: "https://store.steampowered.com/app/99/", originalPrice: 1000, currency: "CNY",
        startsAt: null, endsAt: "2027-01-05T00:00:00Z", sourceId: "steam",
      },
      {
        store: "epic", storeName: "Epic Games Store", title: "Epic Alpha",
        url: "https://store.epicgames.com/zh-CN/p/epic-alpha", originalPrice: 1000, currency: "CNY",
        startsAt: null, endsAt: "2027-01-05T00:00:00Z", sourceId: "epic",
      },
    ],
  };
  const releases: ReleasesResponse = {
    fetchedAt: "2026-12-28T00:00:00Z", total: 1,
    items: [{
      slug: "conflict-99", appid: 99, title: "艾尔登法环", titleEn: "Sekiro",
      releaseDate: "2027-01-01", comingSoon: true, platforms: ["PC"], source: "steam",
    }],
  };
  const rankings: RankingsResponse = {
    fetchedAt: "2026-12-28T00:00:00Z", groups: [{ key: "core", name: "核心" }],
    genres: [{
      slug: "action", label: "动作", title: "动作榜", group: "core", description: "d",
      sourceUrl: "https://store.steampowered.com/", fetchedAt: "2026-12-28T00:00:00Z",
      items: [{
        rank: 1, appid: 99, title: "艾尔登法环", url: "https://store.steampowered.com/app/99/",
        isFree: false, finalPrice: 1000, normalPrice: 1000, discountPercent: 0, currency: "CNY",
        reviewLabel: null, percentPositive: null, reviewCount: null, releaseDate: "2027-01-01", image: null,
      }],
    }],
  };

  const catalog = buildGameCatalog({ picks, offers, releases, rankings });
  assert.equal(catalog.bySlug.get("elden-ring")?.appid, null, "un-picked appid 99 must not absorb Elden Ring");
  assert.equal(catalog.bySlug.get("sekiro")?.appid, null, "un-picked appid 99 must not absorb Sekiro");
  assert.equal(catalog.byAppid.get(99), "preexisting-unpicked", "pre-existing un-picked appid 99 stays isolated");
  assert.equal(catalog.resolveSlug({ title: "Elden Ring" }), "elden-ring");
  assert.equal(catalog.resolveSlug({ title: "Sekiro" }), "sekiro");

  // Strong-ID cross-checks in resolveSlug.
  assert.equal(
    catalog.resolveSlug({ appid: 99, url: "https://store.steampowered.com/app/100/" }),
    undefined,
    "mismatched explicit appid vs URL appid must fail closed",
  );
  assert.equal(
    catalog.resolveSlug({ appid: 99, url: "https://store.epicgames.com/zh-CN/p/epic-alpha" }),
    undefined,
    "mismatched appidHit vs epicHit must fail closed",
  );
  assert.equal(
    catalog.resolveSlug({ appid: 99, url: "https://store.epicgames.com/zh-CN/p/unknown-epic" }),
    "preexisting-unpicked",
    "appidHit without stored epicKey still resolves when epicKey is unknown",
  );
  assert.equal(
    catalog.resolveSlug({ appid: 123456, url: "https://store.epicgames.com/zh-CN/p/epic-alpha" }),
    "epic-alpha",
    "epicHit without stored appid still resolves when appid is unknown",
  );
});

test("compatibleStoreUrl, nextFreebieTransitionMs, normalizeGameSearchText, and refined low-signal regexes", () => {
  // Epic locale guard.
  assert.equal(compatibleStoreUrl("https://store.epicgames.com/zh/p/aa", "en"), null);
  assert.equal(compatibleStoreUrl("https://store.epicgames.com/sub/zh-CN/p/aa", "en"), null);
  assert.equal(compatibleStoreUrl("https://store.epicgames.com/zh-Hans-CN/p/aa", "en"), null);
  assert.equal(compatibleStoreUrl("https://store.epicgames.com/en/p/aa", "zh"), null);
  assert.equal(compatibleStoreUrl("https://store.epicgames.com/en-US/p/aa", "zh"), null);
  assert.equal(compatibleStoreUrl("https://store.epicgames.com/p/aa", "en"), "https://store.epicgames.com/p/aa");
  assert.equal(compatibleStoreUrl("https://store.epicgames.com/p/aa", "zh"), "https://store.epicgames.com/p/aa");
  assert.equal(compatibleStoreUrl("https://store.steampowered.com/app/123/", "en"), "https://store.steampowered.com/app/123/");

  // Multi-batch freebie transition scheduling.
  const t0 = Date.parse("2026-12-28T12:00:00Z");
  const t1Iso = "2026-12-28T12:00:01Z";
  const t2Iso = "2026-12-28T12:00:02Z";
  const first = nextFreebieTransitionMs([null, "invalid", "2026-12-28T11:59:59Z", t2Iso, t1Iso], t0);
  assert.equal(first, t0 + 1000);
  const second = nextFreebieTransitionMs([t2Iso, t1Iso], first!);
  assert.equal(second, t0 + 2000);
  assert.equal(nextFreebieTransitionMs([t2Iso, t1Iso], second!), null);
  assert.equal(nextFreebieTransitionMs([t1Iso], Number.NaN), null);

  // Search text normalization parity with pool.ts / static.js.
  assert.equal(normalizeGameSearchText("多模态RAG"), "多模态 rag");
  assert.equal(normalizeGameSearchText("RAG多模态"), "rag 多模态");
  assert.equal(normalizeGameSearchText("ＡＢＣ 10月"), "abc 10月");

  // Refined low-signal title regex (#15).
  for (const drop of ["Foo（Demo）", "Foo Demo (English)", "某作 游戏体验版", "某作 遊戲試玩版", "Foo-Demo", "Foo-OST", "Foo: Soundtrack", "Foo Play Test"]) {
    assert.equal(isLowSignalReleaseTitle(drop, drop), true, `must filter ${drop}`);
  }
  for (const keep of ["Foo-Demo-Day", "DLC Quest", "Foo：DLC Quest", "试玩具", "Frostpunk", "GHOST", "DemoMan"]) {
    assert.equal(isLowSignalReleaseTitle(keep, keep), false, `must not filter ${keep}`);
  }
});
