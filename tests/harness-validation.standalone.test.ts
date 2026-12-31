// Analysis harness pure pieces: engine switch, tool schemas/prompt version, number equivalence,
// tightened identity guard, input payload, deterministic validation/fallback A, and runner helpers.
import "./standalone.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { pipelineEngine, usesHarnessPipeline, usesModelPipeline } from "@gamesnews/backend/editorial/engine";
import { HARNESS_PROMPT_VERSION, HARNESS_SYSTEM, HARNESS_TOOLS, jsonProtocolSystem } from "@gamesnews/backend/editorial/harness/tools";
import { extractExplicitDates, evaluateNumbers, numberViolations, stripIsoMilliseconds } from "@gamesnews/backend/editorial/harness/numbers";
import { allowedEntityIds, matchBrandEntities, unsupportedEntitiesIn } from "@gamesnews/backend/editorial/harness/identity";
import { buildHarnessPayload, truncateBodyForHarness, payloadMaterialText, payloadNumberSourceText, type HarnessArticlePayload } from "@gamesnews/backend/editorial/harness/input";
import {
  BORDERLINE_DELTA,
  HARNESS_WEIGHT_VERSION,
  ITEM_TYPE_WEIGHTS,
  aggregateBorderlineScores,
  computeAttentionScore,
  isBorderlineScore,
  validateDimensionsObject,
} from "@gamesnews/backend/editorial/harness/scoring";
import { deriveHarnessTaxonomy, safeTruncateByWidth, validateSubmission, visualWidth, type FieldError } from "@gamesnews/backend/editorial/harness/validate";
import {
  DEFAULT_PEAK_SAFETY_MARGIN_MS,
  evaluateOffPeakGate,
  evaluatePeakWindow,
  validateHolidayCalendar,
} from "@gamesnews/backend/editorial/harness/calendar";
import { DEFAULT_HARNESS_GROUP_RECALL_MIN, parseHarnessBatchConfig, parseHarnessGroupRecallMin } from "@gamesnews/backend/config";
import { normalizeReceiptIds } from "@gamesnews/backend/editorial/harness/commit";
import { HARNESS_TURN_PURPOSES, formatConnectFailure } from "@gamesnews/backend/providers/llm";
import { ProviderRejectedError, failureKind } from "@gamesnews/backend/providers/receipts";
import {
  HARNESS_GROUP_PROMPT_VERSION,
  HARNESS_GROUP_RECALL_MIN,
  HARNESS_GROUP_SYSTEM,
  summarizeGroupRecall,
  validateHarnessGroupingArgs,
} from "@gamesnews/backend/events/harness-group";
import {
  HARNESS_DIGEST_PROMPT_VERSION,
  HARNESS_DIGEST_SYSTEM,
  validateHarnessDigestArgs,
} from "@gamesnews/backend/events/harness-digest";
import {
  HARNESS_REPORT_PROMPT_VERSION,
  HARNESS_REPORT_SYSTEM,
  validateHarnessReportArgs,
} from "@gamesnews/backend/reports/harness-report";
import { grounded, groundedEn } from "@gamesnews/backend/reports/compose";
import {
  HARNESS_IDLE_CRON,
  HARNESS_TWICE_CRON,
  buildSanitizedJobSummary,
  offPeakWindowId,
  sanitizeHarnessError,
  twiceSlotFor,
} from "@gamesnews/backend/editorial/harness/schedule";
import {
  HarnessInvalidInputError,
  computeFixedPrefixCacheStats,
  estimateConservativeUsage,
  estimateCostCny,
  exitCodeForReport,
  isPeakBeijing,
  parseArticleSpecList,
  parseToolArguments,
  parseTurnOutput,
  repairUnclosedFactObject,
  repairUnescapedJsonQuotes,
  usageNumbers,
  validateUsage,
} from "@gamesnews/backend/editorial/harness/runner";
import type { AnalyzeInputArticle } from "@gamesnews/backend/editorial/input";
import { ITEM_TYPES, PLATFORM_TAGS, TOPIC_TAGS, SUBTYPE_TAGS, SUBTYPE_TO_CATEGORY, CATEGORIES, ENTITIES } from "@gamesnews/industry/taxonomy";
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
    articleId: payload.articleId,
    revision: payload.revision,
    scope: "single",
    fact: {
      title: "星海远征公布发售日期",
      titleEn: "Star Voyage announces release date",
      subject: "星海远征",
      action: "公布",
      object: "发售日期",
      occurredAt: "2026-03-05",
      evidence: "星海远征今日公布发售日期",
      conditions: [{ quote: "将于 2026 年 3 月 5 日发售" }],
    },
    itemType: "game_release",
    subtype: "新作公布",
    dimensions: { sig: 9, nov: 9, cred: 9, reson: 8, act: 9 },
    platforms: ["PC", "主机"],
    topics: ["跨平台"],
    subjects: [],
    authorRole: "observer",
    titleZh: "星海远征公布发售日期",
    summaryZh: "星海远征今日公布发售日期，将于 2026 年 3 月 5 日发售，售价约 3 万日元。",
    reasonZh: "发售日期明确，适合关注新作的玩家。",
    titleEn: "Star Voyage announces release date",
    summaryEn: "Star Voyage will launch on March 5, 2026 for about 30,000 yen.",
    reasonEn: "A confirmed release date useful for players following the game.",
    ...overrides,
  };
}

const hasError = (errors: FieldError[], field: string, code: string) => errors.some((e) => e.field === field && e.code === code);

test("engine switch: default, unknown and retired hybrid fall back to harness; rules and model keep their flags", () => {
  const previous = process.env.GAMESNEWS_PIPELINE_ENGINE;
  try {
    delete process.env.GAMESNEWS_PIPELINE_ENGINE;
    assert.equal(pipelineEngine(), "harness");
    assert.equal(usesHarnessPipeline(), true);
    assert.equal(usesModelPipeline(), false);
    process.env.GAMESNEWS_PIPELINE_ENGINE = "nonsense";
    assert.equal(pipelineEngine(), "harness");
    assert.equal(usesHarnessPipeline(), true);
    process.env.GAMESNEWS_PIPELINE_ENGINE = "hybrid";
    assert.equal(pipelineEngine(), "harness");
    assert.equal(usesHarnessPipeline(), true);
    assert.equal(usesModelPipeline(), false);
    process.env.GAMESNEWS_PIPELINE_ENGINE = "rules";
    assert.equal(pipelineEngine(), "rules");
    assert.equal(usesHarnessPipeline(), false);
    assert.equal(usesModelPipeline(), false);
    process.env.GAMESNEWS_PIPELINE_ENGINE = "model";
    assert.equal(pipelineEngine(), "model");
    assert.equal(usesModelPipeline(), true);
    assert.equal(usesHarnessPipeline(), false);
    process.env.GAMESNEWS_PIPELINE_ENGINE = "harness";
    assert.equal(pipelineEngine(), "harness");
    assert.equal(usesHarnessPipeline(), true);
    assert.equal(usesModelPipeline(), false);
  } finally {
    if (previous === undefined) delete process.env.GAMESNEWS_PIPELINE_ENGINE;
    else process.env.GAMESNEWS_PIPELINE_ENGINE = previous;
  }
});

test("harness tools and prompt match the v2 CoT schema shape, rescore tool, and fixed-prefix version", () => {
  assert.deepEqual(HARNESS_TOOLS.map((t) => t.function.name), ["next_articles", "submit_analysis", "submit_rescore", "skip_article", "finish"]);
  const submit = HARNESS_TOOLS.find((t) => t.function.name === "submit_analysis")!.function.parameters as {
    properties: Record<string, any>; required: string[]; additionalProperties: boolean;
  };
  const expectedOrder = [
    "articleId", "revision", "scope", "fact", "itemType", "subtype", "dimensions",
    "platforms", "topics", "subjects", "authorRole",
    "titleZh", "summaryZh", "reasonZh", "titleEn", "summaryEn", "reasonEn",
  ];
  assert.deepEqual(Object.keys(submit.properties), expectedOrder);
  assert.deepEqual(submit.required, expectedOrder);
  assert.equal("tags" in submit.properties, false, "tags must be derived by code, not output by model");
  assert.equal("category" in submit.properties, false, "category must be derived from subtype");
  assert.equal("attentionScore" in submit.properties, false, "attentionScore must be computed from dimensions");
  assert.equal(submit.additionalProperties, false);
  assert.deepEqual(submit.properties.itemType.enum, [...ITEM_TYPES]);
  assert.deepEqual(submit.properties.subtype.enum, [...SUBTYPE_TAGS]);
  assert.deepEqual(submit.properties.platforms.items.enum, [...PLATFORM_TAGS]);
  assert.deepEqual(submit.properties.topics.items.enum, [...TOPIC_TAGS]);
  assert.deepEqual(submit.properties.subjects.items.enum, Object.keys(ENTITIES));
  assert.deepEqual(Object.keys(submit.properties.dimensions.properties), ["sig", "nov", "cred", "reson", "act"]);
  assert.deepEqual(submit.properties.dimensions.required, ["sig", "nov", "cred", "reson", "act"]);
  assert.equal(submit.properties.dimensions.additionalProperties, false);
  assert.equal(submit.properties.titleZh.maxLength, 200);
  assert.equal(submit.properties.summaryZh.maxLength, 500);
  assert.equal(submit.properties.titleEn.maxLength, 260);
  assert.equal(submit.properties.summaryEn.maxLength, 4000);
  assert.equal(submit.properties.fact.properties.title.maxLength, 80);
  assert.equal(submit.properties.fact.properties.evidence.maxLength, 600);
  assert.equal(submit.properties.fact.properties.conditions.maxItems, 4);
  assert.equal(submit.properties.fact.properties.conditions.items.properties.quote.maxLength, 400);

  const rescore = HARNESS_TOOLS.find((t) => t.function.name === "submit_rescore")!.function.parameters as {
    properties: Record<string, any>; required: string[]; additionalProperties: boolean;
  };
  assert.deepEqual(Object.keys(rescore.properties), ["articleId", "revision", "dimensions"]);
  assert.deepEqual(rescore.required, ["articleId", "revision", "dimensions"]);
  assert.equal(rescore.additionalProperties, false);

  assert.match(HARNESS_PROMPT_VERSION, /^harness-editor@[a-f0-9]{10}\+harness-tools@[a-f0-9]{10}$/);
  assert.ok(HARNESS_SYSTEM.startsWith("你是 GAMESNEWS 的编辑。"));
  assert.equal(HARNESS_SYSTEM, readFileSync(new URL("../industry/prompts/harness-editor.md", import.meta.url), "utf8"));
  assert.ok(!HARNESS_SYSTEM.includes(new Date().toISOString().slice(0, 10)), "fixed prompt carries no current date");
  // v2 prompt includes 4 confusable category boundaries, 5-dimension anchors, and 3-tier occurredAt rules, and omits the weight table / attentionScore.
  assert.ok(HARNESS_SYSTEM.includes("releases") && HARNESS_SYSTEM.includes("updates") && HARNESS_SYSTEM.includes("deals") && HARNESS_SYSTEM.includes("industry") && HARNESS_SYSTEM.includes("reviews"));
  assert.ok(HARNESS_SYSTEM.includes("订阅阵容") && HARNESS_SYSTEM.includes("Game Pass") && HARNESS_SYSTEM.includes("PS Plus") && HARNESS_SYSTEM.includes("Netflix Games") && HARNESS_SYSTEM.includes("不归 `服务变更`"));
  assert.ok(HARNESS_SYSTEM.includes("高管表态") && HARNESS_SYSTEM.includes("舆论风波") && HARNESS_SYSTEM.includes("行业动态"));
  assert.ok(HARNESS_SYSTEM.includes("仅当事件本身") && HARNESS_SYSTEM.includes("专访回顾"));
  assert.ok(HARNESS_SYSTEM.includes("sig") && HARNESS_SYSTEM.includes("nov") && HARNESS_SYSTEM.includes("cred") && HARNESS_SYSTEM.includes("reson") && HARNESS_SYSTEM.includes("act"));
  assert.ok(HARNESS_SYSTEM.includes("occurredAt"));
  assert.ok(!HARNESS_SYSTEM.includes("权重：game_release"), "weight table removed from prompt");
  assert.ok(!HARNESS_SYSTEM.includes("attentionScore"), "attentionScore removed from prompt");
  // The remaining legacy prompts stay in place.
  for (const name of ["selection-score", "structure", "understand", "summarize-article", "mend-wording"]) {
    assert.ok(readFileSync(new URL(`../industry/prompts/${name}.md`, import.meta.url), "utf8").length > 200, name);
  }
  const jsonSystem = jsonProtocolSystem();
  assert.ok(jsonSystem.includes(HARNESS_SYSTEM) && jsonSystem.includes("submit_analysis") && jsonSystem.includes("submit_rescore"));
});

