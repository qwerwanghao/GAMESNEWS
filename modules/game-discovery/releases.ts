// 发售日历配置、Steam 即将发售与近期发售解析、主机/多平台人工前瞻及跨源去重排序（纯函数，无数据库与网络副作用）。
import * as cheerio from "cheerio";
import { addDays, beijingDate } from "@gamesnews/contracts/time";
import type { ImageView } from "@gamesnews/contracts/site";
import type { ReleaseCalendarItem } from "./contracts.ts";
import { normalizeGameKey, toGameSlug } from "./games.ts";

export const RELEASES_SOURCE = {
  /** Steam 热门即将发售（国区中文 / 美区英文）。 */
  popularComingSoonZh: "https://store.steampowered.com/search/results/?query&start=0&count=45&dynamic_data=&sort_by=_ASC&infinite=1&cc=cn&l=schinese&category1=998&filter=popularcomingsoon",
  popularComingSoonEn: "https://store.steampowered.com/search/results/?query&start=0&count=45&dynamic_data=&sort_by=_ASC&infinite=1&cc=us&l=english&category1=998&filter=popularcomingsoon",
  /** Steam 近期热门发售（按发售日期倒序取最近新游）。 */
  recentReleasesZh: "https://store.steampowered.com/search/results/?query&start=0&count=35&dynamic_data=&sort_by=Released_DESC&infinite=1&cc=cn&l=schinese&category1=998&filter=topsellers",
  recentReleasesEn: "https://store.steampowered.com/search/results/?query&start=0&count=35&dynamic_data=&sort_by=Released_DESC&infinite=1&cc=us&l=english&category1=998&filter=topsellers",
  steamBrowseItems: "https://api.steampowered.com/IStoreBrowseService/GetItems/v1/",
  steamCdnBase: "https://shared.fastly.steamstatic.com/store_item_assets/",
  maxUpcomingSteamItems: 45,
  maxRecentSteamItems: 25,
  maxSteamItems: 70,
  recentDays: 45,
  pauseMs: 500,
  userAgent: "GAMESNEWSBot/1.0 (+release-calendar)",
} as const;

export interface SteamReleaseRawImage {
  url: string;
  width: number | null;
  height: number | null;
  alt: string;
  sourceUrl: string;
  type: "game-cover";
}

export interface StoredReleaseItem extends Omit<ReleaseCalendarItem, "image" | "relatedNewsCount" | "slug"> {
  slug?: string;
  image?: SteamReleaseRawImage | null;
}

export interface ReleasesSnapshot {
  fetchedAt: string | null;
  items: StoredReleaseItem[];
}

export interface SteamBrowseReleaseItem {
  appid?: number;
  type?: number;
  name?: string;
  is_coming_soon?: boolean;
  content_descriptorids?: number[];
  release?: {
    is_coming_soon?: boolean;
    steam_release_date?: number;
    custom_release_date_message?: string;
  };
  platforms?: {
    windows?: boolean;
    mac?: boolean;
    linux?: boolean;
  };
  basic_info?: {
    short_description?: string;
    developers?: Array<{ name?: string }>;
    publishers?: Array<{ name?: string }>;
  };
  assets?: {
    asset_url_format?: string;
    header_2x?: string;
    header?: string;
    main_capsule?: string;
    small_capsule?: string;
  };
}

