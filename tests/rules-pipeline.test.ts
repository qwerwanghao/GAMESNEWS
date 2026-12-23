// Rule-based pipeline (production default): deterministic prefilter, structure, copy, grouping and
// digests; only the compact single selection-score call reaches a model.
import { pointModels, stub, tag } from "./setup.ts";
process.env.GAMESNEWS_PIPELINE_ENGINE = "rules";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@gamesnews/backend/db";
import { upsertMaterial } from "@gamesnews/backend/content/materials";
import { analyzeArticle, RULE_SCORE_BODY_CHARS, selectionThreshold } from "@gamesnews/backend/editorial/analyze";
import { groupArticle } from "@gamesnews/backend/events/group";
import { composeStoryDigest } from "@gamesnews/backend/events/digest";
import { loadStoryDetail } from "@gamesnews/backend/publication/stories";
import { loadItemDetail } from "@gamesnews/backend/publication/detail";
import { pipelineEngine } from "@gamesnews/backend/editorial/engine";
import { stopBoss } from "@gamesnews/backend/jobs/queue";
import { analysisStep } from "./analysis-steps.ts";

const T = tag();
const SOURCE = `rules-source-${T}`;
const EXCLUDED = `rules-excluded-${T}`;
const T1 = selectionThreshold({ tier: "T1" })!;

interface Req { step: string; body: { messages: Array<{ role: string; content: unknown }> }; user: string }
const requests: Req[] = [];
const provider = await stub((_hit, req) => {
  const body = JSON.parse(req.body) as { messages: Array<{ role: string; content: unknown }> };
  const last = body.messages[body.messages.length - 1]!.content;
  const user = typeof last === "string" ? last : JSON.stringify(last);
  requests.push({ step: analysisStep(req.body), body, user });
  const score = user.includes("LOW_SCORE") ? T1 - 15 : T1 + 1;
  return { id: `rule-stub-${requests.length}`, choices: [{ message: { content: JSON.stringify({ attentionScore: score }) } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } };
});
pointModels(provider.url);

before(async () => {
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at) VALUES
    (${SOURCE}, 'Rules test source', 'rss', 'T1', 'editorial', '2100-01-01'),
    (${EXCLUDED}, 'Rules excluded source', 'rss', 'EXCLUDE_MP', 'editorial', '2100-01-01')`;
});
after(async () => {
  await provider.close();
  await stopBoss();
  await closeDb();
});

const article = async (sourceId: string, marker: string, extra: Record<string, unknown> = {}) =>
  (await upsertMaterial({
    sourceId, url: `https://example.com/${marker}-${T}`, title: `${marker} 星海远征 登陆 PC 与主机`,
    bodyText: `${marker} 星海远征 是一款新作，今天公布发售日期并开启测试。后续内容说明玩法、平台和价格。`,
    bodyStatus: "ok", via: "fetch", publishedAt: new Date("2026-12-23T01:00:00Z"), ...extra,
  } as never)).articleId;

const row = async (id: string) =>
  (await sql<{ origin: string; model: string | null; relevance: string; selected: boolean; score: string | null; title_zh: string; summary_zh: string; title_en: string | null; summary_en: string | null; category: string | null; tags: string[]; subjects: string[]; reason_zh: string | null; receipt_ids: string[]; output: Record<string, any> }[]>`
    SELECT origin, model, relevance, selected, score, title_zh, summary_zh, title_en, summary_en, category, tags, subjects, reason_zh, receipt_ids, output
    FROM analyses WHERE article_id = ${id} ORDER BY id DESC LIMIT 1`)[0]!;

test("rules: the production default is rules even without an environment override", () => {
  const previous = process.env.GAMESNEWS_PIPELINE_ENGINE;
  delete process.env.GAMESNEWS_PIPELINE_ENGINE;
  try {
    assert.equal(pipelineEngine(), "rules");
  } finally {
    process.env.GAMESNEWS_PIPELINE_ENGINE = previous;
  }
});

test("rules: Chinese article uses deterministic structure/copy and one compact score call", async () => {
  requests.length = 0;
  const tail = "TAIL_MUST_NOT_BE_SENT_TO_SCORE";
  const body = "星海远征今日公布发售日期并开启测试，支持 PC 与主机跨平台联机。".repeat(8) + "补充：".repeat(700) + tail;
  const id = (await upsertMaterial({
    sourceId: SOURCE, url: `https://example.com/zh-${T}`, title: `星海远征 公布发售日 登陆 PC 与主机`,
    bodyText: body, bodyStatus: "ok", via: "fetch", publishedAt: new Date("2026-12-23T01:00:00Z"),
  } as never)).articleId;
  const res = await analyzeArticle(id);
  assert.equal(res!.output!.selected, true);
  assert.deepEqual(requests.map((r) => r.step), ["score"], "prefilter/structure/understand/summarize never call a model");
  assert.equal(requests[0]!.body.messages[0]!.role, "system");
  assert.ok(requests[0]!.user.includes("正文节选"));
  assert.ok(!requests[0]!.user.includes(tail), "score sees only the compact lead");
  assert.ok(requests[0]!.user.length < RULE_SCORE_BODY_CHARS + 300);
  const r = await row(id);
  assert.equal(r.origin, "rule");
  assert.equal(r.receipt_ids.length, 1);
  assert.equal(r.title_zh, "星海远征 公布发售日 登陆 PC 与主机");
  assert.ok(r.summary_zh.includes("星海远征今日公布发售日期"));
  assert.ok(Array.from(r.summary_zh).length <= 190);
  assert.equal(r.category, "releases");
  assert.ok(r.tags.includes("游戏发售"));
  assert.deepEqual(r.subjects, []);
  assert.equal(r.output.writer, "understand");
  assert.equal(r.output.prefilter.label, "PASS");
  assert.equal(r.output.scope, "single");
  assert.ok(r.output.fact.title.length <= 60);
  assert.ok(r.output.fact.evidence);
  assert.equal(r.reason_zh, null);
});

