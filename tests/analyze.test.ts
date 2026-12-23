// The judging and writing steps (editorial/analyze.ts): the prefilter decides relevance, one score
// against the source's threshold (its tier's, raised by its class) decides 精选, selected and near-selected items are written by the content
// understanding and the rest by the title/summary translation, a structure step gives the category,
// subjects and fact. Material with only a feed summary has its page fetched first.
import { gate, pointModels, Reply, stub, tag } from "./setup.ts";
import { analysisStep, type AnalysisStep } from "./analysis-steps.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@gamesnews/backend/db";
import { config as runtimeConfig } from "@gamesnews/backend/config";
import { upsertMaterial } from "@gamesnews/backend/content/materials";
import { analyzeArticle, buildMaterial, loadAnalyzeInput, normalizeStructure, selectionThreshold, StructureSchema, UNDERSTAND_FLOOR } from "@gamesnews/backend/editorial/analyze";
import { buildApp } from "../apps/api/src/app.ts";
import { publishArticle } from "@gamesnews/backend/publication/publish";
import { switchModel } from "@gamesnews/backend/admin/models";
import { createSource, updateSource } from "@gamesnews/backend/admin/sources";
import { processArticle, queueProcessing } from "@gamesnews/backend/jobs/content";
import { QUEUES, stopBoss } from "@gamesnews/backend/jobs/queue";
import { compactAnswerFirstSummary, enforceIdentity, MAX_BODY_CHARS, parseTranslateOutput } from "@gamesnews/backend/editorial/writing";
import { wordingProblems } from "@gamesnews/backend/editorial/wording";
import { READER_WORDING } from "@gamesnews/industry/wording";
import { SELECTION } from "@gamesnews/industry/selection";
import { ITEM_TYPES } from "@gamesnews/industry/taxonomy";

const T = tag();
const SOURCE = `test-analyze-${T}`;
const X_SOURCE = `test-analyze-x-${T}`;
const CLASSED_SOURCE = `test-analyze-classed-${T}`;

interface Req { step: AnalysisStep; marker: string; user: string }
const requests: Req[] = [];
const MARKERS = ["IMAGE_BLOCK", "SCORE_OUTAGE", "MEND_BLOCK", "MEND_OTHER", "MEND_PROSE", "REVISED", "FILTER_PARALLEL", "FILTER_PREFILTER", "FILTER_SCORE", "CLEAR", "RESCUE", "LOW", "WITH_REASON", "OFFTOPIC", "BARE", "VAGUE", "THIN", "SENSITIVE", "推文", "WORDY", "REFUSAL", "RENUMBER", "UNMENDED", "ECOSYS", "EMPTY_SUMMARY", "EMPTY_ARTICLE_SUMMARY", "ZH_DIRECT", "ZH_LONG", "ZH_TWEET", "EN_ZH_WORD"];
// The scores sit a few points around the pack's T1 threshold and understand floor, so each case means
// the same after a site recalibrates them: selected at T1, written like a selected item above FLOOR,
// translated otherwise.
const T1 = selectionThreshold({ tier: "T1" })!;
const T2 = selectionThreshold({ tier: "T2" })!;
const FLOOR = UNDERSTAND_FLOOR;
// A pack class whose floor lies between the official and the media threshold: it raises the first, not the second.
const [CLASS, CLASS_FLOOR] = Object.entries(SELECTION.classes).map(([key, c]) => [key, c.threshold] as const).find(([, t]) => t > T1 && t < T2) ?? [undefined, NaN];
const scoreAnswers: Record<string, number> = {
  MEND_BLOCK: T1, MEND_OTHER: T1, MEND_PROSE: T1, REVISED: T1,
  IMAGE_BLOCK: T1, CLEAR: T1 + 1, RESCUE: FLOOR + 1, LOW: FLOOR - 1, WITH_REASON: FLOOR - 1, THIN: T1, SENSITIVE: T1, 推文: FLOOR,
  BARE: FLOOR - 2, VAGUE: T1 + 2, WORDY: T1, REFUSAL: T1, RENUMBER: T1, UNMENDED: T1,
  ECOSYS: CLASS_FLOOR - 1, EMPTY_SUMMARY: FLOOR - 1, EMPTY_ARTICLE_SUMMARY: FLOOR - 1, ZH_DIRECT: FLOOR - 1, ZH_LONG: FLOOR - 1, ZH_TWEET: FLOOR - 1, EN_ZH_WORD: FLOOR - 1,
};

const firstScore = gate();
const finishScore = gate();
const WORDY = ["MEND_BLOCK", "MEND_OTHER", "MEND_PROSE", "WORDY", "REFUSAL", "RENUMBER", "UNMENDED"];

