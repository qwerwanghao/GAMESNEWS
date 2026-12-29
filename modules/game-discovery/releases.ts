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
  /** Final published item caps after detail-level bucketing. */
  maxUpcomingSteamItems: 45,
  maxRecentSteamItems: 25,
  maxSteamItems: 70,
  /** Candidate fetch budget & bounded backfill rounds, separate from published caps. */
  maxCandidateFetchBudget: 120,
  maxBackfillBatches: 2,
  maxSearchPages: 3,
  browseBatchSize: 50,
  recentDays: 45,
  pauseMs: 500,
  userAgent: "GAMESNEWSBot/1.0 (+release-calendar)",
} as const;

/** 构造 Steam 商店搜索分页 URL（upcoming 每页 45，recent 每页 35）。 */
export function steamSearchUrl(kind: "upcoming" | "recent", lang: "zh" | "en", start: number, count?: number): string {
  const safeStart = Math.max(0, Math.floor(start));
  const safeCount = count ?? (kind === "upcoming" ? 45 : 35);
  const sortBy = kind === "upcoming" ? "_ASC" : "Released_DESC";
  const filter = kind === "upcoming" ? "popularcomingsoon" : "topsellers";
  const cc = lang === "zh" ? "cn" : "us";
  const l = lang === "zh" ? "schinese" : "english";
  return `https://store.steampowered.com/search/results/?query&start=${safeStart}&count=${safeCount}&dynamic_data=&sort_by=${sortBy}&infinite=1&cc=${cc}&l=${l}&category1=998&filter=${filter}`;
}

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
  /** 英文短简介的简体中文增量翻译缓存（仅在原生 summary 无汉字时生成并复用）。 */
  summaryZhTranslated?: string | null;
  /** 生成 summaryZhTranslated 时对应的英文源文本 sha256。 */
  summaryEnHash?: string | null;
}

export interface ReleasesSnapshot {
  fetchedAt: string | null;
  items: StoredReleaseItem[];
  retiredCuratedKeys?: string[];
}

