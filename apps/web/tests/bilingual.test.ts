import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import * as cheerio from "cheerio";
import { chromium, expect, type Browser } from "@playwright/test";
import { FIXTURE_AT as at, fakeApi, feedItem, itemDetail, startWebServer, visit, type WebServer } from "./web-server.ts";

const zhCard = {
  key: "cn-news-1",
  anchorAt: at,
  group: null,
  item: {
    ...feedItem({ id: "cn-news-1", title: "国产新作公布实机演示" }),
    titleEn: "New Studio Reveals Gameplay Trailer",
    summary: "这是中文AI导读摘要。",
    summaryEn: "This is the English editorial summary.",
    reason: "关注国产单机重要节点。",
    reasonEn: "Key milestone for an upcoming single-player release.",
    source: { name: "游民星空" },
    sourceLanguage: "zh" as const,
    tags: ["动作游戏", "独立游戏"],
  },
};

const detail = {
  ...itemDetail({ id: "cn-news-1", title: "国产新作公布实机演示" }),
  titleEn: "New Studio Reveals Gameplay Trailer",
  summary: "这是中文AI导读摘要。",
  summaryEn: "This is the English editorial summary.",
  reason: "关注国产单机重要节点。",
  reasonEn: "Key milestone for an upcoming single-player release.",
  source: { name: "游民星空" },
  sourceLanguage: "zh" as const,
  tags: ["动作游戏", "独立游戏"],
};

const samplePick = {
  slug: "tga-game-of-the-year",
  kind: "tga" as const,
  label: "TGA 年度",
  labelEn: "TGA GOTY",
  title: "历年 TGA 年度游戏必玩推荐",
  titleEn: "TGA Game of the Year Must-Play Archive",
  description: "中文精选介绍。",
  descriptionEn: "Curated archive of Game of the Year winners.",
  updatedAt: "2026-12-06",
  years: [
    {
      year: 2025,
      winner: "Clair Obscur: Expedition 33",
      winnerZh: "光与影：33号远征队",
      winnerImage: null,
      review: {
        title: "光与影深度评测",
        titleEn: "Clair Obscur In-Depth Review",
        source: "游民星空",
        sourceEn: "Gamersky",
        url: "https://review.example/clair-obscur",
        summary: "扎实回合制战斗与出色美术呈现。",
        summaryEn: "Tight turn-based combat paired with striking art direction.",
        zhSource: true,
      },
      nominees: [{ name: "Death Stranding 2: On the Beach", zh: "死亡搁浅2：冥滩之上", image: null }],
    },
  ],
};

const offersRegionEn = {
  freeFetchedAt: at,
  pricesFetchedAt: at,
  priceSince: "2026-11-01",
  free: [
    {
      store: "epic" as const,
      storeName: "Epic Games Store",
      title: "US Free Giveaway",
      url: "https://store.example/us-free",
      originalPrice: 1999,
      currency: "USD" as const,
      startsAt: null,
      endsAt: "2099-12-31T16:00:00.000Z",
      image: null,
    },
  ],
  steam: [],
  steamLows: [
    {
      appid: 620,
      title: "Portal 2",
      url: "https://store.steampowered.com/app/620/",
      currency: "USD" as const,
      normalPrice: 999,
      finalPrice: 199,
      discountPercent: 80,
      lowPrice: 199,
      lowAt: "2019-06-26T03:09:50+02:00",
      checkedAt: at,
      itadId: "018d937f-21e1-728e-86d7-9acb3c59f2bb",
      itadUrl: "https://isthereanydeal.com/game/portal-2/",
      image: null,
    },
  ],
};

const offersRegionZh = {
  freeFetchedAt: at,
  pricesFetchedAt: at,
  priceSince: "2026-11-01",
  free: [
    {
      store: "epic" as const,
      storeName: "Epic Games Store",
      title: "国区本周喜加一",
      url: "https://store.example/cn-free",
      originalPrice: 6800,
      currency: "CNY" as const,
      startsAt: null,
      endsAt: "2099-12-31T16:00:00.000Z",
      image: null,
    },
  ],
  steam: [],
  steamLows: [
    {
      appid: 620,
      title: "传送门 2",
      url: "https://store.steampowered.com/app/620/",
      currency: "CNY" as const,
      normalPrice: 4500,
      finalPrice: 900,
      discountPercent: 80,
      lowPrice: 900,
      lowAt: "2019-06-26T03:09:50+02:00",
      checkedAt: at,
      itadId: "018d937f-21e1-728e-86d7-9acb3c59f2bb",
      itadUrl: "https://isthereanydeal.com/game/portal-2/",
      image: null,
    },
  ],
};

