// Relevance rewrites must keep every term mandatory across direct/body fields, retain the
// title and whole-company boosts, deduplicate company/text matches, and preserve filters,
// release scope, literal LIKE characters, tie ordering and empty-page totals.
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@gamesnews/backend/db";
import { loadPool, publicMatchCondition, searchTerms } from "@gamesnews/backend/publication/pool";
import { isHardwareReport } from "@gamesnews/industry/discovery";
import { inSection, sectionOf } from "@gamesnews/industry/sections";

const T = `relevance-${tag()}`;
const now = new Date("2026-01-01T12:00:00Z");
const id = (suffix: string) => `${T}-${suffix}`;
const query = (q: string) => ({ channel: "all" as const, category: null, tag: null, tab: "relevance" as const, q, now });
after(closeDb);
before(async () => {
  await sql`INSERT INTO sources (id, name, kind, tier, site_fulltext) VALUES (${T}, ${T}, 'rss', 'T1', true)`;
});

async function add(suffix: string, direct: string, body: string, options: {
  title?: string; summary?: string; url?: string; age?: number; channel?: "news" | "x"; category?: "game-releases" | "game-updates" | "game-offers" | "platform-offers" | "industry" | "tip" | "opinion"; tags?: string[];
  visibility?: string; eligible?: boolean; future?: boolean; noSearchRow?: boolean;
} = {}) {
  const at = new Date(+now - (options.age ?? 60) * 1000);
  const articleUrl = options.url ?? `https://example.org/${id(suffix)}`;
  await sql`INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at)
    VALUES (${id(suffix)}, ${T}, ${id(suffix)}, ${articleUrl}, ${options.title ?? "neutral"}, ${at}, ${at})`;
  await sql`INSERT INTO publications (article_id, title, summary, source_id, channel, category, tags, url, discovered_at, timeline_at, sort_at,
    selected, eligible, visibility, visible_after, search_text, body_mode)
    VALUES (${id(suffix)}, ${options.title ?? "neutral"}, ${options.summary ?? null}, ${T}, ${options.channel ?? "news"}, ${options.category ?? "game-releases"}, ${options.tags ?? []},
      ${articleUrl}, ${at}, ${at}, ${at}, ${options.future ?? false}, ${options.eligible ?? true},
      ${options.visibility ?? "public"}, ${options.future ? new Date(+now + 60_000) : at}, ${direct}, ${body ? "full" : "summary"})`;
  if (!options.noSearchRow) await sql`INSERT INTO pool_search (article_id, direct, body) VALUES (${id(suffix)}, ${direct}, ${body})`;
}

test("short and multi-term relevance keep cross-field AND and deterministic score ties", async () => {
  await add("title", "zx qy", "zx qy", { title: "ZX QY", age: 100 });
  await add("cross-a", "zx", "qy", { age: 50 });
  await add("cross-z", "zx", "qy", { age: 50 });
  await add("body", "", "zx qy", { age: 1 });
  await add("partial", "zx", "zx", { age: 10 });
  await add("withdrawn", "zx qy", "zx qy", { visibility: "withdrawn" });
  await add("future", "zx qy", "zx qy", { future: true });
  await add("ineligible", "zx qy", "zx qy", { eligible: false });
  const multi = await loadPool(query("zx qy"));
  assert.deepEqual(multi.items.map(item => item.id), ["title", "cross-z", "cross-a", "body"].map(id));
  assert.equal(multi.total, 4);
  const single = await loadPool(query("zx"));
  assert.deepEqual(single.items.map(item => item.id), ["title", "partial", "cross-z", "cross-a", "body"].map(id));
  const beyond = await loadPool({ ...query("zx qy"), page: 2 });
  assert.deepEqual([beyond.items, beyond.total, beyond.pageCount], [[], 4, 1]);
});

