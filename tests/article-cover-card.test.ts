import { tag, editionAt } from "./setup.ts";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import http from "node:http";
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { after, test } from "node:test";
import sharp from "sharp";
import { config } from "@gamesnews/backend/config";
import { closeDb, sql } from "@gamesnews/backend/db";
import { upsertMaterial } from "@gamesnews/backend/content/materials";
import { ensureCardImage, verifyCardImage, cardCandidates, originalCardImageUrl } from "@gamesnews/backend/content/card-image";
import { prepareArticleMedia, prepareSurfaceMedia, prepareReportMedia } from "@gamesnews/backend/media/prepare";
import { saveOffers } from "@gamesnews/game-discovery/backend/publication/offers";
import { updateRankings } from "@gamesnews/game-discovery/backend/publication/rankings";
import { computeHotRanking } from "@gamesnews/backend/events/hot";
import { publishArticleTx } from "@gamesnews/backend/publication/publish";
import { composeDaily } from "@gamesnews/backend/reports/compose";
import { installModules } from "@gamesnews/backend/modules";
import { SERVER_MODULES } from "@gamesnews/site/modules/server";
import { stopBoss, QUEUES, getBoss } from "@gamesnews/backend/jobs/queue";

const T = tag();
const hits = new Map<string, number>();
const image = await sharp({ create: { width: 640, height: 360, channels: 3, background: "#176b75" } }).png().toBuffer();
const pixel = await sharp({ create: { width: 1, height: 1, channels: 3, background: "#000000" } }).png().toBuffer();
const pages: Record<string, { type: string; body: Buffer | string }> = {
  "/not-an-image": { type: "text/html", body: "<html><body>An error page, not a picture</body></html>" },
  "/broken.png": { type: "image/png", body: Buffer.from("this is not really a png file") },
  "/truncated.png": { type: "image/png", body: image.subarray(0, Math.floor(image.length / 2)) },
  "/news/ld": { type: "text/html", body: `<html><head><script type="application/ld+json">{"@type":"NewsArticle","image":{"@type":"ImageObject","url":"PAGE_IMAGE"}}</script></head><body><p>Update notes.</p></body></html>` },
  "/news/ld-publisher": { type: "text/html", body: `<html><head><script type="application/ld+json">{"@type":"NewsArticle","publisher":{"@type":"Organization","image":"PUBLISHER_IMAGE"}}</script></head></html>` },
  "/news/fallback": { type: "text/html", body: `<html><head><meta property="og:image" content="PAGE_IMAGE"></head></html>` },
};
const server = http.createServer((req, res) => {
  const path = new URL(req.url!, "http://fixture").pathname;
  hits.set(path, (hits.get(path) ?? 0) + 1);
  if (path === "/news/redirected") {
    res.writeHead(302, { location: `${base}/news/other-article` });
    return res.end();
  }
  const page = pages[path];
  if (page) {
    res.writeHead(200, { "content-type": page.type });
    return res.end(typeof page.body === "string" ? page.body.replace("PAGE_IMAGE", `${base}/page.png`).replace("PUBLISHER_IMAGE", `${base}/publisher.png`) : page.body);
  }
  if (path === "/pixel.png") {
    res.writeHead(200, { "content-type": "image/png" });
    return res.end(pixel);
  }
  if (path.endsWith(".png")) {
    res.writeHead(200, { "content-type": "image/png" });
    return res.end(image);
  }
  res.writeHead(404, { "content-type": "text/html" });
  res.end("<html><body>Not found</body></html>");
});
await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
config.allowPrivateNetworkFetch = true;
after(async () => {
  installModules([]);
  await new Promise<void>(resolve => server.close(() => resolve()));
  await stopBoss();
  await closeDb();
});

async function news(suffix: string, bodyHtml: string | null, media: unknown[] = [], url = `${base}/news/${suffix}`) {
  const sourceId = `card-${T}-${suffix}`;
  const published = new Date("2026-01-02T03:04:05Z");
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode) VALUES (${sourceId}, 'Publisher', 'rss', 'T1', 'editorial')`;
  const { articleId } = await upsertMaterial({ sourceId, url, title: `News ${suffix}`, publishedAt: published,
    bodyHtml, bodyText: bodyHtml ? "A game update." : null, bodyStatus: bodyHtml ? "ok" : "none", via: "import" });
  await sql`UPDATE articles SET media = ${sql.json(media as never)}, processing_state = 'analyzed' WHERE id = ${articleId}`;
  await sql`INSERT INTO publications (article_id, source_id, channel, title, url, published_at, discovered_at, timeline_at, sort_at, visibility, eligible, selected, summary)
    SELECT id, source_id, 'news', title, url, published_at, discovered_at, timeline_at, timeline_at, 'public', true, false, '中文摘要' FROM articles WHERE id = ${articleId}`;
  return articleId;
}

async function semantic(id: string) {
  return (await sql`SELECT a.title, a.body_html, a.body_text, a.cover, a.revision, a.content_hash, a.published_at, a.discovered_at, a.timeline_at,
    a.updated_at, a.processing_state, a.grouping_status, p.revision AS public_revision, p.updated_at AS public_updated, p.sort_at, p.selected
    FROM articles a JOIN publications p ON p.article_id = a.id WHERE a.id = ${id}`)[0];
}
const card = async (id: string) => (await sql`SELECT to_jsonb(a)->'card_image' AS image FROM articles a WHERE id = ${id}`)[0]!.image;

// Intercept at HTTP transport, not at verification: the real guarded decoder still runs.
async function withGcores(fn: (pool: import("undici").MockPool) => Promise<void>) {
  const { createRequire } = await import("node:module");
  const { MockAgent, getGlobalDispatcher, setGlobalDispatcher } = createRequire(new URL("../packages/backend/package.json", import.meta.url))("undici");
  const previous = getGlobalDispatcher();
  const mock = new MockAgent();
  mock.disableNetConnect();
  setGlobalDispatcher(mock);
  try { await fn(mock.get("https://image.gcores.com")); }
  finally { setGlobalDispatcher(previous); await mock.close(); }
}
const gcoresPath = "/a876c228ab166dba0643752c7b551eb1-1920-1080.jpg";
const gcoresQuery = "?x-oss-process=image/resize,limit_1,m_fill,w_200,h_200/quality,q_90/format,webp";

test("new Gcores news verifies the original artwork instead of persisting its 200px feed thumbnail", async () => {
  const id = await news("gcores", null, [{ kind: "image", url: `https://image.gcores.com${gcoresPath}${gcoresQuery}`, alt: "Publisher artwork" }]);
  const before = await semantic(id);
  await withGcores(async pool => {
    pool.intercept({ path: gcoresPath }).reply(200, image, { headers: { "content-type": "image/png" } });
    pool.intercept({ path: gcoresPath + gcoresQuery }).reply(200, await sharp(image).resize(200, 200).png().toBuffer(), { headers: { "content-type": "image/png" } }).persist();
    assert.equal((await ensureCardImage(id)).status, "set");
    assert.equal((await card(id)).url, `https://image.gcores.com${gcoresPath}`);
  });
  assert.equal((await card(id)).url, `https://image.gcores.com${gcoresPath}`);
  assert.equal((await card(id)).width, 640);
  assert.equal((await card(id)).alt, "Publisher artwork");
  assert.deepEqual(await semantic(id), before);
});

