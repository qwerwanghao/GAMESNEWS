// Relevance rewrites must keep every term mandatory across direct/body fields, retain the
// title and whole-company boosts, deduplicate company/text matches, and preserve filters,
// release scope, literal LIKE characters, tie ordering and empty-page totals.
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { loadPool, publicMatchCondition, searchTerms } from "@aihot/backend/publication/pool";
import { isHardwareReport } from "@aihot/industry/discovery";
import { inPlatform, platformKeysOf, type PlatformKey } from "@aihot/industry/platforms";
import { inSection, sectionOf } from "@aihot/industry/sections";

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

test("platform filters match store tags and titles, and a group is the union of its children", async () => {
  await add("platform-steam", "zzplatform", "zzplatform", { title: "Steam 新品节下周开始", tags: ["Steam"] });
  await add("platform-epic", "zzplatform", "zzplatform", { title: "Epic Games Store 本周免费游戏", tags: [] });
  await add("platform-ps", "zzplatform", "zzplatform", { title: "PlayStation 公布新一期 State of Play", tags: ["PlayStation"] });
  await add("platform-apple", "zzplatform", "zzplatform", { title: "App Store 本周游戏推荐", tags: [], url: "https://apps.apple.com/app/id1" });
  await add("platform-quest", "zzplatform", "zzplatform", { title: "Meta Quest 3 新游发售", tags: ["Meta Quest"] });
  await add("platform-psvr2", "zzplatform", "zzplatform", { title: "PS VR2 新增独占大作", tags: [] });
  await add("platform-steamvr", "zzplatform", "zzplatform", { title: "SteamVR 2.19 更新发布", tags: [] });
  await add("platform-pico", "zzplatform", "zzplatform", { title: "PICO 4 商店新增游戏", tags: [] });
  await add("platform-uploadvr", "zzplatform", "zzplatform", { title: "Immersive Series Trailer", tags: [], url: "https://www.uploadvr.com/immersive-series/" });
  await add("platform-dragon-quest", "zzplatform", "zzplatform", { title: "Dragon Quest XII 最新情报", tags: [] });
  await add("platform-pico8", "zzplatform", "zzplatform", { title: "PICO-8 与 PICO PARK 联机更新", tags: [] });
  await add("platform-vrr", "zzplatform", "zzplatform", { title: "显示器 VRR 与显存 VRAM 实测", category: "platform-offers", tags: [] });
  await add("platform-hw-case", "zzplatform", "zzplatform", { title: "NZXT S5 RGB Deluxe 机壳 12 月 1 日在台上市，强调全景视野与 GPU 散热", category: "platform-offers", tags: [] });
  await add("platform-hw-laptop", "zzplatform", "zzplatform", { title: "TUXEDO 发布 InfinityBook Pro 15 Gen11 Linux 轻薄本，搭载 Ryzen AI 9 HX 470", category: "platform-offers", tags: [] });
  await add("platform-hw-ps5-fw", "zzplatform", "zzplatform", { title: "索尼发布PS5 14.23固件更新，游玩《GTA6》前必须安装", category: "platform-offers", tags: [] });
  await add("platform-ind-tga", "zzplatform", "zzplatform", { title: "TGA 2026 玩家之声投票开启", tags: ["电竞"] });
  await add("platform-ind-pgc", "zzplatform", "zzplatform", { title: "《绝地求生》PGC 2026 世界冠军赛开战", tags: ["电竞"] });
  await add("platform-ind-tech-wine", "zzplatform", "zzplatform", { title: "Wine 11.23 发布，新增 ARM64 macOS 支持并升级 vkd3d 2.2", tags: ["行业动态"] });
  await add("platform-hw-monitor-eizo", "zzplatform", "zzplatform", { title: "Samsung Display 向 EIZO 供应 31.5 英寸 QD-OLED 面板，用于 ColorEdge CG3200X 专业显示器", category: "platform-offers", tags: ["行业动态", "游戏硬件"] });
  const ids = async (platform: PlatformKey) =>
    (await loadPool({ ...query("zzplatform"), platform })).items.map((item) => item.id).sort();
  assert.deepEqual(await ids("steam"), [id("platform-steam"), id("platform-steamvr")].sort());
  assert.deepEqual(await ids("epic"), [id("platform-epic")]);
  assert.deepEqual(await ids("pc"), [id("platform-epic"), id("platform-steam"), id("platform-steamvr")].sort());
  assert.deepEqual(await ids("playstation"), [id("platform-hw-ps5-fw"), id("platform-ps")].sort());
  assert.deepEqual(await ids("console"), [id("platform-hw-ps5-fw"), id("platform-ps")].sort());
  assert.deepEqual(await ids("apple-store"), [id("platform-apple")]);
  assert.deepEqual(await ids("mobile"), [id("platform-apple")]);
  assert.deepEqual(await ids("meta-quest"), [id("platform-quest")]);
  assert.deepEqual(await ids("ps-vr2"), [id("platform-psvr2")]);
  assert.deepEqual(await ids("steamvr"), [id("platform-steamvr")]);
  assert.deepEqual(await ids("pico"), [id("platform-pico")]);
  assert.deepEqual(await ids("vr"), [id("platform-pico"), id("platform-psvr2"), id("platform-quest"), id("platform-steamvr"), id("platform-uploadvr")].sort());
  assert.equal(inPlatform("vr", { title: "Dragon Quest XII 最新情报", tags: [] }), false);
  assert.equal(inPlatform("vr", { title: "PICO-8 与 PICO PARK 联机更新", tags: [] }), false);
  assert.equal(inPlatform("vr", { title: "显示器 VRR 与显存 VRAM 实测", tags: [] }), false);
  assert.deepEqual(platformKeysOf({ title: "App Store 本周推荐", tags: [], url: "https://apps.apple.com/app/id1" }).sort(), ["apple-store", "mobile"]);
  assert.equal(inPlatform("hw-gpu", { title: "GeForce RTX 5090 显卡发布", tags: [] }), true);
  assert.equal(inPlatform("hw-fan", { title: "Thermaltake 机箱风扇发布", tags: [] }), true);
  assert.equal(inPlatform("hw-case", { title: "Thermaltake 机箱风扇发布", tags: [] }), false);
  assert.deepEqual(await ids("hw-case"), [id("platform-hw-case")]);
  assert.deepEqual(await ids("hw-gpu"), [id("platform-vrr")]);
  assert.deepEqual(await ids("hw-cooler"), []);
  assert.deepEqual(await ids("hw-laptop"), [id("platform-hw-laptop")]);
  assert.deepEqual(await ids("hw-cpu"), []);
  assert.deepEqual(await ids("hw-console"), [id("platform-hw-ps5-fw")]);
  assert.deepEqual(await ids("ind-events"), [id("platform-ind-tga"), id("platform-ps"), id("platform-steam")].sort());
  assert.deepEqual(await ids("ind-esports"), [id("platform-ind-pgc")]);
  assert.deepEqual(await ids("ind-tech"), [id("platform-hw-laptop"), id("platform-ind-tech-wine")].sort());
  assert.deepEqual(await ids("hw-monitor"), [id("platform-hw-monitor-eizo"), id("platform-vrr")].sort());
});

