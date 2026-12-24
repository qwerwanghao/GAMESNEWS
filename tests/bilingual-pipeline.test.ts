import { pointModels, stub, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { after, before, test } from "node:test";
import { config } from "@gamesnews/backend/config";
import { upsertMaterial } from "@gamesnews/backend/content/materials";
import { closeDb, sql } from "@gamesnews/backend/db";
import { analyzeArticle } from "@gamesnews/backend/editorial/analyze";
import { composeStoryDigest } from "@gamesnews/backend/events/digest";
import { groupArticle } from "@gamesnews/backend/events/group";
import { computeHotRanking } from "@gamesnews/backend/events/hot";
import { stopBoss } from "@gamesnews/backend/jobs/queue";
import { loadHotStrip } from "@gamesnews/backend/publication/hot";
import { loadPool } from "@gamesnews/backend/publication/pool";
import { publishArticle } from "@gamesnews/backend/publication/publish";
import { loadReport } from "@gamesnews/backend/publication/reports";
import { loadHot, loadStoryDetail } from "@gamesnews/backend/publication/stories";
import { composeDaily, composeWeekly } from "@gamesnews/backend/reports/compose";
import { beijingAt, beijingDate, isoWeekLabel } from "@gamesnews/contracts/time";
import { EDITION_TIMES } from "@gamesnews/site";
import { buildApp } from "../apps/api/src/app.ts";

const execFileAsync = promisify(execFile);
const T = tag();
const ZH_SOURCE = `test-zh-${T}`;
const EN_SOURCE = `test-en-${T}`;
const BODY_ZH = `黑神话悟空今日发布 1.2 大型版本更新，带来新 Boss 挑战模式、PC 光追优化以及 PS5 Pro 增强支持。${"更多实机演示与补丁说明已公布。".repeat(25)}`;

const app = await buildApp();
let stubCalls = 0;

function extractMessages(rawBody: string): { system: string; user: string; urlHint?: string } {
  const parsed = JSON.parse(rawBody) as { messages?: Array<{ role: string; content: unknown }> };
  const msgs = parsed.messages ?? [];
  const system = String(msgs.find((m) => m.role === "system")?.content ?? "");
  const userContent = msgs.find((m) => m.role === "user")?.content;
  const user = typeof userContent === "string" ? userContent : JSON.stringify(userContent ?? "");
  return { system, user };
}

const chatServer = await stub((_hit, req) => {
  stubCalls += 1;
  if (req.url.includes("/embeddings")) {
    const parsed = JSON.parse(req.body) as { input: string[] };
    const vec = Array<number>(1024).fill(0);
    vec[0] = 1;
    return { data: parsed.input.map((_, index) => ({ index, embedding: vec })) };
  }

  const { system, user } = extractMessages(req.body);
  let reply: unknown = {};

  if (user.includes("attentionScore")) {
    reply = { attentionScore: 91 };
  } else if (system.includes("PASS") && system.includes("BLOCK")) {
    reply = { label: "PASS", reason: "游戏行业发布" };
  } else if (system.includes("editorialJudgmentEn") || (user.includes("titleZh") && system.includes("itemType"))) {
    reply = {
      itemType: "game_update",
      authorRole: "observer",
      titleZh: `《黑神话：悟空》1.2大型更新上线-${T}`,
      titleEn: `Black Myth: Wukong 1.2 Major Update Launches (${T})`,
      summaryZh: `游戏科学发布《黑神话：悟空》1.2 版本更新，新增 Boss 挑战模式并优化主机性能。`,
      summaryEn: `Game Science has rolled out the Black Myth: Wukong 1.2 update, adding a Boss Rush mode and PS5 Pro performance improvements.`,
      editorialJudgment: `头部国产单机大作重要版本更新，具备高玩家关注度。`,
      editorialJudgmentEn: `A major post-launch content and technical update for one of China's highest-profile action RPGs.`,
    };
  } else if (system.includes("titleEn") && user.includes("editorialReasonZh")) {
    // Backfill article
    const input = JSON.parse(user) as { titleZh?: string; summaryZh?: string | null; editorialReasonZh?: string | null };
    reply = {
      titleEn: `Backfilled: ${input.titleZh ?? "Game News"}`,
      summaryEn: input.summaryZh ? `Backfilled English summary for ${input.titleZh}.` : "",
      reasonEn: input.editorialReasonZh ? `Backfilled editorial rationale for ${input.titleZh}.` : "",
    };
  } else if (system.includes("titleEn") && user.includes("digestZh")) {
    // Backfill story
    const input = JSON.parse(user) as { titleZh?: string; digestZh?: string | null };
    reply = {
      titleEn: `Backfilled Story: ${input.titleZh ?? "Developing Event"}`,
      digestEn: input.digestZh ? `Backfilled English story recap for ${input.titleZh}.` : "",
    };
  } else if (system.includes("sectionsEn") && user.includes("sectionsNeedingEnglish")) {
    // Backfill periodic report
    const input = JSON.parse(user) as { key?: string; sectionsNeedingEnglish?: Array<{ heading: string }> };
    const sectionsEn = Object.fromEntries((input.sectionsNeedingEnglish ?? []).map((s) => [s.heading, `Backfilled English intro for ${s.heading}`]));
    reply = {
      overviewEn: `Backfilled English overview for ${input.key ?? "report"}.`,
      sectionsEn,
    };
  } else if (system.includes("digestEn")) {
    reply = {
      title: `《黑神话：悟空》1.2更新事件-${T}`,
      titleEn: `Black Myth: Wukong 1.2 Update Coverage (${T})`,
      digest: `围绕《黑神话：悟空》1.2 更新的多方报道汇总，涵盖 Boss 挑战模式与性能提升。`,
      digestEn: `Roundup of coverage around the Black Myth: Wukong 1.2 update, highlighting the new Boss Rush mode and platform optimizations.`,
    };
  } else if (system.includes("overviewEn")) {
    reply = {
      overview: `本周热点聚焦《黑神话：悟空》1.2大型更新，多平台性能优化受关注。`,
      overviewEn: `This week centered on the Black Myth: Wukong 1.2 Major Update Launches (${T}) release and PS5 Pro performance gains.`,
      sections: {},
      sectionsEn: {},
    };
  } else if (system.includes("decisions")) {
    reply = { query: "", decisions: [], selection: { addsValue: true, reason: "新增重点报道" } };
  } else if (system.includes("SAME_OCCURRENCE")) {
    reply = { a: "", b: "", relation: "UNRELATED", difference: "不同游戏", confidence: 0.95 };
  } else if (system.includes("scope") || system.includes("事实")) {
    reply = {
      scope: "single",
      category: "updates",
      subtype: "版本更新",
      platforms: ["PC"],
      topics: [],
      subjects: ["game-science"],
      fact: {
        title: `《黑神话：悟空》发布1.2更新-${T}`,
        titleEn: `Black Myth: Wukong releases v1.2 update (${T})`,
        subject: "游戏科学",
        action: "发布",
        object: "《黑神话：悟空》1.2大型版本更新",
        evidence: "黑神话悟空今日发布 1.2 大型版本更新",
        conditions: [],
      },
    };
  } else if (!system && user.includes("title_zh")) {
    reply = [
      `title_zh: 《黑神话：悟空》1.2大型更新上线-${T}`,
      `title_en: Black Myth: Wukong 1.2 Major Update Launches (${T})`,
      `summary_zh: 游戏科学发布《黑神话：悟空》1.2 版本更新，新增 Boss 挑战模式并优化主机性能。`,
      `summary_en: Game Science has rolled out the Black Myth: Wukong 1.2 update, adding a Boss Rush mode and PS5 Pro performance improvements.`,
    ].join("\n");
  } else {
    reply = { label: "PASS", reason: "default" };
  }

  return {
    choices: [{ message: { content: typeof reply === "string" ? reply : JSON.stringify(reply) } }],
    usage: { prompt_tokens: 120, completion_tokens: 80 },
  };
});

const prevModelCallsEnabled = process.env.MODEL_CALLS_ENABLED;

before(async () => {
  pointModels(chatServer.url, ["qwen3.7-flash", "glm-5.3-flash", "glm-5.3-flash-selection", "deepseek-flash", "qwen3.8-flash", "mimo-v2.6-flash"]);
  process.env.DASHSCOPE_BASE_URL = `${chatServer.url}/v1`;
  process.env.DASHSCOPE_API_KEY = "test-key";
  process.env.LLM_BASE_URL = `${chatServer.url}/v1`;
  process.env.LLM_API_KEY = "test-key";
  process.env.LLM_MODEL = "test-model";
  process.env.MODEL_CALLS_ENABLED = "true";
  (config as { modelCallsEnabled: boolean }).modelCallsEnabled = true;

  await sql`
    INSERT INTO sources (id, name, kind, tier, participation_mode, site_fulltext, syndicate_fulltext, next_fetch_at) VALUES
      (${ZH_SOURCE}, '机核 GCORES', 'rss', 'T2', 'editorial', true, true, '2100-01-01'),
      (${EN_SOURCE}, 'PlayStation.Blog', 'rss', 'T1', 'editorial', true, true, '2100-01-01')
  `;
});

after(async () => {
  process.env.MODEL_CALLS_ENABLED = prevModelCallsEnabled;
  await app.close();
  await stopBoss();
  await chatServer.close();
  await closeDb();
});

test("bilingual AI pipeline, publication projection, dual-language search, reports, and EN/ZH RSS feeds", async () => {
  const now = new Date(Date.now() - 60_000);

  // 1. Analyze + publish Chinese source article -> produces native English fields alongside Chinese
  const { articleId: zhId } = await upsertMaterial({
    sourceId: ZH_SOURCE,
    url: `https://gcores.com/articles/${T}-1`,
    title: `《黑神话：悟空》1.2大型更新上线`,
    language: "zh",
    bodyText: BODY_ZH,
    bodyHtml: `<p>${BODY_ZH}</p>`,
    bodyStatus: "ok",
    via: "fetch",
    publishedAt: now,
    discoveredAt: now,
  });

  await analyzeArticle(zhId);
  const [analysis] = await sql<{ title_en: string | null; summary_en: string | null; reason_en: string | null }[]>`
    SELECT title_en, summary_en, reason_en FROM analyses WHERE article_id = ${zhId} ORDER BY id DESC LIMIT 1
  `;
  assert.ok(analysis?.title_en?.includes("Black Myth: Wukong"), `expected EN title in analyses, got ${analysis?.title_en}`);
  assert.ok(analysis?.summary_en?.includes("Boss Rush"), `expected EN summary in analyses, got ${analysis?.summary_en}`);
  assert.ok(analysis?.reason_en && analysis.reason_en.length > 5, `expected EN reason in analyses, got ${analysis?.reason_en}`);

  await sql`UPDATE articles SET grouping_status = 'complete' WHERE id = ${zhId}`;
  await publishArticle(zhId, { releasedAt: now });

  const [pub] = await sql<{ title_en: string | null; summary_en: string | null; reason_en: string | null; search_text: string }[]>`
    SELECT title_en, summary_en, reason_en, search_text FROM publications WHERE article_id = ${zhId}
  `;
  assert.ok(pub?.title_en?.includes("Black Myth: Wukong"));
  assert.ok(pub?.search_text.includes("black myth: wukong"));
  assert.ok(pub?.search_text.includes("黑神话"));

  // Pool search works for both English and Chinese queries across time and relevance tabs
  const enSearch = await loadPool({ q: "Black Myth", tab: "time", channel: "all", category: null, tag: null });
  assert.ok(enSearch.items.some((it) => it.id === zhId && it.titleEn?.includes("Black Myth: Wukong") && it.sourceLanguage === "zh"));
  const zhSearch = await loadPool({ q: "黑神话", tab: "relevance", channel: "all", category: null, tag: null });
  assert.ok(zhSearch.items.some((it) => it.id === zhId && it.title.includes("黑神话")));

  // Detail endpoint returns bilingual fields + sourceLanguage
  const detailRes = await app.inject({ method: "GET", url: `/api/site/items/${zhId}` });
  assert.equal(detailRes.statusCode, 200);
  const detail = JSON.parse(detailRes.body);
  assert.ok(detail.titleEn.includes("Black Myth: Wukong"));
  assert.ok(detail.summaryEn.includes("Boss Rush"));
  assert.equal(detail.sourceLanguage, "zh");

  // 2. Fallback behavior when analyses.title_en is null on an English source
  const { articleId: enFallbackId } = await upsertMaterial({
    sourceId: EN_SOURCE,
    url: `https://blog.playstation.com/${T}-fallback`,
    title: `Ghost of Yotei Gameplay Deep Dive (${T})`,
    language: "en",
    bodyText: `English article body text ${T}`.repeat(30),
    bodyHtml: `<p>English article body text ${T}</p>`,
    bodyStatus: "ok",
    via: "fetch",
    publishedAt: now,
    discoveredAt: now,
  });
  await sql`
    INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, reason_zh, score, selected)
    VALUES (${enFallbackId}, 1, 'rule', 'pass', 'releases', ${`《羊蹄山之魂》实机演示-${T}`}, ${`深入介绍玩法-${T}`}, '第一方重点展示', 85, true)
  `;
  await sql`UPDATE articles SET grouping_status = 'complete' WHERE id = ${enFallbackId}`;
  await publishArticle(enFallbackId, { releasedAt: now });
  const [enPub] = await sql<{ title_en: string | null }[]>`SELECT title_en FROM publications WHERE article_id = ${enFallbackId}`;
  assert.equal(enPub?.title_en, `Ghost of Yotei Gameplay Deep Dive (${T})`);

  // 3. Grouping / story digest / hot rankings
  const grp = await groupArticle(zhId);
  assert.ok(grp.storyId);
  const [factRow] = await sql<{ title_en: string | null }[]>`SELECT title_en FROM facts WHERE id = ${grp.factId!}`;
  assert.ok(factRow?.title_en?.includes("Black Myth: Wukong"));

  await composeStoryDigest(grp.storyId!);
  const [storyRow] = await sql<{ public_id: string; title_en: string | null; digest_en: string | null; latest_en: string | null }[]>`
    SELECT public_id::text AS public_id, title_en, digest_en, latest_en FROM stories WHERE id = ${grp.storyId!}
  `;
  assert.ok(storyRow?.title_en?.includes("Black Myth: Wukong"));
  assert.ok(storyRow?.digest_en?.includes("Boss Rush"));
  assert.ok(storyRow?.latest_en?.includes("Black Myth: Wukong"));

  const storyDetail = await loadStoryDetail(grp.storyId!);
  assert.ok(storyDetail?.titleEn?.includes("Black Myth: Wukong"));
  assert.ok(storyDetail?.digestEn?.includes("Boss Rush"));

  await sql`INSERT INTO fact_articles (fact_id, article_id, role) VALUES (${grp.factId!}, ${enFallbackId}, 'report') ON CONFLICT DO NOTHING`;
  await sql`
    INSERT INTO story_signals (story_id, article_id, participant_key, source_id, kind, observed_at)
    VALUES (${grp.storyId!}, ${enFallbackId}, ${`source:${EN_SOURCE}`}, ${EN_SOURCE}, 'editorial', ${now})
    ON CONFLICT DO NOTHING
  `;
  await computeHotRanking();
  const hot = await loadHot();
  assert.ok(hot.entries.some((s) => s.story.publicId === storyRow!.public_id && s.story.titleEn?.includes("Black Myth: Wukong")));
  const hotStrip = await loadHotStrip();
  if (hotStrip) {
    assert.ok(hotStrip.some((s) => s.storyPublicId === storyRow!.public_id && s.titleEn?.includes("Black Myth: Wukong")));
  }

  // 4. Reports: Daily & Weekly bilingual output
  const todayBase = beijingDate(now);
  const today = now < beijingAt(todayBase, EDITION_TIMES.daily) ? todayBase : beijingDate(new Date(now.getTime() + 86_400_000));
  const dailyOut = await composeDaily(today, "bilingual-test");
  assert.ok(dailyOut && dailyOut.entries >= 1);
  const dailyReport = await loadReport("daily", today);
  assert.ok(dailyReport?.leadTitleEn?.includes("Black Myth: Wukong") || dailyReport?.leadTitleEn?.includes("Ghost of Yotei"));
  assert.ok(dailyReport?.sections?.some((s) => Boolean(s.labelEn) && s.items.some((it) => Boolean(it.titleEn))));

  const weekKey = isoWeekLabel(today);
  const weeklyOut = await composeWeekly(weekKey, "bilingual-test");
  assert.ok(weeklyOut && weeklyOut.entries >= 1);
  const weeklyReport = await loadReport("weekly", weekKey);
  assert.ok(weeklyReport?.titleEn?.includes("Weekly"));
  assert.ok(weeklyReport?.overviewEn?.includes("Black Myth: Wukong"));
  assert.ok(weeklyReport?.sections?.some((s) => Boolean(s.labelEn)));

  // 5. Bilingual RSS: EN default, ?lang=zh, and /feed/zh*.xml
  for (const path of ["/feed.xml", "/feed/full.xml", "/feed/all.xml", "/feed/daily.xml", "/feed/weekly.xml"]) {
    const res = await app.inject({ method: "GET", url: path });
    assert.equal(res.statusCode, 200, path);
    assert.ok(res.body.includes("<language>en</language>"), `${path} should declare en language`);
    assert.ok(res.body.includes("Black Myth: Wukong") || res.body.includes("Weekly"), `${path} should include English content`);
  }

  for (const path of ["/feed.xml?lang=zh", "/feed/zh.xml", "/feed/zh/full.xml", "/feed/zh/all.xml", "/feed/zh/daily.xml", "/feed/zh/weekly.xml"]) {
    const res = await app.inject({ method: "GET", url: path });
    assert.equal(res.statusCode, 200, path);
    assert.ok(res.body.includes("<language>zh-CN</language>"), `${path} should declare zh-CN language`);
    assert.ok(res.body.includes("黑神话") || res.body.includes("周报"), `${path} should include Chinese content`);
  }
});

test("backfill-bilingual CLI: dry-run estimates cleanly without LLM calls, apply backfills Stage 1 + 2, and second apply is 100% idempotent", async () => {
  const past = new Date(Date.now() - 120_000);
  const old = new Date(Date.now() - 15 * 86_400_000);

  // Legacy Stage 1 selected Chinese article with missing EN columns
  const { articleId: legacySelId } = await upsertMaterial({
    sourceId: ZH_SOURCE,
    url: `https://gcores.com/legacy-sel-${T}`,
    title: `旧闻精选-${T}`,
    language: "zh",
    bodyText: `旧闻精选正文 ${T}`.repeat(20),
    bodyHtml: `<p>旧闻精选正文 ${T}</p>`,
    bodyStatus: "ok",
    via: "fetch",
    publishedAt: past,
    discoveredAt: past,
  });
  await sql`
    INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, reason_zh, score, selected)
    VALUES (${legacySelId}, 1, 'model', 'pass', 'industry', ${`旧闻精选标题-${T}`}, ${`旧闻精选摘要-${T}`}, ${`旧闻精选理由-${T}`}, 88, true)
  `;
  await sql`UPDATE articles SET grouping_status = 'complete' WHERE id = ${legacySelId}`;
  await publishArticle(legacySelId, { releasedAt: past });
  await sql`UPDATE publications SET title_en = NULL, summary_en = NULL, reason_en = NULL WHERE article_id = ${legacySelId}`;

  // Legacy Stage 2 non-selected pool Chinese article with missing EN columns
  const { articleId: legacyPoolId } = await upsertMaterial({
    sourceId: ZH_SOURCE,
    url: `https://gcores.com/legacy-pool-${T}`,
    title: `旧闻池子-${T}`,
    language: "zh",
    bodyText: `旧闻池子正文 ${T}`.repeat(20),
    bodyHtml: `<p>旧闻池子正文 ${T}</p>`,
    bodyStatus: "ok",
    via: "fetch",
    publishedAt: old,
    discoveredAt: old,
  });
  await sql`
    INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, score, selected)
    VALUES (${legacyPoolId}, 1, 'model', 'pass', 'industry', ${`旧闻池子标题-${T}`}, ${`旧闻池子摘要-${T}`}, 55, false)
  `;
  await sql`UPDATE articles SET grouping_status = 'complete' WHERE id = ${legacyPoolId}`;
  await publishArticle(legacyPoolId, { releasedAt: old });
  await sql`UPDATE publications SET title_en = NULL, summary_en = NULL WHERE article_id = ${legacyPoolId}`;

  // Legacy Story + Digest missing EN columns
  const legacyStoryPubId = randomUUID();
  const [legacyStory] = await sql<{ id: number }[]>`
    INSERT INTO stories (public_id, title, digest, latest, first_report_at, latest_at, version)
    VALUES (${legacyStoryPubId}, ${`旧事件标题-${T}`}, ${`旧事件摘要-${T}`}, ${`旧闻精选标题-${T}`}, ${past}, ${past}, 1)
    RETURNING id
  `;
  const [legacyFact] = await sql<{ id: number }[]>`
    INSERT INTO facts (public_id, story_id, title) VALUES (${`fact-${legacyStoryPubId}`}, ${legacyStory!.id}, ${`旧事实-${T}`}) RETURNING id
  `;
  await sql`INSERT INTO fact_articles (fact_id, article_id, role) VALUES (${legacyFact!.id}, ${legacySelId}, 'report')`;
  await sql`
    INSERT INTO story_digests (story_id, version, digest, latest, article_ids, inputs_hash)
    VALUES (${legacyStory!.id}, 1, ${`旧事件摘要-${T}`}, ${`旧闻精选标题-${T}`}, ARRAY[${legacySelId}], ${`hash-${T}`})
  `;
  await publishArticle(legacySelId, { releasedAt: past });
  await sql`UPDATE publications SET title_en = NULL, summary_en = NULL, reason_en = NULL WHERE article_id = ${legacySelId}`;

  // Legacy Daily + Weekly report missing EN fields
  const quietDate = "2098-01-02";
  await sql`
    INSERT INTO reports (kind, key, window_start, window_end, generated_at, content)
    VALUES (
      'daily', ${quietDate}, '2098-01-01T00:00:00Z', '2098-01-02T00:00:00Z', now(),
      ${sql.json({ date: quietDate, lead: { title: "今日无重大动态", leadParagraph: "昨日窗口平静" }, leadItemId: null, sections: [{ label: "行业要闻", items: [] }], flashes: [] } as never)}
    )
  `;
  const oldWeek = "2098-W01";
  await sql`
    INSERT INTO reports (kind, key, window_start, window_end, generated_at, content)
    VALUES (
      'weekly', ${oldWeek}, '2098-01-01T00:00:00Z', '2098-01-08T00:00:00Z', now(),
      ${sql.json({ kind: "weekly", title: `GAMESNEWS 周报 · ${oldWeek}`, overview: `旧周报概述-${T}`, themes: [{ heading: "行业要闻", summary: `旧章节简介-${T}`, storyRefs: [{ itemId: legacySelId, title: `旧闻精选标题-${T}` }] }], storyOrder: [legacySelId] } as never)}
    )
  `;

  // 1. Dry run MUST work with MODEL_CALLS_ENABLED=false and zero stub calls
  const hitsBeforeDryRun = stubCalls;
  const dryRes = await execFileAsync("node", [
    "scripts/backfill-bilingual.ts", "--stage", "all", "--dry-run", "--json", "--pool-limit", "50",
  ], {
    env: { ...process.env, MODEL_CALLS_ENABLED: "false" },
  });
  assert.equal(stubCalls, hitsBeforeDryRun, "--dry-run must never call LLM endpoints");
  const dryPlan = JSON.parse(dryRes.stdout);
  assert.ok(dryPlan.stage1.articlesNeedLlm >= 1);
  assert.ok(dryPlan.stage2.articlesNeedLlm >= 1);
  assert.ok(dryPlan.stage1.storiesNeedLlm >= 1);
  assert.ok(dryPlan.stage1.reportsDailyTotal >= 1);
  assert.ok(dryPlan.stage1.reportsPeriodicNeedLlm >= 1);
  assert.ok(dryPlan.total.estimatedInputTokens > 0);
  assert.ok(dryPlan.total.estimatedCostUsd >= 0);

  // 2. Apply Stage 1 + 2 via subprocess
  const applyRes = await execFileAsync("node", [
    "scripts/backfill-bilingual.ts", "--stage", "all", "--apply", "--json", "--concurrency", "2", "--rpm", "6000", "--model", "default",
  ], {
    env: { ...process.env, MODEL_CALLS_ENABLED: "true" },
  });
  const applyOut = JSON.parse(applyRes.stdout);
  assert.deepEqual(applyOut.errors, []);
  assert.ok(applyOut.articlesBackfilled >= 2);
  assert.ok(applyOut.storiesBackfilled >= 1);
  assert.ok(applyOut.reportsDailyHydrated >= 1);
  assert.ok(applyOut.reportsPeriodicBackfilled >= 1);

  const [selPub] = await sql<{ title_en: string | null; summary_en: string | null; reason_en: string | null; search_text: string }[]>`
    SELECT title_en, summary_en, reason_en, search_text FROM publications WHERE article_id = ${legacySelId}
  `;
  assert.ok(selPub?.title_en?.includes("Backfilled:"));
  assert.ok(selPub?.summary_en?.includes("Backfilled English summary"));
  assert.ok(selPub?.reason_en?.includes("Backfilled editorial rationale"));
  assert.ok(selPub?.search_text.includes("backfilled:"));

  const [poolPub] = await sql<{ title_en: string | null; summary_en: string | null }[]>`
    SELECT title_en, summary_en FROM publications WHERE article_id = ${legacyPoolId}
  `;
  assert.ok(poolPub?.title_en?.includes("Backfilled:"));
  assert.ok(poolPub?.summary_en?.includes("Backfilled English summary"));

  const [storyAfter] = await sql<{ title_en: string | null; digest_en: string | null; latest_en: string | null }[]>`
    SELECT title_en, digest_en, latest_en FROM stories WHERE id = ${legacyStory!.id}
  `;
  assert.ok(storyAfter?.title_en?.includes("Backfilled Story:"));
  assert.ok(storyAfter?.digest_en?.includes("Backfilled English story recap"));
  assert.ok(storyAfter?.latest_en?.includes("Backfilled:"));

  const [digestAfter] = await sql<{ digest_en: string | null; latest_en: string | null }[]>`
    SELECT digest_en, latest_en FROM story_digests WHERE story_id = ${legacyStory!.id} AND version = 1
  `;
  assert.ok(digestAfter?.digest_en?.includes("Backfilled English story recap"));
  assert.ok(digestAfter?.latest_en?.includes("Backfilled:"));

  const [quietAfter] = await sql<{ content: { lead?: { titleEn?: string; leadParagraphEn?: string }; sections?: Array<{ labelEn?: string }> } }[]>`
    SELECT content FROM reports WHERE kind = 'daily' AND key = ${quietDate}
  `;
  assert.ok(quietAfter?.content.lead?.titleEn);
  assert.ok(quietAfter?.content.lead?.leadParagraphEn);
  assert.ok(quietAfter?.content.sections?.[0]?.labelEn);

  const [weeklyAfter] = await sql<{ content: { titleEn?: string; overviewEn?: string; themes?: Array<{ headingEn?: string; summaryEn?: string }> } }[]>`
    SELECT content FROM reports WHERE kind = 'weekly' AND key = ${oldWeek}
  `;
  assert.ok(weeklyAfter?.content.titleEn?.includes("Weekly"));
  assert.ok(weeklyAfter?.content.overviewEn?.includes("Backfilled English overview"));
  assert.ok(weeklyAfter?.content.themes?.[0]?.headingEn);
  assert.ok(weeklyAfter?.content.themes?.[0]?.summaryEn?.includes("Backfilled English intro"));

  // 3. Re-running --apply must be 100% idempotent (0 LLM calls, 0 updates)
  const hitsBeforeSecond = stubCalls;
  const secondRes = await execFileAsync("node", [
    "scripts/backfill-bilingual.ts", "--stage", "all", "--apply", "--json", "--rpm", "6000", "--model", "default",
  ], {
    env: { ...process.env, MODEL_CALLS_ENABLED: "true" },
  });
  const secondOut = JSON.parse(secondRes.stdout);
  assert.equal(secondOut.llmCalls, 0);
  assert.equal(secondOut.articlesBackfilled, 0);
  assert.equal(secondOut.storiesBackfilled, 0);
  assert.equal(secondOut.reportsDailyHydrated, 0);
  assert.equal(secondOut.reportsPeriodicBackfilled, 0);
  assert.equal(stubCalls, hitsBeforeSecond);
});