test("verified historical Gcores upgrades preserve image provenance and semantic state and emit only detail", async () => {
  const { upgradeCardImage } = await import("@gamesnews/backend/content/card-image");
  const id = await news("upgrade-gcores", null);
  const old = { url: `https://image.gcores.com${gcoresPath}${gcoresQuery}`, width: 200, height: 200, alt: "Original alt", sourceUrl: "https://www.gcores.com/articles/222447", type: "article" };
  await sql`UPDATE articles SET card_image = ${sql.json(old)} WHERE id = ${id}`;
  const before = await semantic(id);
  const changes: Array<{ id: string; kind: string }> = [];
  installModules([{ name: "upgrade-test", on: { articleChanged: async change => { changes.push(change); } } }]);
  const high = await sharp(image).resize(1920, 1080).png().toBuffer();
  const low = await sharp(image).resize(200, 200).png().toBuffer();
  await withGcores(async pool => {
    pool.intercept({ path: gcoresPath }).reply(200, high, { headers: { "content-type": "image/png" } }).persist();
    pool.intercept({ path: gcoresPath + gcoresQuery }).reply(200, low, { headers: { "content-type": "image/png" } }).persist();
    const dry = await upgradeCardImage(id);
    assert.equal(dry.status, "would-upgrade");
    assert.deepEqual(dry.before, { width: 200, height: 200 });
    assert.deepEqual(dry.after, { width: 1920, height: 1080 });
    assert.deepEqual(await card(id), old);
    assert.deepEqual(changes, []);
    assert.equal((await upgradeCardImage(id, { apply: true })).status, "upgraded");
  });
  assert.deepEqual(await card(id), { ...old, url: `https://image.gcores.com${gcoresPath}`, width: 1920, height: 1080 });
  assert.deepEqual(await semantic(id), before);
  assert.deepEqual(changes.map(({ id, kind }) => ({ id, kind })), [{ id, kind: "detail" }]);
  installModules([]);
});

test("historical small images use the same article's declared high-resolution image, never guessed CDN paths", async () => {
  const { upgradeCardImage } = await import("@gamesnews/backend/content/card-image");
  const high = await sharp(image).resize(1600, 900).png().toBuffer();
  const low = await sharp(image).resize(320, 180).png().toBuffer();
  pages["/news/upgrade-og"] = { type: "text/html", body: `<html><head><meta property="og:image" content="${base}/declared-high.png"></head></html>` };
  pages["/declared-high.png"] = { type: "image/png", body: high };
  pages["/publisher-320x180.png"] = { type: "image/png", body: low };
  const id = await news("upgrade-og", null);
  const old = { url: `${base}/publisher-320x180.png?signature=preserved`, width: 320, height: 180, alt: "Article scene", sourceUrl: `${base}/news/upgrade-og`, type: "article" };
  await sql`UPDATE articles SET card_image = ${sql.json(old)} WHERE id = ${id}`;
  assert.equal((await upgradeCardImage(id, { apply: true })).status, "upgraded");
  assert.deepEqual(await card(id), { ...old, url: `${base}/declared-high.png`, width: 1600, height: 900 });
});

test("the upgrade command defaults to an offline dry-run and lists remaining low-resolution cards", async () => {
  const { upgradeCardImages } = await import("../scripts/upgrade-card-images.ts");
  const id = await news("upgrade-inventory", null);
  const old = { url: `${base}/existing-small.png`, width: 320, height: 180, alt: "Existing artwork", sourceUrl: `${base}/news/upgrade-inventory`, type: "article" };
  await sql`UPDATE articles SET card_image = ${sql.json(old)} WHERE id = ${id}`;
  const before = new Map(hits);
  const dry = await upgradeCardImages();
  assert.equal(dry.manifest.find(m => m.id === id)?.status, "unverified");
  assert.deepEqual(hits, before);
  assert.deepEqual(await card(id), old);
  assert.deepEqual(dry.manifest.map(m => m.id), [...dry.manifest.map(m => m.id)].sort());
  assert.equal(dry.summary.processed, dry.manifest.length);
  const one = await upgradeCardImages({ limit: 1 });
  assert.equal(one.manifest.length, 1);
  const previous = process.env.COLLECT_ENABLED;
  process.env.COLLECT_ENABLED = "false";
  try {
    const applied = await upgradeCardImages({ apply: true });
    assert.equal(applied.manifest.find(m => m.id === id)?.reason, "collect-disabled");
    assert.deepEqual(hits, before);
    assert.deepEqual(await card(id), old);
  } finally { process.env.COLLECT_ENABLED = previous; }
});

test("new news with a decoded small feed image prefers the page's verified large artwork", async () => {
  pages["/news/new-small"] = { type: "text/html", body: `<html><head><meta property="og:image" content="${base}/new-declared.png"></head></html>` };
  pages["/new-declared.png"] = { type: "image/png", body: await sharp(image).resize(1920, 1080).png().toBuffer() };
  pages["/new-feed.png"] = { type: "image/png", body: await sharp(image).resize(320, 180).png().toBuffer() };
  const id = await news("new-small", null, [{ kind: "image", url: `${base}/new-feed.png`, alt: "Feed scene" }]);
  assert.equal((await ensureCardImage(id)).status, "set");
  assert.equal((await card(id)).url, `${base}/new-declared.png`);
  assert.equal((await card(id)).width, 1920);
  assert.equal((await card(id)).alt, "Feed scene");
});

