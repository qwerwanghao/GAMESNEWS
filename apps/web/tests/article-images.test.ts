import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "cheerio";
import { renderPage } from "./render.ts";
import { itemDetail } from "./web-server.ts";

const image = {
  url: "/api/img-proxy?u=https%3A%2F%2Fcdn.example.org%2Fnews.jpg&mode=card&exp=9999999999&sig=abcd1234abcd1234",
  srcSet: undefined, width: 960, height: 540, alt: "官方实机画面", sourceUrl: "https://publisher.example.org/news",
};

test("a summary-only article still shows its picture above the text", async () => {
  const { default: ItemPage } = await import("../app/routes/item.tsx");
  const html = await renderPage(ItemPage, { item: itemDetail({ id: "s1", title: "摘要模式文章", image, readingMode: "summary-only", body: null }), followups: null });
  assert.ok(html.includes(`alt="${image.alt}"`), "the lead picture must appear even without a full body");
  assert.ok(html.includes('loading="eager"'), "an article's own lead picture is above the fold");
});

test("an article whose body already opens with the same picture does not show it twice", async () => {
  const { default: ItemPage } = await import("../app/routes/item.tsx");
  const body = { zh: `<figure><img src="${image.url}" alt="${image.alt}" width="960" height="540"></figure><p>正文。</p>`, original: null, zhKind: "original" as const, complete: true };
  const html = await renderPage(ItemPage, { item: itemDetail({ id: "d1", title: "正文带图文章", image, body }), followups: null });
  const $ = load(html);
  assert.equal($("img").filter((_, img) => $(img).attr("src") === image.url).length, 1, "the picture appears once in the body, not again as a lead");
});

test("a body rendition of the lead image is not repeated, even with different mode and signature", async () => {
  const { default: ItemPage } = await import("../app/routes/item.tsx");
  const bodyUrl = "/api/img-proxy?u=https%3A%2F%2Fcdn.example.org%2Fnews.jpg&mode=full&exp=8888888888&sig=1111222233334444";
  const body = { zh: `<figure><img src="${bodyUrl.replace(/&/g, "&amp;")}" alt="正文图"></figure><p>正文。</p>`, original: null, zhKind: "original" as const, complete: true };
  const html = await renderPage(ItemPage, { item: itemDetail({ id: "d3", title: "不同签名的同一张图", image, body }), followups: null });
  const $ = load(html);
  assert.equal($("img").filter((_, img) => [image.url, bodyUrl].includes($(img).attr("src") ?? "")).length, 1);
  assert.equal($("img").filter((_, img) => $(img).attr("src") === bodyUrl).length, 1, "the body rendition is retained");
});

test("an article with a picture the body does not repeat shows both", async () => {
  const { default: ItemPage } = await import("../app/routes/item.tsx");
  const body = { zh: `<figure><img src="/api/img-proxy?u=https%3A%2F%2Fcdn.example.org%2Fother.jpg&mode=card&exp=9999999999&sig=ffff0000ffff0000" alt="另一张图"></figure><p>正文。</p>`, original: null, zhKind: "original" as const, complete: true };
  const html = await renderPage(ItemPage, { item: itemDetail({ id: "d2", title: "两张图文章", image, body }), followups: null });
  const $ = load(html);
  assert.equal($("img").filter((_, img) => $(img).attr("src") === image.url).length, 1, "the article's lead picture shows");
  assert.equal($("img").filter((_, img) => $(img).attr("src")?.includes("other.jpg") ?? false).length, 1, "the body keeps its own picture");
});

test("a mention of the image URL in body text does not hide the lead image", async () => {
  const { default: ItemPage } = await import("../app/routes/item.tsx");
  const body = { zh: `<p>${image.url.replace(/&/g, "&amp;")}</p>`, original: null, zhKind: "original" as const, complete: true };
  const html = await renderPage(ItemPage, { item: itemDetail({ id: "d4", title: "正文提及地址", image, body }), followups: null });
  const $ = load(html);
  assert.equal($("img").filter((_, img) => $(img).attr("src") === image.url).length, 1);
});

test("an article without any picture stays text-only", async () => {
  const { default: ItemPage } = await import("../app/routes/item.tsx");
  const html = await renderPage(ItemPage, { item: itemDetail({ id: "n1", title: "无图文章", image: null }), followups: null });
  assert.ok(!html.includes("data-content-image"));
});