test("company relevance retains tag-only candidates, boosts and unique totals", async () => {
  await add("company-both", "valve", "valve", { title: "Valve", tags: ["entity:valve"], age: 100 });
  await add("company-tag", "", "", { tags: ["entity:valve"], noSearchRow: true, age: 1 });
  await add("company-text", "valve qy", "valve", { title: "Valve", age: 60 });
  await add("company-low", "valve", "", { age: 1 });
  await add("company-withdrawn", "valve", "valve", { tags: ["entity:valve"], visibility: "withdrawn" });
  const company = await loadPool(query("Valve"));
  assert.deepEqual(company.items.map(item => item.id), ["company-both", "company-tag", "company-text", "company-low"].map(id));
  assert.equal(company.total, 4, "the text-and-tag candidate counts once");
  const multi = await loadPool(query("valve qy"));
  assert.deepEqual(multi.items.map(item => item.id), [id("company-text")], "only the whole company alias expands the candidates");
});

test("relevance retains combined filters and literal LIKE characters", async () => {
  await add("filtered", "uv", "uv", { channel: "x", category: "platform-offers", tags: [T] });
  await add("wrong-channel", "uv", "uv", { category: "platform-offers", tags: [T] });
  await add("wrong-category", "uv", "uv", { channel: "x", tags: [T] });
  await add("wrong-tag", "uv", "uv", { channel: "x", category: "platform-offers" });
  const filtered = await loadPool({ ...query("uv"), channel: "x", category: "platform-offers", tag: T });
  assert.deepEqual(filtered.items.map(item => item.id), [id("filtered")]);
  await add("literal", "qx%_\\z", "");
  await add("wildcard-lookalike", "qx-anything-z", "");
  assert.deepEqual((await loadPool(query("qx%_\\z"))).items.map(item => item.id), [id("literal")]);
});

test("hardware interest finds tagged and older title-matched reports without turning console releases into hardware", async () => {
  const titles = [
    "AMD 发布更新，修复显卡的 SSD 异常写入问题",
    "SteamOS 更新支持 ROG Xbox Ally X20",
    "厂商推出新设备",
    "新游戏登陆 PS5 和 Xbox",
    "MOD 创作大赛，冠军奖品为 RTX 5070",
    "ASUS ROG 发布电竞鼠标",
    "Digital Foundry 评测机械键盘",
    "Nintendo Life 评测 Switch 手柄：肩键表现糟糕",
    "《Minecraft》Switch 2 版更新加入鼠标操作",
    "GeForce NOW 新增游戏",
    "Steam Deck 游戏销量增长",
    "游戏首次登陆 Switch 2 游戏主机",
    "《艾尔登法环》登陆 Steam Deck",
    "《星露谷物语》Steam Deck 版销量增长",
  ];
  for (const [i, title] of titles.entries()) {
    await add(`hardware-${i}`, "zzhardware", "zzhardware", { title, tags: i === 2 ? ["游戏硬件"] : [] });
  }
  const found = await loadPool({ ...query("zzhardware"), tag: "游戏硬件" });
  const actual = found.items.filter(item => item.id.includes("hardware-")).map(item => item.id).sort();
  assert.deepEqual(actual, [0, 1, 2, 5, 6, 7].map(i => id(`hardware-${i}`)).sort());
  assert.deepEqual(titles.map((title, i) => isHardwareReport(title, i === 2 ? ["游戏硬件"] : [])), [true, true, true, false, false, true, true, true, false, false, false, false, false, false]);
});