test("small verified images remain usable when a declared upgrade fails, is tiny or is a generic publisher image", async () => {
  const { upgradeCardImage } = await import("@gamesnews/backend/content/card-image");
  for (const [suffix, declared] of [["broken-upgrade", "broken.png"], ["pixel-upgrade", "pixel.png"], ["generic-upgrade", "logo.png"], ["same-upgrade", "fallback-small.png"]]) {
    pages[`/news/${suffix}`] = { type: "text/html", body: `<html><head><meta property="og:image" content="${base}/${declared}"></head></html>` };
    pages["/fallback-small.png"] = { type: "image/png", body: await sharp(image).resize(320, 180).png().toBuffer() };
    const id = await news(suffix!, null, [{ kind: "image", url: `${base}/fallback-small.png` }]);
    assert.equal((await ensureCardImage(id)).status, "set");
    const old = await card(id);
    assert.equal(old.url, `${base}/fallback-small.png`);
    assert.equal((await upgradeCardImage(id, { apply: true })).status, "remaining");
    assert.deepEqual(await card(id), old);
  }
});

test("a verified Gcores original below 720px still improves its 200px thumbnail without upscaling", async () => {
  const { upgradeCardImage } = await import("@gamesnews/backend/content/card-image");
  const id = await news("upgrade-native-small", null);
  const old = { url: `https://image.gcores.com${gcoresPath}${gcoresQuery}`, width: 200, height: 200, alt: null, sourceUrl: `${base}/news/upgrade-native-small`, type: "article" };
  await sql`UPDATE articles SET card_image = ${sql.json(old)} WHERE id = ${id}`;
  await withGcores(async pool => {
    pool.intercept({ path: gcoresPath }).reply(200, image, { headers: { "content-type": "image/png" } });
    pool.intercept({ path: gcoresPath + gcoresQuery }).reply(200, await sharp(image).resize(200, 200).png().toBuffer(), { headers: { "content-type": "image/png" } });
    assert.equal((await upgradeCardImage(id, { apply: true })).status, "upgraded");
  });
  assert.equal((await card(id)).width, 640);
});

test("a page redirected to a different article cannot donate that article's larger artwork", async () => {
  pages["/news/other-article"] = { type: "text/html", body: `<html><head><meta property="og:image" content="${base}/other-high.png"></head></html>` };
  pages["/other-high.png"] = { type: "image/png", body: await sharp(image).resize(1920, 1080).png().toBuffer() };
  const id = await news("redirected", null, [{ kind: "image", url: `${base}/own-small.png` }]);
  await ensureCardImage(id);
  assert.equal((await card(id)).url, `${base}/own-small.png`);
});

