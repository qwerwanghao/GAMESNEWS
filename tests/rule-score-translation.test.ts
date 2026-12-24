// Task 129: the rule pipeline's single score call also returns Chinese title/summary for foreign
// articles (same input, same score semantics); invalid/missing translation falls back to the
// original copy without a retry; Chinese items and X short posts stay unchanged; the one-off
// backfill script dry-runs counts/tokens and applies validated translations without touching
// Chinese items or X short posts.
import { pointModels, stub, tag } from "./setup.ts";
process.env.GAMESNEWS_PIPELINE_ENGINE = "rules";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@gamesnews/backend/db";
import { upsertMaterial } from "@gamesnews/backend/content/materials";
import { analyzeArticle, buildRuleScoreInput, loadAnalyzeInput, SCORE_SYSTEM, SCORE_TRANSLATION_SYSTEM, selectionThreshold } from "@gamesnews/backend/editorial/analyze";
import { groupArticle } from "@gamesnews/backend/events/group";
import { loadItemDetail } from "@gamesnews/backend/publication/detail";
import { stopBoss } from "@gamesnews/backend/jobs/queue";
import { analysisStep } from "./analysis-steps.ts";
import {
  BACKFILL_ZH_TRANSLATION_SYSTEM, buildDryRunPlan, parseBackfillArgs, runApplyBackfill,
} from "../scripts/backfill-rule-translations.ts";

const T = tag();
const SOURCE = `translate-source-${T}`;
const X_SOURCE = `translate-x-${T}`;
const T1 = selectionThreshold({ tier: "T1" })!;

interface Req { step: string; system: string; user: string }
const requests: Req[] = [];
const provider = await stub((_hit, req) => {
  const body = JSON.parse(req.body) as { messages: Array<{ role: string; content: unknown }> };
  const system = String(body.messages[0]?.content ?? "");
  const last = body.messages[body.messages.length - 1]?.content;
  const user = typeof last === "string" ? last : JSON.stringify(last);
  const isBackfill = system === BACKFILL_ZH_TRANSLATION_SYSTEM;
  const step = isBackfill ? "backfill" : analysisStep(req.body);
  requests.push({ step, system, user });
  if (isBackfill) {
    if (user.includes("BACKFILL_GOOD")) return { choices: [{ message: { content: JSON.stringify({ titleZh: "英伟达发布 RTX 5090 GPU", summaryZh: "英伟达公布 RTX 5090 GPU，售价 1999 美元，将登陆 PC。" }) } }], usage: { prompt_tokens: 100, completion_tokens: 40 } };
    if (user.includes("BACKFILL_BAD")) return { choices: [{ message: { content: JSON.stringify({ titleZh: "英伟达发布新品", summaryZh: "新品售价 9999 美元。" }) } }], usage: { prompt_tokens: 100, completion_tokens: 30 } };
    return { choices: [{ message: { content: JSON.stringify({ titleZh: "", summaryZh: "" }) } }], usage: { prompt_tokens: 100, completion_tokens: 10 } };
  }
  const score = user.includes("LOW_SCORE") ? T1 - 15 : T1 + 35;
  if (user.includes("TRANSLATE_MISSING")) return { choices: [{ message: { content: JSON.stringify({ attentionScore: score }) } }] };
  if (user.includes("TRANSLATE_EMPTY")) return { choices: [{ message: { content: JSON.stringify({ attentionScore: score, titleZh: "", summaryZh: "" }) } }] };
  if (user.includes("TRANSLATE_NONZH")) return { choices: [{ message: { content: JSON.stringify({ attentionScore: score, titleZh: "Still English title", summaryZh: "Still English summary." }) } }] };
  if (user.includes("TRANSLATE_ENTITY")) return { choices: [{ message: { content: JSON.stringify({ attentionScore: score, titleZh: "Valve 公布新游戏", summaryZh: "Valve 今日公布新作。" }) } }] };
  if (user.includes("TRANSLATE_NUMBER")) return { choices: [{ message: { content: JSON.stringify({ attentionScore: score, titleZh: "Acme Studio 公布 Starfall RPG", summaryZh: "Acme Studio 公布售价 9999 美元。" }) } }] };
  if (user.includes("Just shipped")) return { choices: [{ message: { content: JSON.stringify({ attentionScore: score, titleZh: "不应采用的外文短帖翻译", summaryZh: "不应采用的外文短帖摘要。" }) } }] };
  if (user.includes("BACKFILL_GOOD") || user.includes("BACKFILL_BAD")) return { choices: [{ message: { content: JSON.stringify({ attentionScore: score }) } }] };
  return { choices: [{ message: { content: JSON.stringify({
    attentionScore: score,
    titleZh: "Acme Studio 公布 PC 游戏 Starfall RPG",
    summaryZh: "Acme Studio 今日公布 Starfall RPG，该作将于 2026 年登陆 PC。",
  }) } }] };
});
pointModels(provider.url);

