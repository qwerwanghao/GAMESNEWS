// 全部动态的一级标签。规则先于模型标签：硬件优先于电竞，推荐优先于评测/攻略，避免同一条资讯
// 因为模型标了一个“电竞”就落到赛事里。SQL（后端筛选）与 JavaScript（静态导出、搜索索引、卡片）
// 都从这里读同一套词表和优先级。
import { HARDWARE_EXCLUDE_PATTERN, HARDWARE_TITLE_PATTERN } from "./discovery.ts";

const PICKS_TITLE_PATTERN = "推荐|盘点|必玩|值得玩|值得一玩|游戏清单|合集|有哪些|TOP\\s?\\d+|Top\\s?\\d+|最佳.{0,8}游戏|入门.{0,6}游戏";
const PICKS_EXCLUDE_PATTERN = "推荐配置|配置推荐|推荐理由|推荐信";
// 赛事、战队、选手和赛事运营；游戏补丁与本体的发售仍归更新/新作。
const ESPORTS_TITLE_PATTERN = "赛事|战队|选手|联赛|杯赛|锦标赛|决赛|半决赛|小组赛|季后赛|世界赛|LPL|LCK|KPL|LEC|LCS|MSI|电竞|eSports|Valorant Champions";
const GAME_CATEGORIES = ["game-releases", "game-updates", "tip", "opinion"] as const;

export interface SectionRule {
  key: string;
  /** Tab label: short enough for one row. */
  label: string;
  /** Page heading and description: the full name. */
  title: string;
  blurb: string;
  /** Any of these tags matches. */
  tags?: readonly string[];
  /** Any of these editorial categories matches. */
  categories?: readonly string[];
  /** Never matches these categories (applied with the section's other conditions). */
  excludeCategories?: readonly string[];
  /** Title must match this expression… */
  titlePattern?: string;
  /** …and must not match this one. */
  titleExclude?: string;
  /** The item must carry a major-publisher entity tag (`entity:*`). */
  requireEntity?: boolean;
}

/**
 * Sorted by precedence: the first matching section owns the item. Every later section also excludes
 * the earlier ones, so one report never appears under two tabs.
 */
export const SECTIONS = [
  {
    key: "hardware", label: "硬件与外设", title: "PC 主机 DIY 硬件与外设",
    blurb: "显卡、CPU、主板、显示器、键鼠手柄、掌机与 VR 头显硬件；游戏登陆某平台不算。",
    tags: ["游戏硬件"], titlePattern: HARDWARE_TITLE_PATTERN, titleExclude: HARDWARE_EXCLUDE_PATTERN,
  },
  {
    key: "picks", label: "游戏推荐", title: "游戏推荐",
    blurb: "值得一玩的清单与盘点：情侣双人、小朋友的 Switch 游戏和 3A 入门。",
    tags: ["游戏推荐"], titlePattern: PICKS_TITLE_PATTERN, titleExclude: PICKS_EXCLUDE_PATTERN,
  },
  {
    key: "esports", label: "电竞新闻", title: "电竞新闻",
    blurb: "赛事、战队、选手和赛事运营；硬件与外设不在这里。",
    tags: ["电竞"], titlePattern: ESPORTS_TITLE_PATTERN, excludeCategories: GAME_CATEGORIES,
  },
  {
    key: "aaa", label: "大厂新作", title: "大厂新作",
    blurb: "大厂与知名发行商的新作公布、发售和首次登陆。",
    categories: ["game-releases"], requireEntity: true,
  },
  {
    key: "updates", label: "重要更新", title: "重要游戏更新",
    blurb: "赛季、资料片、大型补丁和游戏服务的重大变更。",
    categories: ["game-updates"],
  },
  {
    key: "industry", label: "行业工作室", title: "行业与工作室新闻",
    blurb: "并购、人员变动、立项与取消、财报、监管和工作室经营。",
    categories: ["industry"],
  },
  {
    key: "reviews", label: "游戏评测", title: "游戏评测",
    blurb: "有实测结论的独立评测与分析。",
    categories: ["opinion"],
  },
  {
    key: "guides", label: "游戏攻略", title: "游戏攻略",
    blurb: "有清楚前提、能解决具体问题的玩法与性能指南。",
    categories: ["tip"],
  },
] as const satisfies readonly SectionRule[];

export type SectionKey = (typeof SECTIONS)[number]["key"];
export const SECTION_KEYS = SECTIONS.map((s) => s.key) as unknown as readonly [SectionKey, ...SectionKey[]];
export function isSectionKey(value: unknown): value is SectionKey {
  return typeof value === "string" && SECTIONS.some((s) => s.key === value);
}
export function sectionRule(key: SectionKey): SectionRule {
  return SECTIONS.find((s) => s.key === key)!;
}

export interface SectionInput {
  title: string;
  tags: readonly string[];
  category: string | null;
}

function matches(rule: SectionRule, input: SectionInput): boolean {
  if (rule.categories && (!input.category || !rule.categories.includes(input.category))) return false;
  if (rule.excludeCategories && input.category && rule.excludeCategories.includes(input.category)) return false;
  if (rule.requireEntity && !input.tags.some((t) => t.startsWith("entity:"))) return false;
  if (rule.tags?.some((t) => input.tags.includes(t))) return true;
  if (rule.titlePattern) {
    const title = rule.titlePattern ? new RegExp(rule.titlePattern, "i") : null;
    const excluded = rule.titleExclude ? new RegExp(rule.titleExclude, "i") : null;
    if (title?.test(input.title) && !excluded?.test(input.title)) return true;
  }
  // A section defined by its editorial category alone (updates, industry, reviews, guides) matches
  // every item of that category; aaa also needs the entity constraint checked above.
  return !rule.tags && !rule.titlePattern && !!rule.categories;
}

/** The one section an item belongs to, or null when it is only in 全部. */
export function sectionOf(input: SectionInput): SectionKey | null {
  for (const rule of SECTIONS) if (matches(rule, input)) return rule.key as SectionKey;
  return null;
}

/** Whether an item belongs to the given section, with the same precedence as sectionOf. */
export function inSection(key: SectionKey, input: SectionInput): boolean {
  return sectionOf(input) === key;
}
