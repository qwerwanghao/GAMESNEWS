// Site navigation in one place: the desktop sidebar's sections and the phone tab bar's tabs, the engine's
// and the site's modules'.
import type { ReactNode } from "react";
import { DEFAULT_LANG, type SiteLang } from "@gamesnews/contracts/locale";
import { NAV, subjectAfter, withSubject } from "@gamesnews/site";
import { webModules } from "../../site-modules";
import {
  IconBolt, IconBookmark, IconDoc, IconFlame, IconGrid, IconHeart, IconHistory, IconList, IconMessage, IconPlug, IconUser,
} from "../icons";

export interface NavItem {
  to: string;
  label: string;
  labelEn?: string;
  icon: (p: { size?: number }) => ReactNode;
  /** Match the path exactly (the home page). */
  end?: boolean;
  /** Other pages the entry stands for: they and the pages under them light it too. */
  covers?: string[];
  /** Shows the unread dot while the changelog has news. */
  changelog?: boolean;
}

const SECTIONS: Array<{ title: string; titleEn: string; items: NavItem[] }> = [
  {
    title: "内容",
    titleEn: "Content",
    items: [
      { to: "/", label: "精选", labelEn: "Featured", icon: IconBolt, end: true },
      { to: "/all", label: subjectAfter("全部", "动态"), labelEn: "All News", icon: IconList },
      { to: "/hot", label: "热点榜", labelEn: "Hot", icon: IconFlame },
      { to: "/daily", label: withSubject("日报"), labelEn: "Daily", icon: IconDoc, covers: ["/weekly", "/monthly"] },
      { to: "/topics", label: "主题", labelEn: "Topics", icon: IconGrid },
      { to: "/starred", label: "收藏", labelEn: "Saved", icon: IconBookmark },
    ],
  },
  {
    title: "更多",
    titleEn: "More",
    items: [
      { to: "/agent", label: "Agent 接入", labelEn: "Agent & API", icon: IconPlug },
      { to: "/about", label: "关于", labelEn: "About", icon: IconHeart },
      { to: "/changelog", label: "更新日志", labelEn: "Changelog", icon: IconHistory, changelog: true },
      { to: "/feedback", label: "反馈", labelEn: "Feedback", icon: IconMessage },
    ],
  },
];

/** Whether an engine page is a way in from the navigation (site.ts NAV.hidden); a hidden page still opens. */
export const inNav = (to: string) => !(NAV.hidden as readonly string[]).includes(to);

const UP = {
  "/hot": { name: "热点榜", nameEn: "Hot", back: "热点", backEn: "Hot", tab: "hot" },
  "/topics": { name: "主题", nameEn: "Topics", back: "全部主题", backEn: "Topics", tab: "me" },
} as const;

export function navUp(entry: keyof typeof UP, lang: SiteLang = DEFAULT_LANG): { to: string; name: string; back: string; tab: TabKey; crumbs: Array<{ name: string; path: string }> } {
  if (!inNav(entry)) {
    const label = lang === "en" ? "Featured" : "精选";
    return { to: "/", name: label, back: label, tab: "featured", crumbs: [] };
  }
  const u = UP[entry];
  const name = lang === "en" ? u.nameEn : u.name;
  const back = lang === "en" ? u.backEn : u.back;
  return { to: entry, name, back, tab: u.tab, crumbs: [{ name, path: entry }] };
}

function resolveNavLabel(item: { label: string; labelEn?: string }, lang: SiteLang): string {
  return lang === "en" ? (item.labelEn ?? item.label) : item.label;
}

/**
 * The sidebar: the engine's sections with the modules' between Content and More; a module naming a section
 * that is already there adds to it.
 */