before(async () => {
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at) VALUES
    (${SOURCE}, 'Translation rules source', 'rss', 'T1', 'editorial', '2100-01-01'),
    (${X_SOURCE}, 'Translation rules X source', 'x_search', 'T1', 'editorial', '2100-01-01')`;
});
after(async () => {
  await provider.close();
  await stopBoss();
  await closeDb();
});

const row = async (id: string) =>
  (await sql<{ origin: string; title_zh: string; summary_zh: string; title_en: string | null; summary_en: string | null; score: string | null; selected: boolean; output: Record<string, any> }[]>`
    SELECT origin, title_zh, summary_zh, title_en, summary_en, score, selected, output
    FROM analyses WHERE article_id = ${id} ORDER BY id DESC LIMIT 1`)[0]!;

test("foreign score call requests and uses Chinese copy with unchanged scoring input", async () => {
  requests.length = 0;
  const id = (await upsertMaterial({
    sourceId: SOURCE, url: `https://example.com/valid-${T}`,
    title: `Acme Studio announces Starfall RPG for PC`,
    bodyText: `Acme Studio announced Starfall RPG today. It launches on PC in 2026 with a full campaign.`,
    bodyStatus: "ok", via: "fetch", publishedAt: new Date("2026-12-24T01:00:00Z"),
  } as never)).articleId;
  const input = (await loadAnalyzeInput(id))!;
  const res = await analyzeArticle(id);
  assert.equal(res!.output!.selected, true);
  assert.equal(requests.length, 1, "only the single score call is made");
  assert.equal(requests[0]!.step, "score");
  assert.equal(requests[0]!.system, SCORE_TRANSLATION_SYSTEM);
  assert.equal(requests[0]!.user, buildRuleScoreInput(input), "score input material is unchanged");
  const r = await row(id);
  assert.equal(r.origin, "rule");
  assert.equal(r.title_zh, "Acme Studio 公布 PC 游戏 Starfall RPG");
  assert.equal(r.summary_zh, "Acme Studio 今日公布 Starfall RPG，该作将于 2026 年登陆 PC。");
  assert.equal(r.title_en, "Acme Studio announces Starfall RPG for PC");
  assert.ok(r.summary_en?.startsWith("Acme Studio announced Starfall RPG today."));
  assert.equal(Number(r.score), T1 + 35);
  assert.equal(r.output.writer, "understand");
});