const rankingsData = {
  fetchedAt: at,
  groups: [{ key: "core", name: "核心类型", nameEn: "Core Genres" }],
  genres: [
    {
      slug: "action",
      label: "动作",
      labelEn: "Action",
      title: "动作游戏热度榜",
      titleEn: "Action Games Top 10",
      group: "core",
      description: "动作游戏热门排行",
      descriptionEn: "Top action games on Steam.",
      sourceUrl: "https://store.steampowered.com/category/action/",
      fetchedAt: at,
      items: [
        {
          rank: 1,
          appid: 1771300,
          title: "天国：拯救2",
          url: "https://store.steampowered.com/app/1771300/",
          isFree: false,
          finalPrice: 7524,
          normalPrice: 22800,
          discountPercent: 67,
          currency: "CNY" as const,
          reviewLabel: "特别好评",
          percentPositive: 92,
          reviewCount: 31780,
          releaseDate: "2025-02-04",
          image: null,
        },
      ],
      itemsByLang: {
        en: [
          {
            rank: 1,
            appid: 1771300,
            title: "Kingdom Come: Deliverance II",
            url: "https://store.steampowered.com/app/1771300/",
            isFree: false,
            finalPrice: 1979,
            normalPrice: 5999,
            discountPercent: 67,
            currency: "USD" as const,
            reviewLabel: "Very Positive",
            percentPositive: 92,
            reviewCount: 31780,
            releaseDate: "2025-02-04",
            image: null,
          },
        ],
        zh: [
          {
            rank: 1,
            appid: 1771300,
            title: "天国：拯救2",
            url: "https://store.steampowered.com/app/1771300/",
            isFree: false,
            finalPrice: 7524,
            normalPrice: 22800,
            discountPercent: 67,
            currency: "CNY" as const,
            reviewLabel: "特别好评",
            percentPositive: 92,
            reviewCount: 31780,
            releaseDate: "2025-02-04",
            image: null,
          },
        ],
      },
    },
  ],
};

const api = fakeApi((url) => {
  const path = url.pathname;
  if (path === "/api/site/timeline") {
    return { filters: { channel: "all", category: null, tag: null }, cards: [zhCard], nextCursor: null, hot: null, dayCounts: { "2026-10-04": 1 } };
  }
  if (path === "/api/site/topics") return { groups: [], topics: [] };
  if (path === "/api/site/hot") return { computedAt: at, windowHours: 48, entries: [] };
  if (path === "/api/site/picks") return { picks: [samplePick] };
  if (path === "/api/site/picks/tga-game-of-the-year") return { pick: samplePick };
  if (path === "/api/site/offers") return { ...offersRegionZh, regions: { en: offersRegionEn, zh: offersRegionZh } };
  if (path === "/api/site/rankings") return rankingsData;
  if (path === "/api/site/items/cn-news-1") return detail;
});

let web: WebServer;
let chrome: Browser;

before(async () => {
  web = await startWebServer(api);
  chrome = await chromium.launch({ channel: "chromium" });
});

after(async () => {
  await chrome?.close();
  await web?.stop();
});

