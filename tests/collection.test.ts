// Collection picks up where it stopped: an X search longer than one run continues in later runs until
// it meets the old watermark (no post in between is skipped, no page is bought twice). The watermark
// alone bounds it: posts made weeks before the account was added are kept too.
import { gate, Reply, stub, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { config } from "@gamesnews/backend/config";
import { closeDb, sql } from "@gamesnews/backend/db";
import { stopBoss } from "@gamesnews/backend/jobs/queue";
import { collectSource } from "@gamesnews/backend/sources/collect";

const T = tag();
const X_SOURCE = `test-x-${T}`;

// SocialData: 45 posts newer than the watermark, newest first half a day apart, 2 a page; `cursor` is the page number.
const BASE = BigInt(Date.now()) * 1000n;
const WATERMARK = BASE + 100n;
const POSTS = Array.from({ length: 45 }, (_, i) => BASE + 145n - BigInt(i));
const tweet = (id: bigint) => ({
  id_str: String(id), tweet_created_at: new Date(Date.now() - Number(BASE + 145n - id) * 12 * 3_600_000).toISOString(),
  full_text: `Post ${id} ${T}`, lang: "en", user: { name: "Test account", screen_name: `acct${T}` },
});
let heldResponse: (() => Promise<unknown>) | null = null;
const socialdata = await stub(async (_hit, req) => {
  if (heldResponse) return heldResponse();
  const u = new URL(req.url, "http://stub");
  const since = BigInt(/since_id:(\d+)/.exec(u.searchParams.get("query") ?? "")?.[1] ?? "0");
  const page = Number(u.searchParams.get("cursor") ?? 0);
  const ids = POSTS.filter((id) => id > since);
  return { tweets: ids.slice(page * 2, page * 2 + 2).map(tweet), next_cursor: (page + 1) * 2 < ids.length ? String(page + 1) : null };
});

process.env.SOCIALDATA_BASE_URL = socialdata.url;
process.env.SOCIALDATA_API_KEY = "test-key";
config.allowPrivateNetworkFetch = true;

before(async () => {
  await sql`UPDATE budgets SET per_minute = 1000, per_hour = 10000, per_day = 100000 WHERE service = 'socialdata'`;
  await sql`INSERT INTO sources (id, name, kind, config, tier, participation_mode, cursor, next_fetch_at)
            VALUES (${X_SOURCE}, 'Test X', 'x_search', ${sql.json({ query: `from:acct${T}` })}, 'T1', 'editorial',
                    ${sql.json({ initializedAt: new Date().toISOString(), lastTweetId: String(WATERMARK) })}, '2100-01-01')`;
});
after(async () => {
  await socialdata.close();
  await stopBoss();
  await closeDb();
});

test("an X search longer than one run is read to the old watermark over the next runs", async () => {
  const stored = async () => Number((await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM articles WHERE source_id = ${X_SOURCE}`)[0]!.n);
  const cursor = async () => (await sql<{ cursor: { lastTweetId: string; xBacklog?: unknown[] } }[]>`SELECT cursor FROM sources WHERE id = ${X_SOURCE}`)[0]!.cursor;

  const first = await collectSource(X_SOURCE, { force: true });
  assert.equal(first.status, "ok");
  assert.equal(await stored(), 40, "a run reads its own pages and ten more of the stretch left over");
  assert.equal((await cursor()).lastTweetId, String(BASE + 145n), "the watermark moves to the newest post");
  assert.equal((await cursor()).xBacklog?.length, 1, "the unread stretch is kept for the next run");
  const [run] = await sql<{ detail: { truncated: boolean; backlog: number } }[]>`SELECT detail FROM fetch_runs WHERE source_id = ${X_SOURCE} ORDER BY id DESC LIMIT 1`;
  assert.deepEqual([run!.detail.truncated, run!.detail.backlog], [true, 1], "the admin sees the stretch still to read");

  const receipts = await sql`SELECT status FROM receipts WHERE service = 'socialdata' AND subject = ${`source:${X_SOURCE}`}`;
  assert.equal(receipts.length, 20);
  assert.ok(receipts.every((r) => r.status === "completed"), "stored pages complete with the saved coverage, including backlog pages");

  const second = await collectSource(X_SOURCE, { force: true });
  assert.equal(second.status, "ok");
  assert.equal(await stored(), 45, "every post between the old watermark and the newest is stored");
  assert.equal((await cursor()).xBacklog, undefined, "nothing is left to read");
  assert.equal(socialdata.hits(), 20 + 1 + 3, "no page is requested twice");
});

test("a stretch left over for days is given up instead of bought again", async () => {
  const stale = new Date(Date.now() - 5 * 86_400_000).toISOString();
  const query = `from:acct${T} since_id:${BASE + 1n}`;
  await sql`UPDATE sources SET cursor = cursor || ${sql.json({ xBacklog: [{ query, next: "0", at: stale }] })}
            WHERE id = ${X_SOURCE}`;
  const res = await collectSource(X_SOURCE, { force: true });
  assert.equal(res.status, "ok");
  const [kept] = await sql<{ cursor: { xBacklog?: unknown[] } }[]>`SELECT cursor FROM sources WHERE id = ${X_SOURCE}`;
  assert.equal(kept!.cursor.xBacklog, undefined, "the old stretch is not kept");
  const paid = await sql`SELECT id FROM receipts WHERE request->>'query' = ${query}`;
  assert.equal(paid.length, 0, "the old stretch's page is not requested again");
  const [run] = await sql<{ detail: { dropped: number } }[]>`SELECT detail FROM fetch_runs WHERE source_id = ${X_SOURCE} ORDER BY id DESC LIMIT 1`;
  assert.equal(run!.detail.dropped, 1, "the admin sees the stretch given up");
});

test("finishing an in-flight collection cannot overwrite a source's paused state", async () => {
  for(const failed of [false,true]) {
    const id=`paused-${failed}-${T}`,entered=gate(),release=gate();
    await sql`INSERT INTO sources(id,name,kind,config) VALUES(${id},${id},'x_search',${sql.json({query:`from:paused${failed}${T}`})})`;
    heldResponse=async()=>{entered.open();await release.promise;return failed?new Reply(400,{error:"refused source"}):{tweets:[]};};
    try {
      const collecting=collectSource(id,{force:true});
      await entered.promise;
      await sql`UPDATE sources SET enabled=false,health='paused' WHERE id=${id}`;
      release.open();
      assert.equal((await collecting).status,failed?'failed':'ok');
      assert.equal((await sql`SELECT health FROM sources WHERE id=${id}`)[0]!.health,'paused');
    } finally {release.open();heldResponse=null;}
  }
});

test("sitemap intake stores verified body bytes without an extraction job, redirect follow or paid fallback", async () => {
  const { MockAgent, getGlobalDispatcher, setGlobalDispatcher } = await import("undici");
  const { extractArticleBody } = await import("@gamesnews/backend/content/article-body");
  const { QUEUES } = await import("@gamesnews/backend/jobs/queue");
  const previous = getGlobalDispatcher();
  const mock = new MockAgent();
  mock.disableNetConnect();
  setGlobalDispatcher(mock);
  const id = "map-" + T;
  const base = "https://publisher.invalid";
  const news = base + "/en/news/";
  const src = { url: base + "/sitemap.xml", parseMode: "sitemap", allowUrlPrefixes: [news] };
  const hits: string[] = [];
  const now = Date.now();
  const date = (name: string) => new Date(now - (name === "old" ? 7 * 86400000 : 60000)).toISOString();
  const pages = ["old", "new", "redirect"];
  const pool = mock.get(base);
  const respond = (slug: string) => {
    hits.push(slug);
    if (slug === "map") return `<urlset>${pages.map(n => `<url><loc>${news + n}</loc><lastmod>${date(n)}</lastmod></url>`).join("")}</urlset>`;
    return `<html><head><link rel="canonical" href="${news + slug}"><meta property="article:published_time" content="${date(slug)}"></head>
      <body><article><h1>${slug}</h1><p>${slug === "empty" ? "" : "Gameplay and tournament details for the regional competition. ".repeat(20)}</p></article></body></html>`;
  };
  pool.intercept({ path: "/sitemap.xml" }).reply(200, () => respond("map")).persist();
  pool.intercept({ path: "/en/news/redirect" }).reply(() => {
    hits.push("redirect");
    return { statusCode: 302, data: "", responseOptions: { headers: { location: base + "/trap" } } };
  }).persist();
  pool.intercept({ path: /.*/ }).reply(200, ({ path }) => respond(path.split("/").at(-1)!)).persist();
  try {
    await sql`INSERT INTO sources(id,name,kind,tier,config,cursor) VALUES (${id},'Local sitemap','web_list','T1',${sql.json(src)},
      ${sql.json({initializedAt: new Date(now - 9 * 86400000).toISOString()})})`;
    const before = await sql`SELECT count(*) FROM receipts`;
    const result = await collectSource(id);
    assert.equal(result.created, 2);
    const articles = await sql`SELECT id,title,backfill,body_status,body_text FROM articles WHERE source_id=${id} ORDER BY title`;
    assert.deepEqual(articles.map(a => [a.title,a.backfill,a.body_status]), [["new",false,"ok"],["old",true,"ok"]]);
    for (const a of articles) {
      assert.match(a.body_text, /regional competition/);
      assert.equal(await extractArticleBody(a.id), "skipped");
      const jobs = await sql`SELECT name FROM pgboss.job WHERE data->>'articleId'=${a.id}`;
      assert.deepEqual(jobs.map(j => j.name), [QUEUES.analyze]);
    }
    assert.deepEqual(hits, ["map","new","redirect","old"]);
    await sql`UPDATE articles SET body_status='pending',body_text=NULL,body_html=NULL WHERE id=${articles[0]!.id}`;
    assert.equal(await extractArticleBody(articles[0]!.id), "unconfirmed");
    pages.splice(0, 3, "empty");
    assert.equal((await collectSource(id)).status, "failed");
    assert.deepEqual(hits.slice(4), ["map","empty"]);
    assert.deepEqual(await sql`SELECT count(*) FROM receipts`, before);
  } finally { setGlobalDispatcher(previous); await mock.close(); }
});
