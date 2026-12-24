// Model-engine discussion-post behavior without an embedding service (the old no-key path):
// posts skip analysis and go straight to grouping; without references they stay unmatched and no
// rematch, lexical recall or group_signal model call happens; a post replying to/quoted by a report
// still attaches natively; history waits behind live work and founds no event.
// Hybrid lexical signal recall/rematch behavior is covered in hybrid-signals.test.ts.
import { stub, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@gamesnews/backend/db";
import { upsertMaterial } from "@gamesnews/backend/content/materials";
import { groupArticle } from "@gamesnews/backend/events/group";
import { queueProcessing, settleNonEditorial } from "@gamesnews/backend/jobs/content";
import { stopBoss } from "@gamesnews/backend/jobs/queue";
import { publishArticle } from "@gamesnews/backend/publication/publish";

const T = tag();
const EDITORIAL = `test-sig-ed-${T}`;
const SIGNAL = `test-sig-hs-${T}`;

let batchCalls = 0;
let signalJudgeCalls = 0;
const provider = await stub((_hit, req) => {
  const body = JSON.parse(req.body) as { messages?: Array<{ role: string; content: string }> };
  const user = body.messages?.find((m) => m.role === "user")?.content ?? "";
  const post = user.startsWith("【帖子】");
  if (post) signalJudgeCalls += 1;
  else if (!user.includes("报道 A")) batchCalls += 1;
  const candidates = user.split("【候选 C").slice(1).length;
  const decisions = Array.from({ length: candidates }, (_, i) => ({ id: `C${i + 1}`, relation: "SAME_OCCURRENCE", confidence: 0.95, note: "" }));
  const answer = user.includes("报道 A")
    ? { a: "发布", b: "发布", relation: "SAME_OCCURRENCE", difference: "", confidence: 0.95 }
    : post
      ? { decisions }
      : { query: "发布", decisions, selection: { addsValue: true, reason: "fixture news" } };
  return { id: "stub", choices: [{ message: { content: JSON.stringify(answer) } }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } };
});
for (const name of ["DASHSCOPE_BASE_URL", "DEEPSEEK_BASE_URL", "XIAOMI_MIMO_BASE_URL"]) process.env[name] = `${provider.url}/v1`;
for (const name of ["DASHSCOPE_API_KEY", "DEEPSEEK_API_KEY", "XIAOMI_MIMO_API_KEY"]) process.env[name] = "test-key";

async function job(articleId: string) {
  const [j] = await sql<{ name: string; priority: number; data: { signalOnly?: boolean } }[]>`
    SELECT name, priority, data FROM pgboss.job WHERE singleton_key = ${articleId} ORDER BY created_on DESC LIMIT 1`;
  return j ?? null;
}

async function report(suffix: string, opts: { title: string; backfill?: string; publishedAt?: Date }) {
  const { articleId } = await upsertMaterial({
    sourceId: EDITORIAL, url: `https://example.com/sig-${T}-${suffix}`, title: opts.title, bodyText: "Body.", bodyStatus: "ok", via: "fetch",
    publishedAt: opts.publishedAt ?? new Date(), backfill: opts.backfill ?? null,
  });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, score, selected, output)
            VALUES (${articleId}, 1, 'rule', 'pass', 'releases', ${opts.title}, '摘要', 80, false, ${sql.json({ fact: { title: opts.title } })})`;
  await publishArticle(articleId);
  return articleId;
}

async function signalCallReceipts(articleId: string) {
  return sql`SELECT id FROM receipts WHERE purpose = 'group_signal' AND subject = ${`article:${articleId}`}`;
}

before(async () => {
  await sql`UPDATE budgets SET per_minute = 1000, per_hour = 10000, per_day = 100000 WHERE service IN ('dashscope', 'deepseek')`;
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at) VALUES
            (${EDITORIAL}, 'Test editorial', 'rss', 'T1', 'editorial', '2100-01-01'),
            (${SIGNAL}, 'Test signal', 'rss', 'T2', 'hot_signal', '2100-01-01')`;
});
after(async () => {
  await provider.close();
  await stopBoss();
  await closeDb();
});

