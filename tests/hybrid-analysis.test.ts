// Hybrid pipeline analysis: rule prefilter, one merged model call (score + structure + copy),
// grounding limited to the sent fragments, numeric/identity guards, copy validation fallback A with an
// alert finding, and failure without partial publication.
import { pointModels, Reply, stub, tag } from "./setup.ts";
process.env.GAMESNEWS_PIPELINE_ENGINE = "hybrid";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@gamesnews/backend/db";
import { upsertMaterial } from "@gamesnews/backend/content/materials";
import { analyzeArticle, MERGED_SYSTEM } from "@gamesnews/backend/editorial/analyze";
import { checkAlerts, collectFindings } from "@gamesnews/backend/operations/alerts";
import { getBoss, stopBoss } from "@gamesnews/backend/jobs/queue";

const T = tag();
const SOURCE = `hyb-source-${T}`;
const X_SOURCE = `hyb-x-${T}`;

type ReplyShape = unknown;
let mergedReply: (user: string) => ReplyShape = () => baseOutput();
let filterMerged = false;
const mergedRequests: string[] = [];
const mergedContentTypes: string[] = [];
const otherRequests: Array<{ system: string; user: string }> = [];

function baseOutput(overrides: Record<string, unknown> = {}) {
  return {
    attentionScore: 88,
    scope: "single",
    category: "releases",
    subtype: "新作公布",
    platforms: ["PC", "主机"],
    topics: ["跨平台"],
    tags: ["新作公布", "PC", "跨平台"],
    subjects: [],
    fact: {
      title: "星海远征公布发售日期",
      titleEn: "Star Voyage announces release date",
      subject: "星海远征",
      action: "公布",
      object: "发售日期",
      occurredAt: "2026-03-05",
      evidence: "星海远征今日公布发售日期",
      conditions: [{ quote: "预购截止时间为 2026 年 2 月 28 日" }],
    },
    itemType: "game_release",
    authorRole: "observer",
    titleZh: "星海远征公布发售日期",
    titleEn: "Star Voyage announces release date",
    summaryZh: "星海远征今日公布发售日期，将于 2026 年 3 月 5 日发售。",
    summaryEn: "Star Voyage will launch on March 5, 2026.",
    reasonZh: "发售日期明确，适合关注新作的玩家。",
    reasonEn: "A confirmed release date useful for players following the game.",
    ...overrides,
  };
}

const content = (reply: unknown) => (typeof reply === "string" ? reply : JSON.stringify(reply));
const provider = await stub((_hit, req) => {
  const body = JSON.parse(req.body) as { messages: Array<{ role: string; content: unknown }> };
  const system = String(body.messages.find((m) => m.role === "system")?.content ?? "");
  const userContent = body.messages.find((m) => m.role === "user")?.content;
  const user = typeof userContent === "string" ? userContent : JSON.stringify(userContent ?? "");
  if (system === MERGED_SYSTEM) {
    mergedRequests.push(user);
    mergedContentTypes.push(typeof userContent);
    if (filterMerged) return new Reply(400, { code: "1301", message: "系统检测到不安全或敏感内容" });
    return { choices: [{ message: { content: content(mergedReply(user)) } }], usage: { prompt_tokens: 10, completion_tokens: 10 } };
  }
  otherRequests.push({ system, user });
  return { choices: [{ message: { content: "{}" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } };
});

const BODY = [
  "星海远征今日公布发售日期，将于 2026 年 3 月 5 日发售。",
  "本作还将加入跨平台联机、新的挑战模式以及性能优化内容。".repeat(14),
  "预购截止时间为 2026 年 2 月 28 日，抢先体验仅限 PC 平台。".repeat(6),
].join("\n\n");

before(async () => {
  await getBoss(); // collectFindings reads the job tables
  pointModels(provider.url, ["deepseek-flash", "glm-5.3-flash", "qwen3.7-flash"]);
  process.env.LLM_BASE_URL = `${provider.url}/v1`;
  process.env.LLM_API_KEY = "test-key";
  process.env.LLM_MODEL = "test-model";
  process.env.MERGED_MODEL = "deepseek-flash";
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at) VALUES
    (${SOURCE}, 'Hybrid test source', 'rss', 'T1', 'editorial', '2100-01-01'),
    (${X_SOURCE}, 'Hybrid test X', 'x_search', 'T1', 'editorial', '2100-01-01')`;
});
after(async () => {
  await provider.close();
  await stopBoss();
  await closeDb();
});

const row = async (id: string) =>
  (await sql<{
    origin: string; model: string | null; prompt_version: string | null; relevance: string; selected: boolean; score: string | null;
    title_zh: string; summary_zh: string; title_en: string | null; summary_en: string | null; reason_zh: string | null; reason_en: string | null;
    category: string | null; tags: string[]; subjects: string[]; receipt_ids: string[]; output: Record<string, any>;
  }[]>`SELECT origin, model, prompt_version, relevance, selected, score, title_zh, summary_zh, title_en, summary_en, reason_zh, reason_en,
      category, tags, subjects, receipt_ids, output FROM analyses WHERE article_id = ${id} ORDER BY id DESC LIMIT 1`)[0]!;

const article = async (marker: string, extra: Record<string, unknown> = {}) => {
  const bodyText = typeof extra.bodyText === "string" ? extra.bodyText : BODY;
  return (await upsertMaterial({
    sourceId: SOURCE, url: `https://example.com/hyb-${T}-${marker}`, title: "星海远征公布发售日期",
    bodyText: `${bodyText}\n\n补充记录 ${marker}`, bodyStatus: "ok", via: "fetch", publishedAt: new Date("2026-12-23T01:00:00Z"), ...extra,
    ...(typeof extra.bodyText === "string" ? { bodyText: `${extra.bodyText}\n\n补充记录 ${marker}` } : {}),
  } as never)).articleId;
};

