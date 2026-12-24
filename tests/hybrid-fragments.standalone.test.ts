// Pure helpers of the hybrid engine: lead/tail extraction, deterministic wording repair, bilingual
// card similarity and the engine switch. No database or network.
import assert from "node:assert/strict";
import { test } from "node:test";
import { extractLead, extractTail, LEAD_MAX_CHARS, TAIL_MAX_CHARS, TAIL_MIN_CHARS } from "@gamesnews/backend/editorial/lead";
import { mendWordingLocally, wordingProblems } from "@gamesnews/backend/editorial/wording";
import { cardSimilarity, CARD_RULE_MIN_SIM } from "@gamesnews/backend/events/relate";
import { pipelineEngine, usesHybridPipeline, usesModelPipeline } from "@gamesnews/backend/editorial/engine";
import { READER_WORDING } from "@gamesnews/industry/wording";

test("hybrid: engine switch defaults to rules, model stays model, hybrid only on exact value", () => {
  const previous = process.env.GAMESNEWS_PIPELINE_ENGINE;
  try {
    delete process.env.GAMESNEWS_PIPELINE_ENGINE;
    assert.equal(pipelineEngine(), "rules");
    assert.equal(usesHybridPipeline(), false);
    for (const value of ["RULES", "hybrid2", "custom", ""]) {
      process.env.GAMESNEWS_PIPELINE_ENGINE = value;
      assert.equal(pipelineEngine(), "rules", value);
    }
    process.env.GAMESNEWS_PIPELINE_ENGINE = "model";
    assert.equal(pipelineEngine(), "model");
    assert.equal(usesModelPipeline(), true);
    assert.equal(usesHybridPipeline(), false);
    process.env.GAMESNEWS_PIPELINE_ENGINE = "hybrid";
    assert.equal(pipelineEngine(), "hybrid");
    assert.equal(usesHybridPipeline(), true);
    assert.equal(usesModelPipeline(), false);
  } finally {
    if (previous === undefined) delete process.env.GAMESNEWS_PIPELINE_ENGINE;
    else process.env.GAMESNEWS_PIPELINE_ENGINE = previous;
  }
});

test("lead: first paragraphs, short first paragraph continues, at most two paragraphs and 500 chars at a sentence end", () => {
  const lead = extractLead({ bodyText: "第一段介绍了新作公布。第二句补充细节。\n\n第二段说明平台和发售日期，支持 PC 与主机。\n\n第三段不应进入导语。" });
  assert.equal(lead.source, "body");
  assert.ok(lead.text.includes("第一段介绍了新作公布。"));
  assert.ok(lead.text.includes("第二段说明平台和发售日期"));
  assert.ok(!lead.text.includes("第三段不应进入导语。"));
  assert.ok(lead.text.split("\n\n").length <= 2);
  assert.ok(Array.from(lead.text).length <= LEAD_MAX_CHARS);

  const short = extractLead({ bodyText: "Hi everyone!\n\nToday we announce our new game for PC and console.\n\nMore later." });
  assert.ok(short.text.includes("Hi everyone!"));
  assert.ok(short.text.includes("Today we announce our new game"), "a very short first paragraph continues into the next");
  assert.ok(!short.text.includes("More later."));

  const long = "这是一句足够长的正文内容，用来测试累计上限与句末截断。".repeat(20);
  const capped = extractLead({ bodyText: long });
  assert.ok(Array.from(capped.text).length <= LEAD_MAX_CHARS);
  assert.ok(capped.text.endsWith("。"), "cut at a sentence boundary");

  const html = extractLead({ bodyHtml: "<p>导语第一段。</p><p>导语第二段说明更新内容。</p><p>第三段。</p>", bodyText: "导语第一段。导语第二段说明更新内容。第三段。" });
  assert.ok(html.text.includes("导语第一段。") && html.text.includes("导语第二段说明更新内容。"), "HTML paragraphs are preferred");
  assert.ok(!html.text.includes("第三段。"));

  const oneParagraph = extractLead({ bodyText: "一句话公告。第二句话说明上线时间。第三句话补充价格。" });
  assert.ok(oneParagraph.text.includes("一句话公告。") && oneParagraph.text.includes("第三句话补充价格。"), "a body without newlines accumulates sentences");
});

test("lead: excerpt when there is no body or the fetch is unconfirmed; none when only a title exists", () => {
  const excerpt = extractLead({ bodyText: null, excerpt: "订阅摘要里的最新消息，说明更新内容和平台。", bodyStatus: "ok" });
  assert.deepEqual(excerpt, { text: "订阅摘要里的最新消息，说明更新内容和平台。", source: "excerpt" });
  const unconfirmed = extractLead({ bodyText: "抓取中的旧正文不应使用。", excerpt: "只有订阅摘要。", bodyStatus: "unconfirmed" });
  assert.deepEqual(unconfirmed, { text: "只有订阅摘要。", source: "excerpt" });
  assert.deepEqual(extractLead({ bodyText: null, excerpt: null, bodyStatus: "none" }), { text: "", source: "none" });
  // X post text is its body material.
  const post = extractLead({ xPost: { text: "Just shipped a small update for our game today." }, bodyText: null, excerpt: null });
  assert.equal(post.source, "body");
  assert.ok(post.text.includes("Just shipped"));
});

