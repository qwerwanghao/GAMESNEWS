// Names in the site's own text (a summary, an event's overview, a report's paragraphs) link to the page
// about them: a game's page, a company's topic. Only the first mention on a page links, a longer name
// wins over a name inside it, and a Latin name must stand as a whole word.
import assert from "node:assert/strict";
import { test } from "node:test";
import { linkMentions, mentionedTargets, withoutSharedNames, type MentionRun, type MentionTarget } from "@gamesnews/contracts/mentions";

const targets: MentionTarget[] = [
  { href: "/topics/switch", names: ["Nintendo Switch 2"] },
  { href: "/topics/nintendo", names: ["Nintendo", "任天堂"] },
  { href: "/topics/ps5-pro", names: ["PlayStation 5 Pro"] },
  { href: "/topics/capcom", names: ["Capcom", "卡普空"] },
  { href: "/topics/re9", names: ["Resident Evil 9"] },
  { href: "/topics/sf6", names: ["Street Fighter 6"] },
  { href: "/topics/elden-ring", names: ["Elden Ring"] },
  { href: "/topics/ea", names: ["EA", "艺电"] },
  { href: "/topics/nvidia", names: ["英伟达"] },
  { href: "/topics/gta", names: ["GTA 6"] },
];

/** The linked runs of each text as "[name→href]" between plain strings. */
const show = (runs: MentionRun[][]) => runs.map((r) => r.map((x) => (typeof x === "string" ? x : `[${x.text}→${x.href}]`)).join(""));

test("the longest name wins, and only the first mention of each page links", () => {
  assert.deepEqual(show(linkMentions(["任天堂发布 Nintendo Switch 2，Nintendo 用户可以直接用。", "Nintendo Switch 2 比 PlayStation 5 Pro 便宜。"], targets)), [
    "[任天堂→/topics/nintendo]发布 [Nintendo Switch 2→/topics/switch]，Nintendo 用户可以直接用。",
    "Nintendo Switch 2 比 [PlayStation 5 Pro→/topics/ps5-pro] 便宜。",
  ]);
});

test("a Latin name stands as a whole word; a Chinese one needs no boundary", () => {
  assert.deepEqual(show(linkMentions(["GTA 6.5 和 GTA 6-mini 不是 EAs 里的 EA，Resident Evil 9.1 也不是。卡普空发布新卡。"], targets)), [
    "GTA 6.5 和 GTA 6-mini 不是 EAs 里的 [EA→/topics/ea]，Resident Evil 9.1 也不是。[卡普空→/topics/capcom]发布新卡。",
  ]);
});

test("a name followed by a Latin word is the start of a longer name and does not link", () => {
  assert.deepEqual(show(linkMentions(["Capcom Co 和 Nintendo Switch 2 Lite 发布，Nintendo Switch 2 和 Capcom 都在"], targets)), [
    "Capcom Co 和 Nintendo Switch 2 Lite 发布，[Nintendo Switch 2→/topics/switch] 和 [Capcom→/topics/capcom] 都在",
  ]);
  // Also when a Latin name follows directly: "卡普空GP" is held the same way.
  assert.deepEqual(show(linkMentions(["卡普空 GTA 6 合作，卡普空GP"], targets)), ["卡普空 [GTA 6→/topics/gta] 合作，卡普空GP"]);
  // A shorter name inside the longer one is part of it too, and its page still links at its next mention.
  const tencent = [{ href: "/topics/tencent", names: ["腾讯游戏", "腾讯"] }, { href: "/topics/valorant", names: ["Valorant"] }];
  assert.deepEqual(show(linkMentions(["腾讯游戏 Valorant 联动，腾讯 Valorant 上线，腾讯游戏说"], tencent)), [
    "腾讯游戏 [Valorant→/topics/valorant] 联动，腾讯 Valorant 上线，[腾讯游戏→/topics/tencent]说",
  ]);
});

test("spaces and hyphens inside a name may differ from how the text writes it", () => {
  assert.deepEqual(show(linkMentions(["PlayStation-5-Pro 对比 Resident Evil 9 和 STREET-FIGHTER-6"], targets)), [
    "[PlayStation-5-Pro→/topics/ps5-pro] 对比 [Resident Evil 9→/topics/re9] 和 [STREET-FIGHTER-6→/topics/sf6]",
  ]);
});