test("rules: foreign copy stays original, low score uses summarize path, no extra model calls", async () => {
  requests.length = 0;
  const id = (await upsertMaterial({
    sourceId: SOURCE, url: `https://example.com/en-${T}`, title: `NVIDIA announces RTX 6090 GPU launch`,
    bodyText: `NVIDIA announced the RTX 6090 GPU today with new DLSS features. LOW_SCORE pricing and availability follow.`,
    bodyStatus: "ok", via: "fetch", publishedAt: new Date("2026-12-23T01:00:00Z"),
  } as never)).articleId;
  const res = await analyzeArticle(id);
  assert.equal(res!.output!.selected, false);
  assert.deepEqual(requests.map((r) => r.step), ["score"], "foreign articles no longer call summarize/understand");
  const r = await row(id);
  assert.equal(r.origin, "rule");
  assert.equal(r.title_zh, "NVIDIA announces RTX 6090 GPU launch");
  assert.equal(r.title_en, "NVIDIA announces RTX 6090 GPU launch");
  assert.ok(r.summary_zh.startsWith("NVIDIA announced the RTX 6090 GPU"));
  assert.ok(Array.from(r.summary_zh).length <= 190);
  assert.equal(r.output.writer, "summarize");
  assert.equal(r.category, "hardware");
  assert.ok(r.tags.includes("硬件新品"));
  assert.ok(r.subjects.includes("nvidia"));
  assert.equal(r.output.scope, "single");
});

test("rules: an unscored source makes no model call; an off-domain item is blocked deterministically", async () => {
  requests.length = 0;
  const id = await article(EXCLUDED, "EXCLUDED");
  await analyzeArticle(id);
  assert.equal(requests.length, 0, "EXCLUDE_MP is not scored and other steps are deterministic");
  const r = await row(id);
  assert.equal(r.origin, "rule");
  assert.equal(r.model, null);
  assert.equal(r.score, null);
  assert.equal(r.selected, false);
  assert.ok(r.title_zh.includes("星海远征"));

  const off = (await upsertMaterial({
    sourceId: SOURCE, url: `https://example.com/off-${T}`, title: "电影明星八卦周报",
    bodyText: "这是电视剧综艺和天气预报的内容。", bodyStatus: "ok", via: "fetch",
  } as never)).articleId;
  const offRes = await analyzeArticle(off);
  assert.equal(offRes!.output!.relevance, "block");
  assert.equal(requests.length, 0, "BLOCK happens before the score call");
  const offRow = await row(off);
  assert.equal(offRow.origin, "rule");
  assert.equal(offRow.output.prefilter.label, "BLOCK");
});

test("rules: grouping and digests are deterministic, same URL/card rules still link and publish", async () => {
  requests.length = 0;
  const first = await article(SOURCE, "GROUP");
  const analyzed = await analyzeArticle(first);
  assert.equal(analyzed!.output!.selected, true);
  const grouped = await groupArticle(first);
  assert.equal(grouped.verdict, "new-story");
  assert.ok(grouped.factId && grouped.storyId);
  assert.equal(requests.length, 1, "grouping called no model");
  const [pub] = await sql<{ selected: boolean; visibility: string; story_id: number | null; fact_id: number | null }[]>`
    SELECT selected, visibility, story_id, fact_id FROM publications WHERE article_id = ${first}`;
  assert.deepEqual({ ...pub }, { selected: true, visibility: "public", story_id: grouped.storyId, fact_id: grouped.factId });

  // Same news from another source with the same copy: the lexical card rule joins the existing fact/story.
  const second = (await upsertMaterial({
    sourceId: SOURCE, url: `https://example.com/group-other-${T}`, title: `GROUP 星海远征 登陆 PC 与主机`,
    bodyText: `GROUP 星海远征 是一款新作，今天公布发售日期并开启测试。后续内容说明玩法、平台和价格。`,
    bodyStatus: "ok", via: "fetch", publishedAt: new Date("2026-12-23T01:05:00Z"),
  } as never)).articleId;
  await analyzeArticle(second);
  const joined = await groupArticle(second);
  assert.equal(joined.verdict, "same-card");
  assert.equal(joined.factId, grouped.factId);
  assert.equal(joined.storyId, grouped.storyId);
  assert.equal(requests.length, 2, "only the two score calls; no grouping/review model");
  const digest = await composeStoryDigest(grouped.storyId!);
  assert.equal(digest.updated, true);
  assert.equal(requests.length, 2, "the two-report digest used rules, no digest model");
  const [story] = await sql<{ digest: string | null; digest_en: string | null; title: string }[]>`SELECT digest, digest_en, title FROM stories WHERE id = ${grouped.storyId}`;
  assert.ok(story!.digest && story!.digest.length >= 10);
  assert.ok(story!.digest.includes("星海远征"));
  assert.ok(story!.digest_en && story!.digest_en.length >= 10);
  assert.equal((await composeStoryDigest(grouped.storyId!)).updated, false, "unchanged inputs keep the digest");
  assert.equal(requests.length, 2);
  const detail = await loadStoryDetail(grouped.storyId!);
  assert.ok(detail && detail.reportCount === 2 && detail.digest);
  const item = await loadItemDetail(first, "zh");
  assert.equal(item.kind, "found");
  if (item.kind === "found") {
    assert.equal(item.item.title, "GROUP 星海远征 登陆 PC 与主机");
    assert.ok(item.item.summary?.includes("星海远征"));
  }
});