test("section and platform SQL filters exclude monitor panel news from ind-tech and route it to hw-monitor once hardware-categorized", async () => {
  await add("mon-eizo", "zzmonreg", "zzmonreg", {
    title: "Samsung Display 向 EIZO 供应 31.5 英寸 QD-OLED 面板，用于 ColorEdge CG3200X 专业显示器",
    category: "industry",
    tags: ["行业动态", "游戏硬件"],
    url: "https://www.techpowerup.com/355363/samsung-display-to-supply-qd-oled-panels-to-eizo",
  });
  await add("mon-wine", "zzmonreg", "zzmonreg", {
    title: "Wine 11.23 发布，新增 ARM64 macOS 支持并升级 vkd3d 2.2",
    category: "industry",
    tags: ["行业动态", "PC"],
  });
  const browse = async (section: "industry" | "platform", platform: PlatformKey) =>
    (await loadPool({ ...query("zzmonreg"), section, platform })).items.map((item) => item.id).sort();

  assert.deepEqual(await browse("industry", "ind-tech"), [id("mon-wine")]);
  assert.deepEqual(await browse("platform", "hw-monitor"), []);

  await sql`UPDATE publications SET category = 'platform-offers', tags = ${["平台动态", "游戏硬件"]}::text[] WHERE article_id = ${id("mon-eizo")}`;
  assert.deepEqual(await browse("platform", "hw-monitor"), [id("mon-eizo")]);
  assert.deepEqual(await browse("industry", "ind-tech"), [id("mon-wine")]);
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

test("offers section isolates promos while hw-* and hardware tag exclude requirements, Verified and console-only peripherals", async () => {
  await add("scope-b2g1", "zzscope", "zzscope", { title: "Amazon 开启黑五买二送一游戏促销", category: "game-offers", tags: ["优惠", "PC"] });
  await add("scope-exodus", "zzscope", "zzscope", { title: "《Exodus》公布 PC 最低配置要求：需 RTX 2060 与 RTX 5080", category: "game-releases", tags: ["新作公布", "PC"] });
  await add("scope-verified", "zzscope", "zzscope", { title: "《空洞骑士》新增 Steam Deck Verified 认证", category: "game-updates", tags: ["游戏更新", "掌机"] });
  await add("scope-sw2-pad", "zzscope", "zzscope", { title: "任天堂 Switch 2 Pro 手柄降价至 71.99 美元", category: "platform-offers", tags: ["优惠", "游戏硬件"] });
  await add("scope-dual-pad", "zzscope", "支持 PC 端有线连接与蓝牙配对。", { title: "任天堂 Switch 2 Pro 手柄固件更新", summary: "支持 PC 端有线连接与蓝牙配对。", category: "platform-offers", tags: ["平台动态", "游戏硬件"] });
  await add("scope-mini-ai", "zzscope", "zzscope", { title: "零刻发布新款迷你 AI 主机", category: "platform-offers", tags: ["平台动态", "游戏硬件"] });
  await add("scope-rtx5090", "zzscope", "zzscope", { title: "GeForce RTX 5090 显卡正式发布", category: "platform-offers", tags: ["平台动态", "游戏硬件"] });

  const by = async (opts: { section?: "offers" | "platform"; platform?: PlatformKey; tag?: string }) =>
    (await loadPool({ ...query("zzscope"), ...opts })).items.map((item) => item.id).sort();

  assert.deepEqual(await by({ section: "offers" }), [id("scope-b2g1")]);
  assert.deepEqual(await by({ platform: "hw-pc-other" }), []);
  assert.deepEqual(await by({ platform: "hw-gpu" }), [id("scope-rtx5090")]);
  assert.deepEqual(await by({ platform: "hw-controller" }), [id("scope-dual-pad")]);
  assert.deepEqual(await by({ platform: "hw-switch2" }), [id("scope-dual-pad"), id("scope-sw2-pad")].sort());
  assert.deepEqual(await by({ platform: "hw-desktop" }), [id("scope-mini-ai")]);
  assert.deepEqual(await by({ platform: "hw-console-other" }), []);
  assert.deepEqual(
    await by({ tag: "游戏硬件" }),
    [id("scope-dual-pad"), id("scope-mini-ai"), id("scope-rtx5090"), id("scope-sw2-pad")].sort(),
  );
});

test("PostgreSQL platformCondition matches JS platformKeysOf for PC rescue and negation rules", async () => {
  const cases = [
    { key: "pcneg-pad-media", title: "PC Gamer 实测 Switch 2 Pro 手柄", summary: "仅适用于 Nintendo Switch 2。" },
    { key: "pcneg-pad-no-pc", title: "任天堂 Switch 2 Pro 手柄明确不支持 PC", summary: "官方确认只兼容 Switch 2。" },
    { key: "pcneg-pad-deck", title: "Steam Deck 专用手柄发布", summary: "适用于 Steam Deck。" },
    { key: "pcneg-sd-media", title: "PC Gamer 实测 Switch 2 MicroSD Express 存储卡", summary: "仅适用于 Nintendo Switch 2。" },
    { key: "pcneg-sd-no-pc", title: "任天堂 Switch 2 MicroSD Express 存储卡明确不支持 PC", summary: "官方确认只兼容 Switch 2。" },
    { key: "pcneg-sd-deck", title: "Steam Deck 专用 MicroSD 存储卡发布", summary: "适用于 Steam Deck。" },
    { key: "pcneg-pad-sum", title: "任天堂 Switch 2 Pro 手柄固件更新", summary: "官方确认仅支持主机，不再支持 PC 连接。" },
    { key: "pcpos-pad-title", title: "8BitDo Ultimate 2 手柄发布：支持 PC 与 Switch 2 双平台", summary: "附带 2.4G 接收器。" },
    { key: "pcpos-pad-sum", title: "任天堂 Switch 2 Pro 手柄固件更新", summary: "本次更新新增支持 PC 端有线与蓝牙连接。" },
    { key: "pcpos-sd-title", title: "三星 990 EVO Plus 固态硬盘评测：支持 PC 与 PS5 双平台", summary: "读写速度实测。" },
    { key: "pcpos-sd-sum", title: "三星 P9 MicroSD Express 存储卡发布：适配 Switch 2", summary: "同时支持 PC 读卡器高速传输。" },
  ];
  for (const c of cases) {
    await add(c.key, "zzpcrescue", c.summary, {
      title: c.title,
      summary: c.summary,
      category: "platform-offers",
      tags: ["游戏硬件"],
    });
  }

  for (const platform of ["hw-controller", "hw-storage", "hw-pc", "hw-switch2", "hw-steam-deck"] as const) {
    const sqlIds = (await loadPool({ ...query("zzpcrescue"), platform })).items.map((item) => item.id).sort();
    const jsIds = cases
      .filter((c) => inPlatform(platform, { title: c.title, summary: c.summary, category: "platform-offers", tags: ["游戏硬件"] }))
      .map((c) => id(c.key))
      .sort();
    assert.deepEqual(sqlIds, jsIds, `SQL vs JS mismatch for ${platform}`);
  }

  assert.deepEqual(
    (await loadPool({ ...query("zzpcrescue"), platform: "hw-controller" })).items.map((i) => i.id).sort(),
    [id("pcpos-pad-sum"), id("pcpos-pad-title")].sort(),
  );
  assert.deepEqual(
    (await loadPool({ ...query("zzpcrescue"), platform: "hw-storage" })).items.map((i) => i.id).sort(),
    [id("pcpos-sd-sum"), id("pcpos-sd-title")].sort(),
  );
  assert.deepEqual(
    (await loadPool({ ...query("zzpcrescue"), platform: "hw-pc" })).items.map((i) => i.id).sort(),
    [id("pcpos-pad-sum"), id("pcpos-pad-title"), id("pcpos-sd-sum"), id("pcpos-sd-title")].sort(),
  );
});