export interface SteamBrowseReleaseItem {
  appid?: number;
  type?: number;
  name?: string;
  tagids?: number[];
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
    appid: 5660540,
    title: "巫师 IV",
    titleEn: "The Witcher IV",
    releaseDate: null,
    releaseWindow: "2028",
    comingSoon: true,
    platforms: ["PC", "PlayStation", "Xbox"],
    genres: ["角色扮演", "开放世界"],
    genresEn: ["RPG", "Open World"],
    developers: ["CD Projekt Red"],
    publishers: ["CD Projekt"],
    storeUrl: "https://store.steampowered.com/app/5660540/",
    source: "curated",
    summary: "CD Projekt Red 打造的全新《巫师》传奇首部曲，以希里为主角开启新篇章，官方目标 2028 年发售。",
    summaryEn: "The first installment in CD Projekt Red's new Witcher saga, starring Ciri as protagonist, targeting 2028.",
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
    summary: "Bethesda 正式公布的《上古卷轴》系列正统续作，副标题为 Sentinel，舞台聚焦落锤省。",
    summaryEn: "Bethesda Game Studios' next mainline Elder Scrolls entry, officially subtitled Sentinel and set in Hammerfell.",
  },
  {
    appid: 388860,
    title: "犹大",
    titleEn: "Judas",
    releaseDate: null,
    releaseWindow: "2027",
    comingSoon: true,
    platforms: ["PC", "PlayStation", "Xbox"],
    genres: ["射击", "叙事"],
    genresEn: ["Shooter", "Narrative"],
    developers: ["Ghost Story Games"],
    publishers: ["Ghost Story Games"],
    storeUrl: "https://store.steampowered.com/app/388860/",
    source: "curated",
    summary: "《生化奇兵》主创 Ken Levine 领衔的单人叙事第一人称射击新作，预计 2027 年发售。",
    summaryEn: "A single-player narrative FPS led by BioShock creator Ken Levine at Ghost Story Games, slated for 2027.",
  },
  {
    appid: 3216600,
    title: "王国之心 IV",
    titleEn: "Kingdom Hearts IV",
    releaseDate: null,
    releaseWindow: "2027",
    comingSoon: true,
    platforms: ["PC", "PlayStation", "Xbox", "Switch 2"],
    genres: ["动作角色扮演"],
    genresEn: ["Action RPG"],
    developers: ["Square Enix"],
    publishers: ["Square Enix"],
    storeUrl: "https://store.steampowered.com/app/3216600/",
    source: "curated",
    summary: "系列迈向“失落大师篇”，索拉在现实风格都市 Quadratum 展开全新冒险，预计 2027 年底发售。",
    summaryEn: "Kicking off the Lost Master Arc as Sora awakens in Quadratum, scheduled for late 2027.",
  },
  {
    appid: 1340720,
    title: "腐烂国度 3",
    titleEn: "State of Decay 3",
    releaseDate: "2027-03-02",
    releaseWindow: null,
    comingSoon: true,
    platforms: ["PC", "Xbox"],
    genres: ["生存", "合作"],
    genresEn: ["Survival", "Co-op"],
    developers: ["Undead Labs"],
    publishers: ["Secret Mode"],
    storeUrl: "https://store.steampowered.com/app/1340720/",
    source: "curated",
    summary: "末日丧尸开放世界生存系列新作，2027 年 3 月 2 日开启 PC/Xbox 抢先体验，完整版规划登陆 PS5。",
    summaryEn: "The next entry in Undead Labs' open-world zombie survival series, entering Early Access on March 2, 2027.",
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
    platforms: ["PC", "Xbox"],
    genres: ["潜行", "动作"],
    genresEn: ["Stealth", "Action"],
    developers: ["Kojima Productions"],
    publishers: ["Xbox Game Studios"],
    storeUrl: null,
    source: "curated",
    summary: "小岛秀夫打造的次世代动作谍报游戏，2026 年 9 月起由 Xbox Game Studios 接手发行。",
    summaryEn: "A next-generation action espionage game by Kojima Productions, published by Xbox Game Studios since September 2026.",
  },
  {
    appid: 3230960,
    title: "Exodus",
    titleEn: "Exodus",
    releaseDate: "2027-04-07",
    releaseWindow: null,
    comingSoon: true,
    platforms: ["PC", "PlayStation", "Xbox"],
    genres: ["动作角色扮演", "科幻"],
    genresEn: ["Action RPG", "Sci-Fi"],
    developers: ["Archetype Entertainment"],
    publishers: ["Wizards of the Coast"],
    storeUrl: "https://store.steampowered.com/app/3230960/",
    source: "curated",
    summary: "前 BioWare 核心团队打造的科幻叙事 RPG，主打时间膨胀抉择，定档 2027 年 4 月 7 日发售。",
    summaryEn: "A sci-fi narrative RPG from former BioWare veterans built around time dilation, launching April 7, 2027.",
  },
  {
    appid: 2719590,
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
    storeUrl: "https://store.steampowered.com/app/2719590/",
    source: "curated",
    summary: "《无人深空》开发商打造的奇幻开放世界新作，舞台是一颗等比尺度的完整星球。",
    summaryEn: "Hello Games' fantasy sandbox adventure set on a single planet scaled to Earth.",
  },
];

const LOW_SIGNAL_TERMS_EN =
  "(?:prologue|demo|play\\s*test|(?:original(?:\\s+game)?\\s+)?soundtrack|ost|(?:digital\\s+)?art\\s*book|dlc|season\\s+pass|expansion\\s+pass|supporter\\s+pack)";
