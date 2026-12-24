// Hybrid discussion-post grouping: lexical recall/judgeSignal/auto-attach and lexical rematchSignals
// fast path. Model-engine behavior (signal-unmatched short-circuit, rematch 0) is covered in signals.test.ts.
import { stub, tag } from "./setup.ts";
process.env.GAMESNEWS_PIPELINE_ENGINE = "hybrid";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@gamesnews/backend/db";
import { upsertMaterial } from "@gamesnews/backend/content/materials";
import { mergeStories, moveToFact, requestRegroup } from "@gamesnews/backend/events/corrections";
import { groupArticle } from "@gamesnews/backend/events/group";
import { heatRows } from "@gamesnews/backend/events/hot";
import { queueProcessing, settleNonEditorial } from "@gamesnews/backend/jobs/content";
import { stopBoss } from "@gamesnews/backend/jobs/queue";
import { publishArticle } from "@gamesnews/backend/publication/publish";

const T = tag();
const EDITORIAL = `test-sig-ed-${T}`;
const SIGNAL = `test-sig-hs-${T}`;

/**
 * A topic token of 18 CJK Extension-A characters that shares no character (and so no bigram) with
 * any other token of this run: lexical recall compares character bigrams, so texts sharing a token
 * are similar while unrelated fixtures score zero.
 */
const used = new Set<number>();
let drawn = 0;
function topic() {
  let out = "";
  while (out.length < 18) {
    const code = 0x3400 + ((drawn * 97 + drawn * drawn * 13) % 0x19c0);
    drawn += 1;
    if (used.has(code)) continue;
    used.add(code);
    out += String.fromCharCode(code);
  }
  return out;
}

let postJudgements = 0;
/** The candidates the judge was shown for the last post. */
let shown: string[] = [];
const provider = await stub((_hit, req) => {
  const body = JSON.parse(req.body) as { messages?: Array<{ role: string; content: string }> };
  const user = body.messages?.find((m) => m.role === "user")?.content ?? "";
  const post = user.startsWith("【帖子】");
  const candidates = user.split("【候选 C").slice(1);
  if (post) [postJudgements, shown] = [postJudgements + 1, candidates];
  const no = post && user.split("\n\n")[0]!.includes("NOPE");
  const decisions = candidates.map((candidate, i) => ({
    id: `C${i + 1}`, relation: i === 0 && !no && !candidate.includes("OTHER") ? "SAME_OCCURRENCE" : "UNRELATED", confidence: 0.95, note: "",
  }));
  const pair = user.includes("报道 A");
  const answer = pair
    ? { a: "发布", b: "发布", relation: "SAME_OCCURRENCE", difference: "", confidence: 0.95 }
    : { query: "收购", decisions, selection: { addsValue: true, reason: "fixture news" } };
  return { id: "stub", choices: [{ message: { content: JSON.stringify(answer) } }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } };
});
for (const name of ["DASHSCOPE_BASE_URL", "DEEPSEEK_BASE_URL"]) process.env[name] = `${provider.url}/v1`;
for (const name of ["DASHSCOPE_API_KEY", "DEEPSEEK_API_KEY"]) process.env[name] = "test-key";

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