test("taxonomy derivation maps all 22 subtypes uniquely to category and covers all 29 old baseline tags including Steam", () => {
  // All 22 subtypes uniquely map to their owning category.
  assert.equal(SUBTYPE_TAGS.length, 22);
  const seen = new Set<string>();
  for (const cat of CATEGORIES) {
    for (const sub of cat.subtypes) {
      assert.equal(seen.has(sub), false, `duplicate subtype ${sub}`);
      seen.add(sub);
      assert.equal(SUBTYPE_TO_CATEGORY[sub], cat.key);
      const derived = deriveHarnessTaxonomy({ subtype: sub, platforms: [], topics: [], subjects: [], scope: "single" });
      assert.equal(derived.category, cat.key);
      assert.deepEqual(derived.tags, [sub]);
    }
  }

  // valve -> Steam derivation and deterministic ordering/dedupe/max-5/omission rules.
  const steamCase = deriveHarnessTaxonomy({
    subtype: "服务变更",
    platforms: ["PC", "PC"],
    topics: [],
    subjects: ["valve", "valve"],
    scope: "single",
  });
  assert.equal(steamCase.category, "updates");
  assert.deepEqual(steamCase.subjects, ["valve"]);
  assert.deepEqual(steamCase.tags, ["服务变更", "Steam", "PC"]);

  // Deals omits 附带优惠; hardware omits 硬件外设; composite caps subjects to 1.
  const dealsOmit = deriveHarnessTaxonomy({ subtype: "折扣促销", platforms: ["PC"], topics: ["附带优惠", "RPG"], subjects: ["valve", "capcom"], scope: "single" });
  assert.equal(dealsOmit.category, "deals");
  assert.deepEqual(dealsOmit.tags, ["折扣促销", "Steam", "卡普空", "RPG", "PC"]);
  const hwOmit = deriveHarnessTaxonomy({ subtype: "硬件新品", platforms: ["PC"], topics: ["硬件外设"], subjects: ["nvidia"], scope: "single" });
  assert.equal(hwOmit.category, "hardware");
  assert.deepEqual(hwOmit.tags, ["硬件新品", "NVIDIA", "PC"]);
  const compCap = deriveHarnessTaxonomy({ subtype: "行业动态", platforms: ["PC"], topics: [], subjects: ["valve", "capcom"], scope: "composite" });
  assert.deepEqual(compCap.subjects, ["valve"]);

  // Canonical stable ordering regardless of input order.
  const orderA = deriveHarnessTaxonomy({ subtype: "版本更新", platforms: ["主机", "PC"], topics: ["多人联机", "动作游戏"], subjects: ["capcom", "valve"], scope: "single" });
  const orderB = deriveHarnessTaxonomy({ subtype: "版本更新", platforms: ["PC", "主机"], topics: ["动作游戏", "多人联机"], subjects: ["valve", "capcom"], scope: "single" });
  assert.deepEqual(orderA.tags, orderB.tags);
  assert.deepEqual(orderA.subjects, orderB.subjects);

  // Every single one of the 29 unique tags from the 30-article old baseline is deterministically derivable.
  const OLD_BASELINE_29_TAGS = [
    "DLC/资料片", "Epic Games", "PC", "RPG", "Steam", "VR", "专访", "主机", "动作游戏",
    "卡普空", "多人联机", "手游", "政策监管", "新作公布", "暴雪", "服务变更", "测试/试玩",
    "深度分析", "版本更新", "独立游戏", "硬件新品", "策略游戏", "网易游戏", "腾讯游戏",
    "行业动态", "订阅阵容", "跨平台", "附带优惠", "限时免费",
  ];
  const produced = new Set<string>();
  const samples: Array<{ subtype: string; platforms: string[]; topics: string[]; subjects: string[] }> = [
    { subtype: "DLC/资料片", platforms: ["PC"], topics: ["动作游戏", "RPG"], subjects: ["epic"] },
    { subtype: "专访", platforms: ["VR"], topics: ["多人联机", "独立游戏"], subjects: ["valve"] },
    { subtype: "政策监管", platforms: ["手游"], topics: ["策略游戏", "跨平台"], subjects: ["capcom"] },
    { subtype: "新作公布", platforms: [], topics: ["附带优惠"], subjects: ["blizzard"] },
    { subtype: "服务变更", platforms: [], topics: [], subjects: ["netease"] },
    { subtype: "测试/试玩", platforms: [], topics: [], subjects: ["tencent"] },
    { subtype: "深度分析", platforms: ["主机"], topics: [], subjects: [] },
    { subtype: "版本更新", platforms: [], topics: [], subjects: [] },
    { subtype: "硬件新品", platforms: [], topics: [], subjects: [] },
    { subtype: "行业动态", platforms: [], topics: [], subjects: [] },
    { subtype: "订阅阵容", platforms: [], topics: [], subjects: [] },
    { subtype: "限时免费", platforms: [], topics: [], subjects: [] },
  ];
  for (const s of samples) {
    for (const tag of deriveHarnessTaxonomy({ ...s, scope: "single" }).tags) produced.add(tag);
  }
  for (const tag of OLD_BASELINE_29_TAGS) {
    assert.ok(produced.has(tag), `old baseline tag ${tag} must be deterministically derivable`);
  }
});

