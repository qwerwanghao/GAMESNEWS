// 游戏实体归一、URL slug 生成与站内检索词提取（纯函数，无数据库与网络副作用）。
import { createHash } from "node:crypto";
import { beijingDate } from "@gamesnews/contracts/time";
import type {
  CatalogMetadataEntry,
  CatalogMetadataSnapshot,
  FreeOffer,
  GameHubDetail,
  GameHubPickBadge,
  GameHubRankingBadge,
  GameHubRegionDetail,
  GameHubRegionSummary,
  GameHubSummary,
  GenreRankingGame,
  GenreRankingView,
  OffersResponse,
  PickCollectionView,
  RankingsResponse,
  ReleaseCalendarItem,
  ReleasesResponse,
  SteamHistoricalLowDeal,
  SteamPriceWatch,
} from "./contracts.ts";
import { regionSummaryFor, sortGamesForDisplay } from "./games-sort.ts";
import { GENRE_RANKINGS, translateSteamReviewLabel, type GenreRankingConfig } from "./rankings.ts";
import { pickBetterCover } from "./steam-cover.ts";

export { regionSummaryFor, sortGamesForDisplay };

export const MAX_CATALOG_GAMES = 400;

export const EDITION_SUFFIX_RE =
  /(?:\s+|[:：—–-]\s*)(?:终极版|豪华版|增强版|标准版|黄金版|数字版|完全版|年度版|导演剪辑版|决定版|重制版|纪念版|典藏版|Special Edition|Deluxe Edition|Ultimate Edition|Standard Edition|Gold Edition|Enhanced(?: Edition)?|Complete Edition|Definitive Edition|Digital Edition|Game of the Year Edition|GOTY Edition|Director'?s Cut|Remastered|Anniversary Edition|Collector'?s Edition)$/i;

const GENERIC_EN_TERMS = new Set([
  "game", "games", "play", "free", "online", "edition", "steam", "demo", "pack", "bundle",
  "simulator", "series", "collection", "remastered", "redux", "complete", "ultimate",
  "deluxe", "standard", "special", "gold", "goty", "beta", "alpha", "test", "prologue",
  "chapter", "part", "story", "stories", "tale", "tales", "world", "wars", "life", "love",
  "home", "hero", "heroes", "star", "stars", "dark", "lost", "last", "dead", "fire", "iron",
  "time", "city", "town", "land", "lands", "wild", "real", "true", "best", "full", "more",
  "over", "into", "from", "with", "that", "this", "what", "when", "your", "their", "them",
  "mystery",
]);

const GENERIC_ZH_TERMS = new Set([
  "游戏", "版", "中文", "中文版", "完全版", "终极版", "豪华版", "标准版", "年度版",
  "神秘游戏", "免费", "联机", "在线", "重制版", "决定版", "重置版", "测试", "试玩",
]);