/** A discussion post found (and published) `hoursAgo`, recorded the way collection records it. */
async function post(suffix: string, title: string, hoursAgo: number, body?: string) {
  const at = new Date(Date.now() - hoursAgo * 3_600_000);
  const { articleId } = await upsertMaterial({
    sourceId: SIGNAL, url: `https://example.com/sig-${T}-${suffix}`, title, via: "fetch", publishedAt: at,
    ...(body !== undefined ? { bodyText: body, bodyStatus: "ok" } : {}),
  });
  await sql`UPDATE articles SET discovered_at = ${at} WHERE id = ${articleId}`;
  assert.deepEqual(await settleNonEditorial(articleId), { group: true });
  return articleId;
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

test("a discussion post that came before any report is grouped again when a report founds its fact", async () => {
  const t = topic();
  const { articleId: postId } = await upsertMaterial({ sourceId: SIGNAL, url: `https://example.com/sig-${T}-post`, title: `收购 ${t}`, via: "fetch", publishedAt: new Date() });
  await queueProcessing(postId);
  const queued = await job(postId);
  assert.deepEqual([queued?.name, queued?.priority, queued?.data.signalOnly], ["events.group", -1, true], "straight to grouping, behind reports");

  assert.deepEqual(await settleNonEditorial(postId), { group: true });
  assert.equal((await groupArticle(postId, { signalOnly: true })).verdict, "signal-unmatched");
  const [decided] = await sql<{ verdict: string }[]>`SELECT verdict FROM grouping_decisions WHERE article_id = ${postId}`;
  assert.equal(decided?.verdict, "signal-unmatched", "a post that found nothing is recorded as such");

  const reportId = await report("first", { title: `收购 ${t}` });
  const founded = await groupArticle(reportId);
  assert.equal(founded.verdict, "new-story");
  assert.equal(founded.rematched, 1);
  assert.deepEqual([(await job(postId))?.name, (await job(postId))?.data.signalOnly], ["events.group", true]);

  // The worker takes the job; here the test decides it.
  const again = await groupArticle(postId, { signalOnly: true });
  assert.equal(again.verdict, "signal");
  assert.equal(again.storyId, founded.storyId);
});

test("a revised discussion post replaces its old story's heat and removes it when no story matches", async () => {
  const [a, b, c] = [topic(), topic(), topic()];
  const at = new Date(Date.now() - 60_000);
  const first = await groupArticle(await report("revision-first", { title: `发布 ${a}`, publishedAt: at }));
  const second = await groupArticle(await report("revision-second", { title: `安全 ${b}`, publishedAt: at }));
  const material = (text: string) => ({ sourceId: SIGNAL, url: `https://example.com/sig-${T}-revision`, title: `讨论 ${text}`, bodyText: `讨论 ${text}`, bodyStatus: "ok" as const, via: "fetch" as const, publishedAt: at });
  const { articleId } = await upsertMaterial(material(a));
  await settleNonEditorial(articleId);
  assert.equal((await groupArticle(articleId, { signalOnly: true })).storyId, first.storyId);
  const participants = async () => {
    const rows = await heatRows(new Date(), [], [first.storyId!, second.storyId!]);
    return [first, second].map((s) => Number(rows.find((r) => Number(r.story_id) === s.storyId)?.participants ?? 0));
  };
  assert.deepEqual(await participants(), [2, 1]);
  assert.equal((await upsertMaterial(material(b))).revised, true);
  await settleNonEditorial(articleId);
  assert.equal((await groupArticle(articleId, { signalOnly: true })).storyId, second.storyId);
  assert.deepEqual((await sql`SELECT story_id FROM story_signals WHERE article_id = ${articleId}`).map((r) => Number(r.story_id)), [second.storyId]);
  assert.deepEqual(await participants(), [1, 2]);
  assert.equal((await upsertMaterial(material(c))).revised, true);
  await settleNonEditorial(articleId);
  assert.equal((await groupArticle(articleId, { signalOnly: true })).verdict, "signal-unmatched");
  assert.equal((await sql`SELECT 1 FROM story_signals WHERE article_id = ${articleId}`).length, 0);
  assert.deepEqual(await participants(), [1, 1]);
});

test("a post revised away from its story is matched again when a report of its new subject arrives", async () => {
  const [a, b] = [topic(), topic()];
  const at = new Date(Date.now() - 60_000);
  const first = await groupArticle(await report("rematch-first", { title: `发布 ${a}`, publishedAt: at }));
  const material = (text: string) => ({ sourceId: SIGNAL, url: `https://example.com/sig-${T}-rematch`, title: `讨论 ${text}`, bodyText: `讨论 ${text}`, bodyStatus: "ok" as const, via: "fetch" as const, publishedAt: at });
  const { articleId } = await upsertMaterial(material(a));
  await settleNonEditorial(articleId);
  assert.equal((await groupArticle(articleId, { signalOnly: true })).storyId, first.storyId);
  assert.equal((await upsertMaterial(material(b))).revised, true);
  await settleNonEditorial(articleId);
  assert.equal((await groupArticle(articleId, { signalOnly: true })).verdict, "signal-unmatched");
  const founded = await groupArticle(await report("rematch-second", { title: `安全 ${b}`, publishedAt: at }));
  assert.equal(founded.rematched, 1, "an earlier attachment no longer holds the post back");
  assert.equal((await groupArticle(articleId, { signalOnly: true })).storyId, founded.storyId);
});

test("an earlier no to a fact does not withdraw the attachment to it made since", async () => {
  const t = topic();
  const at = new Date(Date.now() - 60_000);
  const { storyId } = await groupArticle(await report("earlier-no", { title: `发布 ${t}`, publishedAt: at }));
  const material = (title: string) => ({ sourceId: SIGNAL, url: `https://example.com/sig-${T}-earlier-no-post`, title, bodyText: title, bodyStatus: "ok" as const, via: "fetch" as const, publishedAt: at });
  const { articleId } = await upsertMaterial(material(`NOPE，初看 ${t}`));
  await settleNonEditorial(articleId);
  assert.equal((await groupArticle(articleId, { signalOnly: true })).verdict, "signal-unmatched");
  const revise = async (title: string) => {
    assert.equal((await upsertMaterial(material(title))).revised, true);
    await settleNonEditorial(articleId);
  };
  await revise(`再看 ${t}`);
  assert.equal((await groupArticle(articleId, { signalOnly: true, regroup: true })).storyId, storyId);
  await revise(`三看 ${t}`);
  assert.equal((await groupArticle(articleId, { signalOnly: true })).storyId, storyId);
  assert.deepEqual((await sql`SELECT story_id FROM story_signals WHERE article_id = ${articleId}`).map((r) => Number(r.story_id)), [storyId]);
});

test("a late re-evaluation that finds nothing keeps a post's heat in a story recall can no longer reach", async () => {
  const [a, b] = [topic(), topic()];
  const reportId = await report("late-first", { title: `发布 ${a}` });
  const { storyId } = await groupArticle(reportId);
  const material = (text: string) => ({ sourceId: SIGNAL, url: `https://example.com/sig-${T}-late`, title: `讨论 ${text}`, bodyText: `讨论 ${text}`, bodyStatus: "ok" as const, via: "fetch" as const, publishedAt: new Date() });
  const { articleId } = await upsertMaterial(material(a));
  await settleNonEditorial(articleId);
  assert.equal((await groupArticle(articleId, { signalOnly: true })).storyId, storyId);
  // A withdrawn report found later stays in the story but is no recall evidence.
  const withdrawn = await report("late-withdrawn", { title: `发布 ${a} 再次` });
  assert.equal((await groupArticle(withdrawn)).storyId, storyId);
  await sql`UPDATE publications SET visibility = 'withdrawn' WHERE article_id = ${withdrawn}`;
  await sql`UPDATE articles SET discovered_at = now() - interval '20 days' WHERE id = ${reportId}`;
  assert.equal((await upsertMaterial(material(b))).revised, true);
  await settleNonEditorial(articleId);
  assert.equal((await groupArticle(articleId, { signalOnly: true })).verdict, "signal-unmatched");
  assert.deepEqual((await sql`SELECT story_id FROM story_signals WHERE article_id = ${articleId}`).map((r) => Number(r.story_id)), [storyId]);
});

test("history waits behind live work and founds no event; a new source's post from today is news", async () => {
  const old = await report("old", { title: `旧闻 ${topic()}`, backfill: "first-import", publishedAt: new Date(Date.now() - 30 * 86_400_000) });
  await queueProcessing(old, { step: "analyze" });
  assert.deepEqual([(await job(old))?.name, (await job(old))?.priority], ["content.analyze", -2]);
  assert.equal((await groupArticle(old)).verdict, "historical");
  assert.equal((await sql`SELECT 1 FROM fact_articles WHERE article_id = ${old}`).length, 0);

  const fresh = await report("fresh", { title: `新闻 ${topic()}`, backfill: "first-import", publishedAt: new Date(Date.now() - 3_600_000) });
  await queueProcessing(fresh, { step: "analyze" });
  assert.equal((await job(fresh))?.priority, 0);
  assert.notEqual((await groupArticle(fresh)).verdict, "historical");
  assert.equal((await sql`SELECT 1 FROM fact_articles WHERE article_id = ${fresh}`).length, 1);
});

test("a discussion post that quotes a post not yet collected joins its story when the original arrives", async () => {
  // A fan account's "EMBERFALL 5.5 IS OUT!" quoted the studio's post a minute before it was collected; the
  // original then joined the fact a report had already founded (same-fact: no new fact, no rematch).
  const tweetId = `9${Date.now()}`;
  const t = topic();
  const alone = topic();
  const { articleId: postId } = await upsertMaterial({
    sourceId: SIGNAL, url: `https://x.com/emberfan/status/1${Date.now()}`, title: `EMBERFALL IS OUT! ${alone}`, via: "fetch", publishedAt: new Date(),
    xPost: { tweetId: `1${Date.now()}`, authorName: "Fan", handle: "emberfan", text: "EMBERFALL IS OUT!", quoted: { authorName: "Lantern Studio", handle: "LanternGames", text: "Introducing", url: `https://x.com/LanternGames/status/${tweetId}` } },
  });
  assert.deepEqual(await settleNonEditorial(postId), { group: true });
  assert.equal((await groupArticle(postId, { signalOnly: true })).verdict, "signal-unmatched");

  const title = `Lantern Studio 发布 ${t} Emberfall`;
  const first = await groupArticle(await report("quoted-first", { title }));
  const { articleId: originalId } = await upsertMaterial({
    sourceId: EDITORIAL, url: `https://x.com/LanternGames/status/${tweetId}`, title, bodyText: "Introducing.", bodyStatus: "ok",
    via: "fetch", publishedAt: new Date(), xPost: { tweetId, authorName: "Lantern Studio", handle: "LanternGames", text: `Introducing ${t} Emberfall` },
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
});

test("a post from earlier in the heat window is grouped again when a report founds its fact; one past the window is not", async () => {
  // Techmeme had PHP2Shell nine hours before the first report; the six-hour look-back missed it.
  const t = topic();
  const recent = await post("hw-recent", `未确认缺陷 ${t} 近期`, 20);
  const old = await post("hw-old", `较早缺陷 ${t} 旧闻`, 50);
  for (const id of [recent, old]) assert.equal((await groupArticle(id, { signalOnly: true })).verdict, "signal-unmatched");

  const founded = await groupArticle(await report("hw", { title: `缺陷披露 ${t}` }));
  assert.deepEqual([founded.verdict, founded.rematched], ["new-story", 1]);
  assert.equal((await job(recent))?.data.signalOnly, true);
  assert.equal(await job(old), null, "it no longer counts for heat");
});

test("a report that joins a fact wakes the earlier posts close to it", async () => {
  const [a, b] = [topic(), topic()];
  const postId = await post("join", `反应 ${b}细节`, 1);
  assert.equal((await groupArticle(postId, { signalOnly: true })).verdict, "signal-unmatched");

  const founded = await groupArticle(await report("join-1", { title: `${a}首发` }));
  assert.deepEqual([founded.verdict, founded.rematched], ["new-story", 0], "not close to the first report");
  const joined = await groupArticle(await report("join-2", { title: `${a}首发 ${b}细节` }));
  assert.deepEqual([joined.verdict, joined.storyId, joined.rematched], ["same-fact", founded.storyId, 1]);

  const again = await groupArticle(postId, { signalOnly: true });
  assert.deepEqual([again.verdict, again.storyId], ["signal", founded.storyId]);
});

test("a post that joins a fact recalls it for posts close to it, earlier ones too; the judge still decides", async () => {
  // PHP2Shell: posts about the warning, the patches and sites going offline were far from the reports
  // about researchers finding the flaws, and close to each other.
  const [a, b] = [topic(), topic()];
  const warningId = await post("peer-warning", `警告 ${b}`, 3);
  assert.equal((await groupArticle(warningId, { signalOnly: true })).verdict, "signal-unmatched");
  const founded = await groupArticle(await report("peer", { title: `发现 ${a}` }));
  assert.deepEqual([founded.verdict, founded.rematched], ["new-story", 0]);

  const patchId = await post("peer-patch", `警告 ${b} 补丁 ${a}`, 1);
  const attached = await groupArticle(patchId, { signalOnly: true });
  assert.deepEqual([attached.verdict, attached.storyId, attached.rematched], ["signal", founded.storyId, 1], "the earlier warning is close to this post");
  const woken = await groupArticle(warningId, { signalOnly: true });
  assert.deepEqual([woken.verdict, woken.storyId], ["signal", founded.storyId]);

  const judged = postJudgements;
  const twinId = await post("peer-again", `警告 ${b} 补丁 ${a}`, 0);
  const twin = await groupArticle(twinId, { signalOnly: true });
  assert.deepEqual([twin.verdict, twin.storyId, postJudgements - judged], ["signal", founded.storyId, 1], "a post identical to another post still goes to the judge");
});

test("a post the judge already answered for a fact is not woken by more evidence of that fact", async () => {
  const [a, y] = [topic(), topic()];
  const founded = await groupArticle(await report("once-1", { title: `发布 ${a}` }));
  const postId = await post("once", `NOPE，另看 ${a}${y}`, 1);
  assert.equal((await groupArticle(postId, { signalOnly: true })).verdict, "signal-unmatched", "the judge saw the fact and said no");

  const joined = await groupArticle(await report("once-2", { title: `发布 ${a}详情 ${y}${topic()}` }));
  assert.deepEqual([joined.verdict, joined.storyId, joined.rematched], ["same-fact", founded.storyId, 0]);
});

test("a fact the judge said a post is not about is not offered again when another fact wakes the post", async () => {
  const [a, b] = [topic(), topic()];
  await groupArticle(await report("answered-1", { title: `OTHER 发布 ${a}` }));
  const takeId = await post("answered", `OTHER 另看 ${a}${b}`, 1);
  assert.equal((await groupArticle(takeId, { signalOnly: true })).verdict, "signal-unmatched", "the judge said no to the first fact");

  const founded = await groupArticle(await report("answered-2", { title: `发布 ${b}` }));
  assert.deepEqual([founded.verdict, founded.rematched], ["new-story", 1]);
  const again = await groupArticle(takeId, { signalOnly: true });
  assert.deepEqual([again.verdict, again.storyId, shown.length], ["signal", founded.storyId, 1], "only the new fact went to the judge");
});

test("a post an editor moved recalls the fact they chose, not the one the model picked", async () => {
  const [a, b, m] = [topic(), topic(), topic()];
  const launch = await groupArticle(await report("moved-1", { title: `起飞 ${a}` }));
  const pricing = await groupArticle(await report("moved-2", { title: `定价 ${b}` }));
  await mergeStories(pricing.storyId!, launch.storyId!, "test: one story", "test");
  const movedId = await post("moved", `反应 ${a} ${m}`, 2);
  assert.deepEqual([(await groupArticle(movedId, { signalOnly: true })).verdict], ["signal"], "the model put it with the launch");
  const [fact] = await sql<{ public_id: string }[]>`SELECT public_id FROM facts WHERE id = ${pricing.factId!}`;
  await moveToFact(movedId, fact!.public_id, "test: about the pricing", "test");

  const laterId = await post("moved-later", `后续 ${m}`, 1);
  await groupArticle(laterId, { signalOnly: true });
  const [decision] = await sql<{ candidates: Array<{ id: number }> }[]>`SELECT candidates FROM grouping_decisions WHERE article_id = ${laterId} ORDER BY id DESC LIMIT 1`;
  assert.deepEqual(decision!.candidates.map((c) => c.id), [pricing.factId], "the moved post stands for the editor's fact only");
});

test("an editor's regroup asks the judge again about a fact it said no to; grouping on its own does not", async () => {
  const t = topic();
  const launch = await groupArticle(await report("regroup-fact", { title: `发布 ${t}` }));
  const takeId = await post("regroup-take", `NOPE，看法 ${t}`, 1);
  const offered = async () => (await sql<{ candidates: Array<{ id: number }> }[]>`
    SELECT candidates FROM grouping_decisions WHERE article_id = ${takeId} ORDER BY id DESC LIMIT 1`)[0]!.candidates.map((c) => c.id);
  assert.equal((await groupArticle(takeId, { signalOnly: true })).verdict, "signal-unmatched");
  assert.deepEqual(await offered(), [launch.factId], "the judge said no to the launch");
  assert.equal((await groupArticle(takeId, { signalOnly: true })).verdict, "signal-unmatched");
  assert.deepEqual(await offered(), [], "grouped again on its own, it is not asked again");

  await requestRegroup(takeId, `regroup-${T}`);
  const [queued] = await sql<{ data: { regroup?: boolean } }[]>`SELECT data FROM pgboss.job WHERE singleton_key = ${`manual:group:${takeId}:regroup-${T}`}`;
  assert.equal(queued?.data.regroup, true);
  assert.equal((await groupArticle(takeId, { regroup: queued!.data.regroup })).verdict, "signal-unmatched");
  assert.deepEqual(await offered(), [launch.factId], "the editor's regroup offers the launch again");
});


test("hybrid signals: lexical rematch wakes an earlier post without a model call; judgeSignal records group_signal; high similarity attaches directly", async () => {
  const judgedStart = postJudgements;
  // Lexical rematch: post title/body vs report title+summary share the topic token (~0.85),
  // above the 0.72 rematch bar and below the 0.92 auto-attach bar.
  const t = topic();
  const postId = await post("hyb-judge", `讨论 ${t}`, 1);
  assert.equal((await groupArticle(postId, { signalOnly: true })).verdict, "signal-unmatched");
  const [maxBefore] = await sql<{ id: number }[]>`SELECT coalesce(max(id), 0) AS id FROM receipts`;
  const founded = await groupArticle(await report("hyb-judge-report", { title: `发布 ${t}` }));
  assert.deepEqual([founded.verdict, founded.rematched], ["new-story", 1]);
  assert.equal(postJudgements, judgedStart, "rematch itself made no model call");
  assert.equal((await sql`SELECT 1 FROM pgboss.job WHERE singleton_key = ${postId} AND name = 'events.group'`).length, 1);
  const rematchPurposes = await sql<{ purpose: string }[]>`SELECT purpose FROM receipts WHERE id > ${maxBefore!.id} ORDER BY id`;
  assert.ok(!rematchPurposes.some((r) => r.purpose === "group_signal"), "no group_signal model call during rematch");

  const attached = await groupArticle(postId, { signalOnly: true });
  assert.deepEqual([attached.verdict, attached.storyId], ["signal", founded.storyId]);
  assert.equal(postJudgements, judgedStart + 1, "mid-similarity post goes through judgeSignal");
  const judgeReceipts = await sql<{ purpose: string; subject: string }[]>`
    SELECT purpose, subject FROM receipts WHERE id > ${maxBefore!.id} AND purpose = 'group_signal'`;
  assert.deepEqual(judgeReceipts.map((r) => r.subject), [`article:${postId}`], "judgeSignal uses purpose group_signal");

  // Auto attach: identical report text and post text score 1.0, above the 0.92 auto bar (no judge call).
  const t2 = topic();
  const direct = await groupArticle(await report("hyb-auto-report", { title: `发布 ${t2}` }));
  const autoId = await post("hyb-auto", `发布 ${t2}`, 1, "摘要");
  const autoJudgements = postJudgements;
  const autoResult = await groupArticle(autoId, { signalOnly: true });
  assert.deepEqual([autoResult.verdict, autoResult.storyId], ["signal", direct.storyId]);
  assert.equal(postJudgements, autoJudgements, "high-similarity post attaches without judgeSignal");
  assert.equal((await sql`SELECT 1 FROM receipts WHERE purpose = 'group_signal' AND subject = ${`article:${autoId}`}`).length, 0);
});