test("five-dimension scoring weights, validation, borderline band ±4 (configurable / disableable) and floor mean", () => {
  assert.equal(HARNESS_WEIGHT_VERSION, "v2-selection-score-2026");
  assert.equal(BORDERLINE_DELTA, 4);
  const d = { sig: 8, nov: 6, cred: 7, reson: 5, act: 4 };
  assert.equal(computeAttentionScore("game_release", d), 8 * 3 + 6 * 2 + 7 * 2 + 5 * 2 + 4 * 1);
  assert.equal(computeAttentionScore("game_update", d), 8 * 2 + 6 * 2 + 7 * 1 + 5 * 2 + 4 * 3);
  assert.equal(computeAttentionScore("game_deal", d), 8 * 1 + 6 * 2 + 7 * 2 + 5 * 2 + 4 * 3);
  assert.equal(computeAttentionScore("hardware_platform", d), 8 * 2 + 6 * 2 + 7 * 2 + 5 * 2 + 4 * 2);
  assert.equal(computeAttentionScore("industry_event", d), 8 * 3 + 6 * 1 + 7 * 2 + 5 * 4 + 4 * 0);
  assert.equal(computeAttentionScore("review_analysis", d), 8 * 2 + 6 * 3 + 7 * 1 + 5 * 3 + 4 * 1);
  assert.equal(computeAttentionScore("guide_tutorial", d), 8 * 1 + 6 * 1 + 7 * 1 + 5 * 3 + 4 * 4);
  for (const t of ITEM_TYPES) {
    assert.equal(ITEM_TYPE_WEIGHTS[t].reduce((a, b) => a + b, 0), 10, t);
    assert.equal(computeAttentionScore(t, { sig: 0, nov: 0, cred: 0, reson: 0, act: 0 }), 0);
    assert.equal(computeAttentionScore(t, { sig: 10, nov: 10, cred: 10, reson: 10, act: 10 }), 100);
  }
  // Default ±4 around threshold 64: 59 / 60 / 68 / 69.
  assert.equal(isBorderlineScore(59, 64), false);
  assert.equal(isBorderlineScore(60, 64), true);
  assert.equal(isBorderlineScore(68, 64), true);
  assert.equal(isBorderlineScore(69, 64), false);
  // band=0 disables borderline rescore even at exact threshold.
  assert.equal(isBorderlineScore(64, 64, 0), false);
  assert.equal(isBorderlineScore(60, 60, 0), false);
  // Custom band=2 around threshold 64.
  assert.equal(isBorderlineScore(61, 64, 2), false);
  assert.equal(isBorderlineScore(62, 64, 2), true);
  assert.equal(isBorderlineScore(66, 64, 2), true);
  assert.equal(isBorderlineScore(67, 64, 2), false);
  assert.equal(isBorderlineScore(60, null), false);
  assert.equal(aggregateBorderlineScores(63, 64), 63);
  assert.equal(aggregateBorderlineScores(63, 65), 64);

  // CLI --rescore-band validation and help output.
  const help = spawnSync(process.execPath, ["scripts/harness-editor.ts", "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.ok(help.stdout.includes("--rescore-band"), "help should document --rescore-band");
  for (const args of [
    ["--rescore-band=-1"],
    ["--rescore-band", "-1"],
    ["--rescore-band", "abc"],
    ["--rescore-band", "1.5"],
    ["--rescore-band", ""],
  ]) {
    const res = spawnSync(process.execPath, ["scripts/harness-editor.ts", ...args], { encoding: "utf8" });
    assert.equal(res.status, 2, `invalid ${JSON.stringify(args)} must exit 2, got ${res.status}`);
    assert.ok(res.stderr.includes("--rescore-band"), `unexpected stderr for ${JSON.stringify(args)}: ${res.stderr}`);
    if (args.length === 1 || args[1] !== "-1") {
      assert.ok(res.stderr.includes("非负整数"), `unexpected stderr for ${JSON.stringify(args)}: ${res.stderr}`);
    }
  }

  assert.equal(validateDimensionsObject({ sig: 5, nov: 5, cred: 5, reson: 5, act: 5 }, "dimensions").ok, true);
  assert.equal(validateDimensionsObject({ sig: 5, nov: 5, cred: 5, reson: 5 }, "dimensions").ok, false);
  assert.equal(validateDimensionsObject({ sig: 11, nov: 5, cred: 5, reson: 5, act: 5 }, "dimensions").ok, false);
  assert.equal(validateDimensionsObject({ sig: -1, nov: 5, cred: 5, reson: 5, act: 5 }, "dimensions").ok, false);
  assert.equal(validateDimensionsObject({ sig: 5.5, nov: 5, cred: 5, reson: 5, act: 5 }, "dimensions").ok, false);
  assert.equal(validateDimensionsObject({ sig: 5, nov: 5, cred: 5, reson: 5, act: 5, extra: 1 }, "dimensions").ok, false);
});

test("number equivalence covers round-1 false rejections, ISO ms noise, Tier-2 soft warnings, and rejects fabricated Tier-1 values", () => {
  const pairs: Array<[string, string]> = [
    ["December", "12月"], ["February", "2月"], ["January", "1月"], ["April 6", "06"], ["April 6", "4月6日"],
    ["30,222", "3万"], ["30 million", "3000万"], ["117,000", "11.7万"], ["100,000–200,000", "10万–20万"],
    ["24,000", "2.4万"], ["2 million", "200万"], ["20 million", "2000万"],
    ["2026-03-05", "2026年3月5日"], ["50%", "百分之五十"], ["50%", "1/2"], ["2nd", "第二"], ["十二月", "December"],
    ["三千万", "30 million"], ["两万", "20,000"], ["半小时", "0.5 小时"],
    // Round-1 false positives:
    ["《十五区：星落何处》", "District 15"],
    ["sold over 6m copies", "销量超过 600 万份"],
    ["planned for the first half of next year", "计划明年上半年发售"],
    ["six months", "半年内"],
    ["three months", "三个月"],
    ["three months", "3个月"],
    ["three reviews", "三条评测"],
    ["导演高桥淳", "Director Jun Takahashi"],
    ["007 新情报", "007 First Light"],
    ["Players may join today", "May join today"],
    ["开发商 Second Dinner 公布", "Second Dinner announces"],
    ["海贼王联动", "One Piece collaboration"],
    ["2k players", "2000 名玩家"],
    ["1.5b revenue", "15 亿营收"],
  ];
  for (const [source, output] of pairs) {
    const res = evaluateNumbers([{ field: "copy", text: output }], [source]);
    assert.equal(res.hard.length, 0, `${source} should not trigger Tier-1 error for ${output}: ${JSON.stringify(res.hard)}`);
  }

  // ISO timestamp milliseconds are stripped from source before extracting numbers.
  assert.equal(stripIsoMilliseconds("2026-12-23T01:02:03.014Z"), "2026-12-23T01:02:03Z");
  const isoSource = "publishedAt: 2026-12-23T01:02:03.014Z";
  assert.ok(numberViolations([{ field: "summaryZh", text: "共 14 名玩家" }], [isoSource]).length > 0, ".014Z must not leak 14");
  assert.equal(numberViolations([{ field: "summaryZh", text: "2026 年 12 月 23 日发布" }], [isoSource]).length, 0);

  // Tier-1 fabricated values are strictly blocked.
  for (const [source, output] of [
    ["30,222", "5万"], ["30,222", "3.5万"], ["30,222", "3.2万"], ["100,000–200,000", "15万"],
    ["December", "11月"], ["50%", "50"], ["2 million", "3000万"], ["24,000", "4.2万"],
    ["游戏即将推出", "售价 $79.99"], ["游戏即将推出", "售价 ¥398"],
    ["sold 2 million copies", "sold 8 million copies"],
    ["sold 2 million copies", "销量 500 万份"],
    ["sold 2 million copies", "five million copies"],
    ["announced in 2026", "2028年发售"],
    ["announced in 2026", "launching in 2029"],
    ["discount available", "45% off"],
    ["discount available", "百分之六十折扣"],
    ["December 2026", "May 15, 2026"],
  ] as Array<[string, string]>) {
    assert.ok(numberViolations([{ field: "copy", text: output }], [source]).length > 0, `${output} is not derivable from ${source}`);
  }
  const violation = numberViolations([{ field: "summaryZh", text: "售价 5 万日元" }], ["售价 30,222 日元"])[0]!;
  assert.ok(violation.token.raw.includes("5"));
  assert.ok(violation.candidates.includes("30,222"));

  // Tier-2 soft warnings: unmatched small Chinese numerals with unit warn without blocking.
  const softRes = evaluateNumbers([{ field: "summaryZh", text: "玩家可体验两款模式。" }], ["玩家可体验多种模式。"]);
  assert.equal(softRes.hard.length, 0, "small Chinese numeral with unit must not hard-block");
  assert.ok(softRes.soft.length >= 1, "unmatched small Chinese numeral emits Tier-2 soft warning");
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
  assert.ok(p.publishedAtNote.includes("fact.occurredAt") && p.publishedAtNote.includes("纯未来预定日不算发生日"));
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

test("validation accepts a valid submission and derives category, tags, score and subject hints", () => {
  const payload = payloadOf();
  const r = validateSubmission(payload, { ...baseArgs(payload), subjects: [] });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.errors.length, 0);
  assert.equal(r.normalized!.category, "releases");
  assert.equal(r.normalized!.attentionScore, 88);
  assert.deepEqual(r.normalized!.dimensions, { sig: 9, nov: 9, cred: 9, reson: 8, act: 9 });
  assert.deepEqual(r.normalized!.tags, ["新作公布", "跨平台", "PC", "主机"]);
  assert.deepEqual(r.normalized!.fact!.conditions, [{ text: "将于 2026 年 3 月 5 日发售", quote: "将于 2026 年 3 月 5 日发售" }]);
  assert.equal(r.normalized!.titleZh, "星海远征公布发售日期");
});

test("validation checks schema, required fields, visual-width lengths, language and enums", () => {
  const payload = payloadOf();
  const args = baseArgs(payload);
  const extra = validateSubmission(payload, { ...args, extraField: 1 });
  assert.ok(hasError(extra.errors, "extraField", "schema_invalid"));
  const removedTags = validateSubmission(payload, { ...args, tags: ["新作公布"] });
  assert.ok(hasError(removedTags.errors, "tags", "schema_invalid"));

  const missing = validateSubmission(payload, Object.fromEntries(Object.entries(args).filter(([k]) => k !== "summaryZh")));
  assert.ok(hasError(missing.errors, "summaryZh", "missing_field"));

  const lengths = validateSubmission(payload, {
    ...args,
    titleZh: "中".repeat(201), summaryZh: "中".repeat(251), titleEn: "A".repeat(261), summaryEn: "A".repeat(4001),
    platforms: ["PC", "主机", "掌机"], topics: ["跨平台", "RPG", "独立游戏"],
    subjects: ["capcom", "ea", "valve"], reasonZh: "中".repeat(401), reasonEn: "a".repeat(501),
  });
  assert.ok(hasError(lengths.errors, "titleZh", "length_exceeded"));
  assert.ok(hasError(lengths.errors, "summaryZh", "length_exceeded"));
  assert.ok(hasError(lengths.errors, "titleEn", "length_exceeded"));
  assert.ok(hasError(lengths.errors, "summaryEn", "length_exceeded"));
  assert.ok(hasError(lengths.errors, "platforms", "length_exceeded"));
  assert.ok(hasError(lengths.errors, "topics", "length_exceeded"));
  assert.ok(hasError(lengths.errors, "subjects", "length_exceeded"));

  const language = validateSubmission(payload, {
    ...args, titleZh: "Star Voyage release date", summaryZh: "Star Voyage will launch March 5.", titleEn: "星海远征公布", summaryEn: "星海远征今日公布发售日期",
  });
  assert.ok(hasError(language.errors, "titleZh", "non_chinese"));
  assert.ok(hasError(language.errors, "summaryZh", "non_chinese"));
  assert.ok(hasError(language.errors, "titleEn", "unsupported_language"));
  assert.ok(hasError(language.errors, "summaryEn", "unsupported_language"));

  const enums = validateSubmission(payload, {
    ...args, itemType: "bad", subtype: "bad", authorRole: "bad", scope: "bad",
    platforms: ["PlayStation"], topics: ["不存在题材"], subjects: ["unknown-company"],
  });
  for (const field of ["itemType", "subtype", "authorRole", "platforms[0]", "topics[0]", "subjects[0]"]) {
    assert.ok(enums.errors.some((e) => e.field === field && e.code === "invalid_taxonomy"), field);
  }
  assert.ok(hasError(enums.errors, "scope", "schema_invalid"));
});

test("visual width gating: soft/hard zones, exact excess feedback and sentence-boundary fallback truncation", () => {
  // 9 CJK/full-width chars (《》日本延期至月日) + 24 ASCII chars (ARIA BLUE I. Natsuoto, 2, 25) = 9 + 12 = 21.
  assert.equal(visualWidth("《ARIA BLUE I. Natsuoto》日本延期至2月25日"), 21);
  assert.equal(visualWidth("中文AB12"), 4);

  const payload = payloadOf();
  // Round-1 title that failed at 31 chars is only 21 visual width -> passes with 0 warnings.
  const ariaTitle = "《ARIA BLUE I. Natsuoto》日本延期至2月25日";
  const ariaPayload = payloadOf({ bodyText: `${BODY} 《ARIA BLUE I. Natsuoto》日本延期至2月25日。` });
  const aria = validateSubmission(ariaPayload, baseArgs(ariaPayload, { fact: { ...baseArgs(ariaPayload).fact, title: ariaTitle } }));
  assert.equal(aria.ok, true, JSON.stringify(aria.errors));
  assert.equal(aria.warnings.some((w) => w.includes("fact.title")), false);

  // summaryZh: 190 -> ok, no warning; 210 -> ok, soft warning; 260 -> error with exact excess width.
  const s190 = `星海远征今日公布发售日期。${"文".repeat(177)}`;
  assert.equal(visualWidth(s190), 190);
  const r190 = validateSubmission(payload, baseArgs(payload, { summaryZh: s190 }));
  assert.equal(r190.ok, true, JSON.stringify(r190.errors));
  assert.equal(r190.warnings.some((w) => w.includes("summaryZh")), false);

  const s210 = `星海远征今日公布发售日期。${"文".repeat(197)}`;
  assert.equal(visualWidth(s210), 210);
  const r210 = validateSubmission(payload, baseArgs(payload, { summaryZh: s210 }));
  assert.equal(r210.ok, true, JSON.stringify(r210.errors));
  assert.ok(r210.warnings.some((w) => w.includes("summaryZh") && w.includes("210")));

  const s260 = `星海远征今日公布发售日期。${"文".repeat(247)}`;
  const r260 = validateSubmission(payload, baseArgs(payload, { summaryZh: s260 }));
  assert.equal(r260.ok, false);
  const sErr = r260.errors.find((e) => e.field === "summaryZh" && e.code === "length_exceeded")!;
  assert.ok(sErr.message.includes("10"), `error should report exact excess width 10: ${sErr.message}`);
  assert.ok(sErr.hint?.includes("250"), `hint should include target cap: ${sErr.hint}`);

  // finalizeFallback truncates slightly-over summaryZh at sentence boundary (width 270 <= 320).
  const s270 = `${"星海远征今日公布发售日期。".repeat(20)}${"文".repeat(10)}`;
  assert.equal(visualWidth(s270), 270);
  const rTrunc = validateSubmission(payload, baseArgs(payload, { summaryZh: s270 }), { finalizeFallback: true });
  assert.equal(rTrunc.ok, true, JSON.stringify(rTrunc.errors));
  assert.ok(visualWidth(rTrunc.normalized!.summaryZh) <= 250);
  assert.ok(rTrunc.normalized!.summaryZh.endsWith("。"));
  assert.ok(rTrunc.normalized!.lengthTruncated?.some((x) => x.field === "summaryZh"));

  // Far over fallback cap (>320) still fails.
  const s500 = `星海远征今日公布发售日期。${"文".repeat(487)}`;
  const r500 = validateSubmission(payload, baseArgs(payload, { summaryZh: s500 }), { finalizeFallback: true });
  assert.equal(r500.ok, false);
  assert.ok(hasError(r500.errors, "summaryZh", "length_exceeded"));

  // fact.title: 30 ok, 36 soft warn, 46 reject, 48 fallback truncate, 70 reject.
  const ft36 = "星海远征".repeat(9);
  const rFt36 = validateSubmission(payload, baseArgs(payload, { fact: { ...baseArgs(payload).fact, title: ft36 } }));
  assert.equal(rFt36.ok, true);
  assert.ok(rFt36.warnings.some((w) => w.includes("fact.title")));

  const ft46 = "星海".repeat(23);
  const rFt46 = validateSubmission(payload, baseArgs(payload, { fact: { ...baseArgs(payload).fact, title: ft46 } }));
  assert.equal(rFt46.ok, false);
  assert.ok(hasError(rFt46.errors, "fact.title", "length_exceeded"));

  const ft48 = `星海远征公布发售日期，${"新".repeat(37)}`;
  const rFt48 = validateSubmission(payload, baseArgs(payload, { fact: { ...baseArgs(payload).fact, title: ft48 } }), { finalizeFallback: true });
  assert.equal(rFt48.ok, true, JSON.stringify(rFt48.errors));
  assert.ok(visualWidth(rFt48.normalized!.fact!.title) <= 42);
  assert.ok(rFt48.normalized!.lengthTruncated?.some((x) => x.field === "fact.title"));

  const ft70 = "星".repeat(70);
  const rFt70 = validateSubmission(payload, baseArgs(payload, { fact: { ...baseArgs(payload).fact, title: ft70 } }), { finalizeFallback: true });
  assert.equal(rFt70.ok, false);
  assert.ok(hasError(rFt70.errors, "fact.title", "length_exceeded"));

  assert.ok(visualWidth(safeTruncateByWidth("星海远征公布发售日期。补充说明。", 12, "sentence")) <= 12);
});

test("validation normalises taxonomy synonyms, derives category & tags and checks subjects against the material", () => {
  const payload = payloadOf({ title: "Capcom 公布新作", bodyText: `Capcom 今日公布新作《怪物猎人》情报。${BODY}` });
  const args = baseArgs(payload, {
    platforms: ["pc"], topics: ["折扣"], subjects: ["Capcom"],
    subtype: "发售",
  });
  const r = validateSubmission(payload, args);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.normalized!.category, "releases");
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

  const review = validateSubmission(payload, baseArgs(payload, { subtype: "评测实测" }));
  assert.equal(review.ok, true);
  assert.equal(review.normalized!.category, "reviews");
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

test("quote grounding requires verbatim excerpts; occurredAt allows plausible inference and rejects impossible dates", () => {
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

  // Plausible occurredAt cases (publishedAt = 2026-12-23T01:00:00Z = 2026-12-23 09:00 Beijing).
  const noDate = payloadOf({ bodyText: "星海远征今日公布发售日期。" });
  for (const okDate of ["2026-12-23", "2026-12-22", "2026-12-24", "2026-12-17", null]) {
    const res = validateSubmission(noDate, baseArgs(noDate, {
      fact: { ...baseArgs(noDate).fact, occurredAt: okDate, evidence: "星海远征今日公布发售日期", conditions: [] },
      titleZh: "星海远征公布发售日期", summaryZh: "星海远征今日公布发售日期。",
    }));
    assert.equal(res.errors.some((e) => e.field === "fact.occurredAt"), false, `occurredAt=${okDate} should pass: ${JSON.stringify(res.errors)}`);
  }

  // Cross-year relative date (within 14 days of Jan 3 publish date) passes without explicit 2025.
  const janPayload = payloadOf({ publishedAt: new Date("2026-01-03T01:00:00Z"), bodyText: "星海远征上周公布新消息。" });
  const crossYear = validateSubmission(janPayload, baseArgs(janPayload, {
    fact: { ...baseArgs(janPayload).fact, occurredAt: "2025-12-30", evidence: "星海远征上周公布新消息", conditions: [] },
    titleZh: "星海远征公布新消息", summaryZh: "星海远征上周公布新消息。",
  }));
  assert.equal(crossYear.errors.some((e) => e.field === "fact.occurredAt"), false);

  // Historical year WITH material basis passes; WITHOUT material basis fails.
  const histWithBasis = payloadOf({ bodyText: "星海远征曾在 2024 年开启测试。" });
  const histOk = validateSubmission(histWithBasis, baseArgs(histWithBasis, {
    fact: { ...baseArgs(histWithBasis).fact, occurredAt: "2024-06-15", evidence: "星海远征曾在 2024 年开启测试", conditions: [] },
    titleZh: "星海远征开启测试", summaryZh: "星海远征曾在 2024 年开启测试。",
  }));
  assert.equal(histOk.errors.some((e) => e.field === "fact.occurredAt"), false);

  const histNoBasis = validateSubmission(noDate, baseArgs(noDate, {
    fact: { ...baseArgs(noDate).fact, occurredAt: "2024-06-15", evidence: "星海远征今日公布发售日期", conditions: [] },
    titleZh: "星海远征公布发售日期", summaryZh: "星海远征今日公布发售日期。",
  }));
  assert.ok(hasError(histNoBasis.errors, "fact.occurredAt", "invalid_date"));

  // Future dates (> publishedDay + 1) and invalid formats/calendar days are rejected.
  const badFormat = validateSubmission(payload, baseArgs(payload, { fact: { ...baseArgs(payload).fact, occurredAt: "2026/03/05" } }));
  assert.ok(hasError(badFormat.errors, "fact.occurredAt", "invalid_date"));
  const badCal = validateSubmission(payload, baseArgs(payload, { fact: { ...baseArgs(payload).fact, occurredAt: "2026-02-30" } }));
  assert.ok(hasError(badCal.errors, "fact.occurredAt", "invalid_date"));
  const future2 = validateSubmission(payload, baseArgs(payload, { fact: { ...baseArgs(payload).fact, occurredAt: "2026-12-25" } }));
  assert.ok(hasError(future2.errors, "fact.occurredAt", "invalid_date"), "+2 days is future");
  const futureYear = validateSubmission(payload, baseArgs(payload, { fact: { ...baseArgs(payload).fact, occurredAt: "2027-03-01" } }));
  assert.ok(hasError(futureYear.errors, "fact.occurredAt", "invalid_date"));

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

test("tool JSON quote repair deterministically fixes unescaped inner quotes without loosening structure checks", () => {
  // Already valid JSON with escaped quotes passes without repair.
  const valid = parseToolArguments('{"titleEn":"Studio reveals \\"Project X\\"","revision":1}');
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.repaired, false);
    assert.equal(valid.args.titleEn, 'Studio reveals "Project X"');
  }

  // Positive cases: unescaped quotes inside English titles, quotes before comma/colon, nested objects/arrays.
  const cases: Array<{ raw: string; check: (args: Record<string, unknown>) => void }> = [
    {
      raw: '{"titleEn":"Studio reveals "Project X" release date","revision":1}',
      check: (args) => assert.equal(args.titleEn, 'Studio reveals "Project X" release date'),
    },
    {
      raw: '{"summaryEn":"Director said "yes", and fans cheered.","revision":1}',
      check: (args) => assert.equal(args.summaryEn, 'Director said "yes", and fans cheered.'),
    },
    {
      raw: '{"titleEn":"Game "Alpha": New Update","revision":1}',
      check: (args) => assert.equal(args.titleEn, 'Game "Alpha": New Update'),
    },
    {
      raw: '{"fact":{"evidence":"He said "ok"","conditions":[{"quote":"Use "beta", "alpha" flags"}]}}',
      check: (args) => {
        const fact = args.fact as { evidence: string; conditions: Array<{ quote: string }> };
        assert.equal(fact.evidence, 'He said "ok"');
        assert.equal(fact.conditions[0]!.quote, 'Use "beta", "alpha" flags');
      },
    },
  ];
  for (const c of cases) {
    const parsed = parseToolArguments(c.raw);
    assert.equal(parsed.ok, true, `expected repair success for: ${c.raw}`);
    if (parsed.ok) {
      assert.equal(parsed.repaired, true, `expected repaired=true for: ${c.raw}`);
      c.check(parsed.args);
    }
  }

  // Full submit_analysis JSON string with bare quotes in titleEn and fact.evidence passes validateSubmission.
  const quotePayload = payloadOf({
    bodyText: `${BODY} He said "Project X" arrives soon.`,
  });
  const base = baseArgs(quotePayload, {
    titleEn: 'Star Voyage reveals "Project X" release date',
    fact: {
      ...baseArgs(quotePayload).fact,
      evidence: 'He said "Project X" arrives soon.',
    },
  });
  const brokenFull = JSON.stringify(base)
    .replace('"titleEn":"Star Voyage reveals \\"Project X\\" release date"', '"titleEn":"Star Voyage reveals "Project X" release date"')
    .replace('"evidence":"He said \\"Project X\\" arrives soon."', '"evidence":"He said "Project X" arrives soon."');
  assert.throws(() => JSON.parse(brokenFull), "test fixture must be invalid raw JSON");
  const parsedFull = parseToolArguments(brokenFull);
  assert.equal(parsedFull.ok, true);
  if (parsedFull.ok) {
    assert.equal(parsedFull.repaired, true);
    const validated = validateSubmission(quotePayload, parsedFull.args);
    assert.equal(validated.ok, true, JSON.stringify(validated.errors));
  }

  // Negative cases: truncated, structurally malformed, or control-char JSON must still be rejected.
  for (const bad of [
    '{"articleId":"a","titleZh":"未闭合',
    '{"articleId":"a","fact":{"title":"x"}',
    '{"articleId":"a","revision":1,}',
    '{"articleId":"a","revision":}',
    '{"articleId":"a","titleZh":"line1\nline2"}',
    "[1,2,3]",
  ]) {
    assert.equal(repairUnescapedJsonQuotes(bad), null, `should not repair: ${JSON.stringify(bad)}`);
    assert.equal(parseToolArguments(bad).ok, false, `should reject: ${JSON.stringify(bad)}`);
  }
});

test("computeFixedPrefixCacheStats measures stable prefix hits independently of growing prompt denominators", () => {
  // Larger article bodies expand promptTokens on later turns; cachedTokens stays at or above the fixed prefix (4608).
  assert.deepEqual(computeFixedPrefixCacheStats([4608, 7808, 4608]), {
    fixedPrefixTokens: 4608,
    fixedPrefixCacheHitRate: 1,
  });

  // Partial miss on turn 3 halves its prefix hit ratio -> mean(1, 0.5) = 0.75.
  assert.deepEqual(computeFixedPrefixCacheStats([4608, 2304]), {
    fixedPrefixTokens: 4608,
    fixedPrefixCacheHitRate: 0.75,
  });

  // Turn 2 misses, turns 3 and 4 hit full prefix -> mean(0, 1, 1) = 2/3.
  const delayed = computeFixedPrefixCacheStats([0, 4608, 4608]);
  assert.equal(delayed.fixedPrefixTokens, 4608);
  assert.ok(Math.abs(delayed.fixedPrefixCacheHitRate - 2 / 3) < 1e-12);

  // No effective cache hits -> null prefix baseline and 0 rate.
  assert.deepEqual(computeFixedPrefixCacheStats([0, 0]), {
    fixedPrefixTokens: null,
    fixedPrefixCacheHitRate: 0,
  });
  assert.deepEqual(computeFixedPrefixCacheStats([]), {
    fixedPrefixTokens: null,
    fixedPrefixCacheHitRate: 0,
  });
});

test("2026 China holiday calendar: statutory holidays, makeup workdays, bad table rejection, unknown year, and safety margin", () => {
  const at = (iso: string) => Date.parse(iso);
  // All 7 statutory holiday windows (国务院办公厅 国办发明电〔2025〕7号, 2025-11-04): off-peak even at 10:00 / 15:00 Beijing.
  const holidayDates = [
    "2026-01-01", "2026-01-02", "2026-01-03",
    "2026-02-15", "2026-02-16", "2026-02-17", "2026-02-18", "2026-02-19", "2026-02-20", "2026-02-21", "2026-02-22", "2026-02-23",
    "2026-04-04", "2026-04-05", "2026-04-06",
    "2026-05-01", "2026-05-02", "2026-05-03", "2026-05-04", "2026-05-05",
    "2026-06-19", "2026-06-20", "2026-06-21",
    "2026-09-25", "2026-09-26", "2026-09-27",
    "2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04", "2026-10-05", "2026-10-06", "2026-10-07",
  ];
  for (const d of holidayDates) {
    assert.equal(isPeakBeijing(at(`${d}T10:00:00+08:00`)), false, `${d} 10:00 should be holiday off-peak`);
    assert.equal(isPeakBeijing(at(`${d}T15:00:00+08:00`)), false, `${d} 15:00 should be holiday off-peak`);
    assert.equal(evaluatePeakWindow(at(`${d}T10:00:00+08:00`)).dayKind, "holiday");
  }

  // All 6 makeup workdays (Sat/Sun overridden to workday peak windows).
  const makeupDates = ["2026-01-04", "2026-02-14", "2026-02-28", "2026-05-09", "2026-09-20", "2026-10-10"];
  for (const d of makeupDates) {
    const status = evaluatePeakWindow(at(`${d}T09:30:00+08:00`));
    assert.equal(status.dayKind, "makeup_workday", `${d} must be makeup_workday`);
    assert.equal(status.peak, true, `${d} 09:30 should be peak`);
    assert.equal(isPeakBeijing(at(`${d}T12:00:00+08:00`)), false, `${d} 12:00 is lunch off-peak`);
    assert.equal(isPeakBeijing(at(`${d}T14:00:00+08:00`)), true, `${d} 14:00 is afternoon peak`);
    assert.equal(isPeakBeijing(at(`${d}T18:00:00+08:00`)), false, `${d} 18:00 is off-peak`);
  }

  // All 7 statutory holiday windows in 2027 (国办发明电〔2026〕10号, 2026-11-05): 29 holidays, 5 makeup workdays.
  const jan1_2027 = evaluatePeakWindow(at("2027-01-01T10:30:00+08:00"));
  assert.equal(jan1_2027.dayKind, "holiday");
  assert.equal(jan1_2027.unknownYear, false);
  assert.equal(jan1_2027.peak, false);
  const holidayDates2027 = [
    "2027-01-01", "2027-01-02", "2027-01-03",
    "2027-02-05", "2027-02-06", "2027-02-07", "2027-02-08", "2027-02-09", "2027-02-10", "2027-02-11", "2027-02-12", "2027-02-13",
    "2027-04-03", "2027-04-04", "2027-04-05",
    "2027-05-01", "2027-05-02", "2027-05-03", "2027-05-04", "2027-05-05",
    "2027-06-09",
    "2027-09-15",
    "2027-10-01", "2027-10-02", "2027-10-03", "2027-10-04", "2027-10-05", "2027-10-06", "2027-10-07",
  ];
  assert.equal(holidayDates2027.length, 29);
  for (const d of holidayDates2027) {
    const status = evaluatePeakWindow(at(`${d}T10:30:00+08:00`));
    assert.equal(status.dayKind, "holiday", `${d} must be holiday`);
    assert.equal(status.unknownYear, false);
    assert.equal(status.peak, false, `${d} 10:30 should be off-peak`);
  }
  for (const [d, hhmm] of [
    ["2027-01-31", "10:00"],
    ["2027-02-14", "10:00"],
    ["2027-05-08", "15:00"],
    ["2027-09-26", "10:00"],
    ["2027-10-09", "10:00"],
  ] as const) {
    const status = evaluatePeakWindow(at(`${d}T${hhmm}:00+08:00`));
    assert.equal(status.dayKind, "makeup_workday", `${d} must be makeup_workday`);
    assert.equal(status.unknownYear, false);
    assert.equal(status.peak, true, `${d} ${hhmm} should be peak`);
  }

  // Unknown year (2028-01-01 10:00 Beijing): conservative peak mode!
  const unknown2028 = evaluatePeakWindow(at("2028-01-01T10:00:00+08:00"));
  assert.equal(unknown2028.unknownYear, true);
  assert.equal(unknown2028.dayKind, "unknown_year_conservative");
  assert.equal(unknown2028.peak, true);
  assert.equal(isPeakBeijing(at("2028-01-01T19:00:00+08:00")), false);
  assert.equal(evaluateOffPeakGate(at("2028-01-01T10:00:00+08:00")).allowed, false);

  // Safety margin boundary (default 30s).
  assert.equal(DEFAULT_PEAK_SAFETY_MARGIN_MS, 30_000);
  assert.equal(evaluateOffPeakGate(at("2026-12-24T08:59:00+08:00")).allowed, true, "60s before peak > 30s margin");
  assert.equal(evaluateOffPeakGate(at("2026-12-24T08:59:30+08:00")).allowed, false, "30s before peak <= 30s margin");
  assert.equal(evaluateOffPeakGate(at("2026-12-24T08:59:35+08:00")).allowed, false, "25s before peak <= 30s margin");
  assert.equal(evaluateOffPeakGate(at("2026-12-24T08:59:35+08:00")).reason, "peak_hours");
  assert.equal(evaluateOffPeakGate(at("2026-12-24T13:59:45+08:00")).allowed, false, "15s before afternoon peak");

  // Bad calendar tables must throw clear errors.
  assert.throws(() => validateHolidayCalendar([{ year: 2026, holidays: ["2026-02-30"], makeupWorkdays: [] }]), /invalid/i);
  assert.throws(() => validateHolidayCalendar([{ year: 2026, holidays: ["2027-01-01"], makeupWorkdays: [] }]), /year/i);
  assert.throws(() => validateHolidayCalendar([{ year: 2026, holidays: ["2026-01-01", "2026-01-01"], makeupWorkdays: [] }]), /duplicate/i);
  assert.throws(() => validateHolidayCalendar([{ year: 2026, holidays: ["2026-01-01"], makeupWorkdays: ["2026-01-01"] }]), /conflict|both/i);
  assert.throws(() => validateHolidayCalendar([
    { year: 2026, holidays: ["2026-01-01"], makeupWorkdays: [] },
    { year: 2026, holidays: ["2026-01-02"], makeupWorkdays: [] },
  ]), /duplicate year/i);
});

test("usage validation, conservative upper-bound estimate, and receiptIds normalization", () => {
  assert.equal(validateUsage(null).ok, false);
  assert.equal(validateUsage(undefined).ok, false);
  assert.equal(validateUsage({ prompt_tokens: 100 }).ok, false);
  assert.equal(validateUsage({ prompt_tokens: -1, completion_tokens: 10 }).ok, false);
  assert.equal(validateUsage({ prompt_tokens: 100.5, completion_tokens: 10 }).ok, false);
  assert.equal(validateUsage({ prompt_tokens: 100, completion_tokens: "10" }).ok, false);
  assert.equal(validateUsage({ prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 101 } }).ok, false);
  assert.equal(validateUsage({ prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: -5 } }).ok, false);
  assert.equal(validateUsage({ prompt_tokens: 100, completion_tokens: 10, completion_tokens_details: { reasoning_tokens: 1.5 } }).ok, false);

  const valid = validateUsage({
    prompt_tokens: 100,
    completion_tokens: 20,
    prompt_tokens_details: { cached_tokens: 80 },
    completion_tokens_details: { reasoning_tokens: 5 },
  });
  assert.equal(valid.ok, true);
  if (valid.ok) assert.deepEqual(valid.usage, { promptTokens: 100, completionTokens: 20, cachedTokens: 80, reasoningTokens: 5 });

  const est = estimateConservativeUsage({
    model: "default",
    purpose: "harness_turn",
    subject: "s",
    promptVersion: "v",
    messages: [{ role: "system", content: "系统提示" }, { role: "user", content: "测试文章正文".repeat(10) }],
    maxTokens: 4096,
  });
  assert.ok(est.promptTokens > 100);
  assert.equal(est.completionTokens, 4096);
  assert.equal(est.cachedTokens, 0);
  assert.ok(estimateCostCny(est, true) > estimateCostCny(est, false));

  assert.deepEqual(normalizeReceiptIds([3, 1, 3, 0, -2, 2.5, Number.NaN, Number.POSITIVE_INFINITY, 2, 1, "4"]), [3, 1, 2]);
});

test("strict --article validation and exitCodeForReport contract", () => {
  assert.deepEqual(parseArticleSpecList("art-1, art-2@3"), [{ id: "art-1" }, { id: "art-2", expectedRevision: 3 }]);
  for (const bad of ["", "   ", ",,,", "a,,b", "a,", "a,a", "a@1,a@2", "a@0", "a@abc", "a@-1"]) {
    assert.throws(() => parseArticleSpecList(bad), HarnessInvalidInputError, `should reject ${JSON.stringify(bad)}`);
  }
  const tooMany = Array.from({ length: 501 }, (_, i) => `id-${i}`).join(",");
  assert.throws(() => parseArticleSpecList(tooMany), HarnessInvalidInputError);
  assert.equal(parseArticleSpecList(Array.from({ length: 500 }, (_, i) => `id-${i}`).join(",")).length, 500);

  // CLI validation exits 2 without falling back to the normal queue.
  for (const arg of ["", ",,,", "a,,b", "a,a", "a@0", tooMany]) {
    const res = spawnSync(process.execPath, ["scripts/harness-editor.ts", `--article=${arg}`, "--dry-run"], {
      encoding: "utf8",
      env: { ...process.env, GAMESNEWS_PIPELINE_ENGINE: "harness" },
    });
    assert.equal(res.status, 2, `CLI --article=${arg.slice(0, 20)} must exit 2, got ${res.status}: ${res.stderr}`);
  }

  for (const reason of ["queue_empty", "completed", "limit_reached", "budget_soft_limit", "budget_limit", "peak_hours", "user_stop", "other"]) {
    assert.equal(exitCodeForReport({ stopReason: reason }), 0, reason);
  }
  for (const reason of ["same_error_twice", "circuit_open", "auth_failed", "quota_exhausted", "missing_usage", "unknown_receipt", "model_unavailable", "service_budget_exhausted", "receipt_busy", "unusable_output", "max_turns"]) {
    assert.equal(exitCodeForReport({ stopReason: reason }), 1, reason);
  }
});

test("PR B harness batch env parsing, HARNESS_RESCORE_BAND=0, invalid rejection, and compose worker-only whitelist", () => {
  const defaults = parseHarnessBatchConfig({});
  assert.equal(defaults.ok, true);
  if (defaults.ok) {
    assert.deepEqual(defaults.config, {
      mode: "off",
      limit: 30,
      budgetRaw: 5000000,
      budgetCny: 5,
      rescoreBand: 4,
    });
  }

  const zeroBand = parseHarnessBatchConfig({
    HARNESS_BATCH_MODE: "idle",
    HARNESS_BATCH_LIMIT: "12",
    HARNESS_BUDGET_RAW: "100000",
    HARNESS_BUDGET_CNY: "0.75",
    HARNESS_RESCORE_BAND: "0",
  });
  assert.equal(zeroBand.ok, true);
  if (zeroBand.ok) {
    assert.equal(zeroBand.config.mode, "idle");
    assert.equal(zeroBand.config.limit, 12);
    assert.equal(zeroBand.config.budgetRaw, 100000);
    assert.equal(zeroBand.config.budgetCny, 0.75);
    assert.equal(zeroBand.config.rescoreBand, 0, "HARNESS_RESCORE_BAND=0 must not be swallowed");
  }

  for (const badEnv of [
    { HARNESS_BATCH_MODE: "hourly" },
    { HARNESS_BATCH_LIMIT: "0" },
    { HARNESS_BATCH_LIMIT: "-1" },
    { HARNESS_BATCH_LIMIT: "1.5" },
    { HARNESS_BATCH_LIMIT: "abc" },
    { HARNESS_BUDGET_RAW: "0" },
    { HARNESS_BUDGET_RAW: "12.5" },
    { HARNESS_BUDGET_CNY: "0" },
    { HARNESS_BUDGET_CNY: "-1" },
    { HARNESS_BUDGET_CNY: "NaN" },
    { HARNESS_RESCORE_BAND: "-1" },
    { HARNESS_RESCORE_BAND: "1.5" },
    { HARNESS_RESCORE_BAND: "bad" },
  ]) {
    const res = parseHarnessBatchConfig(badEnv);
    assert.equal(res.ok, false, `should reject ${JSON.stringify(badEnv)}`);
  }

  assert.equal(HARNESS_IDLE_CRON, "*/5 * * * *");
  assert.equal(HARNESS_TWICE_CRON, "15 6,19 * * *");

  const compose = readFileSync("docker-compose.yml", "utf8");
  const backendSection = compose.slice(compose.indexOf("x-backend:"), compose.indexOf("services:"));
  const apiSection = compose.slice(compose.indexOf("  api:"), compose.indexOf("  worker:"));
  const workerSection = compose.slice(compose.indexOf("  worker:"), compose.indexOf("  web:"));
  const webSection = compose.slice(compose.indexOf("  web:"), compose.indexOf("  caddy:"));
  for (const key of ["HARNESS_BATCH_MODE", "HARNESS_BATCH_LIMIT", "HARNESS_BUDGET_RAW", "HARNESS_BUDGET_CNY", "HARNESS_RESCORE_BAND"]) {
    assert.match(workerSection, new RegExp(`^\\s+${key}:\\s*$`, "m"), `worker must whitelist ${key}`);
    assert.doesNotMatch(backendSection, new RegExp(`\\b${key}\\b`), `x-backend must not expose ${key}`);
    assert.doesNotMatch(apiSection, new RegExp(`\\b${key}\\b`), `api must not expose ${key}`);
    assert.doesNotMatch(webSection, new RegExp(`\\b${key}\\b`), `web must not expose ${key}`);
  }
});

test("PR B twice slot windows, off-peak window IDs, and sanitized job summaries", () => {
  // 2026-12-24 Thursday
  assert.deepEqual(twiceSlotFor(Date.parse("2026-12-23T22:15:00Z")), {
    date: "2026-12-24", slot: "morning", slotKey: "2026-12-24:morning",
  });
  assert.deepEqual(twiceSlotFor(Date.parse("2026-12-23T23:29:00Z")), {
    date: "2026-12-24", slot: "morning", slotKey: "2026-12-24:morning",
  });
  assert.equal(twiceSlotFor(Date.parse("2026-12-23T23:30:00Z")), null, "07:30 is outside morning slot");
  assert.equal(twiceSlotFor(Date.parse("2026-12-24T00:00:00Z")), null, "08:00 daily edition time is outside morning slot");
  assert.deepEqual(twiceSlotFor(Date.parse("2026-12-24T11:15:00Z")), {
    date: "2026-12-24", slot: "evening", slotKey: "2026-12-24:evening",
  });
  // Weekend & statutory holiday still use twice slots
  assert.deepEqual(twiceSlotFor(Date.parse("2026-12-25T22:15:00Z")), {
    date: "2026-12-26", slot: "morning", slotKey: "2026-12-26:morning",
  });
  assert.deepEqual(twiceSlotFor(Date.parse("2026-09-30T22:15:00Z")), {
    date: "2026-10-01", slot: "morning", slotKey: "2026-10-01:morning",
  });

  // Off-peak window IDs
  assert.equal(offPeakWindowId(Date.parse("2026-12-24T00:30:00Z")), "2026-12-24:offpeak-1"); // 08:30 workday
  assert.equal(offPeakWindowId(Date.parse("2026-12-24T01:30:00Z")), null); // 09:30 peak
  assert.equal(offPeakWindowId(Date.parse("2026-12-24T04:30:00Z")), "2026-12-24:offpeak-2"); // 12:30 workday
  assert.equal(offPeakWindowId(Date.parse("2026-12-24T11:00:00Z")), "2026-12-24:offpeak-3"); // 19:00 workday
  assert.equal(offPeakWindowId(Date.parse("2026-12-26T02:00:00Z")), "2026-12-26:offpeak-2"); // 10:00 Saturday

  const redacted = sanitizeHarnessError("Authorization: Bearer secret-tok-123 sk-abcdef1234567890 api_key=mykey https://user:pass@example.com/v1");
  assert.doesNotMatch(redacted, /secret-tok-123/);
  assert.doesNotMatch(redacted, /sk-abcdef1234567890/);
  assert.doesNotMatch(redacted, /mykey/);
  assert.doesNotMatch(redacted, /user:pass/);

  const summary = buildSanitizedJobSummary({
    runId: "r-1",
    mode: "idle",
    slot: null,
    engine: "harness",
    promptVersion: "v2",
    stopReason: "limit_reached",
    counts: { processed: 1, skipped: 0, failed: 0, blocked: 0, filtered: 0, repairs: 0, borderlineRescores: 0, jsonRepairedArguments: 0 },
    receiptIds: [5, 2, 5, 0, -1, 2, 8],
    usage: {
      calls: 2, reusedCalls: 0, missingUsageCalls: 0, promptTokens: 2000, completionTokens: 200,
      cachedTokens: 900, reasoningTokens: 0, uncachedPromptTokens: 1100, rawTokens: 2200,
      estimatedCostCny: 0.002, peakCalls: 0, offPeakCalls: 2, cacheHitRate: 0.45,
      overallCacheHitRate: 0.45, fixedPrefixTokens: 900, fixedPrefixCacheHitRate: 1,
      firstPassAccepted: 1, firstPassRate: 1, borderlineRescores: 0, jsonRepairedArguments: 0,
      rawTokensPerArticle: 2200, rawTokensPerProcessed: 2200, latencyMs: { p50: 100, p95: 100 },
    },
    peakWindow: { date: "2027-01-01", dayKind: "holiday", peak: false, unknownYear: false },
    h2: {
      pendingReportsBefore: 1, pendingRegroupsBefore: 2, pendingDigestsBefore: 0,
      reportsBackfilled: 1, regroupsProcessed: 2, digestsProcessed: 0,
      pendingReportsAfter: 0, pendingRegroupsAfter: 0, pendingDigestsAfter: 0,
    },
  });
  assert.deepEqual(summary.receiptIds, [5, 2, 8]);
  assert.deepEqual(summary.peakWindow, { date: "2027-01-01", dayKind: "holiday", peak: false, unknownYear: false });
  assert.deepEqual(summary.h2, {
    pendingReportsBefore: 1, pendingRegroupsBefore: 2, pendingDigestsBefore: 0,
    reportsBackfilled: 1, regroupsProcessed: 2, digestsProcessed: 0,
    pendingReportsAfter: 0, pendingRegroupsAfter: 0, pendingDigestsAfter: 0,
  });
  assert.equal("articles" in (summary as unknown as Record<string, unknown>), false);
  assert.equal("turns" in (summary as unknown as Record<string, unknown>), false);
});

test("item:137 H2 whitelist, fixed prompts, and strict validators for grouping, digest, and report", () => {
  assert.deepEqual(
    [...HARNESS_TURN_PURPOSES].sort(),
    ["harness_digest", "harness_group", "harness_report", "harness_turn"],
  );
  for (const [ver, sys] of [
    [HARNESS_GROUP_PROMPT_VERSION, HARNESS_GROUP_SYSTEM],
    [HARNESS_DIGEST_PROMPT_VERSION, HARNESS_DIGEST_SYSTEM],
    [HARNESS_REPORT_PROMPT_VERSION, HARNESS_REPORT_SYSTEM],
  ] as const) {
    assert.match(ver, /\+tool@[0-9a-f]{10}$/);
    assert.ok(sys.length > 100);
    assert.ok(sys.includes("中国大陆简体中文"), `${ver} must require Mainland Simplified Chinese`);
  }
  assert.ok(HARNESS_SYSTEM.includes("中国大陆简体中文"), "harness-editor must require Mainland Simplified Chinese");
  assert.ok(HARNESS_SYSTEM.includes("fact.evidence") && HARNESS_SYSTEM.includes("逐字摘录"), "harness-editor preserves verbatim evidence");

  // HARNESS_GROUP_RECALL_MIN config parsing & short-circuit stats
  assert.equal(DEFAULT_HARNESS_GROUP_RECALL_MIN, 0.30);
  assert.equal(HARNESS_GROUP_RECALL_MIN, 0.30);
  assert.equal(parseHarnessGroupRecallMin({}), 0.30);
  assert.equal(parseHarnessGroupRecallMin({ HARNESS_GROUP_RECALL_MIN: "  " }), 0.30);
  assert.equal(parseHarnessGroupRecallMin({ HARNESS_GROUP_RECALL_MIN: "0" }), 0);
  assert.equal(parseHarnessGroupRecallMin({ HARNESS_GROUP_RECALL_MIN: "0.3" }), 0.3);
  assert.equal(parseHarnessGroupRecallMin({ HARNESS_GROUP_RECALL_MIN: "0.30" }), 0.3);
  assert.equal(parseHarnessGroupRecallMin({ HARNESS_GROUP_RECALL_MIN: "1" }), 1);
  assert.equal(parseHarnessGroupRecallMin({ HARNESS_GROUP_RECALL_MIN: "1.0" }), 1);
  for (const bad of ["-0.1", "1.01", "2", "abc", "NaN", "Infinity"]) {
    assert.throws(() => parseHarnessGroupRecallMin({ HARNESS_GROUP_RECALL_MIN: bad }), /HARNESS_GROUP_RECALL_MIN/, `must reject ${bad}`);
  }
  assert.deepEqual(summarizeGroupRecall(12, 0.81234, 0.9126, 0.3, true, 2), {
    scannedStories: 12, top1Score: 0.812, top1CardScore: 0.913, recallMin: 0.3, shortCircuitedReason: "high_confidence_card",
  });
  assert.deepEqual(summarizeGroupRecall(8, 0.22, 0.1, 0.3, false, 0), {
    scannedStories: 8, top1Score: 0.22, top1CardScore: 0.1, recallMin: 0.3, shortCircuitedReason: "below_recall_min",
  });
  assert.deepEqual(summarizeGroupRecall(8, 0.45, 0.35, 0.3, false, 2), {
    scannedStories: 8, top1Score: 0.45, top1CardScore: 0.35, recallMin: 0.3, shortCircuitedReason: null,
  });

  // Grouping validator
  const allowed = new Set([101, 202]);
  assert.equal(validateHarnessGroupingArgs({ decision: "same_fact", storyId: 101, reason: "同一发售日期公告", storyTitle: null }, allowed).ok, true);
  assert.equal(validateHarnessGroupingArgs({ decision: "new_story", storyId: null, reason: "不同游戏事件", storyTitle: "新事件" }, allowed).ok, true);
  assert.equal(validateHarnessGroupingArgs({ decision: "same_fact", storyId: 999, reason: "编造 ID", storyTitle: null }, allowed).ok, false);
  assert.equal(validateHarnessGroupingArgs({ decision: "new_story", storyId: 101, reason: "矛盾", storyTitle: null }, allowed).ok, false);
  assert.equal(validateHarnessGroupingArgs({ decision: "merge_all", storyId: 101, reason: "非法枚举", storyTitle: null }, allowed).ok, false);

  // Multi-report digest validator
  const reports = [
    {
      id: "a1", title: "星海远征公布 3 月 5 日发售", title_en: "Star Voyage launches March 5",
      original_title: "Star Voyage launches March 5",
      summary: "官方宣布《星海远征》将于 2026 年 3 月 5 日登陆 Steam，售价 198 元。",
      summary_en: "Official announcement confirms Star Voyage launches March 5, 2026 on Steam for 198 CNY.",
      source_name: "Valve", first_party: true, at: new Date("2026-12-22T02:00:00Z"),
      fact_id: 1, fact_subject: "valve", fact_action: "公布发售", fact_object: "星海远征",
      fact_conditions: null, evidence: null, structured_fact: null,
    },
    {
      id: "a2", title: "星海远征续报确认联机模式", title_en: "Star Voyage confirms co-op mode",
      original_title: "Star Voyage confirms co-op mode",
      summary: "后续报道确认支持 4 人联机，将于 3 月 5 日同步开放。",
      summary_en: "Follow-up confirms 4-player co-op available at launch on March 5.",
      source_name: "GameMedia", first_party: false, at: new Date("2026-12-22T05:00:00Z"),
      fact_id: 2, fact_subject: "valve", fact_action: "确认联机", fact_object: "4 人联机",
      fact_conditions: null, evidence: null, structured_fact: null,
    },
  ];
  const validDigest = validateHarnessDigestArgs({
    title: "星海远征定档 3 月 5 日并确认联机",
    titleEn: "Star Voyage sets March 5 launch with co-op",
    digest: "官方确认《星海远征》将于 2026 年 3 月 5 日登陆 Steam，售价 198 元，并同步开放 4 人联机模式。",
    digestEn: "Star Voyage officially launches on Steam on March 5, 2026 for 198 CNY with 4-player co-op at release.",
    latest: "续报确认支持 4 人联机",
    latestEn: "Follow-up confirms 4-player co-op support.",
  }, "星海远征定档", reports);
  assert.equal(validDigest.ok, true, validDigest.ok ? "" : validDigest.errors.join("; "));

  // Rejects invented number, unsupported brand, English stuffed in Chinese, and Han in English.
  assert.equal(validateHarnessDigestArgs({
    title: "星海远征定档",
    titleEn: "Star Voyage sets launch",
    digest: "官方确认售价 298 元，将在 3 月 5 日发售并支持联机模式。",
    digestEn: "Star Voyage launches on March 5 for 198 CNY with 4-player co-op.",
    latest: "续报确认联机",
    latestEn: "Follow-up confirms co-op.",
  }, "星海远征定档", reports).ok, false, "invented price 298 must be rejected");
  assert.equal(validateHarnessDigestArgs({
    title: "星海远征定档",
    titleEn: "Star Voyage sets launch",
    digest: "任天堂与官方确认售价 198 元，将在 3 月 5 日发售并支持联机模式。",
    digestEn: "Star Voyage launches on March 5 for 198 CNY with 4-player co-op.",
    latest: "续报确认联机",
    latestEn: "Follow-up confirms co-op.",
  }, "星海远征定档", reports).ok, false, "unsupported brand must be rejected");
  assert.equal(validateHarnessDigestArgs({
    title: "Star Voyage Launch",
    titleEn: "Star Voyage launch",
    digest: "Star Voyage launches on March 5 with co-op mode and full Steam release for 198 CNY.",
    digestEn: "Star Voyage launches on March 5 for 198 CNY with 4-player co-op.",
    latest: "最新进展",
    latestEn: "Follow-up confirms co-op.",
  }, "星海远征定档", reports).ok, false, "English stuffed in Chinese must be rejected");
  assert.equal(validateHarnessDigestArgs({
    title: "星海远征定档",
    titleEn: "Star Voyage 发售",
    digest: "官方确认《星海远征》将于 2026 年 3 月 5 日登陆 Steam，售价 198 元，并同步开放 4 人联机模式。",
    digestEn: "Star Voyage launches on March 5 for 198 CNY with 4-player co-op.",
    latest: "续报确认联机",
    latestEn: "Follow-up confirms co-op.",
  }, "星海远征定档", reports).ok, false, "Han characters in English must be rejected");

  // Period report validator
  const corpus = "2026-12-14 2026-12-20\n星海远征公布发售日 售价 198 元，支持 4 人联机。\nSteam 冬促开启 多款游戏 5 折。";
  const corpusEn = `${corpus}\nStar Voyage launches at 198 CNY with 4-player co-op. Steam Winter Sale begins with 50% discounts.`;
  const reportOk = validateHarnessReportArgs({
    overview: "本周星海远征公布发售日，售价 198 元并支持 4 人联机；同时 Steam 冬促开启。",
    overviewEn: "This week Star Voyage announced its 198 CNY launch with 4-player co-op, and the Steam Winter Sale began with 50% discounts.",
    sections: { 发售与更新: "星海远征确认售价 198 元与联机支持。" },
    sectionsEn: { 发售与更新: "Star Voyage confirmed 198 CNY pricing and co-op support." },
  }, {
    kind: "weekly",
    introducedSections: ["发售与更新"],
    corpus,
    corpusEn,
    groundedZh: grounded,
    groundedEn,
  });
  assert.equal(reportOk.ok, true, reportOk.ok ? "" : reportOk.errors.join("; "));
  assert.equal(validateHarnessReportArgs({
    overview: "本周任天堂公布新品并带来 999 元主机。",
    overviewEn: "This week Nintendo announced a new console.",
    sections: {},
    sectionsEn: {},
  }, {
    kind: "weekly",
    introducedSections: ["发售与更新"],
    corpus,
    corpusEn,
    groundedZh: grounded,
    groundedEn,
  }).ok, false, "ungrounded report overview and missing section intro must be rejected");
});

test("repairUnclosedFactObject losslessly closes omitted fact brace and rejects unsafe inputs", () => {
  const payload = payloadOf({
    bodyText: `${BODY} He said "Project X" arrives soon.`,
  });
  const args = baseArgs(payload, {
    titleEn: "Root Star Voyage launch title",
    fact: {
      ...baseArgs(payload).fact,
      titleEn: "Fact Star Voyage launch title",
      evidence: "将于 2026 年 3 月 5 日发售",
      conditions: [{ quote: "将于 2026 年 3 月 5 日发售" }],
    },
  });
  const broken = JSON.stringify(args).replace('}]},"itemType":', '}],"itemType":');
  assert.throws(() => JSON.parse(broken));
  const repaired = repairUnclosedFactObject(broken);
  assert.ok(repaired !== null);
  const parsed = parseToolArguments(broken, "submit_analysis");
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.repaired, true);
    assert.equal(parsed.args.titleEn, "Root Star Voyage launch title");
    assert.equal((parsed.args.fact as { titleEn: string }).titleEn, "Fact Star Voyage launch title");
    const v = validateSubmission(payload, parsed.args);
    assert.equal(v.ok, true, JSON.stringify(v.errors));
  }

  // Repeated titleEn right after fact (before itemType) must also splice before the second titleEn.
  const repeatedTitle = '{"articleId":"a","revision":1,"scope":"single","fact":{"title":"T","titleEn":"Fact EN","subject":null,"action":null,"object":null,"occurredAt":null,"evidence":null,"conditions":[],"titleEn":"Root EN","itemType":"news"}';
  const repairedRepeated = repairUnclosedFactObject(repeatedTitle);
  assert.ok(repairedRepeated !== null);
  const repeatedObj = JSON.parse(repairedRepeated!) as { titleEn: string; fact: { titleEn: string } };
  assert.equal(repeatedObj.fact.titleEn, "Fact EN");
  assert.equal(repeatedObj.titleEn, "Root EN");

  // Combined unescaped inner quotes + omitted fact closing brace.
  const combinedArgs = baseArgs(payload, {
    titleEn: "Root Star Voyage launch title",
    fact: {
      ...baseArgs(payload).fact,
      titleEn: 'Fact "Project X" title',
      evidence: 'He said "Project X" arrives soon.',
      conditions: [{ quote: "将于 2026 年 3 月 5 日发售" }],
    },
  });
  const combinedBroken = JSON.stringify(combinedArgs)
    .replace('"titleEn":"Fact \\"Project X\\" title"', '"titleEn":"Fact "Project X" title"')
    .replace('"evidence":"He said \\"Project X\\" arrives soon."', '"evidence":"He said "Project X" arrives soon."')
    .replace('}]},"itemType":', '}],"itemType":');
  assert.throws(() => JSON.parse(combinedBroken));
  const combinedParsed = parseToolArguments(combinedBroken, "submit_analysis");
  assert.equal(combinedParsed.ok, true);
  if (combinedParsed.ok) {
    assert.equal(combinedParsed.repaired, true);
    assert.equal(combinedParsed.args.titleEn, "Root Star Voyage launch title");
    assert.equal((combinedParsed.args.fact as { titleEn: string }).titleEn, 'Fact "Project X" title');
    const v = validateSubmission(payload, combinedParsed.args);
    assert.equal(v.ok, true, JSON.stringify(v.errors));
  }

  // Non-submit_analysis tool must not invoke fact-brace repair; unsafe/unrelated inputs must fail.
  assert.equal(parseToolArguments(broken, "next_articles").ok, false);
  for (const bad of [
    '{"articleId":"a","revision":1,"scope":"single","fact":{"title":"T","itemType":"news"',
    '{"articleId":"a","revision":1,"scope":"single","fact":{"title":"T","conditions":[{"quote":"q","itemType":"news"}',
    '{"articleId":"a","fact":{"title":"x"}',
    '{"articleId":"a","fact":{"title":"x"},"revision":1,}',
    '{"articleId":"a","revision":}',
  ]) {
    assert.equal(repairUnclosedFactObject(bad), null, `should reject: ${bad}`);
  }
});

