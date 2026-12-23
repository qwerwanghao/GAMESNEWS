// A page whose own body container its source declares (config.bodySelector) is kept whole; a missing
// or short container is an unconfirmed body, never a fallback to the page's recommendation stream.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { REPO_ROOT } from "@gamesnews/backend/config";
import { pageRules, readable } from "@gamesnews/backend/content/extract";
import { unsupportedConfig } from "@gamesnews/backend/sources/config-keys";

const url = "https://publisher.example/en/news/update";
const prose = "The studio explains the new schedule, the tournament results and what players can expect next season. ".repeat(3);
const cards = `<div class="latest-news"><p>${"A historical recommendation card that is not this article. ".repeat(20)}</p></div>`;
const page = (body: string) => `<html><head><title>Update | Publisher</title><link rel="canonical" href="${url}">` +
  `<script type="application/ld+json">[{"@context":"https://schema.org","@type":"WebPage","name":"Update"},{"@context":"https://schema.org","@type":"Article","headline":"Update","datePublished":"2026-12-18T23:00:00.000Z"}]</script></head>` +
  `<body><main><h1>Update</h1>${body}${cards}</main></body></html>`;

test("a declared body container is read whole with its links, pictures and page metadata", () => {
  const body = readable(page(`<div class="article-body"><div class="prose"><p>${prose}<a href="/faq">FAQ</a></p><h2>Changes</h2><figure><img src="/chart.png" width="640" height="360" alt="Chart"></figure></div><p hidden>Hidden note</p><p aria-hidden="true">Screen reader decoration</p><p style="DISPLAY:NONE !important">Invisible</p><script>bad()</script></div>`), url, { bodySelector: ".article-body" });
  assert.ok(body);
  assert.equal(body.publishedAt?.toISOString(), "2026-12-18T23:00:00.000Z");
  assert.match(body.text, /new schedule, the tournament results/);
  assert.match(body.text, /Changes/);
  assert.doesNotMatch(body.text, /Historical recommendation card|Hidden note|Screen reader decoration|Invisible/);
  assert.match(body.html, /href="https:\/\/publisher\.example\/faq"/);
  assert.match(body.html, /<img[^>]+src="https:\/\/publisher\.example\/chart\.png"[^>]*>/);
  assert.deepEqual(body.images, [{ kind: "image", url: "https://publisher.example/chart.png", width: 640, height: 360 }]);
  assert.equal(body.cover, null, "a body with a picture of its own keeps no declared cover");
});

test("a missing or short declared container is no body, never the shared parse", () => {
  assert.equal(readable(page(`<article><p>${prose}</p></article>`), url, { bodySelector: ".article-body" }), null);
  assert.equal(readable(page(`<div class="article-body"><p>Too short.</p></div>`), url, { bodySelector: ".article-body" }), null);
});

test("the body container is a web_list config key passed through pageRules, and the Riot seed declares it", () => {
  assert.equal(pageRules({ bodySelector: ".article-body" }).bodySelector, ".article-body");
  assert.deepEqual(unsupportedConfig("web_list", { bodySelector: ".article-body" }), []);
  assert.deepEqual(unsupportedConfig("web_list", { parseMode: "sitemap", bodySelector: ".article-body" }), []);
  for (const bodySelector of ["", " ", 1, null, ["div"]]) {
    assert.deepEqual(unsupportedConfig("web_list", { bodySelector }), ["bodySelector"], JSON.stringify(bodySelector));
  }
  assert.deepEqual(unsupportedConfig("rss", { bodySelector: ".article-body" }), ["bodySelector"]);
  const { sources } = JSON.parse(readFileSync(path.join(REPO_ROOT, "industry/sources.json"), "utf8")) as {
    sources: Array<{ id: string; kind: "rss" | "web_list" | "json_list" | "x_search" | "mp_account" | "external"; config: Record<string, unknown> }>;
  };
  const riot = sources.find((s) => s.id === "web-riot-games");
  assert.equal(riot?.config.parseMode, "sitemap");
  assert.equal(riot?.config.bodySelector, ".article-body");
  assert.deepEqual(unsupportedConfig(riot!.kind, riot!.config), []);
});