/** 仅收录已正式公布、状态保守可靠的主机独占或多平台重点前瞻；未公布确切日期时只填 window/TBA，绝不虚构具体日期。 */
export const CURATED_RELEASES: readonly Omit<ReleaseCalendarItem, "slug" | "relatedNewsCount" | "image">[] = [
  {
    appid: null,
    title: "巫师 IV",
    titleEn: "The Witcher IV",
    releaseDate: null,
    releaseWindow: "TBA",
    comingSoon: true,
    platforms: ["PC", "PlayStation", "Xbox"],
    genres: ["角色扮演", "开放世界"],
    genresEn: ["RPG", "Open World"],
    developers: ["CD Projekt Red"],
    publishers: ["CD Projekt"],
    storeUrl: null,
    source: "curated",
    summary: "CD Projekt Red 打造的全新《巫师》传奇首部曲，以希里为主角开启新篇章。",
    summaryEn: "The first installment in CD Projekt Red's new Witcher saga, starring Ciri as protagonist.",
  },
  {
    appid: null,
    title: "星际：异端先知",
    titleEn: "Intergalactic: The Heretic Prophet",
    releaseDate: null,
    releaseWindow: "TBA",
    comingSoon: true,
    platforms: ["PlayStation"],
    genres: ["动作冒险", "科幻"],
    genresEn: ["Action-Adventure", "Sci-Fi"],
    developers: ["Naughty Dog"],
    publishers: ["Sony Interactive Entertainment"],
    storeUrl: null,
    source: "curated",
    summary: "顽皮狗全新原创科幻动作冒险作品，故事发生在与外界隔绝数百年的遥远星球。",
    summaryEn: "Naughty Dog's original sci-fi action-adventure set on a distant planet cut off for centuries.",
  },
  {
    appid: null,
    title: "影之刃零",
    titleEn: "Phantom Blade Zero",
    releaseDate: null,
    releaseWindow: "TBA",
    comingSoon: true,
    platforms: ["PC", "PlayStation"],
    genres: ["动作", "武侠"],
    genresEn: ["Action", "Wuxia"],
    developers: ["S-GAME"],
    publishers: ["S-GAME"],
    storeUrl: null,
    source: "curated",
    summary: "灵游坊打造的黑暗武侠高速动作 RPG，融合传统武打设计、冷兵器连招与蒸汽朋克美学。",
    summaryEn: "A dark wuxia action RPG by S-GAME blending martial arts choreography with steampunk flair.",
  },
  {
    appid: null,
    title: "战争机器：事变日",
    titleEn: "Gears of War: E-Day",
    releaseDate: null,
    releaseWindow: "TBA",
    comingSoon: true,
    platforms: ["PC", "Xbox"],
    genres: ["射击", "动作"],
    genresEn: ["Shooter", "Action"],
    developers: ["The Coalition"],
    publishers: ["Xbox Game Studios"],
    storeUrl: null,
    source: "curated",
    summary: "重返兽族首次入侵锡拉星的“事变日”，聚焦年轻马库斯与多姆的生存之战。",
    summaryEn: "A prequel returning to Emergence Day, following young Marcus Fenix and Dom Santiago.",
  },
  {
    appid: null,
    title: "上古卷轴 VI",
    titleEn: "The Elder Scrolls VI",
    releaseDate: null,
    releaseWindow: "TBA",
    comingSoon: true,
    platforms: ["PC", "Xbox"],
    genres: ["角色扮演", "开放世界"],
    genresEn: ["RPG", "Open World"],
    developers: ["Bethesda Game Studios"],
    publishers: ["Bethesda Softworks"],
    storeUrl: null,
    source: "curated",
    summary: "Bethesda 正式公布的《上古卷轴》系列正统续作，目前仍在开发中。",
    summaryEn: "Bethesda Game Studios' officially announced next mainline entry in The Elder Scrolls series.",
  },
  {
    appid: null,
    title: "犹大",
    titleEn: "Judas",
    releaseDate: null,
    releaseWindow: "TBA",
    comingSoon: true,
    platforms: ["PC", "PlayStation", "Xbox"],
    genres: ["射击", "叙事"],
    genresEn: ["Shooter", "Narrative"],
    developers: ["Ghost Story Games"],
    publishers: ["2K"],
    storeUrl: null,
    source: "curated",
    summary: "《生化奇兵》主创 Ken Levine 领衔的单人叙事第一人称射击新作。",
    summaryEn: "A single-player narrative FPS led by BioShock creator Ken Levine at Ghost Story Games.",
  },
  {
    appid: null,
    title: "王国之心 IV",
    titleEn: "Kingdom Hearts IV",
    releaseDate: null,
    releaseWindow: "TBA",
    comingSoon: true,
    platforms: ["PlayStation", "Xbox"],
    genres: ["动作角色扮演"],
    genresEn: ["Action RPG"],
    developers: ["Square Enix"],
    publishers: ["Square Enix"],
    storeUrl: null,
    source: "curated",
    summary: "系列迈向“失落大师篇”，索拉在现实风格都市 Quadratum 展开全新冒险。",
    summaryEn: "Kicking off the Lost Master Arc as Sora awakens in the realistic metropolis of Quadratum.",
  },
  {
    appid: null,
    title: "腐烂国度 3",
    titleEn: "State of Decay 3",
    releaseDate: null,
    releaseWindow: "TBA",
    comingSoon: true,
    platforms: ["PC", "Xbox"],
    genres: ["生存", "合作"],
    genresEn: ["Survival", "Co-op"],
    developers: ["Undead Labs"],
    publishers: ["Xbox Game Studios"],
    storeUrl: null,
    source: "curated",
    summary: "末日丧尸开放世界生存系列新作，强化社区经营与多人协同玩法。",
    summaryEn: "The next entry in Undead Labs' open-world zombie survival series with expanded co-op.",
  },
  {
    appid: null,
    title: "深海迷航 2",
    titleEn: "Subnautica 2",
    releaseDate: null,
    releaseWindow: "TBA",
    comingSoon: true,
    platforms: ["PC", "Xbox"],
    genres: ["生存", "探索"],
    genresEn: ["Survival", "Exploration"],
    developers: ["Unknown Worlds Entertainment"],
    publishers: ["Krafton"],
    storeUrl: null,
    source: "curated",
    summary: "前往全新外星海洋世界的生存探索续作，首次支持多人联机合作。",
    summaryEn: "A new alien ocean survival adventure adding optional multiplayer co-op for the first time.",
  },
  {
    appid: null,
    title: "漫威：刀锋战士",
    titleEn: "Marvel's Blade",
    releaseDate: null,
    releaseWindow: "TBA",
    comingSoon: true,
    platforms: ["PC", "Xbox"],
    genres: ["动作冒险"],
    genresEn: ["Action-Adventure"],
    developers: ["Arkane Lyon"],
    publishers: ["Bethesda Softworks"],
    storeUrl: null,
    source: "curated",
    summary: "Arkane Lyon 打造的第三人称单人动作冒险，舞台设在巴黎隔离区。",
    summaryEn: "A single-player, third-person action-adventure set in a quarantined section of Paris.",
  },
  {
    appid: null,
    title: "OD",
    titleEn: "OD",
    releaseDate: null,
    releaseWindow: "TBA",
    comingSoon: true,
    platforms: ["PC", "Xbox"],
    genres: ["恐怖", "叙事"],
    genresEn: ["Horror", "Narrative"],
    developers: ["Kojima Productions"],
    publishers: ["Xbox Game Studios"],
    storeUrl: null,
    source: "curated",
    summary: "小岛秀夫与 Xbox 合作打造的实验性恐怖新作，结合电影叙事与交互体验。",
    summaryEn: "An experimental horror project from Kojima Productions in collaboration with Xbox Game Studios.",
  },
  {
    appid: null,
    title: "Physint",
    titleEn: "Physint",
    releaseDate: null,
    releaseWindow: "TBA",
    comingSoon: true,
    platforms: ["PlayStation"],
    genres: ["潜行", "动作"],
    genresEn: ["Stealth", "Action"],
    developers: ["Kojima Productions"],
    publishers: ["Sony Interactive Entertainment"],
    storeUrl: null,
    source: "curated",
    summary: "小岛秀夫与索尼合作开发的次世代动作谍报游戏。",
    summaryEn: "A next-generation action espionage game developed by Kojima Productions with Sony.",
  },
  {
    appid: null,
    title: "Exodus",
    titleEn: "Exodus",
    releaseDate: null,
    releaseWindow: "TBA",
    comingSoon: true,
    platforms: ["PC", "PlayStation", "Xbox"],
    genres: ["动作角色扮演", "科幻"],
    genresEn: ["Action RPG", "Sci-Fi"],
    developers: ["Archetype Entertainment"],
    publishers: ["Wizards of the Coast"],
    storeUrl: null,
    source: "curated",
    summary: "前 BioWare 核心团队打造的科幻叙事 RPG，主打星际旅行中的时间膨胀抉择。",
    summaryEn: "A sci-fi narrative RPG from former BioWare veterans built around relativistic time dilation.",
  },
  {
    appid: null,
    title: "Light No Fire",
    titleEn: "Light No Fire",
    releaseDate: null,
    releaseWindow: "TBA",
    comingSoon: true,
    platforms: ["PC"],
    genres: ["冒险", "沙盒"],
    genresEn: ["Adventure", "Sandbox"],
    developers: ["Hello Games"],
    publishers: ["Hello Games"],
    storeUrl: null,
    source: "curated",
    summary: "《无人深空》开发商打造的奇幻开放世界新作，舞台是一颗等比尺度的完整星球。",
    summaryEn: "Hello Games' fantasy sandbox adventure set on a single planet scaled to Earth.",
  },
];