test("query-identified article redirects cannot donate another article's artwork", async t => {
  const { upgradeCardImage } = await import("@gamesnews/backend/content/card-image");
  const reads: string[] = [];
  const redirects = new Map([
    ["/?p=111", "/?p=222"],
    ["/?p=333&edition=original", "/?p=333"],
    ["/stable?p=555&edition=original", "/stable/?p=555&edition=original"],
  ]);
  const high = await sharp(image).resize(1920, 1080).png().toBuffer();
  const fixture = http.createServer((req, res) => {
    reads.push(req.url!);
    const location = redirects.get(req.url!);
    if (location) { res.writeHead(302, { location }); return res.end(); }
    const address = new URL(req.url!, "http://fixture");
    if (address.pathname.endsWith(".png")) {
      res.writeHead(200, { "content-type": "image/png" });
      return res.end(address.pathname === "/own-small.png" ? image : high);
    }
    const picture = address.pathname === "/stable/" ? "/own-high.png" : "/other-high.png";
    const meta = address.search ? `<meta property="og:image" content="${picture}">` : "";
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<html><head>${meta}</head></html>`);
  });
  await new Promise<void>(resolve => fixture.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(fixture.address() as { port: number }).port}`;
  try {
    for (const [mode, path] of [["ensure", "/?p=111"], ["upgrade", "/?p=333&edition=original"]] as const) {
      await t.test(`${mode} rejects a changed query`, async () => {
        const id = await news(`query-redirect-${mode}`, null, [{ kind: "image", url: `${origin}/own-small.png` }], origin + path);
        if (mode === "upgrade") await sql`UPDATE articles SET card_image = ${sql.json({ url: `${origin}/own-small.png`, width: 640, height: 360, alt: null, sourceUrl: origin + path, type: "article" })} WHERE id = ${id}`;
        const start = reads.length;
        const result = mode === "ensure" ? await ensureCardImage(id) : await upgradeCardImage(id, { apply: true });
        assert.equal((await card(id)).url, `${origin}/own-small.png`, "a changed query can identify a different article even when host and path match");
        assert.equal(result.status, mode === "ensure" ? "set" : "remaining");
        assert.ok(reads.slice(start).includes(redirects.get(path)!), "the local redirect was actually followed");
        assert.ok(!reads.slice(start).includes("/other-high.png"), "the other article's image must not be requested");
      });
    }
    await t.test("an unchanged query permits trailing-slash normalization", async () => {
      const url = `${origin}/stable?p=555&edition=original`;
      const id = await news("query-redirect-same", null, [{ kind: "image", url: `${origin}/own-small.png` }], url);
      assert.equal((await ensureCardImage(id)).status, "set");
      assert.equal((await card(id)).url, `${origin}/own-high.png`);
      assert.ok(reads.includes("/stable/?p=555&edition=original"));
    });
  } finally {
    await new Promise<void>(resolve => fixture.close(() => resolve()));
  }
});

test("original URL handling is confined to Gcores resizing and preserves unrelated query values", () => {
  assert.equal(originalCardImageUrl(`https://image.gcores.com${gcoresPath}${gcoresQuery}&token=keep`), `https://image.gcores.com${gcoresPath}?token=keep`);
  for (const url of [
    `https://unrelated.example${gcoresPath}${gcoresQuery}`,
    `https://image.gcores.com.evil.example${gcoresPath}${gcoresQuery}`,
    `https://image.gcores.com${gcoresPath}?token=keep`,
    `https://image.gcores.com${gcoresPath}?x-oss-process=image/watermark,text_test`,
    "https://www.gematsu.com/wp-content/uploads/2026/11/QSSR-Spider-Man-2_11-13-26-320x180.jpg",
    "https://i.ytimg.com/vi/verified-id/hqdefault.jpg",
  ]) assert.equal(originalCardImageUrl(url), null);
});

test("ordinary summary news persists a decoded body image without revising or retiming its material", async () => {
  const id = await news("body", `<p>A game update.</p><img src="${base}/body.png" alt="The new game scene">`);
  const before = await semantic(id);
  const changes: Array<{ id: string; kind: string }> = [];
  installModules([{ name: "image-test", on: { articleChanged: async change => { changes.push(change); } } }]);
  await prepareArticleMedia(id);
  assert.deepEqual(await card(id), { url: `${base}/body.png`, width: 640, height: 360, alt: "The new game scene", sourceUrl: `${base}/news/body`, type: "article" });
  assert.deepEqual(await semantic(id), before, "only presentation metadata may change");
  assert.deepEqual(changes.map(({ id, kind }) => ({ id, kind })), [{ id, kind: "detail" }]);
  const fetched = new Map(hits);
  await prepareArticleMedia(id);
  assert.deepEqual(hits, fetched, "a prepared representative must not refetch the source page or its image");
  assert.equal(changes.length, 1);
  assert.equal((await sql`SELECT 1 FROM analyses WHERE article_id = ${id}`).length, 0);
  assert.equal((await sql`SELECT 1 FROM selected_ledger WHERE article_id = ${id}`).length, 0);
  installModules([]);
});

test("metadata-only news uses its media image; the decoded size is stored, not the feed's claim", async () => {
  const id = await news("meta", null, [
    { kind: "image", url: `${base}/meta.png`, width: 320, height: 180, alt: "Update artwork" },
    { kind: "image", url: `${base}/unused.png` },
    { kind: "video", url: `${base}/trailer.mp4` },
  ]);
  const result = await ensureCardImage(id);
  assert.equal(result.status, "set");
  assert.equal(result.from, "media");
  assert.equal(result.checked, 1, "the reported count is the number actually checked");
  assert.equal(hits.get("/unused.png") ?? 0, 0);
  assert.deepEqual(await card(id), { url: `${base}/meta.png`, width: 640, height: 360, alt: "Update artwork", sourceUrl: `${base}/news/meta`, type: "article" });
});

test("a summary-only article without stored candidates takes its page's structured image, once", async () => {
  const id = await news("ld", null);
  const result = await ensureCardImage(id);
  assert.equal(result.status, "set");
  assert.equal(result.from, "page");
  assert.equal((await card(id))!.url, `${base}/page.png`);
  const fetched = new Map(hits);
  assert.deepEqual(await ensureCardImage(id), { status: "present", image: await card(id) });
  assert.deepEqual(hits, fetched, "an article with a stored card image reads nothing external again");
});

test("structured publisher images are not treated as the article image", async () => {
  const id = await news("ld-publisher", null);
  assert.equal((await ensureCardImage(id)).status, "missing");
  assert.equal(await card(id), null);
  assert.equal(hits.get("/publisher.png") ?? 0, 0);
});

test("invalid stored candidates fall back to the article page's image", async () => {
  const id = await news("fallback", null, [{ kind: "image", url: `${base}/broken.png` }]);
  const result = await ensureCardImage(id);
  assert.equal(result.status, "set");
  assert.equal(result.from, "page");
  assert.equal((await card(id))!.url, `${base}/page.png`);
  assert.equal(hits.get("/news/fallback"), 1);
});

test("card image auxiliary page reads share the upstream budget and remain retryable", async t => {
  const paths = ["/news/budget", "/", "/news", "/news/other", "/artwork.png"];
  for (const [index, boundary] of ["home", "section", "other article", "image"].entries()) {
    await t.test(`budget spent before ${boundary}`, async () => {
      const reads: string[][] = [];
      const fixture = http.createServer((req, res) => {
        const path = new URL(req.url!, "http://fixture").pathname;
        if (path === paths[0]) reads.push([]);
        reads.at(-1)!.push(path);
        if (path === "/artwork.png") {
          res.writeHead(200, { "content-type": "image/png" });
          return res.end(image);
        }
        const meta = path === paths[0] ? '<meta property="og:image" content="/artwork.png">' : "";
        res.writeHead(200, { "content-type": "text/html" });
        res.end(`<html><head>${meta}</head></html>`.padEnd(1024, " "));
      });
      await new Promise<void>(resolve => fixture.listen(0, "127.0.0.1", resolve));
      const origin = `http://127.0.0.1:${(fixture.address() as { port: number }).port}`;
      try {
        await news(`aux-budget-${index}-other`, null, [], `${origin}/news/other`);
        const id = await news(`aux-budget-${index}`, null, [], `${origin}/news/budget`);
        const code = `
          import { config } from "@gamesnews/backend/config";
          import { sql, closeDb } from "@gamesnews/backend/db";
          import { ensureCardImage } from "@gamesnews/backend/content/card-image";
          import { ImageBudgetExceeded } from "@gamesnews/backend/media/images";
          import { recordUpstream } from "@gamesnews/backend/media/upstream";
          config.allowPrivateNetworkFetch = true;
          let now = Date.now();
          Date.now = () => now;
          const id = ${JSON.stringify(id)};
          const attempt = () => ensureCardImage(id).then(result => result.status, error => {
            if (error instanceof ImageBudgetExceeded) return "budget";
            throw error;
          });
          try {
            recordUpstream(${8 * 1024 - (index + 1) * 1024});
            const first = await attempt();
            const image = (await sql\`SELECT card_image FROM articles WHERE id = \${id}\`)[0].card_image;
            const audits = (await sql\`SELECT 1 FROM audit_log WHERE action = 'article.card-image' AND subject = \${'content:' + id}\`).length;
            now += 60_000;
            const retry = await attempt();
            console.log(JSON.stringify({ first, image, audits, retry }));
          } finally { await closeDb(); }
        `;
        const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", code], {
          env: { ...process.env, COLLECT_ENABLED: "true", IMGPROXY_UPSTREAM_MB_PER_MINUTE: String(8 * 1024 / 1e6), IMGPROXY_UPSTREAM_GB_PER_DAY: "1" },
          timeout: 15000,
        });
        assert.deepEqual(reads[0], paths.slice(0, index + 1), "no auxiliary page or image may be requested after the budget is spent");
        assert.deepEqual(JSON.parse(stdout), { first: "budget", image: null, audits: 0, retry: "set" }, "budget refusal propagates without caching it or marking the article missing");
      } finally {
        await new Promise<void>(resolve => fixture.close(() => resolve()));
      }
    });
  }
});