test("hybrid: one merged call writes score, structure and bilingual copy; rerun reuses the receipt", async () => {
  mergedRequests.length = 0;
  otherRequests.length = 0;
  mergedReply = () => baseOutput();
  const id = await article("valid");
  const res = await analyzeArticle(id);
  assert.equal(mergedRequests.length, 1, "one merged call");
  assert.equal(otherRequests.length, 0, "prefilter/structure/understand/summarize/mend never call separately");
  assert.equal(res!.output!.selected, true);
  assert.equal(res!.output!.score, 88);
  assert.equal(res!.output!.titleZh, "星海远征公布发售日期");
  assert.equal(res!.output!.titleEn, "Star Voyage announces release date");
  assert.equal(res!.output!.summaryZh, "星海远征今日公布发售日期，将于 2026 年 3 月 5 日发售。");
  assert.equal(res!.output!.summaryEn, "Star Voyage will launch on March 5, 2026.");
  assert.equal(res!.output!.reasonZh, "发售日期明确，适合关注新作的玩家。");
  assert.equal(res!.output!.category, "releases");
  assert.equal(res!.output!.scope, "single");
  assert.deepEqual(res!.output!.fact?.conditions, [{ text: "预购截止时间为 2026 年 2 月 28 日", quote: "预购截止时间为 2026 年 2 月 28 日" }]);
  assert.ok(mergedRequests[0]!.includes("【导语】"));
  assert.ok(mergedRequests[0]!.includes("【文末片段（可能含日期/条件）】"));
  assert.ok(mergedRequests[0]!.includes("预购截止时间为 2026 年 2 月 28 日"));
  const r = await row(id);
  assert.equal(r.origin, "model");
  assert.equal(r.model, "deepseek-flash");
  assert.match(r.prompt_version ?? "", /^merged-analysis@/);
  assert.equal(r.receipt_ids.length, 1);
  assert.equal(r.title_en, "Star Voyage announces release date");
  assert.equal(r.summary_en, "Star Voyage will launch on March 5, 2026.");
  assert.equal(r.reason_en, "A confirmed release date useful for players following the game.");
  assert.equal(r.tags.includes("新作公布"), true);
  assert.equal(r.output.writer, "understand");
  assert.equal(r.output.writerModel, "deepseek-flash");
  assert.equal(r.output.prefilter.label, "PASS");
  assert.equal(r.receipt_ids.length, 1);
  const [receipt] = await sql<{ purpose: string; subject: string; status: string }[]>`
    SELECT purpose, subject, status FROM receipts WHERE id = ${Number(r.receipt_ids[0])}`;
  assert.deepEqual({ ...receipt }, { purpose: "merged_article", subject: `article:${id}@1`, status: "completed" });

  const hits = provider.hits();
  const again = await analyzeArticle(id);
  assert.equal(provider.hits(), hits, "the same revision reuses the paid merged answer");
  assert.equal(again!.reused, true);
  assert.deepEqual(again!.receiptIds, res!.receiptIds);
});

