// 全部动态与精选首页的一级分类：直接对应结构化类别，互斥且 100% 覆盖无遗漏。
// SQL（后端筛选）与 JavaScript（静态导出、搜索索引）都从这里读同一套定义。

export interface SectionRule {
  key: string;
  /** Tab label: short enough for one row. */
  label: string;
  labelEn: string;
  /** Page heading and description: the full name. */
  title: string;
  titleEn: string;
  blurb: string;
  blurbEn: string;
  /** Editorial categories included in this section. */
  categories: readonly string[];
}

export const SECTIONS = [
  {
    key: "releases", label: "新作发售", labelEn: "Releases", title: "新作与发售", titleEn: "New Releases",
    blurb: "新作公布、定档、开启试玩、抢先体验与正式发售。",
    blurbEn: "Game announcements, release dates, demos, Early Access, and launches.",
    categories: ["game-releases"],
  },
  {
    key: "updates", label: "版本更新", labelEn: "Updates", title: "版本更新与 DLC", titleEn: "Updates & DLC",
    blurb: "已有游戏的新赛季、资料片、大型补丁与服务重大变更。",
    blurbEn: "New seasons, expansions, major patches, and live-service changes.",
    categories: ["game-updates"],
  },
  {
    key: "offers", label: "优惠与订阅", labelEn: "Deals & Subs", title: "优惠与订阅", titleEn: "Deals & Subscriptions",
    blurb: "游戏折扣促销、买二送一与捆绑包条件优惠、数字商店大促、限时免费领取及 Game Pass / PS Plus 等订阅阵容动态。",
    blurbEn: "Discounts, bundles, store sales, free-to-keep giveaways, and Game Pass / PS Plus updates.",
    categories: ["game-offers"],
  },
  {
    key: "platform", label: "游戏硬件", labelEn: "Hardware", title: "游戏硬件", titleEn: "Gaming Hardware",
    blurb: "PC 硬件与外设（显卡、CPU、主板、内存、硬盘、电源、机箱、散热、风扇、显示器、笔记本、整机、键鼠、音响耳机、手柄等）、主机、掌机、VR 头显及系统驱动更新。",
    blurbEn: "PC hardware and peripherals, consoles, handhelds, VR headsets, firmware, and driver updates.",
    categories: ["platform-offers"],
  },
  {
    key: "industry", label: "行业与赛事", labelEn: "Industry", title: "行业动态与赛事", titleEn: "Industry & Esports",
    blurb: "厂商与人事、财报销量、政策法务与商店规则、展会奖项、电竞赛事及游戏开发技术。",
    blurbEn: "Studio news, leadership changes, earnings, store policies, showcases, awards, esports, and game tech.",
    categories: ["industry"],
  },
  {
    key: "reviews", label: "评测与深度", labelEn: "Reviews", title: "评测、分析与指南", titleEn: "Reviews & Analysis",
    blurb: "独立评测、技术性能实测、深度分析、行业访谈与实用攻略。",
    blurbEn: "Independent reviews, technical benchmarks, deep-dive analysis, interviews, and practical guides.",
    categories: ["opinion", "tip"],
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

export function sectionLabel(rule: SectionRule, lang: "en" | "zh"): string {
  return lang === "en" ? rule.labelEn : rule.label;
}

export function sectionTitle(rule: SectionRule, lang: "en" | "zh"): string {
  return lang === "en" ? rule.titleEn : rule.title;
}

export interface SectionInput {
  category: string | null;
  title?: string;
  tags?: readonly string[];
}

/** The one section an item belongs to, or null when uncategorized. */
export function sectionOf(input: SectionInput): SectionKey | null {
  if (!input.category) return null;
  for (const rule of SECTIONS) if ((rule.categories as readonly string[]).includes(input.category)) return rule.key as SectionKey;
  return null;
}

/** Whether an item belongs to the given section. */
export function inSection(key: SectionKey, input: SectionInput): boolean {
  return sectionOf(input) === key;
}
