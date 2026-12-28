// Standalone tests for Google verification meta preservation and Cloudflare Web Analytics token
// validation + script injection in static GitHub Pages exports.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { load } from "cheerio";
import { cfBeaconScript, parseCfWebAnalyticsToken, restoreVerificationMetaForm } from "../scripts/pages-seo.ts";

const VALID_TOKEN = "0123456789abcdefABCDEF0123456789";

test("parseCfWebAnalyticsToken accepts blank or 32-hex tokens and rejects malformed values", () => {
  assert.equal(parseCfWebAnalyticsToken(undefined), null);
  assert.equal(parseCfWebAnalyticsToken(""), null);
  assert.equal(parseCfWebAnalyticsToken("   "), null);
  assert.equal(parseCfWebAnalyticsToken(`  ${VALID_TOKEN}  `), VALID_TOKEN);
  for (const bad of ["short", "g123456789abcdef0123456789abcdef", "0123456789abcdef0123456789abcdef0", "0123456789abcdef 123456789abcdef"]) {
    assert.throws(() => parseCfWebAnalyticsToken(bad), /CF_WEB_ANALYTICS_TOKEN/);
  }
});

test("restoreVerificationMetaForm preserves self-closing syntax for google, baidu, and bing metas only", () => {
  const names = new Set(["baidu-site-verification", "msvalidate.01", "google-site-verification"]);
  const input = [
    '<meta name="google-site-verification" content="g-code">',
    '<meta name="baidu-site-verification" content="b-code">',
    '<meta name="msvalidate.01" content="m-code">',
    '<meta name="description" content="keep-html5">',
  ].join("");
  const out = restoreVerificationMetaForm(input, names);
  assert.equal(
    out,
    [
      '<meta name="google-site-verification" content="g-code" />',
      '<meta name="baidu-site-verification" content="b-code" />',
      '<meta name="msvalidate.01" content="m-code" />',
      '<meta name="description" content="keep-html5">',
    ].join(""),
  );
});

test("cfBeaconScript builds the cookie-free Cloudflare beacon tag with JSON config", () => {
  const script = cfBeaconScript(VALID_TOKEN);
  const $ = load(`<head>${script}</head>`);
  const tag = $('script[src="https://static.cloudflareinsights.com/beacon.min.js"]');
  assert.equal(tag.length, 1);
  assert.notEqual(tag.attr("defer"), undefined);
  assert.deepEqual(JSON.parse(tag.attr("data-cf-beacon")!), { token: VALID_TOKEN });
});

async function runExport(envOverrides: Record<string, string | undefined>) {
  const published = "https://example.github.io/gamesnews/";
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    if (url.pathname === "/assets/site.css") { res.writeHead(200, { "content-type": "text/css" }).end("body{}"); return; }
    if (url.pathname === "/og/site.png") { res.writeHead(200, { "content-type": "image/png" }).end(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])); return; }
    if (url.pathname === "/api/v1/items") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ schemaVersion: 1, items: [] })); return; }
    if (url.pathname === "/api/site/timeline") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ cards: [], nextCursor: null, dayCounts: {}, filters: { category: null, channel: null, tag: null } })); return; }
    if (url.pathname === "/api/site/pool") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ pageCount: 1, items: [] })); return; }
    if (url.pathname === "/api/site/hot") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ entries: [] })); return; }
    if (url.pathname === "/api/site/stats") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ latest: [], sampleSources: [] })); return; }
    if (url.pathname.startsWith("/api/")) { res.writeHead(200, { "content-type": "application/json" }).end("{}"); return; }
    if (url.pathname.startsWith("/feed")) { res.writeHead(404).end(); return; }
    const lang = url.searchParams.get("lang") === "zh" ? "zh" : "en";
    res.writeHead(200, { "content-type": "text/html" }).end(
      `<!DOCTYPE html><html lang="${lang === "zh" ? "zh-CN" : "en"}"><head><meta charset="utf-8"><title>GAMESNEWS</title><link rel="canonical" href="http://127.0.0.1:3000${url.pathname}"><link rel="stylesheet" href="/assets/site.css"></head><body><main id="main"><h1>${url.pathname} (${lang})</h1></main></body></html>`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const src = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const root = await mkdtemp(path.join(tmpdir(), "gamesnews-pages-seo-"));
  const output = path.join(root, "snapshot");
  try {
    const child = spawn(process.execPath, ["scripts/export-pages.ts", "--source", src, "--url", published, "--output", output], {
      env: { ...process.env, MEDIA_BASE_URL: "", ...envOverrides },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const status = await new Promise<number | null>((resolve, reject) => { child.on("error", reject); child.on("close", resolve); });
    return { status, stderr, output, cleanup: () => rm(root, { recursive: true, force: true }) };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test("Pages export emits self-closing google-site-verification and Cloudflare beacon on EN and ZH pages, omits beacon when unset, and fails on invalid token", async () => {
  const googleCode = "google-test-verification-abc";
  const withToken = await runExport({
    GOOGLE_SITE_VERIFICATION: googleCode,
    CF_WEB_ANALYTICS_TOKEN: VALID_TOKEN,
  });
  try {
    assert.equal(withToken.status, 0, withToken.stderr);
    for (const rel of ["index.html", "zh/index.html"]) {
      const html = await readFile(path.join(withToken.output, rel), "utf8");
      assert.ok(html.includes(`<meta name="google-site-verification" content="${googleCode}" />`), `${rel} should preserve self-closing google-site-verification`);
      const $ = load(html);
      const beacon = $('script[src="https://static.cloudflareinsights.com/beacon.min.js"]');
      assert.equal(beacon.length, 1, `${rel} should contain exactly one beacon script`);
      assert.deepEqual(JSON.parse(beacon.attr("data-cf-beacon")!), { token: VALID_TOKEN });
    }
    const allHtml = await readFile(path.join(withToken.output, "all/index.html"), "utf8");
    const $all = load(allHtml);
    assert.equal($all('meta[name="google-site-verification"]').length, 0);
    assert.equal($all('script[src="https://static.cloudflareinsights.com/beacon.min.js"]').length, 1);
  } finally {
    await withToken.cleanup();
  }

  const withoutToken = await runExport({ CF_WEB_ANALYTICS_TOKEN: "" });
  try {
    assert.equal(withoutToken.status, 0, withoutToken.stderr);
    for (const rel of ["index.html", "zh/index.html", "all/index.html"]) {
      const html = await readFile(path.join(withoutToken.output, rel), "utf8");
      assert.equal(html.includes("cloudflareinsights.com"), false, `${rel} must omit beacon when unset`);
      assert.equal(html.includes("data-cf-beacon"), false, `${rel} must omit data-cf-beacon when unset`);
    }
  } finally {
    await withoutToken.cleanup();
  }

  const badToken = await runExport({ CF_WEB_ANALYTICS_TOKEN: "not-a-valid-hex-token" });
  try {
    assert.notEqual(badToken.status, 0);
    assert.match(badToken.stderr, /CF_WEB_ANALYTICS_TOKEN/);
  } finally {
    await badToken.cleanup();
  }
});

test("publish.sh forwards GOOGLE_SITE_VERIFICATION and CF_WEB_ANALYTICS_TOKEN to export-pages.ts", async () => {
  const script = await readFile(path.resolve(import.meta.dirname, "../deploy/pages/publish.sh"), "utf8");
  assert.ok(script.includes("--env GOOGLE_SITE_VERIFICATION"));
  assert.ok(script.includes("--env CF_WEB_ANALYTICS_TOKEN"));
});
