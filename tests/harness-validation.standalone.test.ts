// Analysis harness pure pieces: engine switch, tool schemas/prompt version, number equivalence,
// tightened identity guard, input payload, deterministic validation/fallback A, and runner helpers.
import "./standalone.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { pipelineEngine, usesHarnessPipeline, usesHybridPipeline, usesModelPipeline } from "@gamesnews/backend/editorial/engine";
import { HARNESS_PROMPT_VERSION, HARNESS_SYSTEM, HARNESS_TOOLS, jsonProtocolSystem } from "@gamesnews/backend/editorial/harness/tools";
import { extractExplicitDates, extractNumberTokens, numberViolations } from "@gamesnews/backend/editorial/harness/numbers";
import { allowedEntityIds, matchBrandEntities, unsupportedEntitiesIn } from "@gamesnews/backend/editorial/harness/identity";
import { buildHarnessPayload, truncateBodyForHarness, payloadMaterialText, payloadNumberSourceText, type HarnessArticlePayload } from "@gamesnews/backend/editorial/harness/input";
import { validateSubmission, type FieldError } from "@gamesnews/backend/editorial/harness/validate";
import { estimateCostCny, isPeakBeijing, parseTurnOutput, usageNumbers } from "@gamesnews/backend/editorial/harness/runner";
import type { AnalyzeInputArticle } from "@gamesnews/backend/editorial/input";
import { ITEM_TYPES, PLATFORM_TAGS, TOPIC_TAGS, SUBTYPE_TAGS, CATEGORIES, ENTITIES } from "@gamesnews/industry/taxonomy";
import type { ChatTurnResult } from "@gamesnews/backend/providers/llm";

const BODY = "星海远征今日公布发售日期，将于 2026 年 3 月 5 日发售，售价 30,222 日元。2 million 玩家预约。";

function article(overrides: Partial<AnalyzeInputArticle> = {}): AnalyzeInputArticle {
  return {
    id: "article-1", revision: 2, title: "星海远征今日公布发售日期", url: "https://example.com/a1", author: "作者",
    publishedAt: new Date("2026-12-23T01:00:00Z"), publicationTime: null, bodyText: BODY, bodyStatus: "ok", excerpt: null,
    xPost: null, media: [], source: { name: "测试来源", kind: "rss", tier: "T1", firstParty: false },
    ...overrides,
  };
}

function payloadOf(overrides: Partial<AnalyzeInputArticle> = {}): HarnessArticlePayload {
  return buildHarnessPayload(article(overrides));
}

function baseArgs(payload: HarnessArticlePayload, overrides: Record<string, unknown> = {}) {
  return {
    articleId: payload.articleId, revision: payload.revision, attentionScore: 88, itemType: "game_release",
    category: "releases", subtype: "新作公布", platforms: ["PC", "主机"], topics: ["跨平台"], tags: ["新作公布"],
    subjects: [], scope: "single",
    fact: {
      title: "星海远征公布发售日期", titleEn: "Star Voyage announces release date", subject: "星海远征", action: "公布",
      object: "发售日期", occurredAt: "2026-03-05", evidence: "星海远征今日公布发售日期",
      conditions: [{ quote: "将于 2026 年 3 月 5 日发售" }],
    },
    authorRole: "observer", titleZh: "星海远征公布发售日期", titleEn: "Star Voyage announces release date",
    summaryZh: "星海远征今日公布发售日期，将于 2026 年 3 月 5 日发售，售价约 3 万日元。",
    summaryEn: "Star Voyage will launch on March 5, 2026 for about 30,000 yen.",
    reasonZh: "发售日期明确，适合关注新作的玩家。", reasonEn: "A confirmed release date useful for players following the game.",
    ...overrides,
  };
}

const hasError = (errors: FieldError[], field: string, code: string) => errors.some((e) => e.field === field && e.code === code);

