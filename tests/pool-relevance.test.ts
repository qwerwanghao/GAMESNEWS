// Relevance rewrites must keep every term mandatory across direct/body fields, retain the
// title and whole-company boosts, deduplicate company/text matches, and preserve filters,
// release scope, literal LIKE characters, tie ordering and empty-page totals.
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@gamesnews/backend/db";
import { loadPool, publicMatchCondition, searchTerms } from "@gamesnews/backend/publication/pool";

const T = `relevance-${tag()}`;
const OFFICIAL_T = `${T}-official`;
const MEDIA_T = `${T}-media`;
const now = new Date("2026-01-01T12:00:00Z");
const id = (suffix: string) => `${T}-${suffix}`;
const query = (q: string) => ({ channel: "all" as const, category: null, tag: null, tab: "relevance" as const, q, now });
after(closeDb);
before(async () => {
  await sql`INSERT INTO sources (id, name, kind, tier, site_fulltext, first_party) VALUES
    (${T}, ${T}, 'rss', 'T1', true, false),
    (${OFFICIAL_T}, ${OFFICIAL_T}, 'rss', 'T1', true, true),
    (${MEDIA_T}, ${MEDIA_T}, 'rss', 'T2', true, false)`;
});

async function add(suffix: string, direct: string, body: string, options: {
  title?: string; summary?: string; url?: string; age?: number; channel?: "news" | "x";
  category?: "releases" | "updates" | "deals" | "hardware" | "industry" | "reviews"; tags?: string[];
  sourceId?: string; visibility?: string; eligible?: boolean; future?: boolean; noSearchRow?: boolean;
} = {}) {
  const at = new Date(+now - (options.age ?? 60) * 1000);
  const articleUrl = options.url ?? `https://example.org/${id(suffix)}`;
  const sourceId = options.sourceId ?? T;
  await sql`INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at)
    VALUES (${id(suffix)}, ${sourceId}, ${id(suffix)}, ${articleUrl}, ${options.title ?? "neutral"}, ${at}, ${at})`;
  await sql`INSERT INTO publications (article_id, title, summary, source_id, channel, category, tags, url, discovered_at, timeline_at, sort_at,
    selected, eligible, visibility, visible_after, search_text, body_mode)
    VALUES (${id(suffix)}, ${options.title ?? "neutral"}, ${options.summary ?? null}, ${sourceId}, ${options.channel ?? "news"}, ${options.category ?? "releases"}, ${options.tags ?? []},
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
  await add("filtered", "uv", "uv", { channel: "x", category: "hardware", tags: [T] });
  await add("wrong-channel", "uv", "uv", { category: "hardware", tags: [T] });
  await add("wrong-category", "uv", "uv", { channel: "x", tags: [T] });
  await add("wrong-tag", "uv", "uv", { channel: "x", category: "hardware" });
  const filtered = await loadPool({ ...query("uv"), channel: "x", category: "hardware", tag: T });
  assert.deepEqual(filtered.items.map(item => item.id), [id("filtered")]);
  await add("literal", "qx%_\\z", "");
  await add("wildcard-lookalike", "qx-anything-z", "");
  assert.deepEqual((await loadPool(query("qx%_\\z"))).items.map(item => item.id), [id("literal")]);
});

test("unified 6 categories partition all editorial items without overlap", async () => {
  await add("cat-indie-release", "zzsection", "zzsection", { title: "独立新作正式发售", category: "releases", tags: ["游戏发售", "独立游戏"] });
  await add("cat-aaa-release", "zzsection", "zzsection", { title: "《GTA 6》正式发售", tags: ["游戏发售", "Rockstar Games"], category: "releases" });
  await add("cat-update", "zzsection", "zzsection", { title: "《英雄联盟》14.23 版本更新", tags: ["版本更新"], category: "updates" });
  await add("cat-deals", "zzsection", "zzsection", { title: "Amazon 开启黑五买二送一游戏促销", tags: ["折扣促销", "PC"], category: "deals" });
  await add("cat-hardware", "zzsection", "zzsection", { title: "ASUS ROG 发布 47 克电竞鼠标 ROG Harpe II Ace Mini", tags: ["硬件新品", "PC"], category: "hardware" });
  await add("cat-industry", "zzsection", "zzsection", { title: "《英雄联盟》世界赛决赛落幕，T1 夺冠", tags: ["电竞赛事", "拳头游戏"], category: "industry" });
  await add("cat-review", "zzsection", "zzsection", { title: "Switch 2 实测体验与性能分析", tags: ["评测实测", "任天堂"], category: "reviews" });
  await add("cat-guide", "zzsection", "zzsection", { title: "Steam Deck 续航优化指南", tags: ["实用攻略", "掌机"], category: "reviews" });
  const ids = async (category: "releases" | "updates" | "deals" | "hardware" | "industry" | "reviews") =>
    (await loadPool({ ...query("zzsection"), category })).items.map((item) => item.id).sort();
  assert.deepEqual(await ids("releases"), [id("cat-aaa-release"), id("cat-indie-release")].sort());
  assert.deepEqual(await ids("updates"), [id("cat-update")]);
  assert.deepEqual(await ids("deals"), [id("cat-deals")]);
  assert.deepEqual(await ids("hardware"), [id("cat-hardware")]);
  assert.deepEqual(await ids("industry"), [id("cat-industry")]);
  assert.deepEqual(await ids("reviews"), [id("cat-guide"), id("cat-review")].sort());
});

test("loadPool folds same-fact duplicate reports into one card with group counts across browse and search", async () => {
  const storyId = Number((await sql<{ id: number }[]>`INSERT INTO stories (public_id, title) VALUES (${randomUUID()}, 'Folded') RETURNING id`)[0]!.id);
  const factId = Number((await sql<{ id: number }[]>`INSERT INTO facts (public_id, story_id, title) VALUES (${`fold-fact-${T}`}, ${storyId}, 'Folded fact') RETURNING id`)[0]!.id);
  await add("fold-a", "zzfold shared", "zzfold", { title: "同一新闻报道 A", category: "releases", tags: ["zzfold-tag"] });
  await add("fold-b", "zzfold shared", "zzfold", { title: "同一新闻报道 B", category: "releases", tags: ["zzfold-tag"], age: 30 });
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

test("channel=firstParty composes cleanly with any category filter", async () => {
  await add("comp-official-hw", "zzcompose", "zzcompose", { title: "SteamOS 系统固件更新", category: "hardware", tags: ["系统与驱动", "Steam"], sourceId: OFFICIAL_T });
  await add("comp-media-hw", "zzcompose", "zzcompose", { title: "RTX 5090 显卡发布", category: "hardware", tags: ["硬件新品", "NVIDIA"], sourceId: MEDIA_T });
  await add("comp-official-deals", "zzcompose", "zzcompose", { title: "Epic 喜加一限免公告", category: "deals", tags: ["限时免费", "Epic Games"], sourceId: OFFICIAL_T });
  await add("comp-media-deals", "zzcompose", "zzcompose", { title: "Amazon 黑五买二送一促销", category: "deals", tags: ["折扣促销", "PC"], sourceId: MEDIA_T });

  const by = async (opts: { channel?: "all" | "firstParty"; category?: "hardware" | "deals" | null }) =>
    (await loadPool({ ...query("zzcompose"), ...opts })).items.map((item) => item.id).sort();

  assert.deepEqual(await by({ channel: "all", category: "hardware" }), [id("comp-media-hw"), id("comp-official-hw")].sort());
  assert.deepEqual(await by({ channel: "firstParty", category: "hardware" }), [id("comp-official-hw")]);
  assert.deepEqual(await by({ channel: "firstParty", category: "deals" }), [id("comp-official-deals")]);
  assert.deepEqual(await by({ channel: "firstParty", category: null }), [id("comp-official-deals"), id("comp-official-hw")].sort());
});