// One stub stands in for DashScope (prefilter, structure), Zhipu (score, understand) and 卡普空 (summarize).
const provider = await stub(async (_hit, req) => {
  const body = JSON.parse(req.body) as { messages: Array<{ role: string; content: unknown }> };
  const last = body.messages[body.messages.length - 1]!.content;
  const user = typeof last === "string" ? last : JSON.stringify(last);
  const step = analysisStep(req.body);
  const marker = MARKERS.find((m) => user.includes(m)) ?? "";
  requests.push({ step, marker, user });
  const answer = (content: unknown) => ({ id: `stub-${requests.length}`, model: "stub", choices: [{ message: { content: typeof content === "string" ? content : JSON.stringify(content) } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
  if (marker === "FILTER_PARALLEL" && step === "structure") await firstScore.promise;
  if ((marker === "FILTER_PARALLEL" && step === "structure") || (marker === "FILTER_PREFILTER" && step === "prefilter")) {
    return new Reply(400, { error: { code: "1301", message: "系统检测到不安全或敏感内容" } });
  }
  if (marker === "FILTER_PARALLEL" && step === "score") {
    firstScore.open();
    await finishScore.promise;
    return answer({ attentionScore: T1 });
  }
  if (step === "prefilter") return answer({ label: marker === "OFFTOPIC" || marker === "BARE" ? "BLOCK" : marker === "VAGUE" ? "UNKNOWN" : "PASS", reason: "测试" });
  if (marker === "SCORE_OUTAGE" && step === "structure") return new Reply(503, { error: "temporary outage" });
  if (step === "score" && (marker === "FILTER_SCORE" || marker === "SCORE_OUTAGE")) return new Reply(400, { error: { code: 1301, message: "系统检测到不安全或敏感内容" } });
  if (step === "score") return answer({ attentionScore: scoreAnswers[marker] });
  // Copy with a word a site keeps from readers (added to the pack's list below), and its mended form: whole (WORDY),
  // refused by the provider, with a number changed, or with as many such words as before.
  if (step === "understand" && WORDY.includes(marker)) return answer({ itemType: ITEM_TYPES[0], authorRole: "principal", editorialJudgment: `理由里有禁用词 ${marker}`, titleZh: `标题里有禁用词 ${marker}`, summaryZh: `${marker} 的摘要。第二句补充 3 个数字。` });
  // A refusal in a provider's own words: each provider words its own, and the same request would meet it again.
  if (step === "wording" && marker === "MEND_PROSE") return new Reply(400, { error: { code: "other", message: "contentFilter 1301" } });
  if (step === "wording" && marker.startsWith("MEND_")) return new Reply(400, { error: { code: "1301", message: "系统检测到不安全或敏感内容" } });
  if (step === "wording" && marker === "REFUSAL") return new Reply(400, { error: { message: "request refused", type: "invalid_request_error" } });
  if (step === "wording") {
    const unmended = marker === "UNMENDED" ? "有禁用词" : "换了说法";
    return answer({ titleZh: `标题里${unmended} ${marker}`, summaryZh: `${marker} 的摘要。第二句补充 ${marker === "RENUMBER" ? 4 : 3} 个数字。`, reasonZh: `理由里${unmended} ${marker}` });
  }
  if (step === "understand") {
    if (marker === "IMAGE_BLOCK" && calls(marker).filter(s => s === step).length <= 2) {
      return new Reply(400, { error: Array.isArray(last) ? { code: "invalid_image_url", message: "bad image" }
        : { code: "1301", message: "系统检测到不安全或敏感内容" } });
    }
    if (marker === "SENSITIVE") return new Reply(400, { contentFilter: [{ level: 1, role: "user" }], error: { code: "1301", message: "系统检测到输入或生成内容可能包含不安全或敏感内容" } });
    return answer({ itemType: "game_release", authorRole: "principal", editorialJudgment: `理由 ${marker}`, titleZh: `理解标题 ${marker}`, summaryZh: `理解摘要 ${marker}。第二句补充一个关键数字。` });
  }
  if (step === "structure") return answer({ category: "releases", subtype: "游戏发售", platforms: [], topics: ["跨平台"], subjects: ["playstation", "unknown-co"], scope: "single", fact: { title: `事实 ${marker}`, subject: "某公司", action: "发布", object: "游戏", occurredAt: null, evidence: "a studio released a game", conditions: [] } });
  if (step === "summarize" && (marker === "EMPTY_SUMMARY" || marker === "EMPTY_ARTICLE_SUMMARY")) {
    const seen = calls(marker).filter((s) => s === "summarize").length;
    if (seen > 1) return answer("title_zh: 重试标题\nsummary_zh: 重试摘要。");
    return answer(marker === "EMPTY_SUMMARY" ? "title_zh: \nsummary_zh: \nbody_zh: \n" : "title_zh: 有标题\nsummary_zh: \nbody_zh: 有正文\n");
  }
  return answer(`title_zh: 翻译标题 ${marker}\nsummary_zh: 翻译摘要 ${marker}。第二句补充影响。${marker === "WITH_REASON" ? `\nreason_zh: 翻译看点 ${marker}\nreason_en: Translated rationale ${marker}` : ""}`);
});
pointModels(provider.url);

before(async () => {
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at) VALUES
    (${SOURCE}, 'Test analyze source', 'rss', 'T1', 'editorial', '2100-01-01'),
    (${X_SOURCE}, 'Test X account', 'x_search', 'T1', 'editorial', '2100-01-01'),
    (${CLASSED_SOURCE}, 'Test official source that gets a class', 'rss', 'T1', 'editorial', '2100-01-01')`;
});
after(async () => {
  await provider.close();
  await stopBoss();
  await closeDb();
});

// The tag keeps each material unique: identical input would reuse an earlier run's paid answers.
const LONG = "a studio released a game with a benchmark table and pricing details. ".repeat(8);
const article = async (marker: string, extra: Record<string, unknown> = {}) =>
  (await upsertMaterial({
    sourceId: SOURCE, url: `https://example.com/${marker}-${T}`, title: `${marker} model release ${T}`, bodyText: `${marker}: ${LONG} (${T})`,
    bodyStatus: "ok", via: "fetch", publishedAt: new Date("2026-09-28T01:02:03Z"), ...extra,
  } as never)).articleId;
const calls = (marker: string) => requests.filter((r) => r.marker === marker).map((r) => r.step);
const row = async (id: string) =>
  (await sql<{ selected: boolean; relevance: string; score: string | null; title_zh: string; reason_zh: string | null; category: string | null; tags: string[]; subjects: string[]; receipt_ids: string[]; output: Record<string, any> }[]>`
    SELECT selected, relevance, score, title_zh, reason_zh, category, tags, subjects, receipt_ids, output FROM analyses WHERE article_id = ${id} ORDER BY id DESC LIMIT 1`)[0]!;

test("a selected item: prefilter, one score, the content understanding and the structure", async () => {
  assert.ok(FLOOR >= 4 && FLOOR < T1 && T1 <= 97, "the cases need the understand floor below the T1 threshold, and a few points either side");
  const id = await article("CLEAR");
  const res = await analyzeArticle(id);
  assert.deepEqual([res!.output!.selected, res!.output!.score], [true, T1 + 1], `${T1 + 1} >= ${T1}`);
  assert.deepEqual(calls("CLEAR").sort(), ["prefilter", "score", "structure", "understand"]);
  const r = await row(id);
  assert.deepEqual([r.title_zh, r.reason_zh, r.category, r.receipt_ids.length], ["理解标题 CLEAR", "理由 CLEAR", "releases", 4]);
  // Failure case: the structural slot validation keeps priority ordering (subtype -> entities -> topics -> platforms).
  assert.deepEqual(r.tags, ["游戏发售", "PlayStation", "跨平台"], "category and tags come from the same structural judgement, plus the verified subject tag");
  assert.deepEqual(r.subjects, ["playstation"]);
  assert.deepEqual([r.output.writer, r.output.itemType, r.output.prefilter.label, r.output.fact.title], ["understand", "game_release", "PASS", "事实 CLEAR"]);
  assert.equal(r.output.scope, "single");
  assert.equal(r.output.fact.evidence, "a studio released a game");
  const score = requests.find((q) => q.marker === "CLEAR" && q.step === "score")!;
  assert.match(score.user, /【标题】\nCLEAR model release/, "the score reads the original title, before any writing");
});

test("a word the site keeps from readers goes back once to be changed; copy without one is not sent", async () => {
  // A word only this test bans: the pack's list is the site's own (empty in the template).
  (READER_WORDING as Array<readonly [RegExp, string]>).push([/禁用词/u, "换一个说法"]);
  try {
    const id = await article("WORDY");
    await analyzeArticle(id);
    assert.equal(calls("WORDY").filter((s) => s === "wording").length, 1);
    const r = await row(id);
    assert.deepEqual([r.title_zh, r.reason_zh], ["标题里换了说法 WORDY", "理由里换了说法 WORDY"], "the mended copy is stored");
    const sent = requests.find((q) => q.marker === "WORDY" && q.step === "wording")!;
    assert.ok(sent.user.includes("标题用了“禁用词”") && sent.user.includes("推荐理由用了“禁用词”"), "each use named");
    assert.ok(!requests.some((q) => q.step === "wording" && q.marker !== "WORDY"), "the other items' copy uses none");
  } finally {
    (READER_WORDING as Array<readonly [RegExp, string]>).pop();
  }
  for (const hype of ["重磅亮相", "不容错过", "想白嫖的玩家", "神作预定", "史诗级巨制", "福利拉满"]) {
    assert.ok(wordingProblems({ titleZh: `某游戏${hype}`, summaryZh: "公告说明版本安排。", reasonZh: null }).length > 0, hype);
  }
  for (const clean of ["《封神演义逆命承天》发售", "新英雄为史诗级品质", "《黄金矿工：派对狂欢》更新", "工作室错过重要里程碑", "自适应扳机用力拉满", "协助厨师长筹备盛宴", "员工医疗福利调整"]) {
    assert.deepEqual(wordingProblems({ titleZh: clean, summaryZh: `${clean}，详情如下。`, reasonZh: clean }), [], clean);
  }
});

test("the first copy stands when the provider refuses the mend, the mend changes a number or leaves as many such words", async () => {
  (READER_WORDING as Array<readonly [RegExp, string]>).push([/禁用词/u, "换一个说法"]);
  try {
    for (const marker of ["REFUSAL", "RENUMBER", "UNMENDED"]) {
      const id = await article(marker);
      await analyzeArticle(id);
      const r = await row(id);
      assert.deepEqual([r.title_zh, r.reason_zh], [`标题里有禁用词 ${marker}`, `理由里有禁用词 ${marker}`], `${marker}: the first copy is stored`);
      assert.equal(calls(marker).filter((s) => s === "wording").length, 1, `${marker}: mended once`);
      const [receipt] = await sql<{ status: string }[]>`SELECT status FROM receipts WHERE purpose = 'mend_wording' AND subject LIKE ${`article:${id}@%`}`;
      assert.equal(receipt!.status, marker === "REFUSAL" ? "failed" : "completed", `${marker}: the mend's receipt`);
    }
  } finally {
    (READER_WORDING as Array<readonly [RegExp, string]>).pop();
  }
});

test("structure retains grounded conditions, rejects invented or unseen quotes, and does not infer missing scope", async () => {
  const input = (await loadAnalyzeInput(await article("CONDITIONS", {
    bodyText: "Preview is free for Pro users until October 10.\n" + "x".repeat(11000) + "\nOnly available in the US. " + "x".repeat(MAX_BODY_CHARS) + "This late detail was not sent.",
  })))!;
  input.translationZh = "仅中文译文中出现的限制";
  const frame = { title: "预览上线", evidence: "Preview is free for Pro users until October 10.", conditions: [
    { text: "仅Pro用户，免费至10月10日", quote: "Preview is free for Pro users until October 10." },
    { text: "仅限美国", quote: "Only available in the US." },
    { text: "无限免费", quote: "Unlimited free access for everyone." },
    { text: "不在模型输入里的句子", quote: "This late detail was not sent." },
  ] };
  const base = { category: "releases", subtype: "新作公布", platforms: [], topics: [], subjects: [], fact: frame };
  const out = normalizeStructure(StructureSchema.parse(base), input);
  assert.ok(buildMaterial(input).includes("Only available in the US."), "a condition after the old 7000-character cutoff reaches the model");
  assert.ok(buildMaterial(input).includes("后文未提供"));
  assert.equal(out.scope, "unknown", "an older result with a fact is not proof of single scope");
  assert.deepEqual(out.fact?.conditions, frame.conditions.slice(0, 2));
  assert.equal(out.fact?.evidence, frame.evidence);
  const partial = normalizeStructure(StructureSchema.parse({ ...base, fact: { ...frame, conditions: [
    { quote: "x".repeat(401) },
    { quote: "Preview is free... until October 10." },
    { quote: "Only available in the US." },
  ] } }), input);
  assert.deepEqual(partial.fact?.conditions, [{ text: "Only available in the US.", quote: "Only available in the US." }],
    "an invalid sibling cannot discard a valid original condition; spliced quotes remain rejected");
  const invented = normalizeStructure(StructureSchema.parse({ ...base, fact: { ...frame, evidence: input.source.name, conditions: [{ text: "翻译限制", quote: input.translationZh }] } }), input);
  assert.equal(invented.fact?.evidence, null, "source metadata is not original evidence");
  assert.deepEqual(invented.fact?.conditions, [], "a translation does not count as an original quote");
  assert.equal(normalizeStructure(StructureSchema.parse({ ...base, scope: "composite" }), input).fact, null, "composite output cannot also claim one fact");
  const titleOnly = normalizeStructure(StructureSchema.parse({ ...base, scope: "single" }), { ...input, bodyText: null, excerpt: null });
  assert.equal(titleOnly.scope, "unknown", "a confident model cannot supply the missing original material");
  assert.equal(titleOnly.fact, null);
});

test("a near-selected item is written like a selected one; below the floor it is translated", async () => {
  const near = await analyzeArticle(await article("RESCUE"));
  assert.deepEqual([near!.output!.selected, near!.output!.reasonZh], [false, "理由 RESCUE"], `${FLOOR + 1} > ${FLOOR}`);
  const lowId = await article("LOW");
  const low = await analyzeArticle(lowId);
  assert.deepEqual([low!.output!.selected, low!.output!.titleZh, low!.output!.reasonZh], [false, "翻译标题 LOW", null]);
  assert.deepEqual(calls("LOW").sort(), ["prefilter", "score", "structure", "summarize"]);
  assert.deepEqual((await row(lowId)).tags, ["游戏发售", "PlayStation", "跨平台"], "structure tags");
  const withReason = await analyzeArticle(await article("WITH_REASON"));
  assert.deepEqual([withReason!.output!.selected, withReason!.output!.reasonZh, withReason!.output!.reasonEn], [false, "翻译看点 WITH_REASON", "Translated rationale WITH_REASON"]);
});

test("the prefilter's BLOCK stops everything; UNKNOWN with material goes on like PASS", async () => {
  const off = await analyzeArticle(await article("OFFTOPIC"));
  assert.deepEqual([off!.output!.relevance, off!.output!.selected], ["block", false]);
  assert.deepEqual(calls("OFFTOPIC"), ["prefilter"]);
  // An UNKNOWN with material is judged and written like a PASS, up to 精选 (T1 + 2 ≥ T1).
  const vagueId = await article("VAGUE");
  const vague = await analyzeArticle(vagueId);
  assert.deepEqual([vague!.output!.relevance, vague!.output!.selected, vague!.output!.titleZh], ["pass", true, "理解标题 VAGUE"]);
  assert.equal((await row(vagueId)).output.prefilter.label, "UNKNOWN", "the prefilter's own answer stays on record");
  // Nothing but a title and no page to fetch: it waits for material without a model call.
  const bare = await analyzeArticle(await article("BARE", { bodyText: null, excerpt: null, bodyStatus: "none" }));
  assert.deepEqual([bare!.output!.relevance, bare!.output!.selected, bare!.output!.score], ["unknown", false, null]);
  assert.deepEqual(calls("BARE"), []);
});

test("a feed summary alone: the article page is fetched first, then the whole article is judged", async () => {
  const id = await article("THIN", { bodyText: null, bodyStatus: "pending", excerpt: `THIN: a short feed summary (${T}).` });
  // The queue sends it to extraction although its source does not ask for full text (the sweep does
  // the same after a failed fetch, so extraction failures add up to "unconfirmed" and end).
  await queueProcessing(id);
  const [job] = await sql<{ name: string }[]>`SELECT name FROM pgboss.job WHERE data->>'articleId' = ${id}`;
  assert.equal(job?.name, QUEUES.extractBody);
  const first = await analyzeArticle(id);
  assert.deepEqual([first!.needsBody, first!.output], [true, null]);
  assert.deepEqual(calls("THIN"), [], "no model call before the page");
  assert.equal((await sql`SELECT 1 FROM analyses WHERE article_id = ${id}`).length, 0, "nothing committed");
  // What extraction does: the body lands as a new revision.
  await sql`UPDATE articles SET body_text = ${`THIN: ${LONG} (${T}) full page`}, body_status = 'ok', revision = revision + 1 WHERE id = ${id}`;
  const second = await analyzeArticle(id);
  assert.deepEqual([second!.needsBody ?? false, second!.output!.selected], [false, true]);
});

test("a short post in Chinese is its own copy; a content-filter refusal blocks publication", async () => {
  // The tag rides as a hashtag, which the language check strips.
  const text = `推文：今天把智能体接进了工作流，效果不错。#t${T}`;
  const { articleId } = await upsertMaterial({
    sourceId: X_SOURCE, url: `https://x.com/test/status/1${Date.now()}`, title: text, via: "fetch", publishedAt: new Date(),
    xPost: { tweetId: `1${Date.now()}`, authorName: "测试", handle: "test", text },
  });
  const post = await analyzeArticle(articleId);
  assert.deepEqual([post!.output!.titleZh, post!.output!.summaryZh], [text, text]);
  assert.ok(!calls("推文").includes("summarize"), "no translation call");
  const id = await article("SENSITIVE");
  const sensitive = await analyzeArticle(id);
  assert.deepEqual([sensitive!.output!.selected, sensitive!.output!.relevance], [false, "block"]);
  assert.deepEqual(calls("SENSITIVE").filter((s) => s === "understand" || s === "summarize"), ["understand"]);
  assert.equal((await row(id)).receipt_ids.length, 3);
  const before = calls("SENSITIVE");
  assert.equal((await analyzeArticle(id))?.output?.relevance, "block");
  assert.deepEqual(calls("SENSITIVE"), before);
  const receipts = await sql`SELECT status FROM receipts WHERE subject = ${"article:" + id + "@1"}`;
  assert.deepEqual(receipts.map(r => r.status).sort(), ["completed", "completed", "completed", "failed"]);
});

test("guards: a company the input does not name is not written in; long summaries are cut at sentences", () => {
  const input = { title: "某工作室发布新游戏", text: "某工作室发布了一个新游戏，玩法和价格都有说明。", sourceKind: "rss" };
  const guarded = enforceIdentity(input, { titleZh: "Valve 发布新游戏", summaryZh: "某工作室发布新游戏。" });
  assert.deepEqual([guarded.titleZh, guarded.summaryZh, guarded.identityGuard.outcome], ["某工作室发布新游戏", "某工作室发布新游戏。", "fallback"]);
  // The identity lexicon: a Chinese rendering of a company the input names in English is no invention.
  for (const [en, zh] of [
    ["FromSoftware", "FromSoftware"],
    ["Game Science", "游戏科学"],
    ["CD Projekt RED", "CDPR"],
    ["Larian Studios", "拉瑞安"],
    ["KRAFTON", "魁匠团"],
    ["NVIDIA", "英伟达"],
  ] as const) {
    const sample = { title: `${en} shares release update`, text: `${en} announced a milestone update today.`, sourceKind: "rss" };
    assert.equal(enforceIdentity(sample, { titleZh: `${zh}公布更新`, summaryZh: `${zh}发布了最新进展。` }).identityGuard.outcome, "pass", `${en} -> ${zh}`);
  }
  const long = "第一句交代了谁做了什么以及关键结果，这一句本身已经足够说明核心事件的来龙去脉。".repeat(3) + "第二句补充数字。".repeat(20);
  assert.ok(compactAnswerFirstSummary(long).length <= 190);
  // A short first sentence and a long second one: the card once ended "…可连接 Google Ads 和 Meta 账号在 Google。".
  const lovable = "Lovable 推出增长工具，在原有建应用聊天窗口中提供增长计划、广告投放和 SEO 能力。用户设定目标后，Lovable 依据应用上下文生成可执行计划；可连接 Google Ads 和 Meta 账号在 Google、YouTube、Facebook、Instagram 投放广告，广告上线前需用户审批，计费直接走 Google Ads 和 Meta 账号，Lovable 不加收服务费；SEO 方面覆盖索引基础、内置 Semrush 关键词机会分析和站外社区推广建议。功能现已在 Free、Pro 和 Business 计划可用。";
  assert.equal(compactAnswerFirstSummary(lovable), "Lovable 推出增长工具，在原有建应用聊天窗口中提供增长计划、广告投放和 SEO 能力。", "whole sentences, never half of one");
  // Only a first sentence longer than the limit is cut, at a clause, never inside an enumeration.
  const runOn = "某工作室发布新游戏，支持" + "甲乙丙、".repeat(39) + "甲乙丙，" + "补充说明".repeat(20) + "。";
  const head = compactAnswerFirstSummary(runOn).slice(0, -1);
  assert.ok(runOn.startsWith(head) && "，；".includes(runOn[head.length]!), head);
  assert.deepEqual(parseTranslateOutput("title_zh: 标题\nsummary_zh: 第一句。\n第二句。"), { titleZh: "标题", summaryZh: "第一句。\n第二句。", bodyZh: "" });
  assert.deepEqual(
    parseTranslateOutput("title_zh: 新显示器评测\nsummary_zh: 实测亮度 450 尼特。\nreason_zh: 高刷显示器性价比出色，适合 PC 玩家升级。\ntitle_en: Monitor Review\nsummary_en: Measured 450 nits.\nreason_en: Strong value high-refresh display for PC gamers."),
    {
      titleZh: "新显示器评测",
      summaryZh: "实测亮度 450 尼特。",
      bodyZh: "",
      reasonZh: "高刷显示器性价比出色，适合 PC 玩家升级。",
      titleEn: "Monitor Review",
      summaryEn: "Measured 450 nits.",
      reasonEn: "Strong value high-refresh display for PC gamers.",
    },
  );
  assert.equal(parseTranslateOutput("title_zh: 标题\nbody_zh: 我们懂你。\n\n来源：X：PixVerse (@PixVerse)").bodyZh, "我们懂你。", "a repeated prompt line is dropped");
});

test("a source class raises its tier's threshold to the class floor and never lowers one", () => {
  assert.ok(CLASS && CLASS_FLOOR - 1 >= T1, "the cases need a pack class whose floor lies above the official threshold and below the media one");
  assert.equal(selectionThreshold({ tier: "T1", selectionClass: null }), T1);
  assert.equal(selectionThreshold({ tier: "T1", selectionClass: CLASS }), CLASS_FLOOR);
  assert.equal(selectionThreshold({ tier: "T2", selectionClass: CLASS }), T2, "a media source keeps its own, higher threshold");
  assert.equal(selectionThreshold({ tier: "EXCLUDE_MP", selectionClass: CLASS }), null, "a tier without a threshold stays out of 精选");
});

test("after the admin gives a source a class, analysing again holds the paid scores against the class floor", async () => {
  // Scores that select from an ordinary official source and stay under the class floor.
  const id = await article("ECOSYS", { sourceId: CLASSED_SOURCE });
  const first = await analyzeArticle(id);
  assert.deepEqual([first!.output!.selected, (await row(id)).output.threshold], [true, T1]);
  const version = async () => (await sql<{ updated_at: Date }[]>`SELECT updated_at FROM sources WHERE id = ${CLASSED_SOURCE}`)[0]!.updated_at.toISOString();
  await assert.rejects(updateSource(CLASSED_SOURCE, { patch: { selection_class: "not-a-class" }, version: await version() }, "test"), "only the pack's classes");
  await updateSource(CLASSED_SOURCE, { patch: { selection_class: CLASS }, version: await version(), reason: "test" }, "test");
  const hits = provider.hits();
  const again = await analyzeArticle(id);
  assert.equal(provider.hits(), hits, "the same paid answers: the class is not part of any model input");
  assert.deepEqual([again!.output!.selected, again!.output!.score, (await row(id)).output.threshold], [false, CLASS_FLOOR - 1, CLASS_FLOOR]);
  const created = await createSource({ id: `test-classed-new-${T}`, name: "Created with a class", kind: "rss", config: { feedUrl: `https://example.com/feed-${T}.xml` }, tier: "T1", selection_class: CLASS }, "test");
  assert.equal(created.created && created.source.selection_class, CLASS, "a new source can start with a class");
});

test("analysing the same revision again reuses every paid answer", async () => {
  scoreAnswers.CLEAR = T1 + 2;
  const id = await article("CLEAR", { url: `https://example.com/CLEAR-again-${T}`, title: `CLEAR model release again ${T}` });
  const first = await analyzeArticle(id);
  assert.equal(first!.reused, false);
  const hits = provider.hits();
  const again = await analyzeArticle(id);
  assert.equal(provider.hits(), hits, "no new requests");
  assert.deepEqual([again!.reused, again!.receiptIds], [true, first!.receiptIds]);
});

// MODEL_CALLS_ENABLED=false is the deployment's state, not the article's failure: the analysis waits, the
// article keeps its retries (state new, attempts 0), and the first attempt after the switch returns is
// the first one counted. Before, each skipped pass spent a retry and eight turned the article "failed".
test("with model calls off an article waits instead of consuming its retries", async () => {
  MARKERS.push("OFFLINE");
  scoreAnswers.OFFLINE = T1 + 1;
  const id = await article("OFFLINE");
  runtimeConfig.modelCallsEnabled = false;
  try {
    for (let pass = 0; pass < 3; pass++) assert.equal((await processArticle(id)).state, "paused");
    const [state] = await sql<{ processing_state: string; processing_attempts: number; processing_retry_at: Date | null; processing_error: string | null }[]>`
      SELECT processing_state, processing_attempts, processing_retry_at, processing_error FROM articles WHERE id = ${id}`;
    assert.deepEqual([state!.processing_state, state!.processing_attempts], ["new", 0], "a pause is not an attempt");
    assert.ok(state!.processing_retry_at && state!.processing_retry_at.getTime() > Date.now(), "the sweep comes back for it");
    assert.match(state!.processing_error ?? "", /MODEL_CALLS_ENABLED/);
  } finally {
    runtimeConfig.modelCallsEnabled = true;
  }
  // The switch returns: the same article is analyzed with every retry it had.
  const res = await processArticle(id);
  assert.equal(res.state, "pass");
  const [after] = await sql<{ processing_state: string; processing_attempts: number }[]>`
    SELECT processing_state, processing_attempts FROM articles WHERE id = ${id}`;
  assert.deepEqual([after!.processing_state, after!.processing_attempts], ["analyzed", 0]);
});

test("a score refusal settles the parallel structure step and leaves no publishable copy", async () => {
  const id = await article("FILTER_SCORE");
  // A second upsert can fail even if ON CONFLICT would leave every field unchanged.
  await sql.unsafe(`CREATE SEQUENCE withdrawal_writes;
    CREATE FUNCTION fail_second_publication() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF nextval('withdrawal_writes') > 1 THEN RAISE EXCEPTION 'duplicate publication'; END IF; RETURN NULL; END $$;
    CREATE TRIGGER fail_second_publication BEFORE INSERT ON publications FOR EACH STATEMENT EXECUTE FUNCTION fail_second_publication()`);
  try {
    assert.equal((await processArticle(id)).state, "block");
    const [writes] = await sql`SELECT last_value, is_called FROM withdrawal_writes`;
    assert.equal(writes?.is_called, true);
    assert.equal(Number(writes?.last_value), 1);
  } finally {
    await sql.unsafe("DROP TRIGGER fail_second_publication ON publications; DROP FUNCTION fail_second_publication(); DROP SEQUENCE withdrawal_writes");
  }
  assert.equal((await row(id)).receipt_ids.length, 2);
  assert.deepEqual(calls("FILTER_SCORE").sort(), ["prefilter", "score", "structure"]);
  const [state] = await sql`SELECT processing_state, processing_retry_at FROM articles WHERE id = ${id}`;
  assert.equal(state!.processing_state, "blocked");
  assert.equal(state!.processing_retry_at, null);
  assert.equal((await sql`SELECT FROM publications WHERE article_id = ${id} AND visibility = 'public'`).length, 0);
});

test("a stored score refusal prevents buying another structure after an outage, without closing the failed request", async () => {
  const id = await article("SCORE_OUTAGE");
  assert.equal((await processArticle(id)).state, "block");
  const before = provider.hits();
  assert.equal((await processArticle(id)).state, "block");
  assert.equal(provider.hits(), before);
  const statuses = await sql`SELECT status FROM receipts WHERE subject=${"article:" + id + "@1"} ORDER BY purpose`;
  assert.deepEqual(statuses.map(r => r.status), ["completed", "failed", "failed"]);
});

test("an early structure refusal lets the in-flight score settle but stops the following score and all replays", async () => {
  for (const step of ["prefilter", "structure"]) await switchModel(step, "glm-5.3-flash", "filter test", "test");
  try {
    const first = await article("FILTER_PREFILTER");
    assert.equal((await processArticle(first)).state, "block");
    assert.deepEqual(calls("FILTER_PREFILTER"), ["prefilter"]);
    const id = await article("FILTER_PARALLEL");
    const running = processArticle(id);
    try {
      await firstScore.promise;
      for (let i = 0; i < 100; i++) {
        const [r] = await sql`SELECT status FROM receipts WHERE subject = ${"article:" + id + "@1"} AND purpose = 'structure_article'`;
        if (r?.status === "failed") break;
        await new Promise(resolve => setTimeout(resolve, 10));
        assert.ok(i < 99, "structure refusal must be durable before releasing the first score");
      }
    } finally { finishScore.open(); }
    assert.equal((await running).state, "block");
    assert.equal(calls("FILTER_PARALLEL").filter(x => x === "score").length, 1);
    assert.equal((await row(id)).receipt_ids.length, 2);
    const receipts = await sql`SELECT status FROM receipts WHERE subject = ${"article:" + id + "@1"}`;
    assert.deepEqual(receipts.map(r => r.status).sort(), ["completed", "completed", "failed"]);
    const before = provider.hits();
    await sql`UPDATE receipts SET status='received', completed_at=NULL WHERE subject=${"article:" + id + "@1"} AND purpose='score_article'`;
    assert.equal((await processArticle(id)).state, "block");
    assert.equal((await sql`SELECT status FROM receipts WHERE subject=${"article:" + id + "@1"} AND purpose='score_article'`)[0]?.status, "completed");
    assert.equal(provider.hits(), before);
    assert.equal((await analyzeArticle(id, { attemptTag: "review" }))?.output?.relevance, "block");
    assert.ok(provider.hits() > before, "an explicit evaluation has its own identity");
  } finally {
    for (const step of ["prefilter", "structure"]) await switchModel(step, null, "restore", "test");
  }
});

test("only the configured provider's structured wording refusal blocks the first copy", async () => {
  const rules = READER_WORDING as Array<readonly [RegExp, string]>;
  rules.push([/禁用词/u, "换一个说法"]);
  try {
    const other = await article("MEND_OTHER");
    assert.equal((await analyzeArticle(other))?.output?.titleZh, "标题里有禁用词 MEND_OTHER");
    await switchModel("wording", "glm-5.3-flash", "filter test", "test");
    const prose = await article("MEND_PROSE");
    assert.equal((await analyzeArticle(prose))?.output?.titleZh, "标题里有禁用词 MEND_PROSE");
    const id = await article("MEND_BLOCK");
    assert.equal((await processArticle(id)).state, "block");
    assert.equal((await row(id)).receipt_ids.length, 4);
    assert.equal((await sql`SELECT FROM receipts WHERE subject=${"article:" + id + "@1"} AND status='received'`).length, 0);
    assert.equal((await sql`SELECT visibility FROM publications WHERE article_id=${id}`)[0]?.visibility, "withdrawn");
  } finally {
    rules.pop();
    await switchModel("wording", null, "restore", "test");
  }
});

test("a rejected new revision withdraws cached images, Markdown and detail despite a manual public override", async () => {
  const app = await buildApp();
  try {
    const id = await article("REVISED");
    await analyzeArticle(id);
    await sql`INSERT INTO editorial_overrides(article_id,fields,visibility,updated_by) VALUES (${id},'{"relevance":"pass","selected":true}','public','test')`;
    await publishArticle(id, { releasedAt: new Date(Date.now() - 60_000) });
    const paths = [`/api/site/items/${id}`, `/items/${id}/markdown`, `/og/items/${id}.png`, `/og/posters/${id}.png`];
    for (const path of paths) assert.equal((await app.inject(path)).statusCode, 200, path);
    await sql`UPDATE articles SET revision=revision+1, title='FILTER_SCORE updated', body_text=${"FILTER_SCORE " + LONG},processing_state='new' WHERE id=${id}`;
    await sql.unsafe(`CREATE FUNCTION fail_withdrawal() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.visibility='withdrawn' THEN RAISE EXCEPTION 'injected withdrawal failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER fail_withdrawal BEFORE UPDATE ON publications FOR EACH ROW EXECUTE FUNCTION fail_withdrawal()`);
    try {
      assert.equal((await processArticle(id)).state, "retrying");
      assert.equal((await sql`SELECT FROM analyses WHERE article_id=${id} AND input_revision=2`).length, 0);
    } finally {
      await sql.unsafe("DROP TRIGGER fail_withdrawal ON publications; DROP FUNCTION fail_withdrawal()");
    }
    const before = provider.hits();
    assert.equal((await analyzeArticle(id))?.output?.relevance, "block");
    assert.equal(provider.hits(), before);
    for (const path of paths) assert.equal((await app.inject(path)).statusCode, 404, path);
    await publishArticle(id);
    for (const path of paths) assert.equal((await app.inject(path)).statusCode, 404, path);
  } finally { await app.close(); }
});

test("a filtered text retry stops a recovered vision provider from accepting the same revision", async () => {
  const url = "https://images.invalid/fixture.png";
  const key = createHash("sha256").update(`thumb|${url}`).digest("hex");
  const file = path.join(runtimeConfig.dataDir, "imgcache", key.slice(0, 2), key);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, Buffer.from("local image"));
  await writeFile(file + ".type", "image/png");
  const id = await article("IMAGE_BLOCK", { media: [{ kind: "image", url }] });
  assert.equal((await processArticle(id)).state, "block");
  const before = provider.hits();
  assert.equal((await processArticle(id)).state, "block");
  assert.equal(provider.hits(), before);
  assert.equal(calls("IMAGE_BLOCK").filter(s => s === "understand").length, 2);
});

test("Chinese-language summaries use deterministic copy; X long posts and mostly-English items keep the model", async () => {
  const zhId = await article("ZH_DIRECT", { title: "ZH_DIRECT 游戏更新公布", bodyText: "ZH_DIRECT 游戏更新公布了新的关卡和角色，玩家今天可以体验。" });
  const zh = await analyzeArticle(zhId);
  assert.deepEqual(calls("ZH_DIRECT").sort(), ["prefilter", "score", "structure"], "no summarize model call for a Chinese title and body");
  assert.equal(zh!.output!.titleZh, "ZH_DIRECT 游戏更新公布");
  assert.match(zh!.output!.summaryZh, /新的关卡和角色/);
  assert.equal(zh!.output!.reasonZh, null);

  const longId = await article("ZH_LONG", { title: "ZH_LONG 中文长文无标点测试", bodyText: "中文长文无标点内容".repeat(100) });
  const long = await analyzeArticle(longId);
  assert.ok(!calls("ZH_LONG").includes("summarize"), "long Chinese article still uses deterministic copy");
  assert.ok(long!.output!.summaryZh.length > 0 && long!.output!.summaryZh.length <= 190, "deterministic summary is bounded");

  const tweetText = `ZH_TWEET ${"这是一条很长的中文内容，包含很多细节和说明。".repeat(10)}`;
  const { articleId: tweetId } = await upsertMaterial({
    sourceId: X_SOURCE, url: `https://x.com/test/status/2${Date.now()}`, title: "ZH_TWEET 中文长帖", via: "fetch", publishedAt: new Date(),
    xPost: { tweetId: `2${Date.now()}`, authorName: "测试", handle: "test", text: tweetText },
  });
  const beforeTweet = requests.length;
  const tweet = await analyzeArticle(tweetId);
  assert.ok(requests.slice(beforeTweet).some((r) => r.step === "summarize" && r.user.includes("主推文内容") && r.user.includes("ZH_TWEET")),
    "Chinese long X post uses its model prompt instead of the article shortcut");
  assert.equal(tweet!.output!.titleZh, "翻译标题 推文");

  const mixedId = await article("EN_ZH_WORD", {
    title: "EN_ZH_WORD English release adds 中文 label",
    bodyText: "EN_ZH_WORD A studio released a new game with gameplay details and pricing. 中文",
  });
  const mixed = await analyzeArticle(mixedId);
  assert.ok(calls("EN_ZH_WORD").includes("summarize"), "an English article with one Chinese word is not deterministic Chinese copy");
  assert.equal(mixed!.output!.titleZh, "翻译标题 EN_ZH_WORD");
});

test("empty model summaries fail and retry with summarize headroom for both empty labels and article body-only output", async () => {
  for (const marker of ["EMPTY_SUMMARY", "EMPTY_ARTICLE_SUMMARY"]) {
    const id = await article(marker);
    await assert.rejects(analyzeArticle(id), /empty summarize output/);
    const [failed] = await sql<{ status: string; error: string | null }[]>`
      SELECT status, error FROM receipts WHERE subject=${"article:" + id + "@1"} AND purpose='summarize_article'`;
    assert.equal(failed!.status, "failed", marker);
    assert.match(failed!.error ?? "", /empty summarize output/);
    const retried = await analyzeArticle(id);
    assert.equal(retried!.output!.titleZh, "重试标题", marker);
    const [ok] = await sql<{ status: string; request: { maxTokens?: number } }[]>`
      SELECT status, request FROM receipts WHERE subject=${"article:" + id + "@1"} AND purpose='summarize_article' ORDER BY id DESC LIMIT 1`;
    assert.equal(ok!.status, "completed", marker);
    assert.equal(ok!.request.maxTokens, 2048 + 6000, "summarize keeps its own larger reasoning headroom");
  }
});