test("engine switch: default and unknown stay rules; model, hybrid and harness keep their flags", () => {
  const previous = process.env.GAMESNEWS_PIPELINE_ENGINE;
  try {
    delete process.env.GAMESNEWS_PIPELINE_ENGINE;
    assert.equal(pipelineEngine(), "rules");
    process.env.GAMESNEWS_PIPELINE_ENGINE = "nonsense";
    assert.equal(pipelineEngine(), "rules");
    process.env.GAMESNEWS_PIPELINE_ENGINE = "model";
    assert.equal(pipelineEngine(), "model");
    assert.equal(usesModelPipeline(), true);
    assert.equal(usesHybridPipeline(), false);
    assert.equal(usesHarnessPipeline(), false);
    process.env.GAMESNEWS_PIPELINE_ENGINE = "hybrid";
    assert.equal(pipelineEngine(), "hybrid");
    assert.equal(usesHybridPipeline(), true);
    assert.equal(usesModelPipeline(), false);
    process.env.GAMESNEWS_PIPELINE_ENGINE = "harness";
    assert.equal(pipelineEngine(), "harness");
    assert.equal(usesHarnessPipeline(), true);
    assert.equal(usesHybridPipeline(), false);
    assert.equal(usesModelPipeline(), false);
  } finally {
    if (previous === undefined) delete process.env.GAMESNEWS_PIPELINE_ENGINE;
    else process.env.GAMESNEWS_PIPELINE_ENGINE = previous;
  }
});

test("harness tools and prompt match the approved schema shape and fixed-prefix version", () => {
  assert.deepEqual(HARNESS_TOOLS.map((t) => t.function.name), ["next_articles", "submit_analysis", "skip_article", "finish"]);
  const submit = HARNESS_TOOLS.find((t) => t.function.name === "submit_analysis")!.function.parameters as {
    properties: Record<string, any>; required: string[]; additionalProperties: boolean;
  };
  assert.deepEqual(submit.required, [
    "articleId", "revision", "attentionScore", "itemType", "category", "subtype", "platforms", "topics", "tags",
    "subjects", "scope", "fact", "authorRole", "titleZh", "titleEn", "summaryZh", "summaryEn", "reasonZh", "reasonEn",
  ]);
  assert.equal(submit.additionalProperties, false);
  assert.deepEqual(submit.properties.itemType.enum, [...ITEM_TYPES]);
  assert.deepEqual(submit.properties.category.enum, CATEGORIES.map((c) => c.key));
  assert.deepEqual(submit.properties.subtype.enum, [...SUBTYPE_TAGS]);
  assert.deepEqual(submit.properties.platforms.items.enum, [...PLATFORM_TAGS]);
  assert.deepEqual(submit.properties.topics.items.enum, [...TOPIC_TAGS]);
  assert.deepEqual(submit.properties.subjects.items.enum, Object.keys(ENTITIES));
  assert.equal(submit.properties.titleZh.maxLength, 200);
  assert.equal(submit.properties.summaryZh.maxLength, 190);
  assert.equal(submit.properties.titleEn.maxLength, 260);
  assert.equal(submit.properties.summaryEn.maxLength, 4000);
  assert.equal(submit.properties.fact.properties.title.maxLength, 30);
  assert.equal(submit.properties.fact.properties.evidence.maxLength, 600);
  assert.equal(submit.properties.fact.properties.conditions.maxItems, 4);
  assert.equal(submit.properties.fact.properties.conditions.items.properties.quote.maxLength, 400);
  assert.match(HARNESS_PROMPT_VERSION, /^harness-editor@[a-f0-9]{10}\+harness-tools@[a-f0-9]{10}$/);
  assert.ok(HARNESS_SYSTEM.startsWith("你是 GAMESNEWS 的编辑。"));
  assert.equal(Array.from(HARNESS_SYSTEM).length, 3139);
  assert.equal(HARNESS_SYSTEM, readFileSync(new URL("../industry/prompts/harness-editor.md", import.meta.url), "utf8"));
  assert.ok(!HARNESS_SYSTEM.includes(new Date().toISOString().slice(0, 10)), "fixed prompt carries no current date");
  // The old prompts stay in place.
  for (const name of ["merged-analysis", "selection-score", "structure", "understand", "summarize-article", "mend-wording"]) {
    assert.ok(readFileSync(new URL(`../industry/prompts/${name}.md`, import.meta.url), "utf8").length > 200, name);
  }
  const jsonSystem = jsonProtocolSystem();
  assert.ok(jsonSystem.includes(HARNESS_SYSTEM) && jsonSystem.includes("submit_analysis"));
});