test("harness validator canonicalizes Traditional numbers, 12h/24h clocks, quote punctuation, and Sonic identity", () => {
  // 1. Traditional Chinese scales, units, and fullwidth percent.
  assert.equal(numberViolations([{ field: "summaryZh", text: "累计销量达 4680万，27万台，占比 76%，另有 5000万 与 3亿，持续 14 天。" }], [
    "累計銷量達 4,680 萬，27 萬台，占比 76％，另有 5,000萬 與 3 億，持續兩週。",
  ]).length, 0);
  assert.ok(numberViolations([{ field: "summaryZh", text: "预计达到 8,000万。" }], [
    "累計銷量達 4,680 萬。",
  ]).length > 0, "invented numbers must still be rejected");

  // 2. 12-hour AM/PM <-> 24-hour clock equivalence.
  assert.equal(numberViolations([{ field: "summaryZh", text: "截止至 23:59（日本时间）。" }], [
    "Ends at 11:59 PM (JST/UTC+9).",
  ]).length, 0);
  assert.equal(numberViolations([{ field: "summaryZh", text: "将于 00:00（或 24:00）开启，13:30 结束，次日 20:00 复播。" }], [
    "Starts 12:00 AM, ends 1:30 PM, replays at 8 PM.",
  ]).length, 0);
  assert.equal(numberViolations([{ field: "summaryEn", text: "Deadline is 11:59 PM." }], [
    "活动于 23:59 截止。",
  ]).length, 0);
  assert.ok(numberViolations([{ field: "summaryZh", text: "截止至 22:59。" }], [
    "Ends at 11:59 PM (JST/UTC+9).",
  ]).length > 0, "wrong hour must still be rejected");

  // 3. Typographic quote punctuation and horizontal spacing normalization.
  const quotePayload = payloadOf({
    bodyText: `${BODY} Players said that’s “great” — really\u00A0good.`,
  });
  const quoteOk = validateSubmission(quotePayload, baseArgs(quotePayload, {
    fact: {
      ...baseArgs(quotePayload).fact,
      evidence: 'Players said that\'s "great" - really good.',
      conditions: [],
    },
  }));
  assert.equal(quoteOk.ok, true, JSON.stringify(quoteOk.errors));
  const quoteBad = validateSubmission(quotePayload, baseArgs(quotePayload, {
    fact: {
      ...baseArgs(quotePayload).fact,
      evidence: "Players said that's awesome.",
      conditions: [],
    },
  }));
  assert.ok(hasError(quoteBad.errors, "fact.evidence", "quote_not_found"));

  // 4. Bare "索尼" must not falsely match "索尼克" (Sonic).
  assert.equal(matchBrandEntities(["《索尼克赛车：交叉世界》发售"]).includes("playstation"), false);
  assert.equal(matchBrandEntities(["索尼宣布新作计划"]).includes("playstation"), true);
  assert.equal(matchBrandEntities(["索尼互动娱乐发布公告"]).includes("playstation"), true);
  assert.equal(matchBrandEntities(["索尼克与索尼合作活动"]).includes("playstation"), true);
  const sonicPayload = payloadOf({
    title: "Sonic Racing: CrossWorlds gets free update",
    bodyText: `SEGA announced a Sonic Racing: CrossWorlds update. ${BODY}`,
  });
  const sonicOk = validateSubmission(sonicPayload, baseArgs(sonicPayload, {
    titleZh: "索尼克赛车：交叉世界推出免费更新",
    summaryZh: "世嘉宣布《索尼克赛车：交叉世界》推出免费更新。",
  }));
  assert.equal(sonicOk.ok, true, JSON.stringify(sonicOk.errors));

  // 5. Bare "Steam" must not falsely match "<Noun> of Steam" game titles or lowercase common noun "steam".
  assert.equal(matchBrandEntities(["Professor Layton and the New World of Steam review"]).includes("valve"), false);
  assert.equal(matchBrandEntities(["Age of Steam Deluxe Edition", "running out of steam"]).includes("valve"), false);
  assert.equal(matchBrandEntities(["Launches on Steam next week"]).includes("valve"), true);
  assert.equal(matchBrandEntities(["New World of Steam launches on Steam"]).includes("valve"), true);
  assert.equal(matchBrandEntities(["steam deck update"]).includes("valve"), true);
  const laytonPayload = payloadOf({
    title: "《雷顿教授与蒸汽新世界》评测",
    bodyText: `《雷顿教授与蒸汽新世界》发布评测。${BODY}`,
  });
  const laytonOk = validateSubmission(laytonPayload, baseArgs(laytonPayload, {
    titleZh: "《雷顿教授与蒸汽新世界》评测",
    titleEn: "Professor Layton and the New World of Steam review",
    summaryZh: "《雷顿教授与蒸汽新世界》发布评测。",
    summaryEn: "A review of Professor Layton and the New World of Steam.",
    fact: {
      ...baseArgs(laytonPayload).fact,
      title: "《雷顿教授与蒸汽新世界》评测",
      titleEn: "Professor Layton and the New World of Steam review",
      evidence: "《雷顿教授与蒸汽新世界》发布评测。",
      conditions: [],
    },
  }));
  assert.equal(laytonOk.ok, true, JSON.stringify(laytonOk.errors));
});

