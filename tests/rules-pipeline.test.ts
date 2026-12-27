// Rule-based pipeline (production default): deterministic prefilter, structure, copy, grouping and
// digests; only the compact single selection-score call reaches a model.
import { pointModels, stub, tag } from "./setup.ts";
process.env.GAMESNEWS_PIPELINE_ENGINE = "rules";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@gamesnews/backend/db";
import { upsertMaterial } from "@gamesnews/backend/content/materials";
import { analyzeArticle, RULE_SCORE_BODY_CHARS, selectionThreshold } from "@gamesnews/backend/editorial/analyze";
import { groupArticle } from "@gamesnews/backend/events/group";
import { composeStoryDigest, multiReportDigest } from "@gamesnews/backend/events/digest";
import { ruleTextSimilarity, symmetricBigramSimilarity } from "@gamesnews/backend/events/relate";
import { loadStoryDetail } from "@gamesnews/backend/publication/stories";
import { loadItemDetail } from "@gamesnews/backend/publication/detail";
import { pipelineEngine, usesHarnessPipeline, usesModelPipeline } from "@gamesnews/backend/editorial/engine";
import { stopBoss } from "@gamesnews/backend/jobs/queue";
import type { DigestReport } from "@gamesnews/backend/publication/story-evidence";
import { analysisStep } from "./analysis-steps.ts";

const T = tag();
const SOURCE = `rules-source-${T}`;
const EXCLUDED = `rules-excluded-${T}`;
const X_SOURCE = `rules-x-${T}`;
const SIGNAL_SOURCE = `rules-signal-${T}`;
const T1 = selectionThreshold({ tier: "T1" })!;
const CARD_MIN = 0.84;
const SIGNAL_MIN = 0.80;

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
    (${EXCLUDED}, 'Rules excluded source', 'rss', 'EXCLUDE_MP', 'editorial', '2100-01-01'),
    (${X_SOURCE}, 'Rules X account', 'x_search', 'T1', 'editorial', '2100-01-01'),
    (${SIGNAL_SOURCE}, 'Rules discussion source', 'x_search', 'T2', 'hot_signal', '2100-01-01')`;
});
after(async () => {
  await provider.close();
  await stopBoss();
  await closeDb();
});

const FRESH_BASE = Date.now() - 3_600_000;
const freshAt = (offsetMin = 0) => new Date(FRESH_BASE + offsetMin * 60_000);

const article = async (sourceId: string, marker: string, extra: Record<string, unknown> = {}) =>
  (await upsertMaterial({
    sourceId, url: `https://example.com/${marker}-${T}`, title: `${marker} 星海远征 登陆 PC 与主机`,
    bodyText: `${marker} 星海远征 是一款新作，今天公布发售日期并开启测试。后续内容说明玩法、平台和价格。`,
    bodyStatus: "ok", via: "fetch", publishedAt: freshAt(0), ...extra,
  } as never)).articleId;

const row = async (id: string) =>
  (await sql<{ origin: string; model: string | null; relevance: string; selected: boolean; score: string | null; title_zh: string; summary_zh: string; title_en: string | null; summary_en: string | null; category: string | null; tags: string[]; subjects: string[]; reason_zh: string | null; receipt_ids: string[]; output: Record<string, any> }[]>`
    SELECT origin, model, relevance, selected, score, title_zh, summary_zh, title_en, summary_en, category, tags, subjects, reason_zh, receipt_ids, output
    FROM analyses WHERE article_id = ${id} ORDER BY id DESC LIMIT 1`)[0]!;

test("rules: the production default is harness even without an environment override", () => {
  const previous = process.env.GAMESNEWS_PIPELINE_ENGINE;
  delete process.env.GAMESNEWS_PIPELINE_ENGINE;
  try {
    assert.equal(pipelineEngine(), "harness");
    assert.equal(usesHarnessPipeline(), true);
  } finally {
    process.env.GAMESNEWS_PIPELINE_ENGINE = previous;
  }
});