test("number equivalence covers the 11 previous false rejections and still rejects invented values", () => {
  const pairs: Array<[string, string]> = [
    ["December", "12月"], ["February", "2月"], ["January", "1月"], ["April 6", "06"], ["April 6", "4月6日"],
    ["30,222", "3万"], ["30 million", "3000万"], ["117,000", "11.7万"], ["100,000–200,000", "10万–20万"],
    ["24,000", "2.4万"], ["2 million", "200万"], ["20 million", "2000万"],
    ["2026-03-05", "2026年3月5日"], ["50%", "百分之五十"], ["50%", "1/2"], ["2nd", "第二"], ["十二月", "December"],
    ["三千万", "30 million"], ["两万", "20,000"], ["半小时", "0.5 小时"],
  ];
  for (const [source, output] of pairs) {
    const violations = numberViolations([{ field: "copy", text: output }], [source]);
    assert.equal(violations.length, 0, `${source} should be equivalent to ${output}: ${JSON.stringify(extractNumberTokens(output))}`);
  }
  for (const [source, output] of [
    ["30,222", "5万"], ["30,222", "3.5万"], ["30,222", "3.2万"], ["100,000–200,000", "15万"],
    ["December", "11月"], ["50%", "50"], ["2 million", "3000万"], ["24,000", "4.2万"],
  ] as Array<[string, string]>) {
    assert.ok(numberViolations([{ field: "copy", text: output }], [source]).length > 0, `${output} is not derivable from ${source}`);
  }
  const violation = numberViolations([{ field: "summaryZh", text: "售价 5 万日元" }], ["售价 30,222 日元"])[0]!;
  assert.ok(violation.token.raw.includes("5"));
  assert.ok(violation.candidates.includes("30,222"));
  assert.deepEqual(extractExplicitDates("将于 2026 年 3 月 5 日发售；March 5, 2026；2026-03-05"), ["2026-03-05"]);
});

test("identity guard matches organisations/brands only, with word boundaries and bare Epic", () => {
  assert.deepEqual(matchBrandEntities(["Xiu Luo Battlefield launches a trailer"]), []);
  assert.deepEqual(matchBrandEntities(["Apex Legends new season and 战地风云 update"]), []);
  assert.deepEqual(matchBrandEntities(["EA Sports FC update"]), ["ea"]);
  assert.deepEqual(matchBrandEntities(["艺电公布新作"]), ["ea"]);
  assert.deepEqual(matchBrandEntities(["Epicurean delight"]), []);
  assert.deepEqual(matchBrandEntities(["An idea for a game"]), []);
  const epicBare = allowedEntityIds({ title: "Epic announced a new store feature" });
  assert.ok(epicBare.includes("epic"));
  assert.deepEqual(unsupportedEntitiesIn("Epic Games Store launches a sale", epicBare), [], "bare Epic in source permits Epic Games Store");
  assert.deepEqual(unsupportedEntitiesIn("Epic Games Store launches a sale", allowedEntityIds({ title: "Capcom announces a game" })), ["epic"]);
  assert.deepEqual(allowedEntityIds({ title: "Capcom announces a game", sourceName: "卡普空官方" }), ["capcom"]);
});

test("input payload bounds the full text at 20k with head/tail, includes time/source/post and no images or thresholds", () => {
  const short = truncateBodyForHarness("a".repeat(20_000));
  assert.equal(short.truncated, false);
  assert.equal(short.text.length, 20_000);
  const long = truncateBodyForHarness(`${"头".repeat(19_000)}${"中".repeat(500)}${"尾".repeat(800)}`);
  assert.equal(long.truncated, true);
  assert.equal(long.omitted, 500);
  assert.ok(long.text.startsWith("头".repeat(19_000)));
  assert.ok(long.text.endsWith("尾".repeat(800)));
  assert.ok(long.text.includes("【正文中间约 500 字未发送】"));
  assert.ok(!long.text.includes("中中中"));

  const p = payloadOf({
    bodyText: null, excerpt: "只有摘要材料", bodyStatus: "unconfirmed",
    xPost: null, media: [{ kind: "image", url: "https://example.com/hidden.jpg" }],
  });
  assert.equal(p.bodyText, "");
  assert.equal(p.excerpt, "只有摘要材料");
  assert.equal(p.publishedAt, "2026-12-23T01:00:00.000Z");
  assert.ok(p.publishedAtText?.includes("北京时间"));
  assert.ok(p.publishedAtNote.includes("不是事件发生日"));
  assert.equal(JSON.stringify(p).includes("hidden.jpg"), false);
  assert.equal(JSON.stringify(p).includes("tier"), false);

  const x = payloadOf({
    xPost: { tweetId: "1", authorName: "Studio", handle: "studio", text: "Epic 原帖正文", quoted: { authorName: "Other", handle: "other", text: "引用帖正文", url: "https://x.com/other/1" } },
  });
  assert.equal(x.xPost?.text, "Epic 原帖正文");
  assert.equal(x.xPost?.quoted?.text, "引用帖正文");
  assert.ok(x.hints.matchedEntityIds.includes("epic"));
  assert.ok(payloadMaterialText(x).includes("引用帖正文"));
  assert.ok(payloadNumberSourceText(x).includes("2026"));

  const fallbackExcerpt = payloadOf({ bodyText: null, excerpt: "摘要用来作为正文", bodyStatus: "none" });
  assert.equal(fallbackExcerpt.bodyText, "摘要用来作为正文");
});

