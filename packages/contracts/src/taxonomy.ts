// Public vocabularies shared by the website, the API and the worker. The categories themselves belong to
// the industry pack (industry/taxonomy.ts); their keys are external identities (URLs, API, RSS) and never change.
// How the public API, RSS and MCP differ from the website is the site's (site/site.ts PUBLIC_CATEGORIES).
import { CATEGORIES, localizeTag } from "@gamesnews/industry/taxonomy";
import { SECTION_KEYS, isSectionKey, type SectionKey } from "@gamesnews/industry/sections";
import { PUBLIC_CATEGORIES } from "@gamesnews/site";
import type { SiteLang } from "./locale.ts";

export { isSectionKey, localizeTag, SECTION_KEYS };
export type { SectionKey };

type Category = (typeof CATEGORIES)[number];

export type CategoryKey = Category["key"];
export const CATEGORY_KEYS = CATEGORIES.map((c) => c.key) as unknown as readonly [CategoryKey, ...CategoryKey[]];

/** Website tab labels. */
export const CATEGORY_LABELS = Object.fromEntries(CATEGORIES.map((c) => [c.key, c.label])) as Record<CategoryKey, string>;
export const CATEGORY_LABELS_EN = Object.fromEntries(
  CATEGORIES.map((c: { key: string; label: string; labelEn?: string }) => [c.key, c.labelEn || c.label]),
) as Record<CategoryKey, string>;
export const SECTION_LABELS_EN: Record<string, string> = Object.fromEntries(
  CATEGORIES.map((c: { section: string; sectionEn?: string }) => [c.section, c.sectionEn || c.section]),
);

const MERGE: Partial<Record<string, string>> = PUBLIC_CATEGORIES.merge;
const FEED_LABELS: Partial<Record<string, string>> = PUBLIC_CATEGORIES.feedLabels;

/** The categories the public API, RSS and MCP know: a merged category is published as the one it joins. */
export type PublicApiCategoryKey = Exclude<CategoryKey, keyof typeof PUBLIC_CATEGORIES.merge>;
export const PUBLIC_API_CATEGORY_KEYS = CATEGORIES.filter((c) => !Object.hasOwn(MERGE, c.key)).map((c) => c.key) as unknown as readonly [PublicApiCategoryKey, ...PublicApiCategoryKey[]];

export function toPublicApiCategory(category: string | null): PublicApiCategoryKey | null {
  const c = CATEGORIES.find((x) => x.key === category);
  if (!c) return null;
  return (MERGE[c.key] ?? c.key) as PublicApiCategoryKey;
}

/** A public category's name in feeds (<category>, a category feed's title): the site's, else the pack's feed label, else its website label. */
export function feedCategoryLabel(key: PublicApiCategoryKey, lang: SiteLang = "zh"): string {
  const c: { label: string; labelEn?: string; feedLabel?: string; feedLabelEn?: string } = CATEGORIES.find((x) => x.key === key)!;
  if (lang === "en") return c.feedLabelEn ?? c.labelEn ?? c.feedLabel ?? c.label;
  return FEED_LABELS[key] ?? c.feedLabel ?? c.label;
}

export function isCategoryKey(value: unknown): value is CategoryKey {
  return typeof value === "string" && (CATEGORY_KEYS as readonly string[]).includes(value);
}

export const CHANNEL_KEYS = ["all", "news", "x", "firstParty"] as const;
export type ChannelKey = (typeof CHANNEL_KEYS)[number];

export const CHANNEL_LABELS: Record<ChannelKey, string> = {
  all: "全部",
  news: "资讯",
  x: "X",
  firstParty: "一手",
};

export const CHANNEL_LABELS_EN: Record<ChannelKey, string> = {
  all: "All",
  news: "News",
  x: "X",
  firstParty: "Official",
};

export function categoryLabel(key: CategoryKey, lang: SiteLang = "zh"): string {
  return lang === "en" ? CATEGORY_LABELS_EN[key] : CATEGORY_LABELS[key];
}

export function channelLabel(key: ChannelKey, lang: SiteLang = "zh"): string {
  return lang === "en" ? CHANNEL_LABELS_EN[key] : CHANNEL_LABELS[key];
}

export function isChannelKey(value: unknown): value is ChannelKey {
  return typeof value === "string" && (CHANNEL_KEYS as readonly string[]).includes(value);
}

/** Article ids. Also the local-data import validation pattern. */
export const ARTICLE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;