test("rules: engine switch is passed into backend containers and toggles harness/rules/model", () => {
  const compose = readFileSync(new URL("../docker-compose.yml", import.meta.url), "utf8");
  assert.match(compose, /environment: &backend-env[\s\S]*?^\s+GAMESNEWS_PIPELINE_ENGINE:/m, "compose backend-env whitelist includes the rollback switch");
  const previous = process.env.GAMESNEWS_PIPELINE_ENGINE;
  try {
    process.env.GAMESNEWS_PIPELINE_ENGINE = "model";
    assert.equal(usesModelPipeline(), true);
    assert.equal(usesHarnessPipeline(), false);
    process.env.GAMESNEWS_PIPELINE_ENGINE = "rules";
    assert.equal(pipelineEngine(), "rules");
    assert.equal(usesModelPipeline(), false);
    assert.equal(usesHarnessPipeline(), false);
    process.env.GAMESNEWS_PIPELINE_ENGINE = "harness";
    assert.equal(pipelineEngine(), "harness");
    assert.equal(usesHarnessPipeline(), true);
    process.env.GAMESNEWS_PIPELINE_ENGINE = "unknown";
    assert.equal(pipelineEngine(), "harness");
    delete process.env.GAMESNEWS_PIPELINE_ENGINE;
    assert.equal(pipelineEngine(), "harness");
  } finally {
    if (previous === undefined) delete process.env.GAMESNEWS_PIPELINE_ENGINE;
    else process.env.GAMESNEWS_PIPELINE_ENGINE = previous;
  }
});