test("input payload truncates excerpt and omits it when the body is present; synthetic truncation counts are not source numbers", () => {
  const withBody = payloadOf({ excerpt: "UNSENT_EXCERPT_MARKER" });
  assert.equal(withBody.excerpt, null, "excerpt is not sent alongside a body");
  assert.equal(JSON.stringify(withBody).includes("UNSENT_EXCERPT_MARKER"), false);
  assert.ok(withBody.bodyText.includes("星海远征今日公布发售日期"));

  const longExcerpt = "长".repeat(25_000);
  const bodyless = payloadOf({ bodyText: null, excerpt: longExcerpt, bodyStatus: "none" });
  assert.equal(bodyless.bodyTruncated, true);
  assert.equal(bodyless.excerpt, null);
  assert.ok(bodyless.bodyText.includes("【正文中间约 5200 字未发送】"), "bodyless excerpt uses the same 20k truncation");
  assert.ok(Array.from(bodyless.bodyText).length < 20_100);

  const unconfirmed = payloadOf({ bodyText: null, excerpt: longExcerpt, bodyStatus: "unconfirmed" });
  assert.equal(unconfirmed.bodyText, "");
  assert.equal(unconfirmed.bodyTruncated, true);
  assert.ok(unconfirmed.excerpt?.includes("【正文中间约 5200 字未发送】"));

  const truncatedBody = payloadOf({ bodyText: `${"甲".repeat(19_000)}${"中".repeat(4_321)}${"乙".repeat(800)}` });
  assert.ok(truncatedBody.bodyText.includes("【正文中间约 4321 字未发送】"));
  assert.equal(payloadMaterialText(truncatedBody).includes("4321"), false, "the omission marker is not grounding material");
  assert.equal(payloadNumberSourceText(truncatedBody).includes("4321"), false, "the omission marker is not a source number");
  assert.ok(numberViolations([{ field: "summaryZh", text: "星海远征今日公布发售日期，正文约 4321 字。" }], [payloadNumberSourceText(truncatedBody)]).length > 0);
});

test("validation accepts a valid submission and derives tags/subject hints", () => {
  const payload = payloadOf();
  const r = validateSubmission(payload, { ...baseArgs(payload), subjects: [] });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.errors.length, 0);
  assert.deepEqual(r.normalized!.tags, ["新作公布", "跨平台", "PC", "主机"]);
  assert.deepEqual(r.normalized!.fact!.conditions, [{ text: "将于 2026 年 3 月 5 日发售", quote: "将于 2026 年 3 月 5 日发售" }]);
  assert.equal(r.normalized!.titleZh, "星海远征公布发售日期");
  assert.ok(r.warnings.some((w) => w.includes("tags")));
});