test("missing/invalid foreign translation falls back to original copy without retrying", async () => {
  requests.length = 0;
  const markers = ["TRANSLATE_MISSING", "TRANSLATE_EMPTY", "TRANSLATE_NONZH", "TRANSLATE_ENTITY", "TRANSLATE_NUMBER"];
  for (const marker of markers) {
    const title = `Acme ${marker} announces Starfall RPG`;
    const body = `${marker} Acme Studio announced Starfall RPG today. It launches on PC in 2026.`;
    const id = (await upsertMaterial({
      sourceId: SOURCE, url: `https://example.com/${marker}-${T}`, title, bodyText: body,
      bodyStatus: "ok", via: "fetch", publishedAt: new Date("2026-12-24T01:00:00Z"),
    } as never)).articleId;
    const res = await analyzeArticle(id);
    assert.equal(res!.output!.selected, true, `${marker}: score still decides selection`);
    const r = await row(id);
    assert.equal(r.origin, "rule");
    assert.equal(r.title_zh, title, `${marker}: fallback original title`);
    assert.ok(r.summary_zh.startsWith(marker), `${marker}: fallback original summary`);
    assert.equal(r.title_en, title, `${marker}: original English title kept`);
    assert.ok(r.summary_en?.startsWith(marker), `${marker}: original English summary kept`);
  }
  assert.equal(requests.length, markers.length, "one score call per article, no extra retry call");
  assert.deepEqual(requests.map((r) => r.step), markers.map(() => "score"));
});

test("Chinese score request stays score-only and ignores any translation fields", async () => {
  requests.length = 0;
  const id = (await upsertMaterial({
    sourceId: SOURCE, url: `https://example.com/zh-${T}`, title: `星海远征 公布发售日 登陆 PC`,
    bodyText: `星海远征今日公布发售日期并开启测试，支持 PC 与主机跨平台联机。后续内容说明玩法。`,
    bodyStatus: "ok", via: "fetch", publishedAt: new Date("2026-12-24T01:00:00Z"),
  } as never)).articleId;
  const input = (await loadAnalyzeInput(id))!;
  await analyzeArticle(id);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.system, SCORE_SYSTEM);
  assert.ok(!requests[0]!.system.includes("外文材料附加任务"));
  assert.equal(requests[0]!.user, buildRuleScoreInput(input));
  const r = await row(id);
  assert.equal(r.title_zh, `星海远征 公布发售日 登陆 PC`);
  assert.ok(r.summary_zh.includes("星海远征今日公布发售日期"));
  assert.equal(r.title_en, null);
  assert.equal(r.summary_en, null);
});

test("X short posts keep their existing original display without score translation", async () => {
  requests.length = 0;
  const text = "Just shipped a small update for our game today.";
  const id = (await upsertMaterial({
    sourceId: X_SOURCE, url: `https://x.com/test/status/short-${T}`, title: text, via: "fetch",
    publishedAt: new Date("2026-12-24T01:00:00Z"),
    xPost: { tweetId: `short-${T}`, authorName: "Test", handle: "test", text },
  } as never)).articleId;
  await analyzeArticle(id);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.system, SCORE_SYSTEM, "short X posts are not asked for translation");
  const r = await row(id);
  assert.equal(r.title_zh, text);
  assert.ok(r.summary_zh.startsWith("Just shipped a small update"));
  assert.equal(r.title_en, text);
});