test("one-level sections partition all editorial categories without overlap or entity drops", async () => {
  await add("section-indie-release", "zzsection", "zzsection", { title: "独立新作正式发售", category: "game-releases" });
  await add("section-aaa-release", "zzsection", "zzsection", { title: "《GTA 6》正式发售", tags: ["entity:rockstar"], category: "game-releases" });
  await add("section-update", "zzsection", "zzsection", { title: "《英雄联盟》14.23 版本更新", tags: ["电竞"], category: "game-updates" });
  await add("section-platform", "zzsection", "zzsection", { title: "ASUS ROG 发布 47 克电竞鼠标 ROG Harpe II Ace Mini", tags: ["电竞"], category: "platform-offers" });
  await add("section-industry", "zzsection", "zzsection", { title: "《英雄联盟》世界赛决赛落幕，T1 夺冠", tags: ["电竞"], category: "industry" });
  await add("section-opinion", "zzsection", "zzsection", { title: "Switch 2 实测体验与性能分析", category: "opinion" });
  await add("section-tip", "zzsection", "zzsection", { title: "Steam Deck 续航优化指南", category: "tip" });
  const ids = async (section: "releases" | "updates" | "platform" | "industry" | "reviews") =>
    (await loadPool({ ...query("zzsection"), section })).items.map((item) => item.id).sort();
  assert.deepEqual(await ids("releases"), [id("section-aaa-release"), id("section-indie-release")].sort());
  assert.deepEqual(await ids("updates"), [id("section-update")]);
  assert.deepEqual(await ids("platform"), [id("section-platform")]);
  assert.deepEqual(await ids("industry"), [id("section-industry")]);
  assert.deepEqual(await ids("reviews"), [id("section-opinion"), id("section-tip")].sort());
  // The JavaScript decision used by cards and the static snapshot agrees with the SQL filters.
  assert.equal(sectionOf({ category: "game-releases" }), "releases");
  assert.equal(sectionOf({ category: "game-updates" }), "updates");
  assert.equal(sectionOf({ category: "platform-offers" }), "platform");
  assert.equal(sectionOf({ category: "industry" }), "industry");
  assert.equal(sectionOf({ category: "opinion" }), "reviews");
  assert.equal(sectionOf({ category: "tip" }), "reviews");
  assert.equal(inSection("industry", { category: "platform-offers" }), false);
});

test("loadPool folds same-fact duplicate reports into one card with group counts across browse and search", async () => {
  const storyId = Number((await sql<{ id: number }[]>`INSERT INTO stories (public_id, title) VALUES (${randomUUID()}, 'Folded') RETURNING id`)[0]!.id);
  const factId = Number((await sql<{ id: number }[]>`INSERT INTO facts (public_id, story_id, title) VALUES (${`fold-fact-${T}`}, ${storyId}, 'Folded fact') RETURNING id`)[0]!.id);
  await add("fold-a", "zzfold shared", "zzfold", { title: "同一新闻报道 A", category: "game-releases", tags: ["zzfold-tag"] });
  await add("fold-b", "zzfold shared", "zzfold", { title: "同一新闻报道 B", category: "game-releases", tags: ["zzfold-tag"], age: 30 });
  await sql`INSERT INTO fact_articles (fact_id, article_id, role) VALUES (${factId}, ${id("fold-a")}, 'primary'), (${factId}, ${id("fold-b")}, 'report')`;
  await sql`UPDATE publications SET fact_id = ${factId}, selected = (article_id = ${id("fold-a")}), seat = (article_id = ${id("fold-a")}) WHERE article_id IN (${id("fold-a")}, ${id("fold-b")})`;

  const browsed = await loadPool({ channel: "all", category: null, tag: "zzfold-tag", now });
  assert.deepEqual(browsed.items.map((i) => i.id), [id("fold-a")]);
  assert.equal(browsed.total, 1);
  assert.equal(browsed.items[0]?.group?.reportCount, 2);

  const timeSearch = await loadPool({ channel: "all", category: null, tag: null, q: "zzfold", tab: "time", now });
  assert.deepEqual(timeSearch.items.map((i) => i.id), [id("fold-a")]);
  assert.equal(timeSearch.total, 1);
  assert.equal(timeSearch.items[0]?.group?.reportCount, 2);

  const relSearch = await loadPool(query("zzfold"));
  assert.deepEqual(relSearch.items.map((i) => i.id), [id("fold-a")]);
  assert.equal(relSearch.total, 1);
  assert.equal(relSearch.items[0]?.group?.reportCount, 2);
});