test("budget exhaustion leaves the article retryable rather than auditing it as missing", async () => {
  const id = await news("budget", null, [{ kind: "image", url: `${base}/budget.png` }]);
  const before = hits.get("/budget.png") ?? 0;
  const code = `
    import assert from "node:assert/strict";
    import { config } from "@gamesnews/backend/config";
    import { sql, closeDb } from "@gamesnews/backend/db";
    import { ensureCardImage } from "@gamesnews/backend/content/card-image";
    import { ImageBudgetExceeded } from "@gamesnews/backend/media/images";
    import { recordUpstream } from "@gamesnews/backend/media/upstream";
    config.allowPrivateNetworkFetch = true;
    const id = ${JSON.stringify(id)};
    const now = Date.now();
    Date.now = () => now;
    recordUpstream(1);
    await assert.rejects(ensureCardImage(id), ImageBudgetExceeded);
    assert.equal((await sql\`SELECT card_image FROM articles WHERE id = \${id}\`)[0].card_image, null);
    assert.equal((await sql\`SELECT 1 FROM audit_log WHERE action = 'article.card-image' AND subject = \${'content:' + id}\`).length, 0);
    Date.now = () => now + 60_000;
    assert.equal((await ensureCardImage(id)).status, 'set');
    await closeDb();
  `;
  await promisify(execFile)(process.execPath, ["--input-type=module", "-e", code], {
    env: { ...process.env, COLLECT_ENABLED: "true", IMGPROXY_UPSTREAM_MB_PER_MINUTE: "0.000001", IMGPROXY_UPSTREAM_GB_PER_DAY: "1" },
    timeout: 15000,
  });
  assert.equal((hits.get("/budget.png") ?? 0) - before, 1, "the exhausted attempt sent no request; the retry did");
  assert.equal((await card(id))!.url, `${base}/budget.png`);
});

test("the collection valve blocks candidate verification and page fallback", async () => {
  const id = await news("fallback-off", null, [{ kind: "image", url: `${base}/broken.png` }]);
  const before = new Map(hits);
  const previous = process.env.COLLECT_ENABLED;
  process.env.COLLECT_ENABLED = "false";
  try {
    const result = await ensureCardImage(id, { dryRun: true });
    assert.equal(result.reason, "collect-disabled");
    assert.equal(result.checked, 0);
    assert.equal(await verifyCardImage(`${base}/must-not-fetch.png`), null);
    assert.deepEqual(hits, before);
  } finally {
    if (previous === undefined) delete process.env.COLLECT_ENABLED;
    else process.env.COLLECT_ENABLED = previous;
  }
});

test("an article with no usable picture keeps NULL and audits the reason once", async () => {
  const id = await news("missing", null);
  assert.deepEqual(await ensureCardImage(id), { status: "missing", reason: "no-candidates", checked: 0 });
  assert.equal(await card(id), null);
  await ensureCardImage(id);
  const rows = await sql`SELECT actor, action, reason FROM audit_log WHERE subject = ${`content:${id}`}`;
  assert.deepEqual(rows.map((r) => ({ ...r })), [{ actor: "media", action: "article.card-image", reason: "no-candidates" }]);
});

test("HTML error pages, 1×1 pixels and broken files are not pictures; logos, avatars and tracking never candidates", async () => {
  assert.equal(await verifyCardImage(`${base}/not-an-image`), null);
  assert.equal(await verifyCardImage(`${base}/pixel.png`), null);
  assert.equal(await verifyCardImage(`${base}/broken.png`), null);
  assert.equal(await verifyCardImage(`${base}/truncated.png`), null);
  assert.deepEqual(await verifyCardImage(`${base}/page.png`), { width: 640, height: 360 });
  const candidates = cardCandidates({
    url: `${base}/news/x`,
    cover: { url: `${base}/cover.png`, width: 640, height: 360, alt: "Cover" },
    media: [
      { kind: "image", url: `${base}/assets/img/logo-v3.png` },
      { kind: "image", url: `${base}/avatars/editor.png` },
      { kind: "image", url: "https://secure.adnxs.com/getuid?x=1" },
      { kind: "image", url: `${base}/spacer.png`, width: 1, height: 1 },
      { kind: "image", url: "https://www.youtube.com/watch?v=example" },
      { kind: "image", url: "data:image/png;base64,AAAA" },
      { kind: "image", url: `${base}/media/shot.png`, width: 800, height: 450, alt: "In-game shot" },
    ],
    bodyHtml: `<p>Text</p><img src="${base}/cover.png" alt="Duplicate of the cover"><img src="https://bad host.tld/x" alt="An address no URL parser accepts">`,
  });
  assert.deepEqual(candidates.map((c) => [c.from, c.url]), [["cover", `${base}/cover.png`], ["media", `${base}/media/shot.png`]]);
});

test("a relative body image is resolved against the article URL", () => {
  const candidates = cardCandidates({ url: `${base}/news/relative`, cover: null, media: [], bodyHtml: '<img src="../scene.png">' });
  assert.equal(candidates[0]?.url, `${base}/scene.png`);
});

test("media preparation does not fetch renditions when collection is disabled", async () => {
  const id = await news("prepare-off", `<img src="${base}/prepare-off.png">`);
  await sql`UPDATE articles SET card_image = ${sql.json({ url: `${base}/prepare-off.png`, width: 640, height: 360, alt: null, sourceUrl: `${base}/news/prepare-off`, type: "article" })} WHERE id = ${id}`;
  const before = new Map(hits);
  const previous = process.env.COLLECT_ENABLED;
  process.env.COLLECT_ENABLED = "false";
  try {
    await prepareArticleMedia(id);
    assert.deepEqual(hits, before);
  } finally {
    if (previous === undefined) delete process.env.COLLECT_ENABLED;
    else process.env.COLLECT_ENABLED = previous;
  }
});