const LOW_SIGNAL_RELEASE_EN_RE = new RegExp(
  `(?:^|\\s+|[:：—–\\-|/(（\\[]\\s*)${LOW_SIGNAL_TERMS_EN}(?:\\s+(?:vol\\.?\\s*\\d+|\\d+|pack|edition|version|bundle))?(?:\\s*[(（][^()（）]{1,24}[)）])?(?=\\s*(?:[)）\\]]|$|[:：|/])|\\s+[-–—])`,
  "i",
);
const LOW_SIGNAL_RELEASE_ZH_RE =
  /(?:游戏试玩版|遊戲試玩版|试玩版|試玩版|游戏体验版|遊戲體驗版|体验版|體驗版|测试版|測試版|原声带|原聲帶|原声集|原聲集|美术集|美術集|设定集|設定集|季票|扩充票|擴充票)(?:$|[\s:：—–\-|/(（)）\]、，.])|(?:^|[\s:：—–\-|/(（[])(?:试玩|試玩|序章)(?:版)?(?:$|[\s)）\]])|(?:试玩|試玩|序章)$/;
const LOW_SIGNAL_SPAM_EN_RE =
  /(?:^|[\s:：—–\-|/(（[])(?:hentai|nsfw|futanari|porn(?:ographic)?|erotic\s+novel|nude\s+patch|uncensored\s+patch|adult\s+(?:only|patch)|18\+\s*(?:patch|dlc)|sex\s+with\s+(?:hitler|stalin|putin|trump|biden|girls|femboys|furry)|furry\s+hitler|asset\s+flip|starter\s+pack|cosmetic\s+pack|skin\s+pack|weapon\s+pack|currency\s+pack|sound\s+effect(?:s)?\s+pack|wallpaper(?:s)?\s+pack|avatar(?:s)?\s+pack|deluxe\s+(?:edition\s+)?upgrade|collector'?s\s+edition\s+upgrade|pre-?order\s+bonus)(?:$|[\s)）\].,:!！?？—–-])/i;
const LOW_SIGNAL_SPAM_ZH_RE =
  /(?:成人补丁|成人內容|成人内容|去码补丁|去碼補丁|无码补丁|無碼補丁|涩涩|黄油|绅士补丁|紳士補丁|豪华版升级|豪華版升級|典藏版升级|典藏版升級|预购奖励|預購獎勵|皮肤包|外觀包|外观包|武器包|新手礼包|新手禮包|货币包|貨幣包|壁纸包|壁紙包|头像包|頭像包|音效包)/;
const HAN_RE = /\p{Script=Han}/u;
/** 仅匹配真正的平假名/片假名字母，排除中文标题偶用的间隔号 ・(\u30fb) 与长音符号 ー(\u30fc)。 */
const JP_KANA_LETTER_RE = /[\u3041-\u3096\u309d-\u309f\u30a1-\u30fa\u30fd-\u30ff]/;
const LATIN_LETTER_RE = /[A-Za-z]/;
const ADULT_TAG_IDS = new Set([9130]);
const SEXUAL_CONTENT_TAG_ID = 12095;

/** 当 Steam 中文名含日文假名而英文名为干净拉丁字母时，供中文视图优先展示英文名（保留原 title 供归一键与匹配）。 */
export function resolveReleaseTitleDisplayZh(title: string, titleEn?: string | null): string | undefined {
  const cleanTitle = title.trim();
  const cleanEn = titleEn?.trim();
  if (!cleanTitle || !cleanEn || cleanTitle === cleanEn) return undefined;
  if (!JP_KANA_LETTER_RE.test(cleanTitle)) return undefined;
  if (HAN_RE.test(cleanEn) || JP_KANA_LETTER_RE.test(cleanEn)) return undefined;
  if (!LATIN_LETTER_RE.test(cleanEn) || cleanEn.length < 2) return undefined;
  return cleanEn;
}

/** 严格标题键：保留版本后缀（如 Remastered），防止衍生版误伤人工前瞻本体。 */
export function strictReleaseTitleKey(title: string): string {
  if (!title) return "";
  const clean = title
    .replace(/[™®©℠]/g, "")
    .normalize("NFKC")
    .replace(/[《》〈〉「」『』【】]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "";
  return clean
    .replace(/['’`]/g, "")
    .replace(/[:：·•|｜/\\.,!?！？()[\]{}"“”‘’—–-]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/(\p{Script=Han})\s+(?=[\p{Script=Han}a-zA-Z0-9])/gu, "$1")
    .replace(/([a-zA-Z0-9])\s+(?=\p{Script=Han})/gu, "$1")
    .trim()
    .toLowerCase();
}

/** 人工前瞻唯一退役标识：有正整数 AppID 用 appid:<id>，否则用 curated:<严格英文/中文标题键>。 */
export function curatedIdentityKey(entry: Pick<ReleaseCalendarItem, "appid" | "title" | "titleEn">): string {
  if (entry.appid && Number.isSafeInteger(entry.appid) && entry.appid > 0) {
    return `appid:${entry.appid}`;
  }
  return `curated:${strictReleaseTitleKey(entry.titleEn ?? "") || strictReleaseTitleKey(entry.title)}`;
}

/** 过滤非游戏本体、成人/NSFW 与垃圾/营销包等低信号条目；避免误杀 Foo-Demo-Day、DLC Quest、试玩具、Frostpunk、GHOST、DemoMan 等正常作品。 */
export function isLowSignalReleaseTitle(title: string, titleEn?: string | null): boolean {
  return [title, titleEn ?? ""].some((raw) => {
    const clean = raw.trim();
    return Boolean(clean) && (
      LOW_SIGNAL_RELEASE_EN_RE.test(clean)
      || LOW_SIGNAL_RELEASE_ZH_RE.test(clean)
      || LOW_SIGNAL_SPAM_EN_RE.test(clean)
      || LOW_SIGNAL_SPAM_ZH_RE.test(clean)
    );
  });
}

function hasAdultSteamTags(tagids: readonly number[] | undefined): boolean {
  if (!tagids?.length) return false;
  return tagids.slice(0, 3).includes(SEXUAL_CONTENT_TAG_ID) || tagids.some((id) => ADULT_TAG_IDS.has(id));
}

/** 交错合并双区搜索候选 AppID 并去重，避免单区列表填满后饿死另一区。 */
export function interleaveUniqueAppids(primary: readonly number[], secondary: readonly number[]): number[] {
  const out: number[] = [];
  const seen = new Set<number>();
  const maxLen = Math.max(primary.length, secondary.length);
  for (let i = 0; i < maxLen; i++) {
    for (const list of [primary, secondary]) {
      const id = list[i];
      if (id === undefined || !Number.isSafeInteger(id) || id <= 0 || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
  }
  return out;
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

function validPositiveTimestamp(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * 45 天近期发售窗口边界（北京自然日）：
 * - comingSoon 归一化：releaseDate < today 时统一翻转 comingSoon=false 并保留 releaseDate（不再清空为 TBA）；releaseDate === today 不翻转。
 * - 近期发售保留区间：[cutoff, today] 闭区间（cutoff = addDays(today, -45)）；无日期或未来日期且 comingSoon=false 的不进入近期发售。
 */
function isWithinRecentWindow(releaseDate: string | null, today: string, cutoff: string): boolean {
  return Boolean(releaseDate && releaseDate >= cutoff && releaseDate <= today);
}

function buildSteamBrowseMaps(
  zhItems: readonly SteamBrowseReleaseItem[],
  enItems: readonly SteamBrowseReleaseItem[],
): {
  zhById: Map<number, SteamBrowseReleaseItem>;
  enById: Map<number, SteamBrowseReleaseItem>;
  zhIds: number[];
  enIds: number[];
} {
  const zhById = new Map<number, SteamBrowseReleaseItem>();
  const enById = new Map<number, SteamBrowseReleaseItem>();
  const zhIds: number[] = [];
  const enIds: number[] = [];

  for (const item of zhItems) {
    const appid = item.appid;
    if (!Number.isSafeInteger(appid) || (appid ?? 0) <= 0) continue;
    if (!zhById.has(appid!)) {
      zhById.set(appid!, item);
      zhIds.push(appid!);
    }
  }
  for (const item of enItems) {
    const appid = item.appid;
    if (!Number.isSafeInteger(appid) || (appid ?? 0) <= 0) continue;
    if (!enById.has(appid!)) {
      enById.set(appid!, item);
      enIds.push(appid!);
    }
  }
  return { zhById, enById, zhIds, enIds };
}

function normalizedReleaseEntry(
  zh: SteamBrowseReleaseItem | undefined,
  en: SteamBrowseReleaseItem | undefined,
  today: string,
): {
  titleZh: string;
  titleEn: string;
  explicitComingSoon: boolean | null;
  hasComingSoonConflict: boolean;
  comingSoon: boolean;
  releaseDate: string | null;
  releaseWindow: string | null;
} | null {
  if ((zh?.type !== undefined && zh.type !== 0) || (en?.type !== undefined && en.type !== 0)) return null;
  if ((zh?.content_descriptorids ?? []).some((id) => id === 3 || id === 4)) return null;
  if ((en?.content_descriptorids ?? []).some((id) => id === 3 || id === 4)) return null;
  if (hasAdultSteamTags(zh?.tagids) || hasAdultSteamTags(en?.tagids)) return null;

  const titleZh = zh?.name?.trim() || en?.name?.trim();
  const titleEn = en?.name?.trim() || titleZh;
  if (!titleZh || !titleEn) return null;
  if (isLowSignalReleaseTitle(titleZh, titleEn)) return null;

  // Preserve three-state coming-soon flags per region so missing or conflicted flags never trigger permanent retirement.
  const zhComingSoon = zh?.is_coming_soon ?? zh?.release?.is_coming_soon ?? null;
  const enComingSoon = en?.is_coming_soon ?? en?.release?.is_coming_soon ?? null;
  const explicitComingSoon = zhComingSoon ?? enComingSoon;
  const hasComingSoonConflict = zhComingSoon !== null && enComingSoon !== null && zhComingSoon !== enComingSoon;
  const releaseSec = validPositiveTimestamp(zh?.release?.steam_release_date)
    ?? validPositiveTimestamp(en?.release?.steam_release_date);
  const releaseDate = releaseSec ? beijingDate(releaseSec * 1000) : null;
  // Unified expiry policy: past releaseDate (< Beijing today) flips comingSoon to false while preserving releaseDate.
  const comingSoon = releaseDate && releaseDate < today ? false : Boolean(explicitComingSoon);
  const rawWindow = zh?.release?.custom_release_date_message?.trim()
    || en?.release?.custom_release_date_message?.trim()
    || null;
  const releaseWindow = rawWindow || (comingSoon && !releaseDate ? "TBA" : null);
  return { titleZh, titleEn, explicitComingSoon, hasComingSoonConflict, comingSoon, releaseDate, releaseWindow };
}

function indexCuratedForRetirement(
  curatedItems: readonly Pick<ReleaseCalendarItem, "appid" | "title" | "titleEn">[],
): Array<{ appid: number | null; identity: string; strictKeys: string[] }> {
  return curatedItems.map((entry) => ({
    appid: entry.appid && Number.isSafeInteger(entry.appid) && entry.appid > 0 ? entry.appid : null,
    identity: curatedIdentityKey(entry),
    strictKeys: [entry.title, entry.titleEn]
      .map((s) => (s ? strictReleaseTitleKey(s) : ""))
      .filter((k) => k.length >= 2),
  }));
}

/** 在 45 天窗口与 25 条限额裁剪前扫描全部已抓取 Steam 详情，仅在双区无冲突且显式未标即将发售且已到发售日时永久退役。 */
export function collectRetiredCuratedKeys(
  zhItems: readonly SteamBrowseReleaseItem[],
  enItems: readonly SteamBrowseReleaseItem[],
  curatedItems: readonly Pick<ReleaseCalendarItem, "appid" | "title" | "titleEn">[] = CURATED_RELEASES,
  nowMs = Date.now(),
): string[] {
  const today = beijingDate(nowMs);
  const { zhById, enById, zhIds, enIds } = buildSteamBrowseMaps(zhItems, enItems);
  const orderedIds = interleaveUniqueAppids(zhIds, enIds);
  const curatedIndexed = indexCuratedForRetirement(curatedItems);
  const retired = new Set<string>();

  for (const appid of orderedIds) {
    const meta = normalizedReleaseEntry(zhById.get(appid), enById.get(appid), today);
    if (!meta) continue;
    const confirmedReleased = !meta.hasComingSoonConflict
      && meta.explicitComingSoon === false
      && Boolean(meta.releaseDate && meta.releaseDate <= today);
    if (!confirmedReleased) continue;
    const itemStrictKeys = new Set(
      [meta.titleZh, meta.titleEn].map((s) => strictReleaseTitleKey(s)).filter((k) => k.length >= 2),
    );
    for (const curated of curatedIndexed) {
      const matches = curated.appid !== null
        ? curated.appid === appid
        : curated.strictKeys.some((k) => itemStrictKeys.has(k));
      if (matches) retired.add(curated.identity);
    }
  }
  return [...retired].sort();
}

/** 从缺少 retiredCuratedKeys 的旧快照中迁移已确认发售的 Steam 条目，防止首次升级时人工前瞻复活。 */
export function collectRetiredFromStoredItems(
  items: readonly StoredReleaseItem[],
  curatedItems: readonly Pick<ReleaseCalendarItem, "appid" | "title" | "titleEn">[] = CURATED_RELEASES,
  nowMs = Date.now(),
): string[] {
  const today = beijingDate(nowMs);
  const curatedIndexed = indexCuratedForRetirement(curatedItems);
  const retired = new Set<string>();

  for (const item of items) {
    if (item.source !== "steam") continue;
    if (isLowSignalReleaseTitle(item.title, item.titleEn)) continue;
    if (item.comingSoon || !item.releaseDate || item.releaseDate > today) continue;
    const itemAppid = item.appid && Number.isSafeInteger(item.appid) && item.appid > 0 ? item.appid : null;
    const itemStrictKeys = new Set(
      [item.title, item.titleEn].map((s) => (s ? strictReleaseTitleKey(s) : "")).filter((k) => k.length >= 2),
    );
    for (const curated of curatedIndexed) {
      const matches = curated.appid !== null
        ? itemAppid !== null && curated.appid === itemAppid
        : curated.strictKeys.some((k) => itemStrictKeys.has(k));
      if (matches) retired.add(curated.identity);
    }
  }
  return [...retired].sort();
}

/** 合并既有快照退役键（缺失时从旧 Steam 条目迁移）与本轮新确认的退役键。 */
export function mergeRetiredCuratedKeys(
  existing: ReleasesSnapshot,
  zhItems: readonly SteamBrowseReleaseItem[],
  enItems: readonly SteamBrowseReleaseItem[],
  curatedItems: readonly Pick<ReleaseCalendarItem, "appid" | "title" | "titleEn">[] = CURATED_RELEASES,
  nowMs = Date.now(),
): string[] {
  const base = existing.retiredCuratedKeys ?? collectRetiredFromStoredItems(existing.items, curatedItems, nowMs);
  const fresh = collectRetiredCuratedKeys(zhItems, enItems, curatedItems, nowMs);
  return [...new Set([...base, ...fresh])].sort();
}

/**
 * 将双语 Steam IStoreBrowseService/GetItems/v1/ 响应归并为 StoredReleaseItem[]：
 * 取 zhItems 与 enItems 并集（优先按 preferredOrder 排序，否则交错公平排序），
 * 保留双区 type 与 content_descriptorids 3/4 过滤，按详情真实 comingSoon 与 45 天窗口分桶后再分别限额（45 upcoming + 25 recent）。
 */
export function parseSteamReleaseItems(
  zhItems: readonly SteamBrowseReleaseItem[],
  enItems: readonly SteamBrowseReleaseItem[],
  nowMs = Date.now(),
  preferredOrder?: readonly number[],
): StoredReleaseItem[] {
  const today = beijingDate(nowMs);
  const cutoff = addDays(today, -RELEASES_SOURCE.recentDays);
  const { zhById, enById, zhIds, enIds } = buildSteamBrowseMaps(zhItems, enItems);
  const interleavedIds = interleaveUniqueAppids(zhIds, enIds);
  const orderedIds: number[] = [];
  const seen = new Set<number>();
  if (preferredOrder?.length) {
    for (const appid of preferredOrder) {
      if (!Number.isSafeInteger(appid) || appid <= 0 || seen.has(appid)) continue;
      if (!zhById.has(appid) && !enById.has(appid)) continue;
      seen.add(appid);
      orderedIds.push(appid);
    }
  }
  for (const appid of interleavedIds) {
    if (seen.has(appid)) continue;
    seen.add(appid);
    orderedIds.push(appid);
  }

  const upcoming: StoredReleaseItem[] = [];
  const recent: StoredReleaseItem[] = [];

  for (const appid of orderedIds) {
    const zh = zhById.get(appid);
    const en = enById.get(appid);
    const meta = normalizedReleaseEntry(zh, en, today);
    if (!meta) continue;
    const { titleZh, titleEn, comingSoon, releaseDate, releaseWindow } = meta;

    if (comingSoon) {
      if (upcoming.length >= RELEASES_SOURCE.maxUpcomingSteamItems) continue;
    } else if (isWithinRecentWindow(releaseDate, today, cutoff)) {
      if (recent.length >= RELEASES_SOURCE.maxRecentSteamItems) continue;
    } else {
      continue;
    }

    const storeUrl = `https://store.steampowered.com/app/${appid}/`;
    const image = resolveCover(zh?.assets ?? en?.assets, titleZh, storeUrl);
    const summaryZh = zh?.basic_info?.short_description?.trim() || null;
    const summaryEn = en?.basic_info?.short_description?.trim() || null;
    const devs = names(en?.basic_info?.developers ?? zh?.basic_info?.developers);
    const pubs = names(en?.basic_info?.publishers ?? zh?.basic_info?.publishers);

    const parsedItem: StoredReleaseItem = {
      appid,
      title: titleZh,
      titleEn,
      releaseDate,
      releaseWindow,
      comingSoon,
      platforms: steamPlatforms(zh?.platforms ?? en?.platforms),
      developers: devs,
      publishers: pubs,
      storeUrl,
      source: "steam",
      image,
      summary: summaryZh,
      summaryEn,
    };

    if (comingSoon) upcoming.push(parsedItem);
    else recent.push(parsedItem);
  }

  return [...upcoming, ...recent];
}

/** 合并 Steam 抓取结果与人工前瞻（按 appid / 归一标题去重），并按月份升序 -> 同月热点/curated/日期 -> TBA -> 近期发售排序。 */
export function sortReleases<T extends {
  appid?: number | null;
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
    const sa = a.source === "curated" ? 0 : 1;
    const sb = b.source === "curated" ? 0 : 1;
    const titleCmp = (a.titleEn ?? a.title).localeCompare(b.titleEn ?? b.title, "en-US");
    const appidCmp = (a.appid ?? Number.MAX_SAFE_INTEGER) - (b.appid ?? Number.MAX_SAFE_INTEGER);
    if (ba === 0) {
      // Sort strictly by calendar month (YYYY-MM) ascending first so month group headings never invert.
      const monthCmp = (a.releaseDate ?? "").slice(0, 7).localeCompare((b.releaseDate ?? "").slice(0, 7), "en-US");
      if (monthCmp !== 0) return monthCmp;
      return newsA - newsB
        || nb - na
        || sa - sb
        || (a.releaseDate ?? "").localeCompare(b.releaseDate ?? "", "en-US")
        || titleCmp
        || appidCmp;
    }
    if (ba === 1) {
      return newsA - newsB
        || nb - na
        || sa - sb
        || (a.releaseWindow ?? "ZZZ").localeCompare(b.releaseWindow ?? "ZZZ", "en-US")
        || titleCmp
        || appidCmp;
    }
    return newsA - newsB
      || nb - na
      || (b.releaseDate ?? "").localeCompare(a.releaseDate ?? "", "en-US")
      || sa - sb
      || titleCmp
      || appidCmp;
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
  summarySource?: "native" | "translated" | "en";
  titleDisplayZh?: string;
  highSignal?: boolean;
}>(
  steamItems: readonly T[],
  curatedItems: readonly T[],
  nowMs = Date.now(),
  retiredCuratedKeys?: ReadonlySet<string>,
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

  // Merge Steam and curated BEFORE applying the 45-day window cutoff so expired Steam releases
  // suppress matching curated TBA entries instead of letting them resurrect without AppID/date.
  for (const rawItem of steamItems) {
    if (isLowSignalReleaseTitle(rawItem.title, rawItem.titleEn)) continue;
    const comingSoon = rawItem.releaseDate && rawItem.releaseDate < today ? false : rawItem.comingSoon;
    const item: T = { ...rawItem, comingSoon, platforms: [...rawItem.platforms] };
    const keys = [item.titleEn, item.title].map((s) => (s ? normalizeGameKey(s) : "")).filter((k) => k.length >= 2);
    const matchIdx = (item.appid ? byAppid.get(item.appid) : undefined) ?? keys.map((k) => byKey.get(k)).find((i) => {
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
    const curated: T = { ...rawCurated, comingSoon, platforms: [...rawCurated.platforms] };
    const keys = [curated.titleEn, curated.title].map((s) => (s ? normalizeGameKey(s) : "")).filter((k) => k.length >= 2);
    const matchIdx = (curated.appid ? byAppid.get(curated.appid) : undefined) ?? keys.map((k) => byKey.get(k)).find((i) => {
      if (i === undefined) return false;
      const existing = merged[i]!;
      return !(curated.appid && existing.appid && curated.appid !== existing.appid);
    });
    if (matchIdx !== undefined) {
      const target = merged[matchIdx]!;
      const platforms = [...new Set([...target.platforms, ...curated.platforms])];
      const targetStillComingSoon = target.comingSoon && (!target.releaseDate || target.releaseDate >= today);
      merged[matchIdx] = {
        ...target,
        title: !/\p{Script=Han}/u.test(target.title) && /\p{Script=Han}/u.test(curated.title) ? curated.title : target.title,
        // Never overwrite an already-released item back to comingSoon or restore TBA onto it.
        comingSoon: targetStillComingSoon,
        platforms,
        genres: target.genres?.length ? target.genres : curated.genres,
        genresEn: target.genresEn?.length ? target.genresEn : curated.genresEn,
        developers: target.developers?.length ? target.developers : curated.developers,
        publishers: target.publishers?.length ? target.publishers : curated.publishers,
        summary: target.summary || curated.summary,
        summaryEn: target.summaryEn || curated.summaryEn,
        summarySource: target.summary ? target.summarySource : curated.summarySource,
        image: target.image ?? curated.image,
        releaseWindow: targetStillComingSoon ? (target.releaseWindow || curated.releaseWindow) : target.releaseWindow,
      };
      continue;
    }
    if (retiredCuratedKeys?.size) {
      const hasAppid = Boolean(curated.appid && Number.isSafeInteger(curated.appid) && curated.appid > 0);
      const strictKeys = [curated.titleEn, curated.title]
        .map((s) => (s ? strictReleaseTitleKey(s) : ""))
        .filter((k) => k.length >= 2);
      const isRetired = retiredCuratedKeys.has(curatedIdentityKey(curated))
        || (!hasAppid && strictKeys.some((k) => retiredCuratedKeys.has(k)));
      if (isRetired) continue;
    }
    const idx = merged.length;
    merged.push({
      ...curated,
      slug: curated.slug ?? toGameSlug(curated.titleEn ?? curated.title, curated.title, curated.appid),
    });
    register(curated, idx);
  }

  // Final 45-day window filter: keep upcoming entries and released entries within [cutoff, today].
  const visible = merged.filter((item) => item.comingSoon || isWithinRecentWindow(item.releaseDate, today, cutoff));
  return sortReleases(visible);
}