test("validation checks schema, required fields, lengths, language and enums", () => {
  const payload = payloadOf();
  const args = baseArgs(payload);
  const extra = validateSubmission(payload, { ...args, extraField: 1 });
  assert.ok(hasError(extra.errors, "extraField", "schema_invalid"));

  const missing = validateSubmission(payload, Object.fromEntries(Object.entries(args).filter(([k]) => k !== "summaryZh")));
  assert.ok(hasError(missing.errors, "summaryZh", "missing_field"));

  const lengths = validateSubmission(payload, {
    ...args,
    titleZh: "中".repeat(201), summaryZh: "中".repeat(191), titleEn: "A".repeat(261), summaryEn: "A".repeat(4001),
    platforms: ["PC", "主机", "掌机"], topics: ["跨平台", "RPG", "独立游戏"], tags: ["新作公布", "PC", "主机", "跨平台", "RPG", "VR"],
    subjects: ["capcom", "ea", "valve"], reasonZh: "中".repeat(401), reasonEn: "a".repeat(501),
  });
  assert.ok(hasError(lengths.errors, "titleZh", "length_exceeded"));
  assert.ok(hasError(lengths.errors, "summaryZh", "length_exceeded"));
  assert.ok(hasError(lengths.errors, "titleEn", "length_exceeded"));
  assert.ok(hasError(lengths.errors, "summaryEn", "length_exceeded"));
  assert.ok(hasError(lengths.errors, "platforms", "length_exceeded"));
  assert.ok(hasError(lengths.errors, "topics", "length_exceeded"));
  assert.ok(hasError(lengths.errors, "tags", "length_exceeded"));
  assert.ok(hasError(lengths.errors, "subjects", "length_exceeded"));

  const language = validateSubmission(payload, {
    ...args, titleZh: "Star Voyage release date", summaryZh: "Star Voyage will launch March 5.", titleEn: "星海远征公布", summaryEn: "星海远征今日公布发售日期",
  });
  assert.ok(hasError(language.errors, "titleZh", "non_chinese"));
  assert.ok(hasError(language.errors, "summaryZh", "non_chinese"));
  assert.ok(hasError(language.errors, "titleEn", "unsupported_language"));
  assert.ok(hasError(language.errors, "summaryEn", "unsupported_language"));

  const enums = validateSubmission(payload, {
    ...args, itemType: "bad", category: "bad", subtype: "bad", authorRole: "bad", scope: "bad",
    platforms: ["PlayStation"], topics: ["不存在题材"], tags: ["不存在的标签"], subjects: ["unknown-company"],
  });
  for (const field of ["itemType", "category", "subtype", "authorRole", "platforms[0]", "topics[0]", "tags[0]", "subjects[0]"]) {
    assert.ok(enums.errors.some((e) => e.field === field && e.code === "invalid_taxonomy"), field);
  }
  assert.ok(hasError(enums.errors, "scope", "schema_invalid"));
});

test("validation normalises taxonomy synonyms, derives tags and checks subjects against the material", () => {
  const payload = payloadOf({ title: "Capcom 公布新作", bodyText: `Capcom 今日公布新作《怪物猎人》情报。${BODY}` });
  const args = baseArgs(payload, {
    tags: ["发售", "Capcom", "PC"], platforms: ["pc"], topics: ["折扣"], subjects: ["Capcom"],
    category: "releases", subtype: "发售",
  });
  const r = validateSubmission(payload, args);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.normalized!.subtype, "游戏发售");
  assert.deepEqual(r.normalized!.subjects, ["capcom"]);
  assert.deepEqual(r.normalized!.platforms, ["PC"]);
  assert.deepEqual(r.normalized!.topics, ["附带优惠"]);
  assert.ok(r.normalized!.tags.includes("游戏发售") && r.normalized!.tags.includes("卡普空"));
  assert.ok(r.warnings.some((w) => w.includes("subtype 已按词表归一化")));
  assert.ok(r.warnings.some((w) => w.includes("platforms 已归一化")));
  assert.ok(r.warnings.some((w) => w.includes("subjects 已归一化")));

  const fabricated = validateSubmission(payload, baseArgs(payload, { subjects: ["ea"] }));
  assert.ok(hasError(fabricated.errors, "subjects[0]", "entity_not_in_source"));

  const mismatch = validateSubmission(payload, baseArgs(payload, { category: "releases", subtype: "评测实测" }));
  assert.equal(mismatch.ok, true);
  assert.equal(mismatch.normalized!.category, "reviews");
  assert.ok(mismatch.warnings.some((w) => w.includes("强细分标签")));
});

test("validation number equivalence rejects a new value with the material's number candidates", () => {
  const payload = payloadOf();
  const good = validateSubmission(payload, baseArgs(payload, { summaryZh: "星海远征今日公布发售日期，2026 年 3 月 5 日发售，售价约 3 万日元。", titleEn: "Star Voyage launches March 5, 2026 at about 30,000 yen" }));
  assert.equal(good.ok, true, JSON.stringify(good.errors));
  const bad = validateSubmission(payload, baseArgs(payload, { summaryZh: "星海远征今日公布发售日期，售价 8 万日元。" }));
  assert.ok(hasError(bad.errors, "summaryZh", "number_not_in_source"));
  const error = bad.errors.find((e) => e.code === "number_not_in_source")!;
  assert.ok(error.message.includes("材料数字候选"));
  assert.ok(error.message.includes("30,222") || error.hint?.includes("千分位"));
});