test("publishing an ordinary non-selected public item queues its media preparation", async () => {
  const id = await news("queued", null, [{ kind: "image", url: `${base}/meta.png`, width: 320, height: 180, alt: null }]);
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, title_zh, summary_zh, score, selected)
    VALUES (${id}, 1, 'model', 'pass', '中文标题', '中文摘要', 3.5, false)`;
  await sql`DELETE FROM publications WHERE article_id = ${id}`;
  // A live item, not archived material: stale-on-discovery backfill is not prepared live.
  await sql`UPDATE articles SET backfill = false, backfill_reason = NULL WHERE id = ${id}`;
  await sql.begin(tx => publishArticleTx(tx, id));
  const boss = await getBoss();
  const jobs = await boss.fetch<{ articleId: string }>(QUEUES.prepareMedia);
  assert.deepEqual(jobs.map((j) => j.data.articleId), [id]);
  for (const j of jobs) await boss.complete(QUEUES.prepareMedia, j.id);
});

test("news first made eligible after an earlier projection queues media without a push", async () => {
  const id = await news("queued-later", null, [{ kind: "image", url: `${base}/meta.png` }]);
  await sql`UPDATE publications SET eligible = false, summary = NULL WHERE article_id = ${id}`;
  await sql`UPDATE articles SET backfill = false, backfill_reason = NULL WHERE id = ${id}`;
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, title_zh, summary_zh, score, selected)
    VALUES (${id}, 1, 'model', 'pass', '中文标题', '中文摘要', 3.5, false)`;
  await sql.begin(tx => publishArticleTx(tx, id));
  const boss = await getBoss();
  const jobs = await boss.fetch<{ articleId: string }>(QUEUES.prepareMedia);
  assert.ok(jobs.some(j => j.data.articleId === id));
  for (const j of jobs) await boss.complete(QUEUES.prepareMedia, j.id);
  assert.equal((await sql`SELECT 1 FROM pgboss.job WHERE name = ${QUEUES.notifySelected} AND data->>'articleId' = ${id}`).length, 0);
});

test("the backfill command is dry-run unless --apply, walks a stable cursor and reports per item", async () => {
  const { backfillCardImages } = await import("../scripts/backfill-images.ts");
  const withImage = await news("fill-a", `<p>Text</p><img src="${base}/page.png" alt="Scene">`);
  const without = await news("fill-b", null);
  const hidden = await news("fill-c", `<p>Text</p><img src="${base}/page.png" alt="Scene">`);
  const summaryOnly = await news("fill-d", `<p>Text</p><img src="${base}/page.png" alt="Scene">`);
  const scheduled = await news("fill-e", `<p>Text</p><img src="${base}/page.png" alt="Scene">`);
  await sql`UPDATE publications SET visibility = 'withdrawn' WHERE article_id = ${hidden}`;
  await sql`UPDATE publications SET visibility = 'summary-only' WHERE article_id = ${summaryOnly}`;
  await sql`UPDATE publications SET selected = true, visible_after = now() + interval '1 day' WHERE article_id = ${scheduled}`;

  const auditsBefore = (await sql`SELECT count(*)::int AS n FROM audit_log WHERE action = 'article.card-image'`)[0]!.n;
  const beforeDryRun = new Map(hits);
  const dry = await backfillCardImages({ apply: false });
  assert.ok(dry.summary.processed >= 2, "public items without a card image are processed");
  assert.equal(dry.manifest.find((m) => m.id === withImage)?.status, "unverified");
  assert.equal(dry.manifest.find((m) => m.id === without)?.status, "unverified");
  assert.deepEqual(hits, beforeDryRun, "the default dry run does not fetch or change upstream budget state");
  assert.equal(dry.manifest.find((m) => m.id === hidden), undefined, "withdrawn material is not public news");
  assert.equal(dry.manifest.find((m) => m.id === summaryOnly), undefined);
  assert.equal(dry.manifest.find((m) => m.id === scheduled), undefined);
  assert.deepEqual(dry.manifest.map((m) => m.id), [...dry.manifest.map((m) => m.id)].sort(), "stable id order");
  assert.equal(await card(withImage), null, "a dry run writes nothing");
  assert.equal((await sql`SELECT count(*)::int AS n FROM audit_log WHERE action = 'article.card-image'`)[0]!.n, auditsBefore, "a dry run audits nothing");

  const one = await backfillCardImages({ apply: false, limit: 1 });
  assert.equal(one.manifest.length, 1);
  assert.equal(one.summary.processed, 1);

  const beforeApply = await semantic(withImage);
  const applied = await backfillCardImages({ apply: true });
  assert.equal(applied.manifest.find((m) => m.id === withImage)?.status, "set");
  assert.deepEqual(await semantic(withImage), beforeApply, "backfill does not revise or retime historical material");
  assert.equal((await sql`SELECT 1 FROM pgboss.job WHERE name = ${QUEUES.notifySelected} AND data->>'articleId' = ${withImage}`).length, 0);
  assert.equal((await card(withImage))!.url, `${base}/page.png`);
  assert.equal(await card(summaryOnly), null);
  assert.equal(await card(scheduled), null);
  const again = await backfillCardImages({ apply: true });
  assert.equal(again.manifest.find((m) => m.id === withImage), undefined, "a filled image is not revisited");
  assert.equal((await sql`SELECT count(*)::int AS n FROM audit_log WHERE action = 'article.card-image' AND subject = ${`content:${without}`}`)[0]!.n, 1);
});

test("backfill arguments reject unknown options, positionals and invalid bounds", async () => {
  const { parseBackfillArgs } = await import("../scripts/backfill-images.ts");
  assert.deepEqual(parseBackfillArgs(["--apply", "--limit=3", "--batch", "2", "--after", "abc"]), {
    apply: true, limit: 3, batch: 2, after: "abc",
  });
  for (const args of [["--unknown"], ["3"], ["--limit"], ["--limit=0"], ["--limit=-1"], ["--limit=1.5"],
    ["--limit=1e2"], ["--limit=9007199254740992"], ["--limit=bad", "--limit=1"], ["--batch=0"], ["--after="]]) {
    assert.throws(() => parseBackfillArgs(args), args.join(" "));
  }
});

