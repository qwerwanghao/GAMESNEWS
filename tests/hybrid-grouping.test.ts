// Hybrid grouping and digest behavior: model group_article stays, card dedupe is bilingual rule
// similarity without model calls, no review/fact-review/story/story-review/card/card-review calls,
// low-similarity merges are left unconfirmed, and story digests use the model for single and
// multi-report stories (rules/model keep their old behavior).
import { getBoss, stopBoss } from "@gamesnews/backend/jobs/queue";
import { pointModels, stub, tag } from "./setup.ts";
process.env.GAMESNEWS_PIPELINE_ENGINE = "hybrid";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@gamesnews/backend/db";
import { upsertMaterial } from "@gamesnews/backend/content/materials";
import { analyzeArticle, MERGED_SYSTEM } from "@gamesnews/backend/editorial/analyze";
import { BATCH_SYSTEM, PAIR_SYSTEM } from "@gamesnews/backend/events/relate";
import { composeStoryDigest, DIGEST_SYSTEM } from "@gamesnews/backend/events/digest";
import { groupArticle } from "@gamesnews/backend/events/group";
import { consolidate } from "@gamesnews/backend/events/consolidate";
import { loadTimeline } from "@gamesnews/backend/publication/timeline";

const T = tag();
const SOURCE = `hyb-group-${T}`;
let mergedCopies = new Map<string, { zhTitle: string; zhSummary: string; enTitle: string; enSummary: string; score: number }>();
let batchRelation: "UNRELATED" | "SAME_OCCURRENCE" | "SAME_STORY" | "ROUNDUP" = "UNRELATED";
let batchSelection = { addsValue: true, reason: "fixture news" };
let pairCalls = 0;
let digestCalls = 0;
let batchCalls = 0;

const copyFor = (title: string, summary: string, enTitle: string, enSummary: string, score = 88) => ({
  attentionScore: score,
  scope: "single",
  category: "releases",
  subtype: "新作公布",
  platforms: ["PC"],
  topics: [],
  tags: ["新作公布", "PC"],
  subjects: [],
  fact: null,
  itemType: "game_release",
  authorRole: "observer",
  titleZh: title,
  titleEn: enTitle,
  summaryZh: summary,
  summaryEn: enSummary,
  reasonZh: "",
  reasonEn: "",
});