test("backfill script dry-run counts/tokens and apply updates only valid published foreign rules articles", async () => {
  requests.length = 0;
  const good = (await upsertMaterial({
    sourceId: SOURCE, url: `https://example.com/backfill-good-${T}`,
    title: `NVIDIA announces RTX 5090 GPU for BACKFILL_GOOD`,
    bodyText: `NVIDIA announced the RTX 5090 GPU today, priced at 1999 dollars, launching on PC. BACKFILL_GOOD details follow for readers.`,
    bodyStatus: "ok", via: "fetch", publishedAt: new Date("2026-12-24T02:00:00Z"),
  } as never)).articleId;
  const bad = (await upsertMaterial({
    sourceId: SOURCE, url: `https://example.com/backfill-bad-${T}`,
    title: `NVIDIA announces RTX 5080 GPU for BACKFILL_BAD`,
    bodyText: `NVIDIA announced the RTX 5080 GPU today, priced at 1499 dollars, launching on PC. BACKFILL_BAD details follow for readers.`,
    bodyStatus: "ok", via: "fetch", publishedAt: new Date("2026-12-24T02:01:00Z"),
  } as never)).articleId;
  const shortText = "Just shipped a small update for our game today.";
  const shortId = (await upsertMaterial({
    sourceId: X_SOURCE, url: `https://x.com/test/status/backfill-short-${T}`, title: shortText, via: "fetch",
    publishedAt: new Date("2026-12-24T02:02:00Z"),
    xPost: { tweetId: `backfill-short-${T}`, authorName: "Test", handle: "test", text: shortText },
  } as never)).articleId;
  for (const id of [good, bad, shortId]) {
    await analyzeArticle(id);
    await groupArticle(id);
  }
  const hitsAfterSetup = requests.length;
  assert.equal(hitsAfterSetup, 3, "setup uses one score call each (short X has no translation request)");

  const dry = await buildDryRunPlan(parseBackfillArgs(["--dry-run"]));
  assert.equal(requests.length, hitsAfterSetup, "dry-run never calls the model");
  assert.equal(dry.publishedRuleForeign, 3);
  assert.equal(dry.skippedShortX, 1);
  assert.equal(dry.targets, 2);
  assert.ok(dry.estimatedInputTokens > 0 && dry.estimatedOutputTokens > 0 && dry.estimatedTotalTokens === dry.estimatedInputTokens + dry.estimatedOutputTokens);
  assert.throws(() => parseBackfillArgs(["--apply", "--dry-run"]), /either --apply or --dry-run/);

  const applied = await runApplyBackfill(parseBackfillArgs(["--apply", "--model", "glm-5.3-flash"]));
  assert.deepEqual(applied, { targets: 2, llmCalls: 2, updated: 1, invalid: 1, skipped: 0, errors: [] });
  assert.equal(requests.length, hitsAfterSetup + 2, "only the two non-short targets called the model");
  const goodRow = await row(good);
  assert.equal(goodRow.title_zh, "英伟达发布 RTX 5090 GPU");
  assert.equal(goodRow.summary_zh, "英伟达公布 RTX 5090 GPU，售价 1999 美元，将登陆 PC。");
  assert.equal(goodRow.title_en, `NVIDIA announces RTX 5090 GPU for BACKFILL_GOOD`);
  const [goodPub] = await sql<{ title: string; summary: string | null; title_en: string | null }[]>`
    SELECT title, summary, title_en FROM publications WHERE article_id = ${good}`;
  assert.equal(goodPub!.title, "英伟达发布 RTX 5090 GPU");
  assert.equal(goodPub!.summary, "英伟达公布 RTX 5090 GPU，售价 1999 美元，将登陆 PC。");
  assert.equal(goodPub!.title_en, `NVIDIA announces RTX 5090 GPU for BACKFILL_GOOD`);
  const goodDetail = await loadItemDetail(good, "zh");
  assert.ok(goodDetail.kind === "found" && goodDetail.item.title === "英伟达发布 RTX 5090 GPU");

  const badRow = await row(bad);
  assert.equal(badRow.title_zh, `NVIDIA announces RTX 5080 GPU for BACKFILL_BAD`);
  const [badPub] = await sql<{ title: string }[]>`SELECT title FROM publications WHERE article_id = ${bad}`;
  assert.equal(badPub!.title, `NVIDIA announces RTX 5080 GPU for BACKFILL_BAD`, "invalid translation leaves publication untouched");
  const shortRow = await row(shortId);
  assert.equal(shortRow.title_zh, shortText, "X short post untouched by backfill");

  const receipts = await sql<{ status: string }[]>`SELECT status FROM receipts WHERE purpose = 'backfill_rule_translation' ORDER BY id`;
  assert.deepEqual(receipts.map((r) => r.status), ["completed", "completed"]);

  const hitsBeforeSecond = requests.length;
  const second = await runApplyBackfill(parseBackfillArgs(["--apply", "--model", "glm-5.3-flash"]));
  assert.equal(requests.length, hitsBeforeSecond, "rebuilding with the same invalid target reuses its receipt, no extra paid call");
  assert.deepEqual(second, { targets: 1, llmCalls: 0, updated: 0, invalid: 1, skipped: 0, errors: [] });
});