test("search terms split where Han meets a Latin word, not before digits", () => {
  assert.deepEqual(searchTerms("多模态RAG"), ["多模态", "rag"]);
  assert.deepEqual(searchTerms("claude code更新 gpt-5 deepseek v4"), ["claude", "code", "更新", "gpt-5", "deepseek", "v4"]);
  assert.deepEqual(searchTerms("v4版本"), ["v4", "版本"]);
  assert.deepEqual(searchTerms("10月"), ["10月"]);
});

test("public search needs a plain Latin term to start a word in the body", async () => {
  await add("kv-word", "", "a kv pipeline");
  await add("kv-han", "", "多模态kv系统");
  await add("kv-inside", "", "an mkv file");
  await add("kv-direct", "mkv", "");
  const found = async (q: string) => (await sql<{ article_id: string }[]>`
    SELECT p.article_id FROM publications p JOIN sources s ON s.id = p.source_id
    WHERE p.source_id = ${T} ${publicMatchCondition(searchTerms(q))}`)
    .map(r => r.article_id).sort();
  assert.deepEqual(await found("kv"), ["kv-direct", "kv-han", "kv-word"].map(id).sort());
});

test("equal relevance ranks a seated selected item, then the higher score, then the newest", async () => {
  await add("tie-new", "wq", "", { age: 1 });
  await add("tie-score", "wq", "", { age: 30 });
  await add("tie-selected", "wq", "", { age: 50 });
  await add("tie-unseated", "wq", "", { age: 40 });
  await sql`UPDATE publications SET score = 80 WHERE article_id = ${id("tie-score")}`;
  await sql`UPDATE publications SET selected = true, score = 10 WHERE article_id = ${id("tie-selected")}`;
  await sql`UPDATE publications SET selected = true, seat = false, score = 5 WHERE article_id = ${id("tie-unseated")}`;
  const result = await loadPool(query("wq"));
  assert.deepEqual(result.items.map(item => item.id), ["tie-selected", "tie-score", "tie-unseated", "tie-new"].map(id));
  assert.equal(result.total, 4);
});

test("offers section isolates promos and hardware tag excludes requirements, Verified and console-only peripherals", async () => {
  await add("scope-b2g1", "zzscope", "zzscope", { title: "Amazon 开启黑五买二送一游戏促销", category: "game-offers", tags: ["优惠", "PC"] });
  await add("scope-exodus", "zzscope", "zzscope", { title: "《Exodus》公布 PC 最低配置要求：需 RTX 2060 与 RTX 5080", category: "game-releases", tags: ["新作公布", "PC"] });
  await add("scope-verified", "zzscope", "zzscope", { title: "《空洞骑士》新增 Steam Deck Verified 认证", category: "game-updates", tags: ["游戏更新", "掌机"] });
  await add("scope-sw2-pad", "zzscope", "zzscope", { title: "任天堂 Switch 2 Pro 手柄降价至 71.99 美元", category: "platform-offers", tags: ["优惠", "游戏硬件"] });
  await add("scope-dual-pad", "zzscope", "支持 PC 端有线连接与蓝牙配对。", { title: "任天堂 Switch 2 Pro 手柄固件更新", summary: "支持 PC 端有线连接与蓝牙配对。", category: "platform-offers", tags: ["平台动态", "游戏硬件"] });
  await add("scope-mini-ai", "zzscope", "zzscope", { title: "零刻发布新款迷你 AI 主机", category: "platform-offers", tags: ["平台动态", "游戏硬件"] });
  await add("scope-rtx5090", "zzscope", "zzscope", { title: "GeForce RTX 5090 显卡正式发布", category: "platform-offers", tags: ["平台动态", "游戏硬件"] });

  const by = async (opts: { section?: "offers" | "platform"; tag?: string }) =>
    (await loadPool({ ...query("zzscope"), ...opts })).items.map((item) => item.id).sort();

  assert.deepEqual(await by({ section: "offers" }), [id("scope-b2g1")]);
  assert.deepEqual(
    await by({ tag: "游戏硬件" }),
    [id("scope-dual-pad"), id("scope-mini-ai"), id("scope-rtx5090"), id("scope-sw2-pad")].sort(),
  );
});