const provider = await stub((_hit, req) => {
  const body = JSON.parse(req.body) as { messages: Array<{ role: string; content: unknown }> };
  const system = String(body.messages.find((m) => m.role === "system")?.content ?? "");
  const userContent = body.messages.find((m) => m.role === "user")?.content;
  const user = typeof userContent === "string" ? userContent : JSON.stringify(userContent ?? "");
  if (system === MERGED_SYSTEM) {
    const marker = [...mergedCopies.keys()].find((key) => user.includes(`标识 ${key}。`));
    const found = marker ? mergedCopies.get(marker)! : { zhTitle: "默认标题", zhSummary: "默认摘要内容说明。", enTitle: "Default title", enSummary: "Default summary text.", score: 88 };
    const copy = copyFor(found.zhTitle, found.zhSummary, found.enTitle, found.enSummary, found.score);
    return { choices: [{ message: { content: JSON.stringify(copy) } }], usage: { prompt_tokens: 10, completion_tokens: 10 } };
  }
  if (system === DIGEST_SYSTEM) {
    digestCalls += 1;
    return {
      choices: [{ message: { content: JSON.stringify({
        title: "事件综述标题", titleEn: "Story recap title",
        digest: "本文综述该事件的多条公开报道与最新进展。", digestEn: "A recap of the public reports and latest developments of this story.",
      }) } }],
      usage: { prompt_tokens: 10, completion_tokens: 10 },
    };
  }
  if (system === BATCH_SYSTEM) {
    batchCalls += 1;
    const ids = [...user.matchAll(/【候选 (C\d+)】/g)].map((m) => m[1]!);
    return {
      choices: [{ message: { content: JSON.stringify({
        query: "新作公布", decisions: ids.map((id) => ({ id, relation: batchRelation, confidence: 0.95, note: "" })), selection: batchSelection,
      }) } }],
      usage: { prompt_tokens: 10, completion_tokens: 10 },
    };
  }
  if (system === PAIR_SYSTEM) {
    pairCalls += 1;
    return { choices: [{ message: { content: JSON.stringify({ a: "a", b: "b", relation: "SAME_OCCURRENCE", difference: "", confidence: 0.95 }) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } };
  }
  return { choices: [{ message: { content: "{}" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } };
});

before(async () => {
  await getBoss();
  pointModels(provider.url, ["deepseek-flash", "glm-5.3-flash"]);
  process.env.LLM_BASE_URL = `${provider.url}/v1`;
  process.env.LLM_API_KEY = "test-key";
  process.env.LLM_MODEL = "test-model";
  process.env.MERGED_MODEL = "deepseek-flash";
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at) VALUES
    (${SOURCE}, 'Hybrid grouping source', 'rss', 'T1', 'editorial', '2100-01-01')`;
});
after(async () => {
  await provider.close();
  await stopBoss();
  await closeDb();
});

const token = (n: number) => Array.from({ length: 18 }, (_, i) => String.fromCharCode(0x3400 + n * 30 + i)).join("");
const latin = (n: number) => `q${Array.from({ length: 22 }, (_, i) => String.fromCharCode(97 + ((n * 13 + i * 7 + (i >> 1) * 3) % 26))).join("")}`;

async function article(marker: string, score = 88, body = `标识 ${marker}。星海远征今日公布发售日期，支持 PC 与主机。`) {
  const { articleId } = await upsertMaterial({
    sourceId: SOURCE, url: `https://example.com/hybg-${T}-${marker}`, title: `星海远征公布发售日期 ${marker}`,
    bodyText: body, bodyStatus: "ok", via: "fetch", publishedAt: new Date(),
  });
  return articleId;
}

async function release(id: string) {
  await sql`UPDATE publications SET visible_after = visible_after - interval '1 minute' WHERE article_id = ${id}`;
}

async function maxReceiptId() {
  return Number((await sql<{ id: number }[]>`SELECT coalesce(max(id), 0) AS id FROM receipts`)[0]!.id);
}

async function purposesAfter(id: number) {
  return (await sql<{ purpose: string; subject: string }[]>`SELECT purpose, subject FROM receipts WHERE id > ${id} ORDER BY id`).map((r) => r.purpose);
}

const FORBIDDEN = ["group_review", "group_card", "group_card_review", "group_fact_review", "group_story", "group_story_review"];

test("hybrid: card dedupe matches bilingual rule similarity across different Chinese copy, keeps group_article and calls no review/card models", async () => {
  const enTitle = `Star Voyage announces release date ${latin(1)}`;
  const enSummary = `Star Voyage will launch on PC and consoles with a detailed release plan ${latin(1)}.`;
  mergedCopies.set("ALPHA", { zhTitle: "星海远征公布发售日期", zhSummary: "星海远征今日公布发售日期，支持 PC 与主机。", enTitle, enSummary, score: 88 });
  mergedCopies.set("BETA", { zhTitle: "暗影行动开启全新赛季", zhSummary: "暗影行动推出全新赛季与角色外观内容。", enTitle, enSummary, score: 88 });
  batchRelation = "UNRELATED";
  const before = await maxReceiptId();
  const alpha = await article("ALPHA");
  await analyzeArticle(alpha);
  const first = await groupArticle(alpha);
  assert.equal(first.verdict, "new-story");
  assert.ok(first.factId && first.storyId);
  await release(alpha);

  const beta = await article("BETA");
  await analyzeArticle(beta);
  const second = await groupArticle(beta);
  assert.deepEqual([second.verdict, second.factId, second.storyId], ["same-card", first.factId, first.storyId], "English fields match even though Chinese copy differs");
  const purposes = await purposesAfter(before);
  assert.ok(purposes.filter((p) => p === "merged_article").length >= 2);
  assert.equal(pairCalls, 0, "no model card comparison or review call");
  for (const purpose of FORBIDDEN) assert.ok(!purposes.includes(purpose), `no ${purpose} call in hybrid`);
  const timeline = await loadTimeline({ channel: "all", category: null, tag: null, limit: 40, now: new Date(Date.now() + 1000) } as never);
  assert.equal(timeline.cards.filter((c) => [alpha, beta].includes(c.item.id)).length, 1, "one card for the bilingual duplicate");
});

test("hybrid: a high-similarity merge above 0.85 joins the fact without a group_review call", async () => {
  const H = token(28);
  const copy = { zhTitle: `${H}公布更新`, zhSummary: `${H}今日公布更新内容，支持 PC 平台。`, enTitle: `High ${latin(28)} announces update`, enSummary: `High ${latin(28)} announces an update for PC.`, score: 88 };
  mergedCopies.set("HIGH1", copy);
  mergedCopies.set("HIGH2", copy);
  batchRelation = "UNRELATED";
  const h1 = await article("HIGH1");
  await analyzeArticle(h1);
  const first = await groupArticle(h1);
  assert.equal(first.verdict, "new-story");
  await release(h1);

  batchRelation = "SAME_OCCURRENCE";
  const before = await maxReceiptId();
  const h2 = await article("HIGH2");
  await analyzeArticle(h2);
  const second = await groupArticle(h2);
  assert.deepEqual([second.verdict, second.factId, second.storyId], ["same-fact", first.factId, first.storyId]);
  assert.equal(pairCalls, 0, "no group_review confirmation above 0.85");
  const purposes = await purposesAfter(before);
  assert.ok(purposes.includes("group_article"));
  assert.ok(!purposes.includes("group_review"));
  for (const purpose of FORBIDDEN) assert.ok(!purposes.includes(purpose), `no ${purpose} call`);
});

test("hybrid: a low-similarity same-occurrence merge is left unconfirmed; no group_review call", async () => {
  const L = token(20);
  const baseCopy = { zhTitle: `${L}公布发售日期`, zhSummary: `${L}今日公布发售日期，支持 PC 与主机。`, enTitle: `Base ${latin(20)} announces release date`, enSummary: `Base ${latin(20)} announces the release date on PC and consoles.`, score: 40 };
  mergedCopies.set("LOWBASE", baseCopy);
  mergedCopies.set("LOWNEW", { zhTitle: `${L}发售日期确定`, zhSummary: `${L}今日确定发售日期，支持 PC。`, enTitle: `New ${latin(21)} confirms launch date`, enSummary: `New ${latin(21)} confirms its launch date on PC.`, score: 88 });
  batchRelation = "UNRELATED";
  const baseId = await article("LOWBASE");
  await analyzeArticle(baseId);
  const base = await groupArticle(baseId);
  assert.equal(base.verdict, "new-story");
  assert.ok(base.factId);

  batchRelation = "SAME_OCCURRENCE";
  const before = await maxReceiptId();
  const newId = await article("LOWNEW");
  const analyzed = await analyzeArticle(newId);
  assert.equal(analyzed!.output!.selected, true);
  const result = await groupArticle(newId);
  assert.equal(result.verdict, "new-story", "below the 0.85 confirmation bar, hybrid does not confirm the merge");
  assert.notEqual(result.factId, base.factId);
  assert.equal(pairCalls, 0);
  const purposes = await purposesAfter(before);
  assert.ok(purposes.includes("group_article"));
  assert.ok(purposes.includes("group_article"), "group_article still decides identity");
  assert.ok(!purposes.includes("group_review"), "no group_review confirmation");
});

test("hybrid: duplicate candidate facts are not merged with a review call; consolidate makes no story model calls", async () => {
  const D = token(25);
  const copy = { zhTitle: `${D}宣布新作发售`, zhSummary: `${D}今日宣布新作即将发售，支持 PC 平台。`, enTitle: `Dup ${latin(25)} announces new release`, enSummary: `Dup ${latin(25)} announces a new release coming to PC.`, score: 40 };
  mergedCopies.set("DUP1", { ...copy, score: 40 });
  mergedCopies.set("DUP2", { ...copy, score: 40 });
  mergedCopies.set("DUP3", { ...copy, score: 88 });
  batchRelation = "UNRELATED";
  const d1 = await article("DUP1");
  await analyzeArticle(d1);
  const g1 = await groupArticle(d1);
  const d2 = await article("DUP2");
  await analyzeArticle(d2);
  const g2 = await groupArticle(d2);
  assert.notEqual(g1.factId, g2.factId, "fixture: two facts with identical copy and no card");

  batchRelation = "SAME_OCCURRENCE";
  const before = await maxReceiptId();
  const d3 = await article("DUP3");
  await analyzeArticle(d3);
  const g3 = await groupArticle(d3);
  assert.equal(g3.verdict, "same-fact");
  assert.ok(g3.factId === g1.factId || g3.factId === g2.factId);
  const purposes = await purposesAfter(before);
  assert.equal(pairCalls, 0, "no group_fact_review call");
  assert.ok(!purposes.includes("group_fact_review"));
  for (const purpose of FORBIDDEN) assert.ok(!purposes.includes(purpose), `no ${purpose} call`);
  // Both original facts still exist unmerged: the two fixture reports keep their own facts.
  const attachments = await sql<{ article_id: string; fact_id: number }[]>`SELECT article_id, fact_id FROM fact_articles WHERE article_id IN (${d1}, ${d2}) AND role IN ('primary','report')`;
  const byArticle = new Map(attachments.map((row) => [row.article_id, Number(row.fact_id)]));
  assert.equal(byArticle.get(d1), Number(g1.factId));
  assert.equal(byArticle.get(d2), Number(g2.factId));
  assert.notEqual(Number(g1.factId), Number(g2.factId));

  const [s1] = await sql<{ id: number }[]>`INSERT INTO stories (public_id, title, origin) VALUES (${randomUUID()}, 'story one', 'model') RETURNING id`;
  const [s2] = await sql<{ id: number }[]>`INSERT INTO stories (public_id, title, origin) VALUES (${randomUUID()}, 'story two', 'model') RETURNING id`;
  const beforeConsolidate = await maxReceiptId();
  assert.deepEqual(await consolidate([Number(s1!.id), Number(s2!.id)]), []);
  assert.equal((await purposesAfter(beforeConsolidate)).length, 0, "no group_story/group_story_review calls");
});

test("hybrid: story digest always calls the model, single- and multi-report; rules/model keep old behavior", async () => {
  const M1 = token(30);
  const copy = { zhTitle: `${M1}发布重要更新`, zhSummary: `${M1}今日发布重要更新并公布新内容。`, enTitle: `Multi ${latin(30)} releases major update`, enSummary: `Multi ${latin(30)} releases a major update today.`, score: 88 };
  mergedCopies.set("MULTI1", copy);
  mergedCopies.set("MULTI2", copy);
  batchRelation = "UNRELATED";
  const m1 = await article("MULTI1");
  await analyzeArticle(m1);
  const grouped = await groupArticle(m1);
  assert.ok(grouped.storyId);

  batchRelation = "SAME_OCCURRENCE";
  const m2 = await article("MULTI2");
  await analyzeArticle(m2);
  const joined = await groupArticle(m2);
  assert.deepEqual([joined.verdict, joined.storyId], ["same-fact", grouped.storyId]);

  const beforeDigest = digestCalls;
  const multi = await composeStoryDigest(grouped.storyId!);
  assert.equal(multi.updated, true);
  assert.equal(digestCalls, beforeDigest + 1, "multi-report digest calls the model in hybrid");
  const [multiStory] = await sql<{ digest: string; digest_en: string | null }[]>`SELECT digest, digest_en FROM stories WHERE id = ${grouped.storyId}`;
  assert.ok(multiStory!.digest.includes("综述"));
  assert.ok(multiStory!.digest_en?.includes("recap"));

  // Single report also calls the model in hybrid.
  const S = token(33);
  mergedCopies.set("SINGLE", { zhTitle: `${S}发布新版本`, zhSummary: `${S}今日发布新版本，带来多项修复。`, enTitle: `Single ${latin(33)} releases new patch`, enSummary: `Single ${latin(33)} releases a new patch with fixes.`, score: 88 });
  batchRelation = "UNRELATED";
  const singleId = await article("SINGLE");
  await analyzeArticle(singleId);
  const single = await groupArticle(singleId);
  const singleBefore = digestCalls;
  const hybridSingle = await composeStoryDigest(single.storyId!);
  assert.equal(hybridSingle.updated, true);
  assert.equal(digestCalls, singleBefore + 1, "single-report digest calls the model in hybrid");

  // Old engines keep their deterministic digests for single reports (no model call).
  const previous = process.env.GAMESNEWS_PIPELINE_ENGINE;
  try {
    for (const engine of ["model", "rules"] as const) {
      process.env.GAMESNEWS_PIPELINE_ENGINE = engine;
      const marker = `OLD${engine.toUpperCase()}`;
      const X = token(35 + (engine === "rules" ? 1 : 0));
      mergedCopies.set(marker, { zhTitle: `${X}发布消息`, zhSummary: `${X}今日发布消息并说明细节。`, enTitle: `Old ${latin(35)} posts news`, enSummary: `Old ${latin(35)} posts news with details.`, score: 88 });
      // Analyze under hybrid so the fixture uses merged copy; then switch only for the digest.
      process.env.GAMESNEWS_PIPELINE_ENGINE = "hybrid";
      const id = await article(marker);
      await analyzeArticle(id);
      const groupedOne = await groupArticle(id);
      const oldStoryId = groupedOne.storyId!;
      process.env.GAMESNEWS_PIPELINE_ENGINE = engine;
      const calls = digestCalls;
      const out = await composeStoryDigest(oldStoryId);
      assert.equal(out.updated, true);
      assert.equal(digestCalls, calls, `${engine}: single-report digest stays deterministic`);
      const [s] = await sql<{ digest: string }[]>`SELECT digest FROM stories WHERE id = ${oldStoryId}`;
      assert.ok(s!.digest.length >= 10);
    }
  } finally {
    process.env.GAMESNEWS_PIPELINE_ENGINE = previous;
  }
});

test("harness: digests, grouping and consolidation make no model calls for single/multi reports", async () => {
  const H1 = token(40);
  const multiCopy = { zhTitle: `${H1}发布岁末更新`, zhSummary: `${H1}今日发布岁末更新并公布新内容。`, enTitle: `Harness ${latin(40)} releases year-end update`, enSummary: `Harness ${latin(40)} releases a year-end update today.`, score: 88 };
  mergedCopies.set("HMULTI1", multiCopy);
  mergedCopies.set("HMULTI2", multiCopy);
  batchRelation = "UNRELATED";
  const m1 = await article("HMULTI1");
  await analyzeArticle(m1);
  const g1 = await groupArticle(m1);
  await release(m1);
  batchRelation = "SAME_OCCURRENCE";
  const m2 = await article("HMULTI2");
  await analyzeArticle(m2);
  const g2 = await groupArticle(m2);
  assert.deepEqual([g2.verdict, g2.storyId], ["same-fact", g1.storyId]);

  const S = token(42);
  mergedCopies.set("HSINGLE", { zhTitle: `${S}发布新版本`, zhSummary: `${S}今日发布新版本，带来多项修复。`, enTitle: `Harness single ${latin(42)} releases patch`, enSummary: `Harness single ${latin(42)} releases a patch with fixes.`, score: 88 });
  batchRelation = "UNRELATED";
  const sId = await article("HSINGLE");
  await analyzeArticle(sId);
  const gs = await groupArticle(sId);

  const previous = process.env.GAMESNEWS_PIPELINE_ENGINE;
  try {
    process.env.GAMESNEWS_PIPELINE_ENGINE = "harness";
    const beforeDigest = digestCalls;
    const multi = await composeStoryDigest(g1.storyId!);
    assert.equal(multi.updated, true);
    assert.equal(digestCalls, beforeDigest, "harness multi-report digest makes no model call");
    const [multiStory] = await sql<{ digest: string; digest_en: string }[]>`SELECT digest, digest_en FROM stories WHERE id = ${g1.storyId!}`;
    assert.ok(multiStory!.digest.includes("｜Hybrid grouping source："), "multi digest uses the dated-report template");
    assert.ok(!multiStory!.digest.includes("综述"));
    const single = await composeStoryDigest(gs.storyId!);
    assert.equal(single.updated, true);
    assert.equal(digestCalls, beforeDigest, "harness single-report digest makes no model call");
    const [singleStory] = await sql<{ digest: string }[]>`SELECT digest FROM stories WHERE id = ${gs.storyId!}`;
    assert.ok(singleStory!.digest.includes("今日发布新版本"));
    assert.ok(!singleStory!.digest.includes("综述"));

    // Rule grouping, card dedupe and consolidation under harness never reach a model.
    process.env.GAMESNEWS_PIPELINE_ENGINE = "hybrid";
    const R = token(44);
    mergedCopies.set("HRULE", { zhTitle: `${R}公布新作`, zhSummary: `${R}今日公布新作，支持 PC 平台。`, enTitle: `Harness rule ${latin(44)} announces game`, enSummary: `Harness rule ${latin(44)} announces a new game for PC.`, score: 88 });
    batchRelation = "UNRELATED";
    const ruleId = await article("HRULE");
    await analyzeArticle(ruleId);
    process.env.GAMESNEWS_PIPELINE_ENGINE = "harness";
    const beforeGroupBatch = batchCalls;
    const beforeGroupPair = pairCalls;
    const grouped = await groupArticle(ruleId);
    assert.ok(grouped.verdict.length > 0);
    assert.deepEqual(await consolidate([g1.storyId!, gs.storyId!]), []);
    assert.equal(batchCalls, beforeGroupBatch, "no group_article call under harness");
    assert.equal(pairCalls, beforeGroupPair, "no group_review/card/fact/story call under harness");
  } finally {
    process.env.GAMESNEWS_PIPELINE_ENGINE = previous;
  }
});