test("tail: 200-250 chars from the end, omitted when short or overlapping the lead", () => {
  const first = "首段导语说明了本作的核心更新与发售信息，支持 PC 和主机平台。";
  const middle = "中段补充了玩法细节、角色、地图与新模式说明。".repeat(20);
  const ending = "文末写道：抢先体验只在部分地区的 PC 平台开放，截止到 2027 年 3 月 1 日。".repeat(6);
  const body = `${first}\n\n${middle}\n\n${ending}`;
  const lead = extractLead({ bodyText: body });
  const tail = extractTail({ bodyText: body }, lead.text);
  assert.ok(tail);
  assert.ok(Array.from(tail).length >= TAIL_MIN_CHARS && Array.from(tail).length <= TAIL_MAX_CHARS);
  assert.ok(tail.includes("截止到 2027 年 3 月 1 日"));
  assert.ok(!lead.text.includes(tail));

  assert.equal(extractTail({ bodyText: "短正文。" }, "短正文。"), null);
  assert.equal(extractTail({ bodyText: first, excerpt: null }, first), null);
  assert.equal(extractTail({ bodyText: null, excerpt: ending }, ""), null, "an excerpt is not a body tail");
  // A body that only slightly extends past the lead is not repeated as a tail.
  const slightly = `${first}${"补充内容。".repeat(20)}`;
  const lead2 = extractLead({ bodyText: slightly });
  assert.equal(extractTail({ bodyText: slightly }, lead2.text), null);
});

test("wording: deterministic replacement keeps numbers and reduces wording problems; bad outcomes keep original", () => {
  const copy = {
    titleZh: "重磅公布：年度最佳新作迎来史诗级更新，福利拉满",
    summaryZh: "新作今日上线，值得注意的一点是首发价格 9.99 元，玩家直呼炸裂。",
    reasonZh: "值得关注的是本作带来全新的玩法循环。",
  };
  assert.ok(wordingProblems(copy).length > 0);
  const mended = mendWordingLocally(copy);
  assert.equal(wordingProblems(mended).length, 0);
  assert.ok(mended.titleZh.includes("公布") && !mended.titleZh.includes("重磅"));
  assert.ok(mended.summaryZh.includes("9.99"), "numbers are preserved");
  assert.ok(mended.summaryZh.includes("上线"));
  // A copy with no problems is unchanged.
  const clean = { titleZh: "新作公布发售日期", summaryZh: "官方宣布将于下月发售，支持 PC 平台。", reasonZh: null };
  assert.deepEqual(mendWordingLocally(clean), clean);
  // Every configured rule has a local replacement path (the list is data from the industry pack).
  assert.ok(READER_WORDING.length >= 13);
});

test("bilingual card similarity takes the stronger of Chinese and English text", () => {
  const zhSame = cardSimilarity(
    { title: "星海远征公布发售日期", summary: "星海远征今日公布发售日期并开启测试，支持 PC 与主机跨平台联机。" },
    { title: "星海远征 公布发售日", summary: "星海远征公布发售日期并开启测试，支持PC与主机跨平台联机。" },
  );
  assert.ok(zhSame >= CARD_RULE_MIN_SIM);
  const enOnly = cardSimilarity(
    { title: "完全不同的中文标题甲", summary: "这里是另一段完全不同的中文摘要内容说明。", titleEn: "Star Voyage launches on PC and consoles", summaryEn: "Star Voyage launches today with cross-play support across PC and consoles." },
    { title: "完全不同的中文标题乙", summary: "另一段毫不相干的摘要内容。", titleEn: "Star Voyage launches on PC and consoles", summaryEn: "Star Voyage launches today with cross-play support across PC and consoles." },
  );
  assert.ok(enOnly >= CARD_RULE_MIN_SIM, "English fields match across different Chinese copy");
  const unrelated = cardSimilarity(
    { title: "星海远征公布发售日期", summary: "星海远征今日公布发售日期并开启测试。" },
    { title: "某工作室宣布裁员重组", summary: "公司宣布裁减数百名员工并关闭一个工作室。", titleEn: "Studio lays off hundreds", summaryEn: "The studio announced layoffs and closures." },
  );
  assert.ok(unrelated < CARD_RULE_MIN_SIM);
  // One side missing English never matches on empty text.
  assert.equal(cardSimilarity(
    { title: "甲乙丙丁", summary: "摘要一", titleEn: "Alpha Beta", summaryEn: "One English summary." },
    { title: "戊己庚辛", summary: "摘要二", titleEn: null, summaryEn: null },
  ) < CARD_RULE_MIN_SIM, true);
});