test("model engine without embeddings: a discussion post skips analysis, stays unmatched, is not rematched and never calls group_signal", async () => {
  const postText = `收购 同一事件 ${T}`;
  const { articleId: postId } = await upsertMaterial({ sourceId: SIGNAL, url: `https://example.com/sig-${T}-post`, title: postText, bodyText: postText, via: "fetch", publishedAt: new Date() });
  await queueProcessing(postId);
  const queued = await job(postId);
  assert.deepEqual([queued?.name, queued?.priority, queued?.data.signalOnly], ["events.group", -1, true], "straight to grouping, behind reports");

  assert.deepEqual(await settleNonEditorial(postId), { group: true });
  assert.equal((await groupArticle(postId, { signalOnly: true })).verdict, "signal-unmatched");
  // The old no-embedding short-circuit returns before writing a decision (the post stays for the repair sweep).
  assert.equal((await sql`SELECT 1 FROM grouping_decisions WHERE article_id = ${postId}`).length, 0);

  const signalJudgements = signalJudgeCalls;
  // Even with identical wording, the model engine does not use lexical signal recall without embeddings.
  const reportId = await report("first", { title: postText });
  const founded = await groupArticle(reportId);
  assert.deepEqual([founded.verdict, founded.rematched], ["new-story", 0], "no lexical rematch in the model engine");
  assert.deepEqual(await job(postId), queued, "no post job was queued again");
  assert.equal((await groupArticle(postId, { signalOnly: true })).verdict, "signal-unmatched");
  assert.equal(signalJudgeCalls, signalJudgements, "no group_signal judge call");
  assert.equal((await signalCallReceipts(postId)).length, 0, "no group_signal receipt");
});

test("model engine: a post quoting a post not yet collected still attaches natively when the original arrives", async () => {
  const tweetId = `9${Date.now()}`;
  const { articleId: postId } = await upsertMaterial({
    sourceId: SIGNAL, url: `https://x.com/emberfan/status/1${Date.now()}`, title: `EMBERFALL IS OUT! ${T}`, via: "fetch", publishedAt: new Date(),
    xPost: { tweetId: `1${Date.now()}`, authorName: "Fan", handle: "emberfan", text: "EMBERFALL IS OUT!", quoted: { authorName: "Lantern Studio", handle: "LanternGames", text: "Introducing", url: `https://x.com/LanternGames/status/${tweetId}` } },
  });
  assert.deepEqual(await settleNonEditorial(postId), { group: true });
  assert.equal((await groupArticle(postId, { signalOnly: true })).verdict, "signal-unmatched");

  const title = `Lantern Studio 发布 ${T} Emberfall`;
  const first = await groupArticle(await report("quoted-first", { title }));
  const { articleId: originalId } = await upsertMaterial({
    sourceId: EDITORIAL, url: `https://x.com/LanternGames/status/${tweetId}`, title, bodyText: "Introducing.", bodyStatus: "ok",
    via: "fetch", publishedAt: new Date(), xPost: { tweetId, authorName: "Lantern Studio", handle: "LanternGames", text: `Introducing ${T} Emberfall` },
  });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, score, selected, output)
            VALUES (${originalId}, 1, 'rule', 'pass', 'releases', ${title}, '摘要', 80, false, ${sql.json({ fact: { title: "Emberfall" } })})`;
  const joined = await groupArticle(originalId);
  assert.equal(joined.verdict, "same-fact");
  assert.equal(joined.storyId, first.storyId);
  assert.equal(joined.reclaimed, 1);
  assert.equal((await job(postId))?.data.signalOnly, true);

  const again = await groupArticle(postId, { signalOnly: true });
  assert.deepEqual([again.verdict, again.storyId], ["signal-native", first.storyId]);
  assert.equal((await signalCallReceipts(postId)).length, 0, "the native reference needs no group_signal model call");
  assert.ok(batchCalls > 0, "the original report still used group_article");
});

test("model engine: history waits behind live work and founds no event; a new source's post from today is news", async () => {
  const old = await report("old", { title: `旧闻 ${T}`, backfill: "first-import", publishedAt: new Date(Date.now() - 30 * 86_400_000) });
  await queueProcessing(old, { step: "analyze" });
  assert.deepEqual([(await job(old))?.name, (await job(old))?.priority], ["content.analyze", -2]);
  assert.equal((await groupArticle(old)).verdict, "historical");
  assert.equal((await sql`SELECT 1 FROM fact_articles WHERE article_id = ${old}`).length, 0);

  const fresh = await report("fresh", { title: `新闻 ${T}`, backfill: "first-import", publishedAt: new Date(Date.now() - 3_600_000) });
  await queueProcessing(fresh, { step: "analyze" });
  assert.equal((await job(fresh))?.priority, 0);
  assert.notEqual((await groupArticle(fresh)).verdict, "historical");
  assert.equal((await sql`SELECT 1 FROM fact_articles WHERE article_id = ${fresh}`).length, 1);
});