test("hybrid: prefilter BLOCK and missing material make no model call", async () => {
  mergedRequests.length = 0;
  const off = (await upsertMaterial({
    sourceId: SOURCE, url: `https://example.com/hyb-${T}-off`, title: "电影明星八卦周报", bodyText: "电视剧综艺和天气预报。",
    bodyStatus: "ok", via: "fetch",
  } as never)).articleId;
  const blocked = await analyzeArticle(off);
  assert.equal(mergedRequests.length, 0);
  assert.equal(blocked!.output!.relevance, "block");
  assert.equal((await row(off)).output.prefilter.label, "BLOCK");

  const bare = (await upsertMaterial({ sourceId: SOURCE, url: `https://example.com/hyb-${T}-bare`, title: "只有标题", bodyText: null, excerpt: null, bodyStatus: "none", via: "fetch" } as never)).articleId;
  const waiting = await analyzeArticle(bare);
  assert.equal(mergedRequests.length, 0);
  assert.equal(waiting!.output!.relevance, "unknown");
  assert.equal(waiting!.analysisId !== null, true);
});

test("hybrid: grounding accepts quotes from sent lead/tail and rejects unseen middle text", async () => {
  const first = "星海远征今日公布发售日期，将于 2026 年 3 月 5 日发售。".repeat(20); // >= 400 chars: lead stops after first block
  const middle = "中段隐藏条件是本段独有的限制说明，没有送进模型。";
  const ending = "预购截止时间为 2026 年 2 月 28 日，抢先体验仅限 PC 平台。".repeat(12);
  const body = `${first}\n\n${middle}\n\n${ending}`;
  mergedRequests.length = 0;
  mergedReply = () => baseOutput({
    fact: {
      ...baseOutput().fact,
      evidence: "中段隐藏条件是本段独有的限制说明",
      conditions: [{ quote: "中段隐藏条件是本段独有的限制说明" }, { quote: "预购截止时间为 2026 年 2 月 28 日" }],
    },
  });
  const id = await article("grounding", { bodyText: body });
  const res = await analyzeArticle(id);
  assert.ok(!mergedRequests[0]!.includes("中段隐藏条件是本段独有的限制说明"), "middle text was not sent");
  assert.equal(res!.output!.fact?.evidence, null, "unseen middle evidence is rejected");
  assert.deepEqual(res!.output!.fact?.conditions, [{ text: "预购截止时间为 2026 年 2 月 28 日", quote: "预购截止时间为 2026 年 2 月 28 日" }]);
});

