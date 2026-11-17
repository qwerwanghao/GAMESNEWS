import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import http from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { after, test } from "node:test";
import sharp from "sharp";
import { config } from "@aihot/backend/config";
import { closeDb, sql } from "@aihot/backend/db";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { ensureCardImage, verifyCardImage, cardCandidates } from "@aihot/backend/content/card-image";
import { prepareArticleMedia } from "@aihot/backend/media/prepare";
import { publishArticleTx } from "@aihot/backend/publication/publish";
import { installModules } from "@aihot/backend/modules";
import { stopBoss, QUEUES, getBoss } from "@aihot/backend/jobs/queue";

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

async function news(suffix: string, bodyHtml: string | null, media: unknown[] = []) {
  const sourceId = `card-${T}-${suffix}`;
  const published = new Date("2026-01-02T03:04:05Z");
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode) VALUES (${sourceId}, 'Publisher', 'rss', 'T1', 'editorial')`;
  const { articleId } = await upsertMaterial({ sourceId, url: `${base}/news/${suffix}`, title: `News ${suffix}`, publishedAt: published,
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

test("budget exhaustion leaves the article retryable rather than auditing it as missing", async () => {
  const id = await news("budget", null, [{ kind: "image", url: `${base}/budget.png` }]);
  const before = hits.get("/budget.png") ?? 0;
  const code = `
    import assert from "node:assert/strict";
    import { config } from "@aihot/backend/config";
    import { sql, closeDb } from "@aihot/backend/db";
    import { ensureCardImage } from "@aihot/backend/content/card-image";
    import { ImageBudgetExceeded } from "@aihot/backend/media/images";
    import { recordUpstream } from "@aihot/backend/media/upstream";
    config.allowPrivateNetworkFetch = true;
    const id = ${JSON.stringify(id)};
    recordUpstream(1);
    await assert.rejects(ensureCardImage(id), ImageBudgetExceeded);
    assert.equal((await sql\`SELECT card_image FROM articles WHERE id = \${id}\`)[0].card_image, null);
    assert.equal((await sql\`SELECT 1 FROM audit_log WHERE action = 'article.card-image' AND subject = \${'content:' + id}\`).length, 0);
    const now = Date.now();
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
  await sql`UPDATE publications SET visibility = 'withdrawn' WHERE article_id = ${hidden}`;

  const auditsBefore = (await sql`SELECT count(*)::int AS n FROM audit_log WHERE action = 'article.card-image'`)[0]!.n;
  const beforeDryRun = new Map(hits);
  const dry = await backfillCardImages({ apply: false });
  assert.ok(dry.summary.processed >= 2, "public items without a card image are processed");
  assert.equal(dry.manifest.find((m) => m.id === withImage)?.status, "unverified");
  assert.equal(dry.manifest.find((m) => m.id === without)?.status, "unverified");
  assert.deepEqual(hits, beforeDryRun, "the default dry run does not fetch or change upstream budget state");
  assert.equal(dry.manifest.find((m) => m.id === hidden), undefined, "withdrawn material is not public news");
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
  const again = await backfillCardImages({ apply: true });
  assert.equal(again.manifest.find((m) => m.id === withImage), undefined, "a filled image is not revisited");
  assert.equal((await sql`SELECT count(*)::int AS n FROM audit_log WHERE action = 'article.card-image' AND subject = ${`content:${without}`}`)[0]!.n, 1);
});