const LOW_SIGNAL_RELEASE_EN_RE = /\b(?:prologue|demo|playtest|soundtrack|ost|artbook|digital art ?book|dlc|season pass|expansion pass|supporter pack)\b/i;
const LOW_SIGNAL_RELEASE_ZH_RE = /(?:序章|试玩版|试玩|测试版|原声带|原声集|美术集|设定集|季票|扩充票)/;

/** 过滤非游戏本体的低信号条目（序章、Demo、Playtest、原声带、美术集、季票/DLC 等）。 */
export function isLowSignalReleaseTitle(title: string, titleEn?: string | null): boolean {
  return [title, titleEn ?? ""].some((raw) => {
    const clean = raw.trim();
    return Boolean(clean) && (LOW_SIGNAL_RELEASE_EN_RE.test(clean) || LOW_SIGNAL_RELEASE_ZH_RE.test(clean));
  });
}

/** 从 Steam 搜索结果的 results_html 中按出现顺序提取正整数 AppID。 */
export function extractAppidsFromSteamSearchHtml(html: string): number[] {
  const $ = cheerio.load(html || "");
  const out: number[] = [];
  const seen = new Set<number>();
  $("a.search_result_row").each((_, el) => {
    const raw = ($(el).attr("data-ds-appid") ?? "").trim();
    if (!/^\d+$/.test(raw)) return;
    const appid = Number.parseInt(raw, 10);
    if (!Number.isSafeInteger(appid) || appid <= 0 || seen.has(appid)) return;
    seen.add(appid);
    out.push(appid);
  });
  return out;
}

function validHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = URL.parse(value);
  return !!parsed && parsed.protocol === "https:" && !parsed.username && !parsed.password;
}

function resolveCover(assets: SteamBrowseReleaseItem["assets"], alt: string, sourceUrl: string): SteamReleaseRawImage | null {
  const format = assets?.asset_url_format;
  const file = assets?.header_2x || assets?.header || assets?.main_capsule || assets?.small_capsule;
  if (!format || !file) return null;
  const url = `${RELEASES_SOURCE.steamCdnBase}${format.replace("${FILENAME}", file)}`;
  if (!validHttpsUrl(url)) return null;
  return { url, width: 460, height: 215, alt, sourceUrl, type: "game-cover" };
}

function names(list: Array<{ name?: string }> | undefined): string[] {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    const clean = entry?.name?.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out.slice(0, 4);
}

function steamPlatforms(p: SteamBrowseReleaseItem["platforms"]): string[] {
  const out = ["PC"];
  if (p?.mac) out.push("macOS");
  if (p?.linux) out.push("Linux");
  return out;
}

/** 将双语 Steam IStoreBrowseService/GetItems/v1/ 响应归并为 StoredReleaseItem[]。 */
export function parseSteamReleaseItems(
  zhItems: readonly SteamBrowseReleaseItem[],
  enItems: readonly SteamBrowseReleaseItem[],
  nowMs = Date.now(),
): StoredReleaseItem[] {
  const today = beijingDate(nowMs);
  const enById = new Map<number, SteamBrowseReleaseItem>();
  for (const item of enItems) {
    if (Number.isSafeInteger(item.appid) && (item.appid ?? 0) > 0) enById.set(item.appid!, item);
  }
  const seen = new Set<number>();
  const out: StoredReleaseItem[] = [];

  for (const zh of zhItems) {
    const appid = zh.appid;
    if (!Number.isSafeInteger(appid) || (appid ?? 0) <= 0 || seen.has(appid!)) continue;
    if (zh.type !== undefined && zh.type !== 0) continue;
    if ((zh.content_descriptorids ?? []).some((id) => id === 3 || id === 4)) continue;
    const en = enById.get(appid!);
    if ((en?.content_descriptorids ?? []).some((id) => id === 3 || id === 4)) continue;

    const titleZh = zh.name?.trim() || en?.name?.trim();
    const titleEn = en?.name?.trim() || titleZh;
    if (!titleZh || !titleEn) continue;
    if (isLowSignalReleaseTitle(titleZh, titleEn)) continue;

    const rel = zh.release ?? en?.release;
    const comingSoon = Boolean(zh.is_coming_soon ?? en?.is_coming_soon ?? rel?.is_coming_soon);
    const releaseSec = typeof rel?.steam_release_date === "number" && Number.isFinite(rel.steam_release_date) && rel.steam_release_date > 0
      ? rel.steam_release_date
      : typeof en?.release?.steam_release_date === "number" && Number.isFinite(en.release.steam_release_date) && en.release.steam_release_date > 0
        ? en.release.steam_release_date
        : null;
    const parsedDate = releaseSec ? beijingDate(releaseSec * 1000) : null;
    // Do not present a stale past timestamp as an upcoming exact release date.
    const releaseDate = comingSoon && parsedDate && parsedDate < today ? null : parsedDate;
    const rawWindow = rel?.custom_release_date_message?.trim() || en?.release?.custom_release_date_message?.trim() || null;
    const releaseWindow = rawWindow || (comingSoon && !releaseDate ? "TBA" : null);

    const storeUrl = `https://store.steampowered.com/app/${appid}/`;
    const image = resolveCover(zh.assets ?? en?.assets, titleZh, storeUrl);
    const summaryZh = zh.basic_info?.short_description?.trim() || null;
    const summaryEn = en?.basic_info?.short_description?.trim() || null;
    const devs = names(en?.basic_info?.developers ?? zh.basic_info?.developers);
    const pubs = names(en?.basic_info?.publishers ?? zh.basic_info?.publishers);

    seen.add(appid!);
    out.push({
      appid: appid!,
      title: titleZh,
      titleEn,
      releaseDate,
      releaseWindow,
      comingSoon,
      platforms: steamPlatforms(zh.platforms ?? en?.platforms),
      developers: devs,
      publishers: pubs,
      storeUrl,
      source: "steam",
      image,
      summary: summaryZh,
      summaryEn,
    });
    if (out.length >= RELEASES_SOURCE.maxSteamItems) break;
  }

  return out;
}