test("publishing a daily report queues media preparation and warms only rendered report images", async () => {
  const day = "2022-04-05";
  const publishedAt = new Date(editionAt("daily", day).getTime() - 2 * 3_600_000);
  const sourceId = `report-media-${T}`;
  const iconUrl = `${base}/report-source-icon.png`;
  const heroUrl = `${base}/report-hero.png`;
  const entryUrl = `${base}/report-entry.png`;
  const flashUrl = `${base}/report-flash.png`;
  const relatedUrl = `${base}/report-related.png`;
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, site_fulltext, icon_url)
    VALUES (${sourceId}, 'Report Source', 'rss', 'T1', 'editorial', true, ${iconUrl})`;

  const makeItem = async (suffix: string, score: number, selected: boolean, cardUrl: string, bodyMode: "full" | "summary", media: unknown[] = []) => {
    const { articleId } = await upsertMaterial({
      sourceId,
      url: `${base}/news/report-${suffix}`,
      title: `Report item ${suffix}`,
      publishedAt,
      discoveredAt: publishedAt,
      bodyHtml: `<p>Body ${suffix}</p>`,
      bodyText: `Body ${suffix}`,
      bodyStatus: "ok",
      via: "import",
    });
    await sql`UPDATE articles SET media = ${sql.json(media as never)}, card_image = ${sql.json({
      url: cardUrl, width: 1200, height: 675, alt: `Alt ${suffix}`, sourceUrl: `${base}/news/report-${suffix}`, type: "article",
    } as never)}, processing_state = 'analyzed', grouping_status = 'complete' WHERE id = ${articleId}`;
    await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, score, selected)
      VALUES (${articleId}, 1, 'rule', 'pass', 'releases', ${`标题 ${suffix}`}, ${`摘要 ${suffix}`}, ${score}, ${selected})`;
    await sql`INSERT INTO publications (article_id, source_id, channel, title, url, published_at, discovered_at, timeline_at, visible_after, sort_at, visibility, eligible, selected, score, body_mode, summary)
      VALUES (${articleId}, ${sourceId}, 'news', ${`标题 ${suffix}`}, ${`${base}/news/report-${suffix}`}, ${publishedAt}, ${publishedAt}, ${publishedAt}, ${publishedAt}, ${publishedAt}, 'public', true, ${selected}, ${score}, ${bodyMode}, ${`摘要 ${suffix}`})`;
    return articleId;
  };

  await makeItem("lead", 95, true, entryUrl, "full", [{ kind: "image", url: heroUrl, width: 1600, height: 900 }]);
  const flashId = await makeItem("flash", 70, false, flashUrl, "summary");
  const relatedId = await makeItem("related", 65, false, relatedUrl, "summary");
  await composeDaily(day);

  const boss = await getBoss();
  const jobs = await boss.fetch<{ report?: { kind: string; key: string } }>(QUEUES.prepareMedia, { batchSize: 10 });
  const queued = jobs.find((j) => j.data.report?.kind === "daily" && j.data.report?.key === day);
  assert.ok(queued, "composeDaily queues report media preparation");
  for (const j of jobs) await boss.complete(QUEUES.prepareMedia, j.id);

  // Ensure flashes and related items are present in the stored report content so prepareReportMedia exercises skipping both.
  const [saved] = await sql<{ content: { sections: Array<{ items: Array<Record<string, unknown>> }>; flashes: Array<Record<string, unknown>> } }[]>`
    SELECT content FROM reports WHERE kind = 'daily' AND key = ${day}`;
  const updatedContent = saved!.content;
  updatedContent.sections[0]!.items[0]!.related = [{ itemId: relatedId, title: "Related item", sourceName: "Report Source", sourceUrl: `${base}/news/report-related`, sourceId }];
  updatedContent.flashes = [{ itemId: flashId, title: "Flash item", sourceName: "Report Source", sourceUrl: `${base}/news/report-flash`, sourceId }];
  await sql`UPDATE reports SET content = ${sql.json(updatedContent as never)} WHERE kind = 'daily' AND key = ${day}`;

  const cached = (url: string, mode: string) => {
    const key = createHash("sha256").update(`${mode}|${url}`).digest("hex");
    return access(path.join(config.dataDir, "imgcache", key.slice(0, 2), key)).then(() => true, () => false);
  };

  const beforeOff = new Map(hits);
  const previous = process.env.COLLECT_ENABLED;
  process.env.COLLECT_ENABLED = "false";
  try {
    const off = await prepareReportMedia("daily", day);
    assert.deepEqual(off, { renditions: 0, failed: 0, animatedSaved: 0, avifSaved: 0 });
    assert.deepEqual(hits, beforeOff);
  } finally {
    if (previous === undefined) delete process.env.COLLECT_ENABLED;
    else process.env.COLLECT_ENABLED = previous;
  }

  const hitsBefore = new Map(hits);
  const result = await prepareReportMedia("daily", day);
  assert.equal(result.failed, 0);
  assert.ok(result.renditions >= 7);
  assert.equal((hits.get("/report-hero.png") ?? 0) - (hitsBefore.get("/report-hero.png") ?? 0), 1);
  assert.equal((hits.get("/report-entry.png") ?? 0) - (hitsBefore.get("/report-entry.png") ?? 0), 1);
  assert.equal((hits.get("/report-source-icon.png") ?? 0) - (hitsBefore.get("/report-source-icon.png") ?? 0), 1);
  assert.equal(hits.get("/report-flash.png"), hitsBefore.get("/report-flash.png"));
  assert.equal(hits.get("/report-related.png"), hitsBefore.get("/report-related.png"));

  for (const mode of ["thumb", "image-1200", "full"]) assert.equal(await cached(heroUrl, mode), true, `hero ${mode} cached`);
  for (const mode of ["card", "card-480", "thumb"]) assert.equal(await cached(entryUrl, mode), true, `entry ${mode} cached`);
  for (const mode of ["image-1200", "full"]) assert.equal(await cached(entryUrl, mode), false, `entry ${mode} skipped`);
  for (const mode of ["avatar-48", "avatar"]) assert.equal(await cached(iconUrl, mode), true, `icon ${mode} cached`);
  assert.equal(await cached(flashUrl, "card"), false, "flash image skipped");
  assert.equal(await cached(relatedUrl, "card"), false, "related image skipped");
});

