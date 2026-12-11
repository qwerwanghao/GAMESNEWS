// Ordinary article cards used to lose their pictures: only X media reached the public list.
import assert from "node:assert/strict";
import http from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
import sharp from "sharp";
import { resizeImage } from "@gamesnews/backend/media/images";
import { config } from "@gamesnews/backend/config";
import { verifyCardImage } from "@gamesnews/backend/content/card-image";
import { toFeedItemSummary, toItemSummary, type ItemRow } from "@gamesnews/backend/publication/items";

const at = new Date("2026-11-17T00:00:00Z");
const row = {
  id: "pictured-news", title: "A game update", title_en: null, original_title: null, summary: "An update is available.", summary_en: null,
  reason: null, reason_en: null, category: "game-updates", tags: [], score: 80, selected: false, channel: "news",
  url: "https://publisher.example/news/update", published_at: at, discovered_at: at, timeline_at: at,
  seat: false, visibility: "public", body_mode: "summary", indexable: false, fact_id: null,
  source_name: "Publisher", source_mode: "editorial", x_post: null, x_article: null,
  author: null, language: "en", story_public_id: null, story_title: null, story_title_en: null, zh_text: null, quoted_zh: null,
  card_image: { url: "https://publisher.example/images/update.jpg", width: 1200, height: 675, alt: "Update artwork", sourceUrl: "https://publisher.example/news/update", type: "article" },
} satisfies ItemRow & { card_image: object };

test("a summary-only article keeps its attributed picture on cards and details without publishing its body", () => {
  for (const item of [toItemSummary(row), toFeedItemSummary(row)]) {
    const image = (item as typeof item & { image?: { url: string; srcSet?: string; alt: string | null; sourceUrl: string } }).image;
    assert.ok(image, "the ordinary news picture is projected");
    assert.equal(new URL(image.url, "https://gamesnews.example").searchParams.get("u"), row.card_image.url);
    assert.ok(image.srcSet, "cards have responsive source candidates");
    const candidates = image.srcSet.split(", ").map(candidate => {
      const [url, width] = candidate.split(" ");
      return [new URL(url!, "https://gamesnews.example").searchParams.get("mode"), width];
    });
    assert.deepEqual(candidates, [["card", "336w"], ["card-480", "480w"], ["thumb", "720w"], ["image-1200", "1200w"], ["full", "1600w"]],
      "shared card/detail images must offer enough pixels for wide and high-DPI displays");
    assert.equal(image.alt, "Update artwork");
    assert.equal(image.sourceUrl, row.url);
    assert.ok(!("body_html" in item), "a thumbnail must not expose the article body");
  }
});

test("large news candidates contain real pixels, while small originals are never enlarged", async () => {
  for (const sourceWidth of [1920, 640]) {
    const source = await sharp({ create: { width: sourceWidth, height: sourceWidth * 9 / 16, channels: 3, background: "#126789" } }).jpeg().toBuffer();
    for (const [mode, width] of [["image-1200", 1200], ["full", 1600]] as const) {
      const rendition = await resizeImage(source, "image/jpeg", mode);
      const decoded = await sharp(rendition.body).metadata();
      assert.equal(decoded.width, Math.min(sourceWidth, width));
      assert.equal(decoded.height, Math.min(sourceWidth, width) * 9 / 16);
    }
  }
});

test("a tracking pixel or invalid image address is never projected as a news picture", () => {
  for (const card_image of [
    { ...row.card_image, width: 1, height: 1 },
    { ...row.card_image, url: "javascript:alert(1)" },
    { ...row.card_image, url: "https://ids4.ad.gt/pixel" },
    { ...row.card_image, sourceUrl: "javascript:alert(1)" },
    { ...row.card_image, url: "https://user:password@publisher.example/image.jpg" },
  ]) {
    assert.equal(toItemSummary({ ...row, card_image }).image, null);
  }
});

test("image validation counts fetched bytes and refuses further requests when the budget is spent", async () => {
  let hits = 0;
  const server = http.createServer((_req, res) => { hits++; res.writeHead(404, { "content-type": "text/html" }); res.end("not an image"); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/image`;
    const code = `
      import assert from "node:assert/strict";
      import { config } from "@gamesnews/backend/config";
      import { verifyCardImage } from "@gamesnews/backend/content/card-image";
      import { ImageBudgetExceeded } from "@gamesnews/backend/media/images";
      config.allowPrivateNetworkFetch = true;
      assert.equal(await verifyCardImage(${JSON.stringify(url)}), null);
      await assert.rejects(verifyCardImage(${JSON.stringify(url)}), ImageBudgetExceeded);
    `;
    await promisify(execFile)(process.execPath, ["--input-type=module", "-e", code], {
      env: { ...process.env, IMGPROXY_UPSTREAM_MB_PER_MINUTE: "0.000001", IMGPROXY_UPSTREAM_GB_PER_DAY: "1" },
      timeout: 15000,
    });
    assert.equal(hits, 1, "budget exhaustion prevents a second image request");
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test("a truncated image with valid dimensions is rejected when its pixels cannot decode", async () => {
  const complete = await sharp({ create: { width: 640, height: 360, channels: 3, background: "#126789" } }).jpeg().toBuffer();
  const truncated = complete.subarray(0, Math.floor(complete.length * 0.8));
  assert.equal((await sharp(truncated).metadata()).width, 640, "the image header remains readable");
  await assert.rejects(sharp(truncated, { failOn: "warning" }).raw().toBuffer());
  const server = http.createServer((_req, res) => { res.writeHead(200, { "content-type": "image/jpeg" }); res.end(truncated); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const previous = config.allowPrivateNetworkFetch;
  config.allowPrivateNetworkFetch = true;
  try {
    const port = (server.address() as { port: number }).port;
    assert.equal(await verifyCardImage(`http://127.0.0.1:${port}/truncated.jpg`), null);
  } finally {
    config.allowPrivateNetworkFetch = previous;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