/** 合并 Steam 抓取结果与人工前瞻（按 appid / 归一标题去重），并按即将发售日期 -> TBA -> 近期发售排序。 */
export function sortReleases<T extends {
  title: string;
  titleEn?: string;
  releaseDate: string | null;
  releaseWindow?: string | null;
  comingSoon: boolean;
  source: "steam" | "curated";
  relatedNewsCount?: number;
}>(items: readonly T[]): T[] {
  const bucket = (item: T) => {
    if (item.comingSoon && item.releaseDate) return 0;
    if (item.comingSoon) return 1;
    return 2;
  };
  return [...items].sort((a, b) => {
    const ba = bucket(a);
    const bb = bucket(b);
    if (ba !== bb) return ba - bb;
    const na = a.relatedNewsCount ?? 0;
    const nb = b.relatedNewsCount ?? 0;
    const newsA = na > 0 ? 0 : 1;
    const newsB = nb > 0 ? 0 : 1;
    if (newsA !== newsB) return newsA - newsB;
    if (na !== nb) return nb - na;
    if (ba === 0) {
      const sa = a.source === "curated" ? 0 : 1;
      const sb = b.source === "curated" ? 0 : 1;
      return (a.releaseDate ?? "").localeCompare(b.releaseDate ?? "")
        || sa - sb
        || (a.titleEn ?? a.title).localeCompare(b.titleEn ?? b.title);
    }
    if (ba === 1) {
      const sa = a.source === "curated" ? 0 : 1;
      const sb = b.source === "curated" ? 0 : 1;
      if (sa !== sb) return sa - sb;
      return (a.releaseWindow ?? "ZZZ").localeCompare(b.releaseWindow ?? "ZZZ")
        || (a.titleEn ?? a.title).localeCompare(b.titleEn ?? b.title);
    }
    const sa = a.source === "curated" ? 0 : 1;
    const sb = b.source === "curated" ? 0 : 1;
    return (b.releaseDate ?? "").localeCompare(a.releaseDate ?? "")
      || sa - sb
      || (a.titleEn ?? a.title).localeCompare(b.titleEn ?? b.title);
  });
}