test("validation guards fact title fields with number equivalence and organisation identity", () => {
  const payload = payloadOf();
  const args = baseArgs(payload, {
    fact: {
      ...baseArgs(payload).fact,
      title: "Valve 公布新作",
      titleEn: "Valve announces 88,888 copies",
      subject: "Valve",
      action: "公布",
      object: "Valve 售价 88,888 元的产品",
    },
  });
  const r = validateSubmission(payload, args);
  assert.equal(r.ok, false);
  assert.ok(hasError(r.errors, "fact.title", "entity_not_in_source"));
  assert.ok(hasError(r.errors, "fact.subject", "entity_not_in_source"));
  assert.ok(hasError(r.errors, "fact.titleEn", "entity_not_in_source"));
  assert.ok(hasError(r.errors, "fact.object", "entity_not_in_source"));
  assert.ok(hasError(r.errors, "fact.titleEn", "number_not_in_source"));
  assert.ok(hasError(r.errors, "fact.object", "number_not_in_source"));
});

test("identity validation is per field and does not mix Chinese and English", () => {
  const payload = payloadOf({ title: "Xiu Luo Battlefield 公布新情报", bodyText: `Xiu Luo Battlefield 今日公布新情报。${BODY}` });
  const args = baseArgs(payload, {
    titleZh: "秀罗战场公布新情报", titleEn: "Xiu Luo Battlefield reveals new details",
    summaryZh: "秀罗战场今日公布新情报。", summaryEn: "Xiu Luo Battlefield reveals new details today.",
    reasonZh: "", reasonEn: "",
  });
  const ok = validateSubmission(payload, args);
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));

  const badEn = validateSubmission(payload, { ...args, titleEn: "EA reveals Battlefield details", summaryEn: "Xiu Luo Battlefield is published by EA." });
  assert.ok(hasError(badEn.errors, "titleEn", "entity_not_in_source"));
  assert.ok(hasError(badEn.errors, "summaryEn", "entity_not_in_source"));
  assert.equal(badEn.errors.some((e) => e.field === "titleZh" || e.field === "summaryZh"), false, "English errors do not touch Chinese fields");

  const badZh = validateSubmission(payload, { ...args, titleZh: "Valve 公布秀罗战场新情报" });
  assert.ok(hasError(badZh.errors, "titleZh", "entity_not_in_source"));
  assert.equal(badZh.errors.some((e) => e.field === "titleEn" || e.field === "summaryEn"), false, "Chinese errors do not clear English");

  const epicPayload = payloadOf({ title: "Epic 公布商城新功能", bodyText: `Epic 今日公布商城新功能。${BODY}` });
  const epicArgs = baseArgs(epicPayload, {
    titleZh: "Epic Games Store 公布商城新功能", titleEn: "Epic Games Store announces new store feature",
    summaryZh: "Epic Games Store 今日公布商城新功能。", summaryEn: "Epic Games Store announces a new store feature today.",
  });
  const epic = validateSubmission(epicPayload, epicArgs);
  assert.equal(epic.ok, true, JSON.stringify(epic.errors));
});