test("formatConnectFailure preserves error code and cause detail for transient connect failures", () => {
  const cause = Object.assign(new Error("getaddrinfo EAI_AGAIN api.minimax.cn"), { code: "EAI_AGAIN" });
  const wrapped = new TypeError("fetch failed", { cause });
  const formatted = formatConnectFailure(wrapped);
  assert.ok(formatted instanceof ProviderRejectedError);
  assert.equal(formatted.retryable, true);
  assert.equal(formatted.status, null);
  assert.equal(failureKind(formatted), "outage");
  assert.match(formatted.message, /\[EAI_AGAIN\]/);
  assert.match(formatted.message, /getaddrinfo EAI_AGAIN api\.minimax\.cn/);
  assert.equal((formatted.cause as { code?: string })?.code, "EAI_AGAIN");

  const direct = Object.assign(new Error("connect timeout"), { code: "UND_ERR_CONNECT_TIMEOUT" });
  const directFormatted = formatConnectFailure(direct);
  assert.ok(directFormatted instanceof ProviderRejectedError);
  assert.match(directFormatted.message, /\[UND_ERR_CONNECT_TIMEOUT\]/);
  assert.match(directFormatted.message, /connect timeout/);
  assert.equal((directFormatted.cause as { code?: string })?.code, "UND_ERR_CONNECT_TIMEOUT");

  assert.equal(formatConnectFailure(new Error("other")), null);
  assert.equal(formatConnectFailure(Object.assign(new Error("broken pipe"), { code: "EPIPE" })), null);
});