export function mergeReleases<T extends {
  slug?: string;
  appid?: number | null;
  title: string;
  titleEn?: string;
  releaseDate: string | null;
  releaseWindow?: string | null;
  comingSoon: boolean;
  platforms: string[];
  genres?: string[];
  genresEn?: string[];
  developers?: string[];
  publishers?: string[];
  storeUrl?: string | null;
  source: "steam" | "curated";
  image?: ImageView | SteamReleaseRawImage | null;
  relatedNewsCount?: number;
  summary?: string | null;
  summaryEn?: string | null;
}>(
  steamItems: readonly T[],
  curatedItems: readonly T[],
  nowMs = Date.now(),
): T[] {
  const today = beijingDate(nowMs);
  const cutoff = addDays(today, -RELEASES_SOURCE.recentDays);
  const merged: T[] = [];
  const byAppid = new Map<number, number>();
  const byKey = new Map<string, number>();

  const register = (item: T, idx: number) => {
    if (item.appid && Number.isSafeInteger(item.appid) && item.appid > 0) byAppid.set(item.appid, idx);
    for (const raw of [item.titleEn, item.title]) {
      const k = raw ? normalizeGameKey(raw) : "";
      if (k.length >= 2) byKey.set(k, idx);
    }
  };

  for (const rawItem of steamItems) {
    if (isLowSignalReleaseTitle(rawItem.title, rawItem.titleEn)) continue;
    const comingSoon = rawItem.releaseDate && rawItem.releaseDate < today ? false : rawItem.comingSoon;
    // Keep upcoming items and releases within the last 45 days.
    if (!comingSoon && rawItem.releaseDate && rawItem.releaseDate < cutoff) continue;
    const item: T = { ...rawItem, comingSoon, platforms: [...rawItem.platforms] };
    const keys = [item.titleEn, item.title].map((s) => (s ? normalizeGameKey(s) : "")).filter((k) => k.length >= 2);
    const matchIdx = (item.appid && byAppid.get(item.appid)) ?? keys.map((k) => byKey.get(k)).find((i) => {
      if (i === undefined) return false;
      const existing = merged[i]!;
      return !(item.appid && existing.appid && item.appid !== existing.appid);
    });
    if (matchIdx !== undefined) continue;
    const idx = merged.length;
    merged.push(item);
    register(item, idx);
  }

  for (const rawCurated of curatedItems) {
    const comingSoon = rawCurated.releaseDate && rawCurated.releaseDate < today ? false : rawCurated.comingSoon;
    if (!comingSoon && rawCurated.releaseDate && rawCurated.releaseDate < cutoff) continue;
    const curated: T = { ...rawCurated, comingSoon, platforms: [...rawCurated.platforms] };
    const keys = [curated.titleEn, curated.title].map((s) => (s ? normalizeGameKey(s) : "")).filter((k) => k.length >= 2);
    const matchIdx = (curated.appid && byAppid.get(curated.appid)) ?? keys.map((k) => byKey.get(k)).find((i) => i !== undefined);
    if (matchIdx !== undefined) {
      const target = merged[matchIdx]!;
      const platforms = [...new Set([...target.platforms, ...curated.platforms])];
      merged[matchIdx] = {
        ...target,
        title: !/\p{Script=Han}/u.test(target.title) && /\p{Script=Han}/u.test(curated.title) ? curated.title : target.title,
        // Never overwrite an already-released item back to comingSoon.
        comingSoon: target.comingSoon && (!target.releaseDate || target.releaseDate >= today),
        platforms,
        genres: target.genres?.length ? target.genres : curated.genres,
        genresEn: target.genresEn?.length ? target.genresEn : curated.genresEn,
        developers: target.developers?.length ? target.developers : curated.developers,
        publishers: target.publishers?.length ? target.publishers : curated.publishers,
        summary: target.summary || curated.summary,
        summaryEn: target.summaryEn || curated.summaryEn,
        releaseWindow: target.releaseWindow || curated.releaseWindow,
      };
      continue;
    }
    const idx = merged.length;
    merged.push({
      ...curated,
      slug: curated.slug ?? toGameSlug(curated.titleEn ?? curated.title, curated.title, curated.appid),
    });
    register(curated, idx);
  }

  return sortReleases(merged);
}