export function sidebar(lang: SiteLang = DEFAULT_LANG): Array<{ title: string; items: NavItem[] }> {
  const [content, ...rest] = SECTIONS;
  const more = rest.pop()!;
  const sections = [content!, ...rest].map((s) => ({ ...s, items: [...s.items] }));
  for (const m of webModules()) {
    if (!m.sidebar) continue;
    const { section: title, items, before } = m.sidebar;
    const section = sections.find((s) => s.title === title || s.titleEn === title);
    if (!section) {
      sections.push({ title, titleEn: title, items: [...items] });
      continue;
    }
    const at = section.items.findIndex((item) => item.to === before);
    section.items.splice(at === -1 ? section.items.length : at, 0, ...items);
  }
  return [...sections, more].map((s) => ({
    title: lang === "en" ? s.titleEn : s.title,
    items: s.items
      .filter((i) => inNav(i.to))
      .map((i) => ({ ...i, label: resolveNavLabel(i, lang) })),
  }));
}

/** A sidebar entry is lit on its pages and the ones it covers (日报 also covers weekly and monthly reports). */
export function sidebarIsActive(item: Pick<NavItem, "to" | "end" | "covers">, pathname: string): boolean {
  if (item.end) return pathname === item.to;
  return [item.to, ...(item.covers ?? [])].some((to) => pathname === to || pathname.startsWith(`${to}/`));
}

/**
 * The deepest entry a path belongs to: a page can sit under more than one entry of its section (a module's
 * list and a detail page under it), and only the most specific one is lit.
 */
export function activeSidebarItem(items: readonly NavItem[], pathname: string): NavItem | null {
  let lit: NavItem | null = null;
  for (const item of items) {
    if (sidebarIsActive(item, pathname) && (!lit || item.to.length > lit.to.length)) lit = item;
  }
  return lit;
}

/**
 * The phone tab bar: 全部 lives beside 精选 as a switch, 热点 and 日报 are tabs, and "我的" at /more holds
 * 收藏, 外观, the tools and the site's own pages. Which tab a page sits under is declared by the page
 * itself (components/shell/screens.ts).
 */
export type TabKey =
  | "featured"
  | "hot"
  | "daily"
  | "me"
  // A module's tab.
  | (string & {});

export interface Tab {
  key: TabKey;
  to: string;
  label: string;
  labelEn?: string;
  icon: (p: { size?: number }) => ReactNode;
  /** As NavItem.covers. */
  covers?: string[];
  changelog?: boolean;
}

const ENGINE_TABS: Tab[] = [
  { key: "featured", to: "/", label: "精选", labelEn: "Featured", icon: IconBolt },
  { key: "hot", to: "/hot", label: "热点", labelEn: "Hot", icon: IconFlame },
  { key: "daily", to: "/daily", label: "日报", labelEn: "Daily", icon: IconDoc, covers: ["/weekly", "/monthly"] },
  { key: "me", to: "/more", label: "我的", labelEn: "More", icon: IconUser, changelog: true },
];

/** The tab bar: the engine's, the modules' before More. */
export function tabs(lang: SiteLang = DEFAULT_LANG): Tab[] {
  return [...ENGINE_TABS.slice(0, -1).filter((t) => inNav(t.to)), ...webModules().flatMap((m) => m.tabs ?? []), ENGINE_TABS.at(-1)!].map((t) => ({
    ...t,
    label: resolveNavLabel(t, lang),
  }));
}

/**
 * The rail that stands in for the sidebar on narrow desktops: the tabs, with All after Featured.
 */
export function rail(lang: SiteLang = DEFAULT_LANG): Tab[] {
  const all = tabs(lang);
  if (!inNav("/all")) return all;
  const at = all.findIndex((t) => t.key === "featured") + 1;
  return [...all.slice(0, at), { key: "all", to: "/all", label: lang === "en" ? "All" : "全部", icon: IconList }, ...all.slice(at)];
}

/** A rail entry is lit on its pages; 我的 also on the pages that sit under it on phones. */
export function railIsActive(tab: Tab, pathname: string, screenTab: TabKey | undefined): boolean {
  if (tab.key === "me") return pathname === tab.to || screenTab === "me";
  return sidebarIsActive({ to: tab.to, end: tab.to === "/", covers: tab.covers }, pathname);
}