test("quote grounding requires verbatim excerpts; occurredAt must be an explicit material date", () => {
  const payload = payloadOf();
  const badQuote = validateSubmission(payload, baseArgs(payload, {
    fact: {
      ...baseArgs(payload).fact,
      evidence: "星海远征今天公布了发售日期", conditions: [{ quote: "预购截止时间为 2026 年 2 月 28 日" }],
    },
  }));
  assert.ok(hasError(badQuote.errors, "fact.evidence", "quote_not_found"));
  assert.ok(hasError(badQuote.errors, "fact.conditions[0].quote", "quote_not_found"));
  assert.equal(badQuote.ok, false, "quotes are rejected, not silently dropped");

  const noDate = payloadOf({ bodyText: "星海远征今日公布发售日期。" });
  const dateConflict = validateSubmission(noDate, baseArgs(noDate, {
    fact: { ...baseArgs(noDate).fact, occurredAt: "2026-12-23", evidence: "星海远征今日公布发售日期", conditions: [] },
    titleZh: "星海远征公布发售日期", summaryZh: "星海远征今日公布发售日期。",
  }));
  assert.ok(hasError(dateConflict.errors, "fact.occurredAt", "invalid_date"), "publication time must not stand in for occurredAt");

  const badFormat = validateSubmission(payload, baseArgs(payload, { fact: { ...baseArgs(payload).fact, occurredAt: "2026/03/05" } }));
  assert.ok(hasError(badFormat.errors, "fact.occurredAt", "invalid_date"));
  const future = validateSubmission(payload, baseArgs(payload, { fact: { ...baseArgs(payload).fact, occurredAt: "2026-12-24" } }));
  assert.ok(hasError(future.errors, "fact.occurredAt", "invalid_date"), "future date is not an occurrence date");

  const composite = validateSubmission(payload, baseArgs(payload, { scope: "composite", fact: baseArgs(payload).fact }));
  assert.ok(hasError(composite.errors, "fact", "scope_fact_conflict"));
  const unknown = validateSubmission(payload, baseArgs(payload, { scope: "unknown", fact: baseArgs(payload).fact }));
  assert.ok(hasError(unknown.errors, "fact", "scope_fact_conflict"));
  const unknownNull = validateSubmission(payload, baseArgs(payload, { scope: "unknown", fact: null }));
  assert.equal(unknownNull.ok, true, JSON.stringify(unknownNull.errors));

  const truncatedPayload = payloadOf({ bodyText: `${"甲".repeat(19_000)}被截断的中段句子${"丙".repeat(300)}${"乙".repeat(800)}` });
  const middleQuote = validateSubmission(truncatedPayload, baseArgs(truncatedPayload, {
    fact: { ...baseArgs(truncatedPayload).fact, evidence: "被截断的中段句子", conditions: [] },
  }));
  assert.ok(hasError(middleQuote.errors, "fact.evidence", "quote_not_found"), "text not sent to the model cannot be quoted");
});

test("local wording repair runs without a model; unresolvable wording is an error", () => {
  const payload = payloadOf();
  const mended = validateSubmission(payload, baseArgs(payload, {
    titleZh: "重磅公布：星海远征今日发售", summaryZh: "星海远征今日公布发售日期，值得注意的是，将于 2026 年 3 月 5 日发售。",
    reasonZh: "值得注意的是发售日期明确。",
  }));
  assert.equal(mended.ok, true, JSON.stringify(mended.errors));
  assert.equal(mended.normalized!.titleZh, "公布：星海远征今日发售");
  assert.ok(!mended.normalized!.summaryZh.includes("值得注意的是"));
  assert.ok(!mended.normalized!.reasonZh!.includes("值得注意的是"));
  assert.ok(mended.warnings.some((w) => w.includes("wording")));

  const stuck = validateSubmission(payload, baseArgs(payload, { titleZh: "神作预定", summaryZh: "星海远征今日公布发售日期。" }));
  assert.ok(hasError(stuck.errors, "titleZh", "banned_wording"));
});

test("fallback A clears only failing English fields and never writes foreign text into Chinese fields", () => {
  const payload = payloadOf();
  const args = baseArgs(payload, { titleEn: "星海远征公布发售日期", summaryEn: "Star Voyage will launch on March 5, 2026." });
  const partial = validateSubmission(payload, args, { finalizeFallback: true });
  assert.equal(partial.ok, true, JSON.stringify(partial.errors));
  assert.equal(partial.normalized!.titleZh, "星海远征公布发售日期");
  assert.equal(partial.normalized!.summaryZh, args.summaryZh);
  assert.equal(partial.normalized!.titleEn, null, "only the failing English title is cleared");
  assert.equal(partial.normalized!.summaryEn, "Star Voyage will launch on March 5, 2026.", "valid English summary stays");
  assert.deepEqual(partial.normalized!.translationFallback?.fields, ["titleEn"]);
  assert.ok(partial.warnings.some((w) => w.includes("translationFallback")));

  const bothEn = validateSubmission(payload, { ...args, summaryEn: "Star Voyage launches with 50,000 players." }, { finalizeFallback: true });
  assert.equal(bothEn.ok, true);
  assert.equal(bothEn.normalized!.titleEn, null);
  assert.equal(bothEn.normalized!.summaryEn, null);
  assert.deepEqual(bothEn.normalized!.translationFallback?.fields.sort(), ["summaryEn", "titleEn"]);

  const zhFail = validateSubmission(payload, { ...baseArgs(payload), titleZh: "Star Voyage release date", titleEn: "Star Voyage announces release date" }, { finalizeFallback: true });
  assert.equal(zhFail.ok, false);
  assert.ok(hasError(zhFail.errors, "titleZh", "non_chinese"));
  assert.equal(zhFail.errors.some((e) => e.field === "titleEn"), false);
  assert.equal(zhFail.normalized, undefined, "failed Chinese key field never writes a half-finished analysis");

  const reasonOnly = validateSubmission(payload, baseArgs(payload, { reasonZh: "Star Voyage reason", reasonEn: "" }), { finalizeFallback: true });
  assert.equal(reasonOnly.ok, true);
  assert.equal(reasonOnly.normalized!.reasonZh, null);
  assert.equal(reasonOnly.normalized!.titleZh, "星海远征公布发售日期");
});