test("SSR renders English by default and Chinese for ?lang=zh, keeping canonical clean and advertising dual RSS", async () => {
  const enRes = await fetch(`${web.origin}/`);
  assert.equal(enRes.status, 200);
  const $en = cheerio.load(await enRes.text());
  assert.equal($en("html").attr("lang"), "en");
  assert.equal($en("html").attr("data-lang"), "en");
  assert.equal($en("link[rel=canonical]").attr("href"), `${web.origin}/`);
  assert.equal($en('meta[property="og:locale"]').attr("content"), "en_US");
  const rssHrefs = $en('link[rel="alternate"][type="application/rss+xml"]').toArray().map((el) => $en(el).attr("href"));
  assert.ok(rssHrefs.includes("/feed.xml"), "default EN RSS is advertised");
  assert.ok(rssHrefs.includes("/feed/zh.xml"), "ZH RSS is also advertised");
  assert.ok($en("body").text().includes("New Studio Reveals Gameplay Trailer"));
  assert.ok($en("body").text().includes("CN source"));

  const zhRes = await fetch(`${web.origin}/?lang=zh`);
  assert.equal(zhRes.status, 200);
  const $zh = cheerio.load(await zhRes.text());
  assert.equal($zh("html").attr("lang"), "zh-CN");
  assert.equal($zh("html").attr("data-lang"), "zh");
  assert.equal($zh("link[rel=canonical]").attr("href"), `${web.origin}/`, "canonical must strip ?lang=zh");
  assert.equal($zh('meta[property="og:locale"]').attr("content"), "zh_CN");
  assert.ok($zh("body").text().includes("国产新作公布实机演示"));
  assert.ok(!$zh("body").text().includes("CN source"));
});

