import assert from "node:assert/strict";
import { test } from "node:test";
import { render, renderPage } from "./render.ts";
import { feedItem } from "./web-server.ts";
import { chromium, expect } from "@playwright/test";
import { fakeApi, startWebServer, visit } from "./web-server.ts";

export const image = {
  url: "https://cdn.example.org/news.jpg",
  srcSet: "https://cdn.example.org/news-336.jpg 336w, https://cdn.example.org/news-480.jpg 480w, https://cdn.example.org/news-720.jpg 720w, https://cdn.example.org/news-1200.jpg 1200w, https://cdn.example.org/news.jpg 1600w",
  width: 960, height: 540, alt: "游戏更新实机画面", sourceUrl: "https://publisher.example.org/news",
};

test("the home hot strip shows each available story image without nesting links", async () => {
  const { HotTopics } = await import("../app/features/feed/HotTopics.tsx");
  const html = render(HotTopics, { entries: [
    { rank: 1, title: "热点新闻", heat: 10, trend: "new", storyPublicId: "story", itemId: "item", participants: [], participantCount: 0, image },
  ] });
  assert.ok(html.includes(`src="${image.url}"`));
  assert.ok(html.includes(`href="/story/story"`));
  assert.ok(!html.includes(`href="${image.sourceUrl}"`), "the story link must not contain another anchor");
  assert.match(html, /loading="eager"/);
  assert.ok(html.includes("news-336.jpg 336w"));
  assert.ok(!html.includes("news-480.jpg 480w"));
});

test("ordinary feed news displays its responsive image with dimensions, description, capped candidates and reachable source", async () => {
  const { FeedItem } = await import("../app/features/feed/FeedItem.tsx");
  const html = render(FeedItem, { item: feedItem({ id: "pictured", title: "游戏更新", image }) });
  assert.ok(html.includes(`src="${image.url}"`), "ordinary news needs its own picture, not a source avatar");
  assert.ok(html.includes(`alt="${image.alt}"`));
  assert.match(html, /width="960" height="540"/);
  assert.match(html, /loading="lazy"/);
  assert.match(html, /decoding="async"/);
  assert.ok(html.includes("news-336.jpg 336w, https://cdn.example.org/news-480.jpg 480w, https://cdn.example.org/news-720.jpg 720w"));
  assert.ok(!html.includes("news-1200.jpg 1200w"));
  assert.ok(!html.includes("news.jpg 1600w"));
  assert.match(html, /sizes="[^"]+"/);
  assert.ok(html.includes(`href="${image.sourceUrl}"`), "the picture's provenance must remain accessible");

  const high = render(FeedItem, { item: feedItem({ id: "pictured-high", title: "头条", image }), imagePriority: "high" });
  assert.match(high, /loading="eager"/);
  assert.match(high, /fetchPriority="high"|fetchpriority="high"/i);
  const eager = render(FeedItem, { item: feedItem({ id: "pictured-eager", title: "次条", image }), imagePriority: "eager" });
  assert.match(eager, /loading="eager"/);
  assert.match(eager, /fetchPriority="auto"|fetchpriority="auto"/i);
});