test("runner helpers: peak windows, cost tiers, usage parsing and native/JSON turn parsing", () => {
  // 2026-12-24 is a Thursday in Beijing (UTC 2026-12-24 01:00 = 09:00 Beijing).
  const at = (iso: string) => Date.parse(iso);
  assert.equal(isPeakBeijing(at("2026-12-24T01:00:00Z")), true, "09:00 Beijing weekday is peak");
  assert.equal(isPeakBeijing(at("2026-12-24T00:59:00Z")), false, "08:59 is off-peak");
  assert.equal(isPeakBeijing(at("2026-12-24T04:00:00Z")), false, "12:00 is off-peak");
  assert.equal(isPeakBeijing(at("2026-12-24T06:00:00Z")), true, "14:00 is peak");
  assert.equal(isPeakBeijing(at("2026-12-24T10:00:00Z")), false, "18:00 is off-peak");
  assert.equal(isPeakBeijing(at("2026-12-26T02:00:00Z")), false, "Saturday is off-peak");
  const usage = usageNumbers({ prompt_tokens: 1000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 800 }, completion_tokens_details: { reasoning_tokens: 50 } });
  assert.deepEqual(usage, { promptTokens: 1000, completionTokens: 200, cachedTokens: 800, reasoningTokens: 50 });
  const offline = estimateCostCny(usage, false);
  const peak = estimateCostCny(usage, true);
  assert.ok(Math.abs(offline - (200 * 1 + 800 * 0.02 + 200 * 4) / 1e6) < 1e-12);
  assert.ok(Math.abs(peak - offline * 2) < 1e-12);

  const nativeResult: ChatTurnResult = {
    receiptId: 7, reused: false, model: "deepseek-flash", usage: {}, latencyMs: 10, finishReason: "tool_calls", content: "",
    toolCalls: [{ id: "c1", type: "function", function: { name: "next_articles", arguments: "{\"limit\":1}" } }],
    message: { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "next_articles", arguments: "{\"limit\":1}" } }] },
  };
  assert.deepEqual(parseTurnOutput(nativeResult, "native", 1).toolCalls.map((c) => ({ id: c.id, name: c.name, args: c.argumentsRaw })), [{ id: "c1", name: "next_articles", args: "{\"limit\":1}" }]);
  const jsonResult: ChatTurnResult = {
    receiptId: 8, reused: false, model: "deepseek-flash", usage: {}, latencyMs: 10, finishReason: "stop",
    content: "{\"tool\":\"submit_analysis\",\"arguments\":{\"articleId\":\"a\"}}", toolCalls: [],
    message: { role: "assistant", content: "{\"tool\":\"submit_analysis\",\"arguments\":{\"articleId\":\"a\"}}" },
  };
  assert.deepEqual(parseTurnOutput(jsonResult, "json", 2).toolCalls.map((c) => ({ id: c.id, name: c.name, args: c.argumentsRaw })), [{ id: "json_2_0", name: "submit_analysis", args: { articleId: "a" } }]);
  assert.ok(parseTurnOutput({ ...nativeResult, toolCalls: [] }, "native", 1).error);
  assert.ok(parseTurnOutput({ ...jsonResult, content: "not json" }, "json", 1).error);
});