test("LanguageSwitch toggles EN <-> ZH across desktop, tablet rail, and mobile, persists across reloads, and fits all viewports without overflow", async () => {
  // 1. Desktop (1440px): pill switch in sidebar, CN source badge, dual-region picks/freebies/rankings, persistence
  const desktopCtx = await chrome.newContext({ viewport: { width: 1440, height: 900 } });
  const desktop = await desktopCtx.newPage();
  try {
    await visit(desktop, `${web.origin}/`);
    await expect(desktop.locator("html")).toHaveAttribute("lang", "en");
    await expect(desktop.locator("html")).toHaveAttribute("data-lang", "en");
    for (const label of ["Featured", "All News", "Hot", "Daily", "Rankings", "Game Picks", "Freebies", "Topics", "Saved"]) {
      await expect(desktop.locator('aside nav[aria-label="Primary navigation"]').getByRole("link", { name: label, exact: true })).toBeVisible();
    }
    await expect(desktop.getByText("CN source", { exact: true }).first()).toBeVisible();
    await expect(desktop.getByRole("link", { name: "New Studio Reveals Gameplay Trailer" })).toBeVisible();

    // Switch to 中文 via visible sidebar pill
    const pill = desktop.locator('aside [data-lang-switch="pill"]').filter({ visible: true }).first();
    await pill.getByRole("radio", { name: "中文", exact: true }).click();
    await expect(desktop.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(desktop.locator("html")).toHaveAttribute("data-lang", "zh");
    assert.equal(await desktop.evaluate(() => localStorage.getItem("gamesnews-lang")), "zh");
    for (const label of ["精选", "全部游戏动态", "热点榜", "游戏日报", "排行榜", "游戏推荐", "喜加一", "主题", "收藏"]) {
      await expect(desktop.locator('aside nav[aria-label="主导航"]').getByRole("link", { name: label, exact: true })).toBeVisible();
    }
    await expect(desktop.getByText("CN source", { exact: true })).toHaveCount(0);
    await expect(desktop.getByRole("link", { name: "国产新作公布实机演示" })).toBeVisible();

    // Reload preserves ZH preference
    await desktop.reload();
    await expect(desktop.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(desktop.getByRole("link", { name: "国产新作公布实机演示" })).toBeVisible();

    // Dual-region discovery pages reflect active language cleanly
    await visit(desktop, `${web.origin}/freebies`);
    await expect(desktop.getByText("国区本周喜加一")).toBeVisible();
    await desktop.locator('aside [data-lang-switch="pill"]').filter({ visible: true }).first().getByRole("radio", { name: "English", exact: true }).click();
    await expect(desktop.getByText("US Free Giveaway")).toBeVisible();
    await visit(desktop, `${web.origin}/rankings`);
    await expect(desktop.getByRole("link", { name: "Kingdom Come: Deliverance II" })).toBeVisible();
    await visit(desktop, `${web.origin}/picks`);
    await expect(desktop.getByRole("heading", { name: "Clair Obscur: Expedition 33" })).toBeVisible();
    await expect(desktop.getByText("(ZH)", { exact: true })).toBeVisible();
  } finally {
    await desktopCtx.close();
  }

  // 2. ?lang=zh clean removal when user toggles back to EN
  const queryCtx = await chrome.newContext({ viewport: { width: 1440, height: 900 } });
  const queryPage = await queryCtx.newPage();
  try {
    await visit(queryPage, `${web.origin}/?lang=zh`);
    await expect(queryPage.locator("html")).toHaveAttribute("lang", "zh-CN");
    const pill = queryPage.locator('aside [data-lang-switch="pill"]').filter({ visible: true }).first();
    await pill.getByRole("radio", { name: "English", exact: true }).click();
    await expect(queryPage.locator("html")).toHaveAttribute("lang", "en");
    assert.equal(await queryPage.evaluate(() => new URLSearchParams(location.search).has("lang")), false);
    assert.equal(await queryPage.evaluate(() => localStorage.getItem("gamesnews-lang")), "en");
    await queryPage.reload();
    await expect(queryPage.locator("html")).toHaveAttribute("lang", "en");
  } finally {
    await queryCtx.close();
  }

  // 3. Tablet Rail (820px): compact LanguageSwitch in rail toggles en <-> zh
  const railCtx = await chrome.newContext({ viewport: { width: 820, height: 900 } });
  const rail = await railCtx.newPage();
  try {
    await visit(rail, `${web.origin}/`);
    const railToggle = rail.locator('[data-lang-switch="compact"]').filter({ visible: true }).first();
    await expect(railToggle).toHaveText("EN");
    await railToggle.click();
    await expect(railToggle).toHaveText("中");
    await expect(rail.locator("html")).toHaveAttribute("lang", "zh-CN");
    await railToggle.click();
    await expect(railToggle).toHaveText("EN");
    await expect(rail.locator("html")).toHaveAttribute("lang", "en");
  } finally {
    await railCtx.close();
  }

  // 4. Mobile (390px): compact FeedBar toggle AND /more LanguageSwitch row
  const phoneCtx = await chrome.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
  const phone = await phoneCtx.newPage();
  try {
    await visit(phone, `${web.origin}/`);
    const feedToggle = phone.locator('header [data-lang-switch="compact"]').filter({ visible: true }).first();
    await expect(feedToggle).toHaveText("EN");
    await feedToggle.click();
    await expect(feedToggle).toHaveText("中");
    await expect(phone.locator("html")).toHaveAttribute("lang", "zh-CN");

    await visit(phone, `${web.origin}/more`);
    await expect(phone.getByText("语言", { exact: true })).toBeVisible();
    const morePill = phone.locator('[data-lang-switch="pill"]').filter({ visible: true }).first();
    await morePill.getByRole("radio", { name: "English", exact: true }).click();
    await expect(phone.locator("html")).toHaveAttribute("lang", "en");
    await expect(phone.getByText("Language", { exact: true })).toBeVisible();
  } finally {
    await phoneCtx.close();
  }

  // 5. Zero horizontal overflow across 1440px, 820px, 390px, and 375px in BOTH EN and ZH
  for (const [label, viewport] of [
    ["desktop-1440", { width: 1440, height: 900 }],
    ["rail-820", { width: 820, height: 900 }],
    ["mobile-390", { width: 390, height: 844 }],
    ["mobile-375", { width: 375, height: 812 }],
  ] as const) {
    for (const lang of ["en", "zh"] as const) {
      const ctx = await chrome.newContext({ viewport, isMobile: viewport.width < 700, reducedMotion: "reduce" });
      const page = await ctx.newPage();
      try {
        for (const path of ["/", "/picks", "/freebies", "/rankings", "/more", "/items/cn-news-1"]) {
          await visit(page, `${web.origin}${path}${lang === "zh" ? "?lang=zh" : ""}`);
          const overflow = await page.evaluate(() => ({
            scroll: document.documentElement.scrollWidth,
            inner: window.innerWidth,
          }));
          assert.ok(
            overflow.scroll <= overflow.inner + 1,
            `Horizontal overflow on ${path} (${lang}) at ${label}: ${JSON.stringify(overflow)}`,
          );
        }
      } finally {
        await ctx.close();
      }
    }
  }
});