test("source Roman numerals map common uppercase game sequel numerals without leaking abbreviations or lowercase text", () => {
  // Positive: common uppercase multi-char game sequel Roman numerals.
  assert.equal(
    numberViolations(
      [{ field: "summaryZh", text: "《最终幻想14》载入时间缩短27%" }],
      ["《FINAL FANTASY XIV: Evercold》載入時間縮短了 27%。"],
    ).length,
    0,
  );
  for (const [source, output] of [
    ["GTA VI launches next fall", "GTA 6 公布消息"],
    ["Diablo IV expansion revealed", "暗黑破坏神4 资料片公布"],
    ["Civilization VII patch notes", "文明7 更新"],
    ["Resident Evil IX rumored", "生化危机9 传闻"],
    ["《勇者斗恶龙XI》", "勇者斗恶龙11"],
  ] as const) {
    assert.equal(numberViolations([{ field: "summaryZh", text: output }], [source]).length, 0, `${source} -> ${output}`);
  }

  // Negative: single letters (I/V/X), placeholders (XX/XXX), L/C/D/M abbreviations, substrings, and lowercase.
  for (const [source, output] of [
    ["I posted on X and V-Sync", "评分 1"],
    ["I posted on X and V-Sync", "支持 5 档"],
    ["I posted on X and V-Sync", "共 10 项"],
    ["XX周年活动", "20 周年"],
    ["XXX内容", "30 项"],
    ["垂直互連通道（VIA）", "支持 6 通道"],
    ["vi editor", "支持 6 个模式"],
    ["CD/DLC/XL", "40 款"],
    ["CD/DLC/XL", "100 款"],
    ["CD/DLC/XL", "500 款"],
    ["MIX/SIX/LIVE", "9 项"],
    ["MIX/SIX/LIVE", "4 项"],
  ] as const) {
    assert.ok(numberViolations([{ field: "summaryZh", text: output }], [source]).length > 0, `${source} must not ground ${output}`);
  }
});