test("hybrid: invented numbers and non-Chinese copy fall back to the original title/summary, log a warning and raise an alert finding", async () => {
  const errors: string[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => { errors.push(args.map(String).join(" ")); };
  try {
    mergedRequests.length = 0;
    mergedReply = () => baseOutput({ titleZh: "Star Voyage release date", summaryZh: "星海远征今日公布发售日期，将于 2026 年 3 月 5 日发售。" });
    const nonChinese = await article("fallback-nonzh");
    const res = await analyzeArticle(nonChinese);
    const r = await row(nonChinese);
    assert.equal(mergedRequests.length, 1, "no extra model call for fallback");
    assert.equal(r.title_zh, "星海远征公布发售日期", "original title kept");
    assert.ok(r.summary_zh.startsWith("星海远征今日公布发售日期，将于 2026 年 3 月 5 日发售。"), "original summary/lead kept");
    assert.ok(Array.from(r.summary_zh).length <= 190);
    assert.ok(!r.summary_zh.includes("Star Voyage"), "non-Chinese copy was not kept");
    assert.equal(r.selected, true);
    assert.equal(r.output.translationFallback.reason.includes("中文"), true);
    assert.equal(res!.output!.reasonZh, null);
    assert.ok(errors.some((line) => line.includes("hybrid analysis copy validation fallback") && line.includes(nonChinese)), "structured warn log");

    mergedReply = () => baseOutput({ summaryZh: "星海远征今日公布发售日期，限时 77 折优惠。", titleZh: "星海远征公布发售日期" });
    const invented = await article("fallback-number");
    await analyzeArticle(invented);
    const r2 = await row(invented);
    assert.equal(r2.title_zh, "星海远征公布发售日期");
    assert.equal(r2.output.translationFallback.reason.includes("数字"), true);
    assert.equal(mergedRequests.length, 2, "still one call per article");

    const findings = await collectFindings(Date.now());
    const finding = findings.find((f) => f.key === "analysis.translationFallback");
    assert.ok(finding, "fallback appears as a follow-up finding");
    assert.equal(finding.level, "later");
    assert.match(finding.title, /2 篇/);
    assert.ok(finding.detail?.includes(nonChinese));
    // A later follow-up is not pushed immediately and writes no alert state.
    const alertRun = await checkAlerts(Date.now());
    assert.ok(!alertRun.sent.includes("analysis.translationFallback"));
    assert.ok(!alertRun.open.includes("analysis.translationFallback"));
  } finally {
    console.error = originalError;
  }
});

test("hybrid: local wording mend runs without a model call and keeps numbers", async () => {
  mergedRequests.length = 0;
  mergedReply = () => baseOutput({
    titleZh: "重磅公布：星海远征今日发售",
    summaryZh: "星海远征今日公布发售日期，将于 2026 年 3 月 5 日发售，值得注意的是，售价 99 元。",
    reasonZh: "发售日期明确，重磅消息值得关注。",
  });
  const body = `${BODY}\n\n售价 99 元。`;
  const id = await article("wording", { bodyText: body });
  const res = await analyzeArticle(id);
  assert.equal(mergedRequests.length, 1, "only the merged call; wording is local");
  assert.ok(!res!.output!.titleZh.includes("重磅"));
  assert.ok(res!.output!.summaryZh.includes("99 元"));
  assert.ok(!res!.output!.summaryZh.includes("值得注意的是"));
  assert.ok(res!.output!.reasonZh && !res!.output!.reasonZh.includes("重磅"));
  assert.equal(res!.output!.titleZh, "公布：星海远征今日发售");
});

test("hybrid: identity guard still falls back when the model invents a company", async () => {
  mergedReply = () => baseOutput({
    titleZh: "Valve 公布星海远征发售日期",
    summaryZh: "Valve 今日公布星海远征发售日期，将于 2026 年 3 月 5 日发售。",
    reasonZh: null,
  });
  const body = "某工作室今日公布星海远征发售日期，将于 2026 年 3 月 5 日发售。";
  const id = await article("identity", { title: "某工作室公布星海远征发售日期", bodyText: body });
  const res = await analyzeArticle(id);
  const r = await row(id);
  assert.equal(r.output.identityGuard.outcome, "fallback");
  assert.equal(r.output.translationFallback, undefined);
  assert.equal(res!.output!.titleZh, "某工作室公布星海远征发售日期");
  assert.equal(res!.output!.summaryZh, "");
  assert.equal(res!.output!.relevance, "unknown");
});

test("hybrid: short Chinese X post and link-only original post keep verbatim copy without requiring copy fields", async () => {
  const reply = () => ({ attentionScore: 85, scope: "single", category: "industry", subtype: "行业动态", platforms: [], topics: [], tags: [], subjects: [], fact: null });
  mergedReply = reply;
  mergedRequests.length = 0;
  const zhText = `今天把智能体接进了工作流，效果不错。#h${T}`;
  const zhId = (await upsertMaterial({
    sourceId: X_SOURCE, url: `https://x.com/test/status/zh-${T}`, title: zhText, via: "fetch", publishedAt: new Date(),
    xPost: { tweetId: `zh-${T}`, authorName: "测试", handle: "test", text: zhText },
  } as never)).articleId;
  const zh = await analyzeArticle(zhId);
  assert.equal(mergedRequests.length, 1);
  assert.deepEqual([zh!.output!.titleZh, zh!.output!.summaryZh], [zhText, zhText]);
  const zhRow = await row(zhId);
  assert.equal(zhRow.output.writer, "verbatim");
  assert.equal(zhRow.output.translationFallback, undefined);

  const link = "https://example.com/link-only";
  const linkId = (await upsertMaterial({
    sourceId: X_SOURCE, url: `https://x.com/test/status/link-${T}`, title: "原帖", via: "fetch", publishedAt: new Date(),
    xPost: { tweetId: `link-${T}`, authorName: "Test", handle: "test", text: link },
  } as never)).articleId;
  const linked = await analyzeArticle(linkId);
  assert.equal(mergedRequests.length, 2);
  assert.equal(linked!.output!.titleZh, link);
  assert.equal((await row(linkId)).output.writer, "verbatim");
});

test("hybrid: invalid output writes nothing and does not publish", async () => {
  mergedReply = () => ({ titleZh: "缺少评分" });
  const id = await article("invalid-score");
  await assert.rejects(analyzeArticle(id), /unusable output/);
  assert.equal((await sql`SELECT 1 FROM analyses WHERE article_id = ${id}`).length, 0, "no partial analysis");
  assert.equal((await sql`SELECT 1 FROM publications WHERE article_id = ${id} AND visibility = 'public'`).length, 0, "not published");

  mergedReply = () => "not json at all";
  const bad = await article("invalid-json");
  await assert.rejects(analyzeArticle(bad), /unusable output/);
  assert.equal((await sql`SELECT 1 FROM analyses WHERE article_id = ${bad}`).length, 0);
  assert.equal((await sql`SELECT 1 FROM publications WHERE article_id = ${bad} AND visibility = 'public'`).length, 0);
});

test("hybrid: content filter follows the existing contentBlocked path", async () => {
  const previous = process.env.MERGED_MODEL;
  process.env.MERGED_MODEL = "default";
  filterMerged = true;
  try {
    const id = await article("filtered");
    const res = await analyzeArticle(id);
    assert.equal(res!.output!.relevance, "block");
    assert.equal(res!.output!.selected, false);
    const r = await row(id);
    assert.equal(r.output.contentBlocked, true);
    assert.equal((await sql`SELECT 1 FROM publications WHERE article_id = ${id} AND visibility = 'public'`).length, 0);
  } finally {
    filterMerged = false;
    if (previous === undefined) delete process.env.MERGED_MODEL; else process.env.MERGED_MODEL = previous;
  }
});


test("hybrid: X long post, quoted post and media sample send only title/lead/tail/quoted text without images", async () => {
  const lead = "星海远征今日公布更新内容，支持 PC 与主机平台。".repeat(25);
  const middle = "中段未发送标识：这段正文只用于测试没有被送进模型。";
  const ending = "文末补充说明支持跨平台联机与云存档。".repeat(15);
  const longPost = `${lead}\n\n${middle}\n\n${ending}`;
  const handle = "QuotedStudio";
  const quotedText = "QuotedStudio 官方引用帖：新内容将于本月开放。";
  const tweetId = `long-${T}`;
  const { articleId } = await upsertMaterial({
    sourceId: X_SOURCE, url: `https://x.com/test/status/${tweetId}`, title: "星海远征公布更新内容", via: "fetch",
    publishedAt: new Date(),
    xPost: { tweetId, authorName: "Test Studio", handle: "teststudio", text: longPost, quoted: { authorName: "Quoted Studio", handle, text: quotedText, url: `https://x.com/${handle}/status/123456` } },
  });
  await sql`UPDATE articles SET media = ${sql.json([{ kind: "image", url: "https://example.com/hybrid-first-image.jpg" }] as never)} WHERE id = ${articleId}`;
  mergedRequests.length = 0;
  mergedContentTypes.length = 0;
  mergedReply = () => baseOutput({
    fact: null,
    titleZh: "星海远征公布更新内容",
    titleEn: "Star Voyage announces new update content",
    summaryZh: "星海远征今日公布更新内容，支持 PC 与主机平台。",
    summaryEn: "Star Voyage announces update content for PC and consoles.",
    reasonZh: "",
    reasonEn: "",
  });
  const res = await analyzeArticle(articleId);
  assert.equal(mergedRequests.length, 1);
  assert.deepEqual(mergedContentTypes, ["string"], "merged call is text-only; no image part is sent");
  const sent = mergedRequests[0]!;
  assert.ok(sent.includes("【原帖】"));
  assert.ok(sent.includes(`【引用的帖子（@${handle}`));
  assert.ok(sent.includes(quotedText));
  assert.ok(sent.includes("【文末片段（可能含日期/条件）】"));
  assert.ok(sent.includes("星海远征今日公布更新内容"));
  assert.ok(!sent.includes("中段未发送标识"), "middle text is not sent");
  assert.ok(!sent.includes("hybrid-first-image"), "no image is attached");
  assert.equal(res!.output!.summaryZh, "星海远征今日公布更新内容，支持 PC 与主机平台。");
});