test("rules: Chinese article uses deterministic structure/copy and one compact score call", async () => {
  requests.length = 0;
  const tail = "TAIL_MUST_NOT_BE_SENT_TO_SCORE";
  const body = "星海远征今日公布发售日期并开启测试，支持 PC 与主机跨平台联机。".repeat(8) + "补充：".repeat(700) + tail;
  const id = (await upsertMaterial({
    sourceId: SOURCE, url: `https://example.com/zh-${T}`, title: `星海远征 公布发售日 登陆 PC 与主机`,
    bodyText: body, bodyStatus: "ok", via: "fetch", publishedAt: freshAt(0),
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
    bodyStatus: "ok", via: "fetch", publishedAt: freshAt(0),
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

  // Strong title-level blocking catches anime/concert/exhibition/live-action movie posts even with game brands in body,
  // while preserving legitimate game releases/updates/collabs mentioning anime or movie terms.
  for (const [slug, title, body] of [
    ["anime-tv", "《科學超電磁砲》動畫第4季定名《科學超電磁砲F》公開特報", "SEGA 与游戏粉丝都在关注这部全新电视动画作品的最新播出日期、制作阵容与特报宣传片内容。"],
    ["concert", "《超時空輝耀姬！》宣布K橫演唱會與巡迴展覽", "現場也將展示多款聯名商品與 game 相關周邊，並公布售票時間、會場資訊與演出嘉賓名單。"],
    ["exhibition", "台北《膽大黨Animation Works展》12/25超自然登場", "展覽現場將完整呈現原畫手稿、角色設定資料並同步販售多款紀念限定周邊商品與特典。"],
    ["movie", "PSA: Sonic's First Live-Action Movie Is Apparently Leaving Peacock", "SEGA's Sonic game fans can watch before it leaves streaming later this month."],
  ] as const) {
    const id = (await upsertMaterial({
      sourceId: SOURCE, url: `https://example.com/${slug}-${T}`, title, bodyText: body, bodyStatus: "ok", via: "fetch",
    } as never)).articleId;
    const res = await analyzeArticle(id);
    assert.equal(res!.output!.relevance, "block", title);
  }
  for (const [slug, title, body] of [
    ["anime-game", "《鬼滅之刃》改編對戰遊戲宣布登陸 Steam", "官方今日正式公布改编对战游戏的发售日期、PC 配置需求、多人联机模式与预购奖励详情。"],
    ["anime-collab", "《絕區零》動畫聯動版本更新公開", "官方公开了新版本联动角色、全新剧情关卡与限时挑战活动，预计随 2.0 版本同步上线。"],
    ["re-dlc", "《惡靈古堡 安魂曲》DLC史班瑟的迴響公開", "Capcom 今日公布了全新剧情扩展包的角色情报、可玩区域以及上线时间等详细信息。"],
  ] as const) {
    const id = (await upsertMaterial({
      sourceId: SOURCE, url: `https://example.com/${slug}-${T}`, title, bodyText: body, bodyStatus: "ok", via: "fetch",
    } as never)).articleId;
    const res = await analyzeArticle(id);
    assert.equal(res!.output!.relevance, "pass", title);
  }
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
    bodyStatus: "ok", via: "fetch", publishedAt: freshAt(5),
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
  const [story] = await sql<{ digest: string | null; digest_en: string | null; title: string; title_en: string | null }[]>`SELECT digest, digest_en, title, title_en FROM stories WHERE id = ${grouped.storyId}`;
  assert.ok(story!.digest && story!.digest.length >= 10);
  assert.ok(story!.digest.includes("星海远征"));
  assert.ok(story!.digest_en && story!.digest_en.length >= 10);
  assert.equal(story!.title_en, null, "a Chinese multi-report digest must not write a Chinese title into stories.title_en");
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
  assert.equal((await groupArticle(first)).verdict, "kept", "a repeated grouping keeps its established membership");
});

test("rules: full-text similarity rejects repeated/contained titles and generic posts, keeps same-event copy", () => {
  const same = ruleTextSimilarity(
    { title: "《星海远征》公布发售日", summary: "星海远征今日公布发售日期并开启测试，支持 PC 与主机跨平台联机。" },
    { title: "星海远征 公布发售日", summary: "星海远征公布发售日期并开启测试，支持PC与主机跨平台联机。" },
  );
  assert.ok(same >= CARD_MIN, `same event copy should match: ${same}`);
  const negatives: Array<[string, string, string | null, string, string | null]> = [
    ["same generic title, different weekly chart summary", "Steam 周销量榜", "本周榜单：星海远征第一，像素农场第二。", "Steam 周销量榜", "下周榜单完全不同的游戏和销量。"],
    ["short title contained in a longer title, different summary", "Steam 周销量榜", "本周销量榜：星海远征第一。", "Steam 周销量榜 第 52 周", "本周是新游戏发售表，许多游戏发售。"],
    ["cross-week chart", "Steam 周销量榜：2026 年第 11 周", "本周榜单：星海远征第一，像素农场第二。", "Steam 周销量榜：2026 年第 12 周", "本周榜单：暗影行动第一，足球经理第二。"],
    ["cross-week update notice", "版本更新公告", "更新内容 A：修复崩溃。", "版本更新公告", "更新内容 B：新增赛季。"],
    ["cross-week release schedule", "本周发售表", "本周发售：星海远征、像素农场。", "本周发售表", "本周发售：暗影行动、足球经理。"],
    ["short generic post vs report", "Steam 周销量榜", "新的一周开始了。", "Steam 周销量榜：2026 年第 12 周", "Valve 公布本周销量，星海远征第一。"],
    ["same recurring title with no summary", "Steam 周销量榜", null, "Steam 周销量榜", null],
  ];
  for (const [label, at, as, bt, bs] of negatives) {
    const score = ruleTextSimilarity({ title: at, summary: as }, { title: bt, summary: bs });
    assert.ok(score < SIGNAL_MIN, `${label} must not attach: ${score}`);
  }
  assert.ok(ruleTextSimilarity({ title: "完全不同的标题", summary: "摘要也不同。" }, { title: "另一个标题", summary: "其他内容。" }) < SIGNAL_MIN);
  assert.equal(symmetricBigramSimilarity("甲乙丙丁", "戊己庚辛"), 0);
});

test("rules: multiReportDigest leaves titleEn empty for Chinese-only reports", () => {
  const report = (id: string, title: string, summary: string, extra: Partial<DigestReport> = {}) => ({
    story_id: 1, id, title, title_en: null, original_title: null, summary, summary_en: null, source_name: "测试源", first_party: false,
    at: new Date("2026-12-23T01:00:00Z"), fact_id: 1, fact_subject: null, fact_action: null, fact_object: null, fact_conditions: null,
    evidence: null, structured_fact: null, ...extra,
  }) as DigestReport;
  const chinese = multiReportDigest("星海远征发售", [report("a", "星海远征公布发售日", "摘要甲。"), report("b", "星海远征开启测试", "摘要乙。")]);
  assert.equal(chinese.titleEn, "", "no Chinese fallback into title_en");
  assert.ok(chinese.digest.includes("摘要甲") && chinese.digest.includes("摘要乙"));
  const english = multiReportDigest("星海远征发售", [report("a", "标题甲", "摘要甲。"), report("b", "标题乙", "摘要乙。", { title_en: "Star Voyage launches" })]);
  assert.equal(english.titleEn, "Star Voyage launches");
});

test("rules: composite, negative duplicate-title, same-url and signal rules behave conservatively", async () => {
  requests.length = 0;
  const composite = (await upsertMaterial({
    sourceId: SOURCE, url: `https://example.com/composite-${T}`, title: "每周汇总：本周游戏发售与更新盘点",
    bodyText: "本周多款游戏发售，另有版本更新公告和折扣汇总。", bodyStatus: "ok", via: "fetch", publishedAt: freshAt(0),
  } as never)).articleId;
  const compAnalysis = await analyzeArticle(composite);
  assert.equal(compAnalysis!.output!.scope, "composite");
  const compGrouped = await groupArticle(composite);
  assert.equal(compGrouped.verdict, "roundup");
  assert.equal((await sql`SELECT 1 FROM fact_articles WHERE article_id = ${composite}`).length, 0);
  assert.equal(requests.length, 1, "composite grouped without a model");

  // Same headline, completely different summary: a recurring headline must not join an unrelated card.
  const base = await article(SOURCE, "DUP");
  const baseAnalysis = await analyzeArticle(base);
  assert.equal(baseAnalysis!.output!.selected, true);
  const baseGroup = await groupArticle(base);
  const duplicate = (await upsertMaterial({
    sourceId: SOURCE, url: `https://example.com/dup-different-summary-${T}`, title: `DUP 星海远征 登陆 PC 与主机`,
    bodyText: "完全不同的事件：某工作室宣布裁员重组并发布财报。", bodyStatus: "ok", via: "fetch", publishedAt: freshAt(5),
  } as never)).articleId;
  await analyzeArticle(duplicate);
  const dupGroup = await groupArticle(duplicate);
  assert.equal(dupGroup.verdict, "new-story", "identical headline with a different summary must not be merged as same-card");
  assert.notEqual(dupGroup.factId, baseGroup.factId);
  assert.equal(requests.length, 3, "only score calls for composite/base/duplicate");

  // Same URL: still joins the existing fact/story.
  const sameUrlId = (await upsertMaterial({
    sourceId: SOURCE, identityKey: `custom-same-url-${T}`, url: `https://example.com/DUP-${T}`, title: "同一链接的另一条记录",
    bodyText: "同一链接的内容，用于核对同网址归组的完整说明文字。", bodyStatus: "ok", via: "fetch", publishedAt: freshAt(6),
  } as never)).articleId;
  await analyzeArticle(sameUrlId);
  const sameUrlGroup = await groupArticle(sameUrlId);
  assert.equal(sameUrlGroup.verdict, "same-url");
  assert.equal(sameUrlGroup.factId, baseGroup.factId);
  assert.equal(sameUrlGroup.storyId, baseGroup.storyId);

  // Signals: generic post stays unmatched; a clear duplicate attaches to the report's story without a model.
  const genericSignal = (await upsertMaterial({
    sourceId: SIGNAL_SOURCE, url: `https://x.com/test/status/generic-${T}`, title: "今天天气不错，随便聊聊。",
    bodyText: "今天天气不错，随便聊聊。", bodyStatus: "ok", via: "fetch", publishedAt: freshAt(7),
  } as never)).articleId;
  assert.equal((await groupArticle(genericSignal, { signalOnly: true })).verdict, "signal-unmatched");
  const matchingSignal = (await upsertMaterial({
    sourceId: SIGNAL_SOURCE, url: `https://x.com/test/status/match-${T}`, title: `DUP 星海远征 登陆 PC 与主机`,
    bodyText: `DUP 星海远征 是一款新作，今天公布发售日期并开启测试。后续内容说明玩法、平台和价格。`, bodyStatus: "ok", via: "fetch", publishedAt: freshAt(8),
  } as never)).articleId;
  const matched = await groupArticle(matchingSignal, { signalOnly: true });
  assert.equal(matched.verdict, "signal");
  assert.equal(matched.storyId, baseGroup.storyId);
  assert.equal(requests.length, 4, "signals and grouping made no model calls beyond the four score calls");
});

test("rules: X short Chinese stays verbatim; foreign short post keeps original text with only score calls", async () => {
  requests.length = 0;
  const zhText = `今天把智能体接进了工作流，效果不错。#r${T}`;
  const zhId = (await upsertMaterial({
    sourceId: X_SOURCE, url: `https://x.com/test/status/zh-${T}`, title: zhText, via: "fetch", publishedAt: freshAt(0),
    xPost: { tweetId: `zh-${T}`, authorName: "测试", handle: "test", text: zhText },
  } as never)).articleId;
  await analyzeArticle(zhId);
  const zh = await row(zhId);
  assert.deepEqual([zh.title_zh, zh.summary_zh, zh.output.writer], [zhText, zhText, "verbatim"]);
  assert.deepEqual(requests.map((r) => r.step), ["score"]);

  requests.length = 0;
  const enText = "Just shipped a small update for our game today.";
  const enId = (await upsertMaterial({
    sourceId: X_SOURCE, url: `https://x.com/test/status/en-${T}`, title: enText, via: "fetch", publishedAt: freshAt(1),
    xPost: { tweetId: `en-${T}`, authorName: "Test", handle: "test", text: enText },
  } as never)).articleId;
  await analyzeArticle(enId);
  const en = await row(enId);
  assert.equal(en.title_zh, enText);
  assert.ok(en.summary_zh.startsWith("Just shipped a small update"));
  assert.deepEqual(requests.map((r) => r.step), ["score"], "short foreign post stays rule-copied");
});