test("an X post keeps its own media gallery and is not given a second copy of its pictures", async () => {
  const { FeedItem } = await import("../app/features/feed/FeedItem.tsx");
  const xMedia = [{ kind: "image", url: "https://cdn.example.org/x-1.jpg", fullUrl: "https://cdn.example.org/x-1-full.jpg", width: 800, height: 400, alt: null, poster: null, srcSet: undefined }];
  const html = render(FeedItem, { item: feedItem({
    id: "x-1", title: "帖子", channel: "x", x: { authorName: "作者", handle: "author", avatarUrl: null, media: xMedia as any, article: false, quoted: null },
    image: { ...image, url: xMedia[0]!.url, alt: null },
  }) });
  assert.equal(html.match(new RegExp(xMedia[0]!.url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"))?.length, 1, "the card shows the post's picture once, not twice");
});

test("hot entries show their own attributed images with layered sizes, eager runners and capped candidates", async () => {
  const { default: HotPage } = await import("../app/routes/hot.tsx");
  const entry = (rank: number, pictured: boolean) => ({
    rank, story: { publicId: `story-${rank}`, title: `热点 ${rank}` }, heat: 10, trend: "unknown", trendPct: null,
    badges: [], participantCount: 0, sourceCount: 0, sourceNames: [], participants: [], spark: [],
    summary: null, latest: null, cover: rank === 1 ? { url: "https://cdn.example.org/old-cover.jpg", width: 960, height: 540 } : null,
    image: pictured ? { ...image, url: `https://cdn.example.org/hot-${rank}.jpg` } : null,
  });
  const html = await renderPage(HotPage, { hot: { computedAt: null, windowHours: 48, entries: [entry(1, true), entry(2, true), entry(3, false), entry(4, true)] } });
  for (const rank of [1, 2, 4]) assert.ok(html.includes(`src="https://cdn.example.org/hot-${rank}.jpg"`), `rank ${rank} shows its own image`);
  assert.ok(html.includes(`href="${image.sourceUrl}"`), "image attribution remains accessible");
  assert.ok(html.includes("热点 3"), "entries without images stay readable");
  assert.ok(html.includes("(min-width: 1280px) 320px"));
  assert.ok(!html.includes("(min-width: 1280px) 28vw"));
  assert.equal((html.match(/loading="eager"/g) ?? []).length, 2, "lead and runner load eagerly while row 4 stays lazy");
  assert.equal((html.match(/fetchPriority="high"|fetchpriority="high"/gi) ?? []).length, 1);
  assert.equal((html.match(/news-1200\.jpg 1200w/g) ?? []).length, 2, "lead image keeps 1200w for picture+source while runners/rows cap below 1200w");
  const legacy = await renderPage(HotPage, { hot: { computedAt: null, windowHours: 48, entries: [entry(1, false)] } });
  assert.ok(legacy.includes("https://cdn.example.org/old-cover.jpg"), "the existing cover remains supported");
});

test("phone search suggestions retain the hot story picture", async () => {
  const api = fakeApi((url) => {
    if (url.pathname === "/api/site/timeline") return { cards: [], filters: { channel: "all", category: null, tag: null }, hot: null, nextCursor: null, dayCounts: {} };
    if (url.pathname === "/api/site/search/suggestions") return { topics: [], hot: [{ rank: 1, title: "热议新闻", to: "/story/suggested", image: { ...image, url: "/suggested-news.svg", srcSet: undefined } }] };
  });
  const browser = await chromium.launch({ channel: "chromium" });
  const web = await startWebServer(api);
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.route("**/suggested-news.svg", route => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540"/>' }));
    await visit(page, web.origin + "/");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    const picture = page.getByRole("dialog", { name: "Search", exact: true }).locator('img[src="/suggested-news.svg"]');
    await picture.waitFor({ state: "visible", timeout: 3000 });
    await expect.poll(() => picture.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await expect(page.getByRole("link", { name: /热议新闻/ })).toHaveAttribute("href", "/story/suggested");
  } finally { await browser.close(); await web.stop(); }
});

test("expanded duplicate reports show their own decoded images on desktop and phone", async () => {
  const group = { factId: "pictured-fact", additionalSourceCount: 1, reportCount: 2 };
  const parent = feedItem({ id: "parent", title: "主报道" });
  const other = { id: "other", title: "其他报道", source: { name: "Other source" }, timelineAt: parent.timelineAt, originalUrl: "https://publisher.example.org/other", image: { ...image, url: "/other-news.svg", srcSet: undefined } };
  const api = fakeApi((url) => {
    if (url.pathname === "/api/site/timeline") return { cards: [{ key: "parent", anchorAt: parent.timelineAt, item: parent, group }], filters: { channel: "all", category: null, tag: null }, hot: null, nextCursor: null, dayCounts: {} };
    if (url.pathname === "/api/site/groups/pictured-fact/reports") return { factId: group.factId, reports: [other] };
  });
  const browser = await chromium.launch({ channel: "chromium" });
  const web = await startWebServer(api);
  try {
    for (const width of [1024, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 844 } });
      await page.route("**/other-news.svg", route => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540"/>' }));
      await visit(page, web.origin + "/");
      await page.getByRole("button", { name: "1 more source" }).filter({ visible: true }).click();
      const picture = page.locator('img[src="/other-news.svg"]');
      await picture.waitFor({ state: "visible", timeout: 3000 });
      await expect.poll(() => picture.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
      await expect(page.getByRole("link", { name: /其他报道/ }).filter({ visible: true }).first()).toBeVisible();
      await page.close();
    }
  } finally { await browser.close(); await web.stop(); }
});

test("saved bookmarks show current available images without losing older text-only bookmarks", async () => {
  const api = fakeApi((url) => url.pathname === "/api/site/items/availability" ? {
    pictured: { status: "public", image: { ...image, url: "/test-news.svg", srcSet: undefined } },
    old: { status: "public" },
    removed: { status: "unavailable" },
  } : undefined);
  const browser = await chromium.launch({ channel: "chromium" });
  let web: Awaited<ReturnType<typeof startWebServer>> | undefined;
  try {
    web = await startWebServer(api);
    const page = await browser.newPage();
    await page.route("**/test-news.svg", (route) => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540"/>' }));
    await page.addInitScript(() => localStorage.setItem("gamesnews-starred-items", JSON.stringify([
      { id: "pictured", title: "有图收藏", savedAt: "2026-10-04T08:00:00Z" },
      { id: "old", title: "旧收藏", savedAt: "2026-10-04T08:00:00Z" },
      { id: "removed", title: "下架收藏", savedAt: "2026-10-04T08:00:00Z" },
    ])));
    await visit(page, `${web.origin}/starred`);
    const pictured = page.locator('[data-card-key="pictured"]');
    await pictured.getByText("有图收藏").waitFor({ timeout: 3000 });
    await pictured.locator('img[src="/test-news.svg"]').waitFor({ timeout: 3000 });
    assert.equal(await pictured.locator(`a[href="${image.sourceUrl}"]`).count(), 1);
    assert.equal(await page.locator('[data-card-key="old"] img').count(), 0);
    assert.equal(await page.locator('[data-card-key="removed"]').getByText("下架收藏").count(), 1);
    assert.equal(JSON.parse((await page.evaluate(() => localStorage.getItem("gamesnews-starred-items")))!).length, 3);
  } finally {
    await browser.close();
    await web?.stop();
  }
});

test("a feed card without an image keeps its text-only layout and shows no placeholder", async () => {
  const { FeedItem } = await import("../app/features/feed/FeedItem.tsx");
  const html = render(FeedItem, { item: feedItem({ id: "bare", title: "无图新闻", image: null }) });
  assert.ok(html.includes("无图新闻"));
  assert.ok(!html.includes("<img"), "without a stored picture the card stays text-only rather than inventing artwork");
  assert.ok(!html.includes("图片暂不可用"));
});