const HAN_RE = /\p{Script=Han}/u;
const ASCII_WORD_RE = /^[a-z0-9][a-z0-9\s:'&+.-]*$/i;
const BILINGUAL_NOISE_PREFIX_RE = /^(?:part|vol|volume|ep|episode|chapter|season|edition|deluxe|ultimate|special|standard|complete|definitive|director|collector|anniversary|remake|remastered|hd|vr|goty|game of the year)\b/i;

const GENRE_BY_SLUG = new Map<string, GenreRankingConfig>();
const GENRE_BY_LABEL = new Map<string, GenreRankingConfig>();
const GENRE_BY_LABEL_EN = new Map<string, GenreRankingConfig>();
for (const cfg of GENRE_RANKINGS) {
  GENRE_BY_SLUG.set(cfg.slug, cfg);
  GENRE_BY_LABEL.set(cfg.label, cfg);
  GENRE_BY_LABEL_EN.set(cfg.labelEn.toLowerCase(), cfg);
}

function countHanChars(text: string): number {
  let n = 0;
  for (const ch of text) {
    if (HAN_RE.test(ch)) n++;
  }
  return n;
}

/**
 * 识别 Steam 商店常见的双语合并标题并提取完整的双语标题对，绝不拆分冒号标题（如 "漫威：刀锋战士"）或纯英文斜杠标题（如 "Fate/EXTRA Record"）：
 * - 斜杠分隔："人类一败涂地 / Human Fall Flat"（恰好一边含汉字、一边纯拉丁字母）
 * - 空格分隔："潜水员戴夫 DAVE THE DIVER"（中文前缀 + 至少 2 个英文单词的纯 ASCII 后缀，且前缀不以冒号/破折号结尾）
 */
export function extractBilingualTitles(raw: string): string[] {
  if (!raw) return [];
  let clean = raw
    .replace(/[™®©℠]/g, "")
    .normalize("NFKC")
    .replace(/[《》〈〉「」『』【】]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  for (let i = 0; i < 3; i++) {
    const stripped = clean.replace(EDITION_SUFFIX_RE, "").trim();
    if (!stripped || stripped === clean) break;
    clean = stripped;
  }
  if (!clean) return [];

  // 1. Slash / fullwidth bar bilingual pair: exactly one Han side and one Latin side.
  const slashParts = clean.split(/\s*[/／|｜]\s*/).map((p) => p.trim()).filter(Boolean);
  if (slashParts.length === 2) {
    const [a, b] = slashParts as [string, string];
    const aHasHan = HAN_RE.test(a);
    const bHasHan = HAN_RE.test(b);
    if (aHasHan !== bHasHan) {
      const zh = aHasHan ? a : b;
      const en = aHasHan ? b : a;
      if (countHanChars(zh) >= 2 && /[a-z]/i.test(en) && en.length >= 3 && !/[a-z]{3,}/i.test(zh)) {
        return [zh, en];
      }
    }
  }

  // 2. Space-separated Han prefix + multi-word ASCII suffix: "潜水员戴夫 DAVE THE DIVER".
  const hanThenAscii = /^(.+?)\s+([A-Za-z][A-Za-z0-9\s:'’&!+.,–—-]*)$/.exec(clean);
  if (hanThenAscii) {
    const zh = hanThenAscii[1]!.trim();
    const en = hanThenAscii[2]!.trim();
    const words = en.split(/\s+/).filter((w) => /[a-z]/i.test(w));
    const letters = (en.match(/[a-z]/gi) ?? []).length;
    if (
      HAN_RE.test(zh)
      && countHanChars(zh) >= 2
      && !/[:：—–-]$/.test(zh)
      && !/[a-z]{3,}/i.test(zh)
      && !HAN_RE.test(en)
      && words.length >= 2
      && letters >= 4
      && !BILINGUAL_NOISE_PREFIX_RE.test(en)
    ) {
      return [zh, en];
    }
  }

  // 3. Space-separated multi-word ASCII prefix + Han suffix: "DAVE THE DIVER 潜水员戴夫".
  const asciiThenHan = /^([A-Za-z][A-Za-z0-9\s:'’&!+.,–—-]*?)\s+(\p{Script=Han}.+)$/u.exec(clean);
  if (asciiThenHan) {
    const en = asciiThenHan[1]!.trim();
    const zh = asciiThenHan[2]!.trim();
    const words = en.split(/\s+/).filter((w) => /[a-z]/i.test(w));
    const letters = (en.match(/[a-z]/gi) ?? []).length;
    if (
      !HAN_RE.test(en)
      && !/[:：—–-]$/.test(en)
      && words.length >= 2
      && letters >= 4
      && !BILINGUAL_NOISE_PREFIX_RE.test(en)
      && countHanChars(zh) >= 2
      && !/[a-z]{3,}/i.test(zh)
    ) {
      return [zh, en];
    }
  }

  return [];
}

function shortHash(input: string): string {
  return createHash("sha1").update(input.normalize("NFKC").trim().toLowerCase()).digest("hex").slice(0, 8);
}

/** 从 Steam 商店 URL 提取正整数 AppID。 */
export function extractSteamAppid(url: string | null | undefined): number | null {
  if (!url) return null;
  const match = /^https?:\/\/store\.steampowered\.com\/app\/(\d+)(?:\/|$|\?)/i.exec(url.trim());
  if (!match) return null;
  const id = Number.parseInt(match[1]!, 10);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** 从 Epic 商店商品 URL 提取去地区规范键（/zh-CN/p/<slug> 与 /en-US/p/<slug> 统一映射为 epic:<slug>）。 */
export function extractEpicProductKey(url: string | null | undefined): string | null {
  if (!url) return null;
  const parsed = URL.parse(url.trim());
  if (!parsed || parsed.protocol !== "https:" || parsed.hostname !== "store.epicgames.com") return null;
  const match = /^(?:\/[a-z]{2}(?:-[a-z]{2})?)?\/p\/([a-z0-9_-]+)(?:\/home)?\/?$/i.exec(parsed.pathname);
  if (!match) return null;
  return `epic:${match[1]!.toLowerCase()}`;
}

/** 归一游戏名用于跨源去重匹配：剥离版本后缀、商标符号、标点并统一小写与单空格。 */
export function normalizeGameKey(title: string): string {
  if (!title) return "";
  let clean = title
    .replace(/[™®©℠]/g, "")
    .normalize("NFKC")
    .replace(/[《》〈〉「」『』【】]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "";
  // Repeatedly peel trailing edition labels (e.g., "Game — Deluxe Edition").
  for (let i = 0; i < 3; i++) {
    const stripped = clean.replace(EDITION_SUFFIX_RE, "").trim();
    if (!stripped || stripped === clean) break;
    clean = stripped;
  }
  return clean
    .replace(/['’`]/g, "")
    .replace(/[:：·•|｜/\\.,!?！？()[\]{}"“”‘’—–-]+/g, " ")
    .replace(/\s+/g, " ")
    // Collapse spaces adjacent to Han characters so "赛博朋克 2077" and "赛博朋克2077" unify without merging ASCII words.
    .replace(/(\p{Script=Han})\s+(?=[\p{Script=Han}a-zA-Z0-9])/gu, "$1")
    .replace(/([a-zA-Z0-9])\s+(?=\p{Script=Han})/gu, "$1")
    .trim()
    .toLowerCase();
}

function asciiKebab(raw: string): string {
  let clean = raw
    .replace(/[™®©℠]/g, "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[《》〈〉「」『』【】]/g, " ")
    .trim();
  for (let i = 0; i < 3; i++) {
    const stripped = clean.replace(EDITION_SUFFIX_RE, "").trim();
    if (!stripped || stripped === clean) break;
    clean = stripped;
  }
  const slug = clean
    .replace(/['’`]/g, "")
    .replace(/&/g, " and ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!slug) return "";
  if (slug.length <= 72) return slug;
  const clipped = slug.slice(0, 72);
  const lastDash = clipped.lastIndexOf("-");
  return (lastDash >= 24 ? clipped.slice(0, lastDash) : clipped).replace(/-+$/g, "");
}

function isValidSlugCandidate(slug: string): boolean {
  if (!slug) return false;
  if (/^\d+$/.test(slug)) return false;
  if (slug.length < 2) return false;
  return true;
}

/** 生成稳定的 ASCII kebab-case slug；纯中文、纯数字（如 "2"/"4"/"5"）或过短片段回退为 steam-<appid> 或 game-<hash>。 */
export function toGameSlug(nameEn: string, nameZh?: string | null, appid?: number | null): string {
  const fromEn = asciiKebab(nameEn || "");
  if (isValidSlugCandidate(fromEn)) return fromEn;
  const fromZhLatin = nameZh ? asciiKebab(nameZh) : "";
  if (isValidSlugCandidate(fromZhLatin)) return fromZhLatin;
  if (Number.isSafeInteger(appid) && (appid ?? 0) > 0) return `steam-${appid}`;
  return `game-${shortHash(nameZh || nameEn || "unknown")}`;
}

export interface CatalogSources {
  offers?: OffersResponse | null;
  rankings?: RankingsResponse | { genres?: GenreRankingView[] | Record<string, { items?: GenreRankingGame[]; itemsEn?: GenreRankingGame[] }> } | null;
  releases?: ReleasesResponse | null;
  picks?: readonly PickCollectionView[] | null;
  metadata?: CatalogMetadataSnapshot | null;
}

interface RankingPriceState {
  isFree: boolean;
  finalPrice: number | null;
  normalPrice: number | null;
  discountPercent: number;
  currency: "CNY" | "USD";
}

interface MutableRegionState {
  storeUrl: string | null;
  freebie: FreeOffer | null;
  steamLow: SteamHistoricalLowDeal | null;
  steamWatch: SteamPriceWatch | null;
  rankingPrice: RankingPriceState | null;
}

interface MutableGame {
  id: string;
  tier: number;
  order: number;
  appid: number | null;
  epicKey: string | null;
  pickBridgeIsolated: boolean;
  title: string;
  titleEn: string;
  keys: Set<string>;
  platforms: Set<string>;
  genres: Set<string>;
  genresEn: Set<string>;
  genreSlugs: Set<string>;
  developers: Set<string>;
  publishers: Set<string>;
  releaseDate: string | null;
  releaseWindow: string | null;
  comingSoon: boolean;
  storeUrl: string | null;
  shortDescription: string | null;
  shortDescriptionEn: string | null;
  reviewPercent: number | null;
  reviewCount: number | null;
  reviewLabel: string | null;
  image: GameHubDetail["image"];
  zh: MutableRegionState;
  en: MutableRegionState;
  rankings: Map<string, GameHubRankingBadge>;
  picks: GameHubPickBadge[];
  inReleases: boolean;
  topRank: number | null;
  latestPickYear: number | null;
}

export interface BuiltCatalog {
  games: GameHubDetail[];
  summaries: GameHubSummary[];
  bySlug: Map<string, GameHubDetail>;
  byAppid: Map<number, string>;
  byKey: Map<string, string>;
  resolveSlug: (input: { appid?: number | null; title?: string | null; titleEn?: string | null; url?: string | null }) => string | undefined;
}

function addAll(target: Set<string>, values: readonly (string | null | undefined)[] | undefined): void {
  if (!values) return;
  for (const v of values) {
    const clean = v?.trim();
    if (clean) target.add(clean);
  }
}

function addGenres(
  entry: MutableGame,
  genres?: readonly (string | null | undefined)[],
  genresEn?: readonly (string | null | undefined)[],
  genreSlugs?: readonly (string | null | undefined)[],
): void {
  for (const raw of genreSlugs ?? []) {
    const slug = raw?.trim();
    const cfg = slug ? GENRE_BY_SLUG.get(slug) : undefined;
    if (cfg) {
      entry.genreSlugs.add(cfg.slug);
      entry.genres.add(cfg.label);
      entry.genresEn.add(cfg.labelEn);
    }
  }
  for (const raw of genres ?? []) {
    const clean = raw?.trim();
    if (!clean) continue;
    entry.genres.add(clean);
    const cfg = GENRE_BY_LABEL.get(clean) ?? GENRE_BY_LABEL_EN.get(clean.toLowerCase()) ?? GENRE_BY_SLUG.get(clean);
    if (cfg) {
      entry.genreSlugs.add(cfg.slug);
      entry.genresEn.add(cfg.labelEn);
    }
  }
  for (const raw of genresEn ?? []) {
    const clean = raw?.trim();
    if (!clean) continue;
    entry.genresEn.add(clean);
    const cfg = GENRE_BY_LABEL_EN.get(clean.toLowerCase()) ?? GENRE_BY_LABEL.get(clean) ?? GENRE_BY_SLUG.get(clean);
    if (cfg) {
      entry.genreSlugs.add(cfg.slug);
      entry.genres.add(cfg.label);
    }
  }
}

function mergeReview(
  entry: MutableGame,
  percent: number | null | undefined,
  count: number | null | undefined,
  label: string | null | undefined,
): void {
  const validPct = typeof percent === "number" && Number.isSafeInteger(percent) && percent >= 0 && percent <= 100 ? percent : null;
  const validCnt = typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? count : null;
  const validLabel = translateSteamReviewLabel(label, "zh");
  if (validPct === null && validCnt === null && !validLabel) return;

  const prevCnt = entry.reviewCount ?? -1;
  const incomingCnt = validCnt ?? -1;
  if (entry.reviewPercent === null && validPct !== null) entry.reviewPercent = validPct;
  else if (validPct !== null && incomingCnt > prevCnt) entry.reviewPercent = validPct;

  if (validCnt !== null && incomingCnt > prevCnt) entry.reviewCount = validCnt;

  if (!entry.reviewLabel && validLabel) entry.reviewLabel = validLabel;
  else if (validLabel && incomingCnt > prevCnt) entry.reviewLabel = validLabel;
}

function mergeTitle(current: string, candidate: string | null | undefined, preferHan: boolean): string {
  const clean = candidate?.trim();
  if (!clean) return current;
  if (!current) return clean;
  if (preferHan && HAN_RE.test(clean) && !HAN_RE.test(current)) return clean;
  if (!preferHan && !HAN_RE.test(clean) && HAN_RE.test(current)) return clean;
  return current;
}

function pickKey(title: string | null | undefined, titleEn: string | null | undefined): string[] {
  const out: string[] = [];
  const push = (raw: string | null | undefined) => {
    if (!raw) return;
    const key = normalizeGameKey(raw);
    if (key.length >= 2 && !out.includes(key)) out.push(key);
    for (const part of extractBilingualTitles(raw)) {
      const partKey = normalizeGameKey(part);
      if (partKey.length >= 2 && !out.includes(partKey)) out.push(partKey);
    }
  };
  push(titleEn);
  push(title);
  return out;
}

function isGenreArray(value: unknown): value is GenreRankingView[] {
  return Array.isArray(value);
}

function normalizeOfferViews(offers: OffersResponse | null | undefined): {
  zhFree: FreeOffer[];
  enFree: FreeOffer[];
  zhLows: SteamHistoricalLowDeal[];
  enLows: SteamHistoricalLowDeal[];
  zhWatch: SteamPriceWatch[];
  enWatch: SteamPriceWatch[];
} {
  if (!offers) return { zhFree: [], enFree: [], zhLows: [], enLows: [], zhWatch: [], enWatch: [] };
  const zh = offers.regions?.zh ?? offers;
  const en = offers.regions?.en;
  return {
    zhFree: zh.free ?? [],
    enFree: en?.free ?? [],
    zhLows: zh.steamLows ?? [],
    enLows: en?.steamLows ?? [],
    zhWatch: zh.steam ?? [],
    enWatch: en?.steam ?? [],
  };
}

function pickOfferCurrency(offer: FreeOffer, region: "zh" | "en"): boolean {
  const expected = region === "zh" ? "CNY" : "USD";
  return !offer.currency || offer.currency.toUpperCase() === expected;
}

function pairByAppid<T extends { appid: number }>(zhList: readonly T[], enList: readonly T[]): Array<{ appid: number; zh?: T; en?: T }> {
  const pairs = new Map<number, { appid: number; zh?: T; en?: T }>();
  for (const item of zhList) {
    if (!Number.isSafeInteger(item.appid) || item.appid <= 0) continue;
    const row = pairs.get(item.appid) ?? { appid: item.appid };
    if (!row.zh) row.zh = item;
    pairs.set(item.appid, row);
  }
  for (const item of enList) {
    if (!Number.isSafeInteger(item.appid) || item.appid <= 0) continue;
    const row = pairs.get(item.appid) ?? { appid: item.appid };
    if (!row.en) row.en = item;
    pairs.set(item.appid, row);
  }
  return [...pairs.values()];
}

function toRegionSummary(region: MutableRegionState): GameHubRegionSummary {
  if (region.steamLow) {
    return {
      hasFreebie: Boolean(region.freebie),
      hasSteamLow: true,
      discountPercent: region.steamLow.discountPercent,
      finalPrice: region.steamLow.finalPrice,
      normalPrice: region.steamLow.normalPrice,
      currency: region.steamLow.currency,
      freebieStartsAt: region.freebie?.startsAt ?? null,
      isFree: false,
      priceSource: "low",
    };
  }
  if (region.steamWatch) {
    return {
      hasFreebie: Boolean(region.freebie),
      hasSteamLow: false,
      discountPercent: region.steamWatch.discountPercent,
      finalPrice: region.steamWatch.finalPrice,
      normalPrice: region.steamWatch.normalPrice,
      currency: region.steamWatch.currency,
      freebieStartsAt: region.freebie?.startsAt ?? null,
      isFree: false,
      priceSource: "watch",
    };
  }
  if (region.rankingPrice) {
    return {
      hasFreebie: Boolean(region.freebie),
      hasSteamLow: false,
      discountPercent: region.rankingPrice.isFree ? 0 : region.rankingPrice.discountPercent,
      finalPrice: region.rankingPrice.isFree ? null : region.rankingPrice.finalPrice,
      normalPrice: region.rankingPrice.isFree ? null : region.rankingPrice.normalPrice,
      currency: region.rankingPrice.currency,
      freebieStartsAt: region.freebie?.startsAt ?? null,
      isFree: region.rankingPrice.isFree,
      priceSource: "ranking",
    };
  }
  if (region.freebie) {
    return {
      hasFreebie: true,
      hasSteamLow: false,
      discountPercent: null,
      finalPrice: null,
      normalPrice: null,
      currency: region.freebie.currency ?? null,
      freebieStartsAt: region.freebie.startsAt ?? null,
      isFree: false,
      priceSource: "freebie",
    };
  }
  return {
    hasFreebie: false,
    hasSteamLow: false,
    discountPercent: null,
    finalPrice: null,
    normalPrice: null,
    currency: null,
    freebieStartsAt: null,
    isFree: false,
    priceSource: null,
  };
}

function toRegionDetail(region: MutableRegionState): GameHubRegionDetail {
  return {
    ...toRegionSummary(region),
    storeUrl: region.storeUrl,
    freebie: region.freebie,
    steamLow: region.steamLow,
    steamWatch: region.steamWatch,
    priceHistory: [],
  };
}

/** 构造统一游戏目录（上限 MAX_CATALOG_GAMES=400），按入库资格保底截断并生成双区严格隔离的价格视图与展示排序。 */
export function buildGameCatalog(sources: CatalogSources, nowMs = Date.now()): BuiltCatalog {
  const today = beijingDate(nowMs);
  const entries: MutableGame[] = [];
  const alive = new Set<MutableGame>();
  const byAppidInternal = new Map<number, MutableGame>();
  const byKeyInternal = new Map<string, MutableGame>();
  const metadataByAppid = new Map<number, CatalogMetadataEntry>();
  for (const [k, entry] of Object.entries(sources.metadata?.items ?? {})) {
    const id = Number.isSafeInteger(entry.appid) && entry.appid > 0 ? entry.appid : Number.parseInt(k, 10);
    if (Number.isSafeInteger(id) && id > 0) metadataByAppid.set(id, entry);
  }
  let seq = 0;

  function mergeRegionState(target: MutableRegionState, incoming: MutableRegionState): void {
    if (!target.storeUrl && incoming.storeUrl) target.storeUrl = incoming.storeUrl;
    if (!target.freebie && incoming.freebie) target.freebie = incoming.freebie;
    if (!target.steamLow && incoming.steamLow) target.steamLow = incoming.steamLow;
    if (!target.steamWatch && incoming.steamWatch) target.steamWatch = incoming.steamWatch;
    if (!target.rankingPrice && incoming.rankingPrice) target.rankingPrice = incoming.rankingPrice;
  }

  function absorb(target: MutableGame, donor: MutableGame): MutableGame {
    if (target === donor || !alive.has(donor)) return target;
    // Never collapse two distinct curated picks, pick-bridge isolated entries into picks, or distinct store IDs.
    if (target.picks.length > 0 && donor.picks.length > 0) return target;
    if ((target.pickBridgeIsolated && donor.picks.length > 0) || (donor.pickBridgeIsolated && target.picks.length > 0)) return target;
    if (target.appid !== null && donor.appid !== null && target.appid !== donor.appid) return target;
    if (target.epicKey !== null && donor.epicKey !== null && target.epicKey !== donor.epicKey) return target;
    target.tier = Math.min(target.tier, donor.tier);
    target.order = Math.min(target.order, donor.order);
    target.pickBridgeIsolated = target.pickBridgeIsolated || donor.pickBridgeIsolated;
    if (!target.appid && donor.appid) {
      target.appid = donor.appid;
      byAppidInternal.set(donor.appid, target);
    }
    if (!target.epicKey && donor.epicKey) {
      target.epicKey = donor.epicKey;
    }
    target.title = mergeTitle(target.title, donor.title, true);
    target.titleEn = mergeTitle(target.titleEn, donor.titleEn, false);
    for (const k of donor.keys) {
      target.keys.add(k);
      const owner = byKeyInternal.get(k);
      if (!owner || owner === donor) byKeyInternal.set(k, target);
    }
    for (const v of donor.platforms) target.platforms.add(v);
    for (const v of donor.genres) target.genres.add(v);
    for (const v of donor.genresEn) target.genresEn.add(v);
    for (const v of donor.genreSlugs) target.genreSlugs.add(v);
    for (const v of donor.developers) target.developers.add(v);
    for (const v of donor.publishers) target.publishers.add(v);
    if (!target.releaseDate && donor.releaseDate) target.releaseDate = donor.releaseDate;
    if (!target.releaseWindow && donor.releaseWindow) target.releaseWindow = donor.releaseWindow;
    if (donor.comingSoon) target.comingSoon = true;
    if (!target.storeUrl && donor.storeUrl) target.storeUrl = donor.storeUrl;
    if (!target.shortDescription && donor.shortDescription) target.shortDescription = donor.shortDescription;
    if (!target.shortDescriptionEn && donor.shortDescriptionEn) target.shortDescriptionEn = donor.shortDescriptionEn;
    mergeReview(target, donor.reviewPercent, donor.reviewCount, donor.reviewLabel);
    target.image = pickBetterCover(target.image, donor.image);
    mergeRegionState(target.zh, donor.zh);
    mergeRegionState(target.en, donor.en);
    for (const [slug, badge] of donor.rankings) {
      const prev = target.rankings.get(slug);
      if (!prev || badge.rank < prev.rank) target.rankings.set(slug, badge);
    }
    target.picks.push(...donor.picks);
    target.inReleases = target.inReleases || donor.inReleases;
    if (donor.topRank !== null && (target.topRank === null || donor.topRank < target.topRank)) {
      target.topRank = donor.topRank;
    }
    if (donor.latestPickYear !== null && (target.latestPickYear === null || donor.latestPickYear > target.latestPickYear)) {
      target.latestPickYear = donor.latestPickYear;
    }
    if (donor.appid && byAppidInternal.get(donor.appid) === donor) {
      byAppidInternal.set(donor.appid, target);
    }
    for (const [k, v] of byKeyInternal) {
      if (v === donor) byKeyInternal.set(k, target);
    }
    alive.delete(donor);
    return target;
  }

  function findOrCreate(opts: {
    tier: number;
    appid?: number | null;
    epicKey?: string | null;
    title?: string | null;
    titleEn?: string | null;
    extraKeys?: readonly string[];
  }): MutableGame {
    const appid = Number.isSafeInteger(opts.appid) && (opts.appid ?? 0) > 0 ? opts.appid! : null;
    const epicKey = opts.epicKey?.trim().toLowerCase() || null;
    const meta = appid ? metadataByAppid.get(appid) : undefined;
    const keys = [...pickKey(opts.title, opts.titleEn)];
    if (meta) {
      for (const metaKey of pickKey(meta.titleZh, meta.titleEn)) {
        if (!keys.includes(metaKey)) keys.push(metaKey);
      }
    }
    for (const extra of opts.extraKeys ?? []) {
      const clean = extra?.trim().toLowerCase();
      if (clean && !keys.includes(clean)) keys.push(clean);
    }
    const matched: MutableGame[] = [];
    const seen = new Set<MutableGame>();
    const pushMatch = (candidate: MutableGame | undefined) => {
      if (!candidate || !alive.has(candidate) || seen.has(candidate)) return;
      // Distinct Steam appids or Epic product keys sharing the same normalized title must stay separate.
      if (appid !== null && candidate.appid !== null && candidate.appid !== appid) return;
      if (epicKey !== null && candidate.epicKey !== null && candidate.epicKey !== epicKey) return;
      seen.add(candidate);
      matched.push(candidate);
    };
    const appidMatch = appid ? byAppidInternal.get(appid) : undefined;
    if (appidMatch) pushMatch(appidMatch);
    for (const k of keys) pushMatch(byKeyInternal.get(k));

    // If a single bilingual record matches two distinct curated picks and its appid is not already bound to a pick,
    // keep both picks untouched without absorbing either pick or claiming conflicting pick keys.
    const distinctPickMatches = matched.filter((entry) => entry.picks.length > 0);
    const appidAlreadyBoundToPick = Boolean(appidMatch && appidMatch.picks.length > 0);
    const hasPickBridgeConflict = !appidAlreadyBoundToPick && distinctPickMatches.length >= 2;

    if (hasPickBridgeConflict && appidMatch) {
      appidMatch.pickBridgeIsolated = true;
      if (opts.tier < appidMatch.tier) appidMatch.tier = opts.tier;
      if (epicKey && !appidMatch.epicKey) appidMatch.epicKey = epicKey;
      appidMatch.title = mergeTitle(appidMatch.title, opts.title, true);
      appidMatch.titleEn = mergeTitle(appidMatch.titleEn, opts.titleEn, false);
      return appidMatch;
    }

    let existing = hasPickBridgeConflict ? undefined : matched[0];
    if (existing) {
      // Secondary-merge any previously split entries that now match via a newly learned English, Chinese, or store key.
      const blockedByPick = new Set<MutableGame>();
      for (const other of matched.slice(1)) {
        if (existing.appid !== null && other.appid !== null && existing.appid !== other.appid) continue;
        if (existing.epicKey !== null && other.epicKey !== null && existing.epicKey !== other.epicKey) continue;
        if (
          (existing.picks.length > 0 && other.picks.length > 0)
          || (existing.pickBridgeIsolated && other.picks.length > 0)
          || (other.pickBridgeIsolated && existing.picks.length > 0)
        ) {
          blockedByPick.add(other);
          continue;
        }
        const primary = existing.tier < other.tier || (existing.tier === other.tier && existing.order <= other.order) ? existing : other;
        const donor = primary === existing ? other : existing;
        existing = absorb(primary, donor);
      }
      if (opts.tier < existing.tier) existing.tier = opts.tier;
      if (appid && !existing.appid) {
        existing.appid = appid;
        byAppidInternal.set(appid, existing);
      }
      if (epicKey && !existing.epicKey) {
        existing.epicKey = epicKey;
      }
      for (const k of keys) {
        const owner = byKeyInternal.get(k);
        if (owner && blockedByPick.has(owner)) continue;
        existing.keys.add(k);
        if (!owner) byKeyInternal.set(k, existing);
      }
      existing.title = mergeTitle(existing.title, opts.title, true);
      existing.titleEn = mergeTitle(existing.titleEn, opts.titleEn, false);
      return existing;
    }
    const title = opts.title?.trim() || opts.titleEn?.trim() || (appid ? `Steam #${appid}` : "Untitled");
    const titleEn = opts.titleEn?.trim() || (!HAN_RE.test(title) ? title : "") || title;
    const created: MutableGame = {
      id: `g-${seq++}`,
      tier: opts.tier,
      order: seq,
      appid,
      epicKey,
      pickBridgeIsolated: hasPickBridgeConflict,
      title,
      titleEn,
      keys: new Set(hasPickBridgeConflict ? [] : keys),
      platforms: new Set(),
      genres: new Set(),
      genresEn: new Set(),
      genreSlugs: new Set(),
      developers: new Set(),
      publishers: new Set(),
      releaseDate: null,
      releaseWindow: null,
      comingSoon: false,
      storeUrl: null,
      shortDescription: null,
      shortDescriptionEn: null,
      reviewPercent: null,
      reviewCount: null,
      reviewLabel: null,
      image: null,
      zh: { storeUrl: null, freebie: null, steamLow: null, steamWatch: null, rankingPrice: null },
      en: { storeUrl: null, freebie: null, steamLow: null, steamWatch: null, rankingPrice: null },
      rankings: new Map(),
      picks: [],
      inReleases: false,
      topRank: null,
      latestPickYear: null,
    };
    entries.push(created);
    alive.add(created);
    if (appid && !byAppidInternal.has(appid)) byAppidInternal.set(appid, created);
    if (!hasPickBridgeConflict) {
      for (const k of keys) {
        if (!byKeyInternal.has(k)) byKeyInternal.set(k, created);
      }
    }
    return created;
  }

  // Tier 1: Curated Picks & TGA GOTY (processed first so their slugs stay deterministic with or without DB snapshots).
  for (const pick of sources.picks ?? []) {
    const pickTitle = pick.title;
    const pickTitleEn = pick.titleEn ?? pick.title;
    for (const year of pick.years ?? []) {
      const winner = findOrCreate({
        tier: 1,
        title: year.winnerZh ?? year.winner,
        titleEn: year.winner,
      });
      addAll(winner.platforms, year.platforms);
      addGenres(winner, year.genres, year.genresEn);
      winner.image = pickBetterCover(winner.image, year.winnerImage);
      if (winner.latestPickYear === null || year.year > winner.latestPickYear) winner.latestPickYear = year.year;
      winner.picks.push({
        pickSlug: pick.slug,
        pickTitle,
        pickTitleEn,
        year: year.year,
        isWinner: true,
        review: year.review,
      });
      for (const nominee of year.nominees) {
        const entry = findOrCreate({
          tier: 1,
          title: nominee.zh ?? nominee.name,
          titleEn: nominee.name,
        });
        addAll(entry.platforms, nominee.platforms);
        addGenres(entry, nominee.genres, nominee.genresEn);
        entry.image = pickBetterCover(entry.image, nominee.image);
        if (entry.latestPickYear === null || year.year > entry.latestPickYear) entry.latestPickYear = year.year;
        entry.picks.push({
          pickSlug: pick.slug,
          pickTitle,
          pickTitleEn,
          year: year.year,
          isWinner: false,
        });
      }
    }
    for (const item of pick.items ?? []) {
      const entry = findOrCreate({
        tier: 1,
        title: item.zh ?? item.name,
        titleEn: item.name,
      });
      addAll(entry.platforms, item.platforms);
      addGenres(entry, item.genres, item.genresEn);
      entry.image = pickBetterCover(entry.image, item.image);
      entry.picks.push({
        pickSlug: pick.slug,
        pickTitle,
        pickTitleEn,
        rank: item.rank,
        note: item.note,
        noteEn: item.noteEn,
        review: item.review,
      });
    }
  }

  // Tier 2 & 3: Offers (Freebies, ITAD Historical Lows, Price Watch), strictly isolated per region.
  const offers = normalizeOfferViews(sources.offers);
  const attachFreebie = (offer: FreeOffer, region: "zh" | "en") => {
    if (offer.mystery) return;
    const isEn = region === "en";
    const appid = offer.store === "steam" ? extractSteamAppid(offer.url) : null;
    const epicKey = offer.store === "epic" ? extractEpicProductKey(offer.url) : null;
    const entry = findOrCreate({
      tier: 2,
      appid,
      epicKey,
      title: isEn ? undefined : offer.title,
      titleEn: isEn ? offer.title : (!HAN_RE.test(offer.title) ? offer.title : undefined),
      extraKeys: epicKey ? [epicKey] : undefined,
    });
    if (offer.store === "steam" || offer.store === "epic" || offer.store === "gog") entry.platforms.add("PC");
    if (!entry.storeUrl) entry.storeUrl = offer.url;
    entry.image = pickBetterCover(entry.image, offer.image);
    if (pickOfferCurrency(offer, region)) {
      if (!entry[region].storeUrl) entry[region].storeUrl = offer.url;
      if (!entry[region].freebie) entry[region].freebie = offer;
    }
  };
  for (const offer of offers.zhFree) attachFreebie(offer, "zh");
  for (const offer of offers.enFree) attachFreebie(offer, "en");

  for (const pair of pairByAppid(offers.zhLows, offers.enLows)) {
    const zh = pair.zh;
    const en = pair.en;
    const entry = findOrCreate({
      tier: 3,
      appid: pair.appid,
      title: zh?.title,
      titleEn: en?.title ?? (zh && !HAN_RE.test(zh.title) ? zh.title : undefined),
    });
    entry.platforms.add("PC");
    if (!entry.storeUrl) entry.storeUrl = zh?.url ?? en?.url ?? null;
    entry.image = pickBetterCover(entry.image, zh?.image);
    entry.image = pickBetterCover(entry.image, en?.image);
    if (zh && zh.currency === "CNY") {
      if (!entry.zh.storeUrl) entry.zh.storeUrl = zh.url;
      if (!entry.zh.steamLow) entry.zh.steamLow = zh;
    }
    if (en && en.currency === "USD") {
      if (!entry.en.storeUrl) entry.en.storeUrl = en.url;
      if (!entry.en.steamLow) entry.en.steamLow = en;
    }
  }

  // Tier 4: Release Calendar (upcoming prioritized over recent releases).
  for (const rel of (sources.releases?.items ?? []) as ReleaseCalendarItem[]) {
    const entry = findOrCreate({
      tier: rel.comingSoon && !(rel.releaseDate && rel.releaseDate < today) ? 4 : 6,
      appid: rel.appid,
      title: rel.title,
      titleEn: rel.titleEn ?? (!HAN_RE.test(rel.title) ? rel.title : undefined),
    });
    addAll(entry.platforms, rel.platforms);
    addGenres(entry, rel.genres, rel.genresEn);
    addAll(entry.developers, rel.developers);
    addAll(entry.publishers, rel.publishers);
    if (!entry.releaseDate && rel.releaseDate) entry.releaseDate = rel.releaseDate;
    if (!entry.releaseWindow && rel.releaseWindow) entry.releaseWindow = rel.releaseWindow;
    if (rel.comingSoon && !(rel.releaseDate && rel.releaseDate < today)) entry.comingSoon = true;
    if (!entry.storeUrl && rel.storeUrl) entry.storeUrl = rel.storeUrl;
    if (!entry.shortDescription && rel.summary) entry.shortDescription = rel.summary;
    if (!entry.shortDescriptionEn && rel.summaryEn) entry.shortDescriptionEn = rel.summaryEn;
    entry.image = pickBetterCover(entry.image, rel.image);
    entry.inReleases = true;
  }

  // Tier 5: Rankings (supports both array GenreRankingView[] and record map; pairs bilingual rows by appid).
  const rawGenres = sources.rankings?.genres;
  const genreList: Array<{ slug: string; label: string; labelEn: string; items: GenreRankingGame[]; itemsEn: GenreRankingGame[] }> = isGenreArray(rawGenres)
    ? rawGenres.map((g) => ({
      slug: g.slug,
      label: g.label,
      labelEn: g.labelEn ?? g.label,
      items: g.itemsByLang?.zh ?? g.items ?? [],
      itemsEn: g.itemsByLang?.en ?? g.itemsEn ?? [],
    }))
    : rawGenres && typeof rawGenres === "object"
      ? Object.entries(rawGenres).map(([slug, bucket]) => ({
        slug,
        label: slug,
        labelEn: slug,
        items: bucket?.items ?? [],
        itemsEn: bucket?.itemsEn ?? [],
      }))
      : [];

  for (const genre of genreList) {
    for (const pair of pairByAppid(genre.items, genre.itemsEn)) {
      const zh = pair.zh;
      const en = pair.en;
      const rank = Math.min(zh?.rank ?? Infinity, en?.rank ?? Infinity);
      const entry = findOrCreate({
        tier: rank <= 5 ? 5 : 6,
        appid: pair.appid,
        title: zh?.title,
        titleEn: en?.title ?? (zh && !HAN_RE.test(zh.title) ? zh.title : undefined),
      });
      entry.platforms.add("PC");
      addGenres(entry, [genre.label], [genre.labelEn], [genre.slug]);
      if (!entry.releaseDate && (zh?.releaseDate || en?.releaseDate)) entry.releaseDate = zh?.releaseDate ?? en?.releaseDate ?? null;
      if (!entry.storeUrl) entry.storeUrl = zh?.url ?? en?.url ?? null;
      if (zh && !entry.zh.storeUrl) entry.zh.storeUrl = zh.url;
      if (en && !entry.en.storeUrl) entry.en.storeUrl = en.url;
      if (zh && zh.currency === "CNY" && !entry.zh.rankingPrice) {
        entry.zh.rankingPrice = {
          isFree: zh.isFree,
          finalPrice: zh.isFree ? null : zh.finalPrice,
          normalPrice: zh.isFree ? null : zh.normalPrice,
          discountPercent: zh.isFree ? 0 : zh.discountPercent,
          currency: "CNY",
        };
      }
      if (en && en.currency === "USD" && !entry.en.rankingPrice) {
        entry.en.rankingPrice = {
          isFree: en.isFree,
          finalPrice: en.isFree ? null : en.finalPrice,
          normalPrice: en.isFree ? null : en.normalPrice,
          discountPercent: en.isFree ? 0 : en.discountPercent,
          currency: "USD",
        };
      }
      if (zh) mergeReview(entry, zh.percentPositive, zh.reviewCount, zh.reviewLabel);
      if (en) mergeReview(entry, en.percentPositive, en.reviewCount, en.reviewLabel);
      entry.image = pickBetterCover(entry.image, zh?.image);
    entry.image = pickBetterCover(entry.image, en?.image);
      const existingBadge = entry.rankings.get(genre.slug);
      if (!existingBadge || rank < existingBadge.rank) {
        entry.rankings.set(genre.slug, {
          genreSlug: genre.slug,
          genreLabel: genre.label,
          genreLabelEn: genre.labelEn,
          rank,
        });
      }
      if (entry.topRank === null || rank < entry.topRank) entry.topRank = rank;
    }
  }

  // Tier 7: Price Watch entries (enrich existing catalog items; add remaining only if under cap), strictly isolated per region.
  for (const pair of pairByAppid(offers.zhWatch, offers.enWatch)) {
    const zh = pair.zh;
    const en = pair.en;
    const entry = findOrCreate({
      tier: 7,
      appid: pair.appid,
      title: zh?.title,
      titleEn: en?.title ?? (zh && !HAN_RE.test(zh.title) ? zh.title : undefined),
    });
    entry.platforms.add("PC");
    if (!entry.storeUrl) entry.storeUrl = zh?.url ?? en?.url ?? null;
    entry.image = pickBetterCover(entry.image, zh?.image);
    entry.image = pickBetterCover(entry.image, en?.image);
    if (zh && zh.currency === "CNY") {
      if (!entry.zh.storeUrl) entry.zh.storeUrl = zh.url;
      if (!entry.zh.steamWatch) entry.zh.steamWatch = zh;
    }
    if (en && en.currency === "USD") {
      if (!entry.en.storeUrl) entry.en.storeUrl = en.url;
      if (!entry.en.steamWatch) entry.en.steamWatch = en;
    }
  }

  // Apply Steam catalog metadata enrichment (non-Han titleEn repair, genres, platforms, studios, reviews, descriptions).
  const activeEntries = entries.filter((entry) => alive.has(entry));
  for (const entry of activeEntries) {
    const meta = entry.appid ? metadataByAppid.get(entry.appid) : undefined;
    if (meta) {
      if (meta.titleEn && !HAN_RE.test(meta.titleEn) && HAN_RE.test(entry.titleEn)) {
        entry.titleEn = meta.titleEn;
      }
      if (meta.titleZh && HAN_RE.test(meta.titleZh) && !HAN_RE.test(entry.title)) {
        entry.title = meta.titleZh;
      }
      addGenres(entry, meta.genres, meta.genresEn, meta.genreSlugs);
      addAll(entry.platforms, meta.platforms);
      addAll(entry.developers, meta.developers);
      addAll(entry.publishers, meta.publishers);
      if (!entry.releaseDate && meta.releaseDate) entry.releaseDate = meta.releaseDate;
      if (!entry.shortDescription && meta.shortDescription && HAN_RE.test(meta.shortDescription)) {
        entry.shortDescription = meta.shortDescription;
      }
      if (!entry.shortDescriptionEn && meta.shortDescriptionEn) {
        entry.shortDescriptionEn = meta.shortDescriptionEn;
      }
      mergeReview(entry, meta.reviewPercent, meta.reviewCount, meta.reviewLabel);
      if (meta.image?.srcSet) {
        entry.image = pickBetterCover(entry.image, meta.image as GameHubDetail["image"]);
      }
    }
    if (entry.releaseDate && entry.releaseDate < today) {
      entry.comingSoon = false;
    }
  }

  // Record all known strong IDs and pre-truncation key collisions before slicing to MAX_CATALOG_GAMES.
  const allKnownAppids = new Set<number>();
  const allKnownEpicKeys = new Set<string>();
  const globalKeyCounts = new Map<string, number>();
  for (const entry of activeEntries) {
    if (entry.appid !== null) allKnownAppids.add(entry.appid);
    if (entry.epicKey !== null) allKnownEpicKeys.add(entry.epicKey);
    for (const k of entry.keys) {
      globalKeyCounts.set(k, (globalKeyCounts.get(k) ?? 0) + 1);
    }
  }
  const ambiguousKeys = new Set<string>();
  for (const [k, count] of globalKeyCounts) {
    if (count > 1) ambiguousKeys.add(k);
  }

  // Cap deterministically at MAX_CATALOG_GAMES, prioritizing picks -> freebies -> lows -> upcoming -> rankings -> watch.
  const ordered = activeEntries.sort((a, b) => a.tier - b.tier || a.order - b.order);
  const kept = ordered.slice(0, MAX_CATALOG_GAMES);

  // Assign deterministic, collision-free slugs in the exact same order.
  const usedSlugs = new Set<string>();
  const slugByEntry = new Map<MutableGame, string>();
  for (const entry of kept) {
    const base = toGameSlug(entry.titleEn, entry.title, entry.appid);
    let slug = base;
    if (usedSlugs.has(slug)) {
      if (entry.appid && !usedSlugs.has(`${base}-${entry.appid}`)) {
        slug = `${base}-${entry.appid}`;
      } else {
        let n = 2;
        while (usedSlugs.has(`${base}-${n}`)) n++;
        slug = `${base}-${n}`;
      }
    }
    usedSlugs.add(slug);
    slugByEntry.set(entry, slug);
  }

  const bySlug = new Map<string, GameHubDetail>();
  const byAppid = new Map<number, string>();
  const byKey = new Map<string, string>();
  const epicKeyBySlug = new Map<string, string>();
  const games: GameHubDetail[] = [];

  for (const entry of kept) {
    const slug = slugByEntry.get(entry)!;
    const zhSummary = toRegionSummary(entry.zh);
    const rankings = [...entry.rankings.values()].sort((a, b) => a.rank - b.rank || a.genreSlug.localeCompare(b.genreSlug, "en-US"));
    const searchQuery = (entry.title && HAN_RE.test(entry.title) ? entry.title : entry.titleEn).trim();
    const detail: GameHubDetail = {
      slug,
      appid: entry.appid,
      title: entry.title,
      titleEn: entry.titleEn,
      platforms: [...entry.platforms],
      genres: [...entry.genres],
      genresEn: [...entry.genresEn],
      genreSlugs: [...entry.genreSlugs],
      releaseDate: entry.releaseDate,
      releaseWindow: entry.releaseWindow,
      comingSoon: entry.comingSoon,
      image: entry.image,
      // Top-level price fields keep backward compatibility with the zh (CNY) storefront only — never leak USD.
      hasFreebie: zhSummary.hasFreebie,
      hasSteamLow: zhSummary.hasSteamLow,
      discountPercent: zhSummary.discountPercent,
      finalPrice: zhSummary.finalPrice,
      normalPrice: zhSummary.normalPrice,
      currency: zhSummary.currency,
      isFree: zhSummary.isFree,
      reviewPercent: entry.reviewPercent,
      reviewCount: entry.reviewCount,
      reviewLabel: entry.reviewLabel,
      inRankings: rankings.length > 0,
      inPicks: entry.picks.length > 0,
      inReleases: entry.inReleases,
      topRank: entry.topRank,
      latestPickYear: entry.latestPickYear,
      developers: [...entry.developers],
      publishers: [...entry.publishers],
      storeUrl: entry.storeUrl,
      shortDescription: entry.shortDescription,
      shortDescriptionEn: entry.shortDescriptionEn,
      freebie: entry.zh.freebie,
      steamLow: entry.zh.steamLow,
      steamWatch: entry.zh.steamWatch,
      priceHistory: [],
      regions: {
        zh: toRegionDetail(entry.zh),
        en: toRegionDetail(entry.en),
      },
      rankings,
      picks: entry.picks,
      news: [],
      related: [],
      searchQuery,
    };
    games.push(detail);
    bySlug.set(slug, detail);
    if (entry.appid) byAppid.set(entry.appid, slug);
    if (entry.epicKey) epicKeyBySlug.set(slug, entry.epicKey);
    for (const k of entry.keys) {
      if (ambiguousKeys.has(k)) continue;
      const existingSlug = byKey.get(k);
      if (!existingSlug) byKey.set(k, slug);
      else if (existingSlug !== slug) {
        ambiguousKeys.add(k);
        byKey.delete(k);
      }
    }
  }
  for (const k of ambiguousKeys) byKey.delete(k);

  const summaries: GameHubSummary[] = sortGamesForDisplay(games.map((g, i) => {
    const entry = kept[i]!;
    return {
      slug: g.slug,
      appid: g.appid,
      title: g.title,
      titleEn: g.titleEn,
      platforms: g.platforms,
      genres: g.genres,
      genresEn: g.genresEn,
      genreSlugs: g.genreSlugs,
      releaseDate: g.releaseDate,
      releaseWindow: g.releaseWindow,
      comingSoon: g.comingSoon,
      image: g.image,
      hasFreebie: g.hasFreebie,
      hasSteamLow: g.hasSteamLow,
      discountPercent: g.discountPercent,
      finalPrice: g.finalPrice,
      normalPrice: g.normalPrice,
      currency: g.currency,
      isFree: g.isFree,
      reviewPercent: g.reviewPercent,
      reviewCount: g.reviewCount,
      reviewLabel: g.reviewLabel,
      inRankings: g.inRankings,
      inPicks: g.inPicks,
      inReleases: g.inReleases,
      topRank: g.topRank,
      latestPickYear: g.latestPickYear,
      regions: {
        zh: toRegionSummary(entry.zh),
        en: toRegionSummary(entry.en),
      },
    };
  }), "zh", today);

  const resolveSlug: BuiltCatalog["resolveSlug"] = (input) => {
    const explicitAppid = Number.isSafeInteger(input.appid) && (input.appid ?? 0) > 0
      ? input.appid!
      : null;
    const urlAppid = extractSteamAppid(input.url);
    const epicKey = extractEpicProductKey(input.url);
    if (explicitAppid !== null && urlAppid !== null && explicitAppid !== urlAppid) {
      return undefined;
    }
    const appid = explicitAppid ?? urlAppid;
    const appidHit = appid !== null ? byAppid.get(appid) : undefined;
    const epicHit = epicKey ? byKey.get(epicKey) : undefined;
    if (appid !== null && !appidHit && allKnownAppids.has(appid)) return undefined;
    if (epicKey && !epicHit && allKnownEpicKeys.has(epicKey)) return undefined;
    if (appidHit && epicHit && appidHit !== epicHit) return undefined;
    if (appidHit && epicKey) {
      const candidateEpicKey = epicKeyBySlug.get(appidHit);
      if (candidateEpicKey && candidateEpicKey !== epicKey) return undefined;
    }
    if (epicHit && appid !== null) {
      const candidateAppid = bySlug.get(epicHit)?.appid;
      if (candidateAppid !== null && candidateAppid !== undefined && candidateAppid !== appid) {
        return undefined;
      }
    }
    if (appidHit) return appidHit;
    if (epicHit) return epicHit;

    const titleKeys = pickKey(input.title, input.titleEn);
    if (!titleKeys.length || titleKeys.some((k) => ambiguousKeys.has(k))) return undefined;
    const matchedSlugs = new Set<string>();
    for (const key of titleKeys) {
      const candidateSlug = byKey.get(key);
      if (!candidateSlug) continue;
      const candidate = bySlug.get(candidateSlug);
      // Fail closed if a candidate carries a conflicting strong ID (Steam appid or Epic product key).
      if (appid !== null && candidate?.appid !== null && candidate?.appid !== undefined && candidate.appid !== appid) {
        return undefined;
      }
      const candidateEpicKey = epicKeyBySlug.get(candidateSlug);
      if (epicKey && candidateEpicKey && candidateEpicKey !== epicKey) {
        return undefined;
      }
      matchedSlugs.add(candidateSlug);
    }
    return matchedSlugs.size === 1 ? [...matchedSlugs][0] : undefined;
  };

  return { games, summaries, bySlug, byAppid, byKey, resolveSlug };
}

/** 提取用于站内 publications 检索的中英文关键词（中文至少 2 字、英文至少 4 字符，过滤泛词）。 */
export function gameSearchTerms(game: { title: string; titleEn: string }): string[] {
  const out = new Set<string>();
  const addCandidate = (raw: string) => {
    if (!raw) return;
    let clean = raw
      .replace(/[《》〈〉「」『』【】™®©℠]/g, "")
      .normalize("NFKC")
      .trim();
    for (let i = 0; i < 3; i++) {
      const stripped = clean.replace(EDITION_SUFFIX_RE, "").trim();
      if (!stripped || stripped === clean) break;
      clean = stripped;
    }
    const variants = [clean, ...clean.split(/[:：—–|/｜]+/).map((p) => p.trim())];
    for (const v of variants) {
      const trimmed = v.replace(/\s+/g, " ").trim();
      if (!trimmed) continue;
      if (HAN_RE.test(trimmed)) {
        const hanCount = [...trimmed].filter((ch) => HAN_RE.test(ch)).length;
        if (hanCount >= 2 && !GENERIC_ZH_TERMS.has(trimmed)) out.add(trimmed);
      } else if (ASCII_WORD_RE.test(trimmed)) {
        const lower = trimmed.toLowerCase();
        if (trimmed.length >= 4 && !GENERIC_EN_TERMS.has(lower)) out.add(trimmed);
      }
    }
  };
  addCandidate(game.title);
  addCandidate(game.titleEn);
  return [...out].slice(0, 6);
}