test("a name without a version number must match its case exactly", () => {
  assert.deepEqual(show(linkMentions(["play elden ring；Elden Ring 上线"], targets)), ["play elden ring；[Elden Ring→/topics/elden-ring] 上线"]);
});

test("a text links at most `perText` names; a name it has no room for links at its next mention", () => {
  assert.deepEqual(show(linkMentions(["任天堂、Capcom、EA 和英伟达", "任天堂 和英伟达"], targets, 2)), [
    "[任天堂→/topics/nintendo]、[Capcom→/topics/capcom]、EA 和英伟达",
    "任天堂 和[英伟达→/topics/nvidia]",
  ]);
});

test("an address in the text is one link, short as X shows it, and no name inside it links", () => {
  const withItch = [...targets, { href: "/topics/itch", names: ["itch.io"] }];
  assert.deepEqual(show(linkMentions(["过去 6 个月，https://itch.io 的销量增长 20 倍，itch.io 领先。", "见 https://www.capcom.com/research/components-of-agent-memory。"], withItch)), [
    "过去 6 个月，[itch.io→https://itch.io] 的销量增长 20 倍，[itch.io→/topics/itch] 领先。",
    "见 [capcom.com/research/component…→https://www.capcom.com/research/components-of-agent-memory]。",
  ]);
});

test("missing texts keep their place", () => {
  assert.deepEqual(show(linkMentions([null, "任天堂", undefined], targets)), ["", "[任天堂→/topics/nintendo]", ""]);
});

test("a name two pages claim links to neither, but a shorter name inside it does not link there either", () => {
  const shared = withoutSharedNames([
    { href: "/topics/mh", names: ["Monster Hunter", "Monster Hunter Wilds 2"] },
    { href: "/topics/capcom", names: ["Capcom", "monster hunter"] },
  ]);
  assert.deepEqual(shared, [
    { href: "/topics/mh", names: ["Monster Hunter Wilds 2"] },
    { href: "/topics/capcom", names: ["Capcom"] },
    { href: null, names: ["Monster Hunter", "monster hunter"] },
  ]);
  const tencent = withoutSharedNames([{ href: "/a", names: ["腾讯游戏"] }, { href: "/b", names: ["腾讯游戏"] }, { href: "/c", names: ["腾讯"] }]);
  assert.deepEqual(show(linkMentions(["腾讯游戏发布，腾讯说"], tencent)), ["腾讯游戏发布，[腾讯→/c]说"]);
});

test("a page is sent only the targets its texts name, with the names it found", () => {
  assert.deepEqual(mentionedTargets(["Nintendo Switch 2 发布，任天堂 说"], targets), [
    { href: "/topics/switch", names: ["Nintendo Switch 2"] },
    { href: "/topics/nintendo", names: ["任天堂"] },
  ]);
});

// The api sends a page only the targets its texts name (mentionedTargets); the page links with those.
// A name that holds its place without linking ("腾讯游戏" before an English name) must reach the page too,
// or the page links the shorter name inside it.
test("a page linking with the targets sent for it links exactly as with the whole list", () => {
  const all = [...targets, { href: "/topics/tencent", names: ["腾讯游戏", "腾讯"] }, { href: "/topics/valorant", names: ["Valorant"] }];
  const pages = [
    ["腾讯游戏 Valorant 联动，腾讯说"],
    ["腾讯 Valorant 上线", "腾讯游戏说 Capcom Co 和 Nintendo Switch 2 Lite 发布，Nintendo Switch 2 和 Capcom 都在"],
    ["GTA 6.5 和 GTA 6-mini 不是 EAs 里的 EA，Resident Evil 9.1 也不是。"],
  ];
  for (const texts of pages) assert.deepEqual(show(linkMentions(texts, mentionedTargets(texts, all))), show(linkMentions(texts, all)), texts[0]);
  assert.deepEqual(show(linkMentions(pages[0], mentionedTargets(pages[0], all))), ["腾讯游戏 [Valorant→/topics/valorant] 联动，[腾讯→/topics/tencent]说"]);
});