test("surface media warmers respect COLLECT_ENABLED and warm only each surface's rendered renditions", async (t) => {
  installModules(SERVER_MODULES);
  t.after(() => installModules([]));
  const cached = (url: string, mode: string) => {
    const key = createHash("sha256").update(`${mode}|${url}`).digest("hex");
    return access(path.join(config.dataDir, "imgcache", key.slice(0, 2), key)).then(() => true, () => false);
  };
  const epicUrl = `${base}/surface-epic.png`;
  const steamUrl = `${base}/surface-steam.png`;
  const rankUrl = `${base}/surface-rank.png`;
  const hotUrl = `${base}/surface-hot.png`;
  const hotIconUrl = `${base}/surface-hot-icon.png`;

  await saveOffers({
    freeFetchedAt: new Date().toISOString(),
    pricesFetchedAt: new Date().toISOString(),
    priceSince: "2026-11-01",
    lowsFetchedAt: new Date().toISOString(),
    steamLowTotal: 1,
    steamLowOrder: "topsellers",
    free: [{
      store: "epic", storeName: "Epic", title: "Free Game", url: "https://store.epicgames.com/p/free",
      originalPrice: 1000, currency: "CNY", startsAt: null, endsAt: null, sourceId: "epic",
      image: { url: epicUrl, width: 1200, height: 675, alt: "Free", sourceUrl: "https://store.epicgames.com/p/free" },
    }],
    steam: [],
    steamLows: [{
      appid: 730, title: "Steam Deal", url: "https://store.steampowered.com/app/730/", currency: "CNY",
      normalPrice: 1000, finalPrice: 500, discountPercent: 50, lowPrice: 500,
      lowAt: "2026-11-01T00:00:00.000Z", checkedAt: "2026-11-18T00:00:00.000Z",
      itadId: "018d937f-21e1-728e-86d7-9acb3c59f2bb", itadUrl: "https://isthereanydeal.com/game/cs2/",
      image: { url: steamUrl, width: 460, height: 215, alt: "Steam Deal", sourceUrl: "https://store.steampowered.com/app/730/" },
    }],
  });
  await updateRankings(() => ({
    fetchedAt: new Date().toISOString(),
    genres: {
      action: {
        fetchedAt: new Date().toISOString(),
        items: [{
          rank: 1, appid: 10, title: "Action Hit", url: "https://store.steampowered.com/app/10/",
          isFree: false, finalPrice: 1000, normalPrice: null, discountPercent: 0, currency: "CNY",
          reviewLabel: "特别好评", percentPositive: 90, reviewCount: 1000, releaseDate: "2025-01-01",
          image: { url: rankUrl, width: 460, height: 215, alt: "Action Hit", sourceUrl: "https://store.steampowered.com/app/10/" },
        }],
      },
    },
  }));

  const s1 = `hot-media-a-${T}`;
  const s2 = `hot-media-b-${T}`;
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, icon_url)
    VALUES (${s1}, 'Hot Source A', 'rss', 'T1', 'editorial', ${hotIconUrl}),
           (${s2}, 'Hot Source B', 'rss', 'T2', 'editorial', NULL)
    ON CONFLICT (id) DO NOTHING`;
  const [story] = await sql<{ id: number }[]>`INSERT INTO stories (public_id, title) VALUES (${randomUUID()}, 'Hot Surface Story') RETURNING id`;
  const [fact] = await sql<{ id: number }[]>`INSERT INTO facts (public_id, story_id, title) VALUES (${randomUUID()}, ${story!.id}, 'Hot Fact') RETURNING id`;
  const recentAt = new Date(Date.now() - 30 * 60_000);
  const insertHotItem = async (sid: string, suffix: string, withImage: boolean) => {
    const { articleId } = await upsertMaterial({
      sourceId: sid, url: `${base}/news/hot-${suffix}`, title: `Hot ${suffix}`,
      publishedAt: recentAt, discoveredAt: recentAt, bodyHtml: `<p>Hot ${suffix}</p>`, bodyText: `Hot ${suffix}`, bodyStatus: "ok", via: "import",
    });
    await sql`UPDATE articles SET card_image = ${withImage ? sql.json({ url: hotUrl, width: 1200, height: 675, alt: "Hot", sourceUrl: `${base}/news/hot-${suffix}` } as never) : null},
      processing_state = 'analyzed', grouping_status = 'complete' WHERE id = ${articleId}`;
    await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, score, selected)
      VALUES (${articleId}, 1, 'rule', 'pass', 'releases', ${`热点 ${suffix}`}, ${`摘要 ${suffix}`}, 90, true)`;
    await sql`INSERT INTO publications (article_id, source_id, channel, title, url, published_at, discovered_at, timeline_at, visible_after, sort_at, visibility, eligible, selected, score, body_mode, summary, fact_id, story_id)
      VALUES (${articleId}, ${sid}, 'news', ${`热点 ${suffix}`}, ${`${base}/news/hot-${suffix}`}, ${recentAt}, ${recentAt}, ${recentAt}, ${recentAt}, ${recentAt}, 'public', true, true, 90, 'summary', ${`摘要 ${suffix}`}, ${fact!.id}, ${story!.id})`;
    await sql`INSERT INTO fact_articles (fact_id, article_id, role) VALUES (${fact!.id}, ${articleId}, ${withImage ? "primary" : "report"})`;
    await sql`INSERT INTO story_signals (story_id, article_id, source_id, participant_key, kind, observed_at)
      VALUES (${story!.id}, ${articleId}, ${sid}, ${`src:${sid}`}, 'editorial', ${recentAt})`;
  };
  await insertHotItem(s1, "one", true);
  await insertHotItem(s2, "two", false);
  await computeHotRanking();

  const beforeOff = new Map(hits);
  const previous = process.env.COLLECT_ENABLED;
  process.env.COLLECT_ENABLED = "false";
  try {
    for (const r of await Promise.all([prepareSurfaceMedia("offers"), prepareSurfaceMedia("rankings"), prepareSurfaceMedia("picks"), prepareSurfaceMedia("hot")])) {
      assert.deepEqual(r, { renditions: 0, failed: 0, animatedSaved: 0, avifSaved: 0 });
    }
    assert.deepEqual(hits, beforeOff);
  } finally {
    if (previous === undefined) delete process.env.COLLECT_ENABLED;
    else process.env.COLLECT_ENABLED = previous;
  }

  const offersRes = await prepareSurfaceMedia("offers");
  assert.equal(offersRes.failed, 0);
  for (const mode of ["card", "card-480", "thumb", "image-1200"]) assert.equal(await cached(epicUrl, mode), true, `epic ${mode}`);
  assert.equal(await cached(epicUrl, "full"), false);
  for (const mode of ["card", "card-480", "thumb", "image-1200"]) assert.equal(await cached(steamUrl, mode), true, `steam ${mode}`);
  assert.equal(await cached(steamUrl, "full"), false);

  const rankingsRes = await prepareSurfaceMedia("rankings");
  assert.equal(rankingsRes.failed, 0);
  for (const mode of ["card", "card-480", "thumb", "image-1200"]) assert.equal(await cached(rankUrl, mode), true, `rank ${mode}`);
  assert.equal(await cached(rankUrl, "full"), false);

  const hotRes = await prepareSurfaceMedia("hot");
  assert.equal(hotRes.failed, 0);
  for (const mode of ["card", "card-480", "thumb", "image-1200"]) assert.equal(await cached(hotUrl, mode), true, `hot ${mode}`);
  assert.equal(await cached(hotUrl, "full"), false);
  for (const mode of ["avatar-48", "avatar"]) assert.equal(await cached(hotIconUrl, mode), true, `hot icon ${mode}`);
});
