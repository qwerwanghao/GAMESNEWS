import assert from "node:assert/strict";
import { test } from "node:test";
import { render, renderPage } from "./render.ts";
const image = {
  url: "https://cdn.example.org/news.jpg", srcSet: "https://cdn.example.org/news-small.jpg 480w, https://cdn.example.org/news.jpg 960w",
  width: 960, height: 540, alt: "游戏更新实机画面", sourceUrl: "https://publisher.example.org/news",
};

const report = {
  itemId: "c1", title: "报道条目", summary: "摘要", sourceName: "Fixture", sourceUrl: "https://example.org/a",
  sourceIconUrl: null, firstParty: true, publishedAt: "2026-10-04T08:00:00.000Z", available: true,
};

test("a report citation shows its own picture beside the headline", async () => {
  const { ReportPaper } = await import("../app/features/report/ReportPaper.tsx");
  const html = render(ReportPaper, {
    report: {
      kind: "daily", key: "2026-10-04", issueNumber: 1, title: "报告", generatedAt: "2026-10-04T08:00:00.000Z",
      lead: null, leadItemId: "c1", overview: "导读", highlights: [],
      sections: [{ label: "动态", summary: null, items: [{ ...report, image }] }],
      flashes: [], cover: null, metrics: {}, readingMinutes: 1, prev: null, next: null, mentions: [],
    },
    index: [{ key: "2026-10-04", issueNumber: 1 }],
  });
  assert.ok(html.includes(`src="${image.url}"`), "each cited news keeps its own picture in the paper");
  assert.match(html, /loading="lazy"/);
  assert.ok(html.includes(`alt="${image.alt}"`));
  assert.ok(html.includes(`srcSet="${image.srcSet}"`));
  assert.ok(html.includes(`href="${image.sourceUrl}"`));
});

test("a lead picture already used as the report cover is not duplicated", async () => {
  const { ReportPaper } = await import("../app/features/report/ReportPaper.tsx");
  const html = render(ReportPaper, {
    report: {
      kind: "daily", key: "2026-10-04", issueNumber: 1, title: "报告", generatedAt: "2026-10-04T08:00:00.000Z",
      lead: null, leadItemId: "c1", overview: "导读", highlights: [],
      sections: [{ label: "动态", summary: null, items: [{ ...report, image }] }], flashes: [],
      cover: { ...image, caption: null }, metrics: {}, readingMinutes: 1, prev: null, next: null, mentions: [],
    }, index: [],
  });
  assert.equal((html.match(/<img\b/g) ?? []).length, 1);
  assert.ok(html.includes(`src="${image.url}"`));
  assert.ok(html.includes("报道条目"));
});

test("report highlights show only their own available images", async () => {
  const { ReportPaper } = await import("../app/features/report/ReportPaper.tsx");
  const removed = { ...image, url: "https://cdn.example.org/removed-highlight.jpg", srcSet: undefined };
  const html = render(ReportPaper, {
    report: {
      kind: "daily", key: "2026-10-04", issueNumber: 1, title: "报告", generatedAt: "2026-10-04T08:00:00.000Z",
      lead: null, leadItemId: null, overview: "导读",
      highlights: [{ ...report, image }, { ...report, itemId: "removed", title: "撤回看点", available: false, image: removed }],
      sections: [{ label: "动态", summary: null, items: [{ ...report, itemId: "other", title: "其他报道" }] }],
      flashes: [], cover: null, metrics: {}, readingMinutes: 1, prev: null, next: null, mentions: [],
    }, index: [],
  });
  assert.ok(html.includes(`src="${image.url}"`));
  assert.ok(!html.includes(removed.url));
  assert.ok(html.includes("撤回看点"));
});

test("a story timeline row shows the report's picture; rows without one stay text-only", async () => {
  // The story page's timeline row: exercised through its own component contract below.
  const { default: StoryPage } = await import("../app/routes/story.tsx");
  const row = (over: Record<string, unknown>) => ({
    id: "r1", title: "报道一", summary: null, source: { name: "Fixture", firstParty: false },
    publishedAt: "2026-10-04T08:00:00.000Z", selected: false, ...over,
  });
  const html = await renderPage(StoryPage, { story: {
    publicId: "st1", title: "事件", status: "active", reportCount: 2, sourceCount: 2,
    firstReportAt: "2026-10-04T08:00:00.000Z", latestAt: "2026-10-04T09:00:00.000Z",
    digest: null, digestUpdatedAt: null, summary: null, excerpt: null, latest: null, latestReport: null,
    whyHot: { participants48h: 2, newParticipants6h: 0, recentReports24h: 2, observationComplete: true, rank: null },
    developments: [], officialReports: [], timeline: [row({ image }), row({ id: "r2", title: "报道二", image: null })],
    heat: [], related: [], topics: [], mentions: [],
  } });
  assert.ok(html.includes(`src="${image.url}"`), "a timeline report with a picture shows it");
  assert.ok(html.includes("报道二"));
  assert.equal((html.match(/<img\b/g) ?? []).length, 1, "the text-only row has no placeholder image");
  assert.ok(html.includes('href="/items/r2"'));
});

test("report section, related and flash citations retain their own images; withdrawn or missing images stay text-only", async () => {
  const { ReportPaper } = await import("../app/features/report/ReportPaper.tsx");
  const citation = (itemId: string, overrides: Record<string, unknown> = {}) => ({
    ...report, itemId, title: itemId, ...overrides,
  });
  const sectionImage = { ...image, url: "https://cdn.example.org/section.jpg", srcSet: undefined };
  const relatedImage = { ...image, url: "https://cdn.example.org/related.jpg", srcSet: undefined };
  const flashImage = { ...image, url: "https://cdn.example.org/flash.jpg", srcSet: undefined };
  const withdrawnImage = { ...image, url: "https://cdn.example.org/withdrawn.jpg", srcSet: undefined };
  const html = render(ReportPaper, {
    report: {
      kind: "daily", key: "2026-10-04", issueNumber: 1, title: "报告", generatedAt: "2026-10-04T08:00:00.000Z",
      lead: null, leadItemId: null, overview: "导读", highlights: [],
      sections: [{ label: "动态", summary: null, items: [
        citation("section", { image: sectionImage, related: [citation("related", { image: relatedImage }), citation("removed-related", { available: false, image: withdrawnImage })] }),
        citation("no-image", { image: null }), citation("removed", { available: false, image: withdrawnImage }),
      ] }],
      flashes: [citation("flash", { image: flashImage }), citation("removed-flash", { available: false, image: withdrawnImage })],
      cover: null, metrics: {}, readingMinutes: 1, prev: null, next: null, mentions: [],
    }, index: [],
  });
  for (const url of [sectionImage.url, relatedImage.url, flashImage.url]) assert.ok(html.includes(`src="${url}"`), url);
  assert.ok(!html.includes(withdrawnImage.url));
  assert.equal((html.match(/<img\b/g) ?? []).length, 3);
  for (const title of ["section", "related", "no-image", "removed", "removed-related", "flash", "removed-flash"]) assert.ok(html.includes(title));
  assert.ok(html.includes("该内容已按来源方要求下架或调整展示方式。"));
});
