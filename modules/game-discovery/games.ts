// 游戏实体归一、URL slug 生成与站内检索词提取（纯函数，无数据库与网络副作用）。
import { createHash } from "node:crypto";
import type { SiteLang } from "@gamesnews/contracts/locale";
import { beijingDate } from "@gamesnews/contracts/time";
import type {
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

export const MAX_CATALOG_GAMES = 400;

const EDITION_SUFFIX_RE =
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

/** 生成稳定的 ASCII kebab-case slug；纯中文无拉丁字母时回退为 steam-<appid> 或 game-<hash>。 */
export function toGameSlug(nameEn: string, nameZh?: string | null, appid?: number | null): string {
  const fromEn = asciiKebab(nameEn || "");
  if (fromEn) return fromEn;
  const fromZhLatin = nameZh ? asciiKebab(nameZh) : "";
  if (fromZhLatin) return fromZhLatin;
  if (Number.isSafeInteger(appid) && (appid ?? 0) > 0) return `steam-${appid}`;
  return `game-${shortHash(nameZh || nameEn || "unknown")}`;
}

export interface CatalogSources {
  offers?: OffersResponse | null;
  rankings?: RankingsResponse | { genres?: GenreRankingView[] | Record<string, { items?: GenreRankingGame[]; itemsEn?: GenreRankingGame[] }> } | null;
  releases?: ReleasesResponse | null;
  picks?: readonly PickCollectionView[] | null;
}

interface MutableRegionState {
  freebie: FreeOffer | null;
  steamLow: SteamHistoricalLowDeal | null;
  steamWatch: SteamPriceWatch | null;
}

interface MutableGame {
  id: string;
  tier: number;
  order: number;
  appid: number | null;
  title: string;
  titleEn: string;
  keys: Set<string>;
  platforms: Set<string>;
  genres: Set<string>;
  genresEn: Set<string>;
  developers: Set<string>;
  publishers: Set<string>;
  releaseDate: string | null;
  releaseWindow: string | null;
  comingSoon: boolean;
  storeUrl: string | null;
  shortDescription: string | null;
  shortDescriptionEn: string | null;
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
  for (const raw of [titleEn, title]) {
    if (!raw) continue;
    const key = normalizeGameKey(raw);
    if (key.length >= 2 && !out.includes(key)) out.push(key);
  }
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
  const priceSource = region.steamLow ?? region.steamWatch;
  return {
    hasFreebie: Boolean(region.freebie),
    hasSteamLow: Boolean(region.steamLow),
    discountPercent: priceSource?.discountPercent ?? null,
    finalPrice: priceSource?.finalPrice ?? null,
    normalPrice: priceSource?.normalPrice ?? null,
    currency: region.freebie?.currency ?? priceSource?.currency ?? null,
  };
}

function toRegionDetail(region: MutableRegionState): GameHubRegionDetail {
  return {
    ...toRegionSummary(region),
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
  let seq = 0;

  function mergeRegionState(target: MutableRegionState, incoming: MutableRegionState): void {
    if (!target.freebie && incoming.freebie) target.freebie = incoming.freebie;
    if (!target.steamLow && incoming.steamLow) target.steamLow = incoming.steamLow;
    if (!target.steamWatch && incoming.steamWatch) target.steamWatch = incoming.steamWatch;
  }

  function absorb(target: MutableGame, donor: MutableGame): MutableGame {
    if (target === donor || !alive.has(donor)) return target;
    target.tier = Math.min(target.tier, donor.tier);
    target.order = Math.min(target.order, donor.order);
    if (!target.appid && donor.appid) {
      target.appid = donor.appid;
      byAppidInternal.set(donor.appid, target);
    }
    target.title = mergeTitle(target.title, donor.title, true);
    target.titleEn = mergeTitle(target.titleEn, donor.titleEn, false);
    for (const k of donor.keys) {
      target.keys.add(k);
      byKeyInternal.set(k, target);
    }
    for (const v of donor.platforms) target.platforms.add(v);
    for (const v of donor.genres) target.genres.add(v);
    for (const v of donor.genresEn) target.genresEn.add(v);
    for (const v of donor.developers) target.developers.add(v);
    for (const v of donor.publishers) target.publishers.add(v);
    if (!target.releaseDate && donor.releaseDate) target.releaseDate = donor.releaseDate;
    if (!target.releaseWindow && donor.releaseWindow) target.releaseWindow = donor.releaseWindow;
    if (donor.comingSoon) target.comingSoon = true;
    if (!target.storeUrl && donor.storeUrl) target.storeUrl = donor.storeUrl;
    if (!target.shortDescription && donor.shortDescription) target.shortDescription = donor.shortDescription;
    if (!target.shortDescriptionEn && donor.shortDescriptionEn) target.shortDescriptionEn = donor.shortDescriptionEn;
    if (!target.image && donor.image) target.image = donor.image;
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
    title?: string | null;
    titleEn?: string | null;
  }): MutableGame {
    const appid = Number.isSafeInteger(opts.appid) && (opts.appid ?? 0) > 0 ? opts.appid! : null;
    const keys = pickKey(opts.title, opts.titleEn);
    const matched: MutableGame[] = [];
    const seen = new Set<MutableGame>();
    const pushMatch = (candidate: MutableGame | undefined) => {
      if (!candidate || !alive.has(candidate) || seen.has(candidate)) return;
      // Two distinct Steam appids sharing the same normalized title must stay separate and disambiguate slugs.
      if (appid !== null && candidate.appid !== null && candidate.appid !== appid) return;
      seen.add(candidate);
      matched.push(candidate);
    };
    if (appid) pushMatch(byAppidInternal.get(appid));
    for (const k of keys) pushMatch(byKeyInternal.get(k));

    let existing = matched[0];
    if (existing) {
      // Secondary-merge any previously split entries that now match via a newly learned English or Chinese key.
      for (const other of matched.slice(1)) {
        if (existing.appid !== null && other.appid !== null && existing.appid !== other.appid) continue;
        const primary = existing.tier < other.tier || (existing.tier === other.tier && existing.order <= other.order) ? existing : other;
        const donor = primary === existing ? other : existing;
        existing = absorb(primary, donor);
      }
      if (opts.tier < existing.tier) existing.tier = opts.tier;
      if (appid && !existing.appid) {
        existing.appid = appid;
        byAppidInternal.set(appid, existing);
      }
      for (const k of keys) {
        existing.keys.add(k);
        if (!byKeyInternal.has(k)) byKeyInternal.set(k, existing);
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
      title,
      titleEn,
      keys: new Set(keys),
      platforms: new Set(),
      genres: new Set(),
      genresEn: new Set(),
      developers: new Set(),
      publishers: new Set(),
      releaseDate: null,
      releaseWindow: null,
      comingSoon: false,
      storeUrl: null,
      shortDescription: null,
      shortDescriptionEn: null,
      image: null,
      zh: { freebie: null, steamLow: null, steamWatch: null },
      en: { freebie: null, steamLow: null, steamWatch: null },
      rankings: new Map(),
      picks: [],
      inReleases: false,
      topRank: null,
      latestPickYear: null,
    };
    entries.push(created);
    alive.add(created);
    if (appid) byAppidInternal.set(appid, created);
    for (const k of keys) byKeyInternal.set(k, created);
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
      if (!winner.image && year.winnerImage) winner.image = year.winnerImage;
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
        if (!entry.image && nominee.image) entry.image = nominee.image;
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
      if (!entry.image && item.image) entry.image = item.image;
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
    const entry = findOrCreate({
      tier: 2,
      appid,
      title: isEn ? undefined : offer.title,
      titleEn: isEn ? offer.title : (!HAN_RE.test(offer.title) ? offer.title : undefined),
    });
    if (offer.store === "steam" || offer.store === "epic" || offer.store === "gog") entry.platforms.add("PC");
    if (!entry.storeUrl) entry.storeUrl = offer.url;
    if (!entry.image && offer.image) entry.image = offer.image;
    if (pickOfferCurrency(offer, region) && !entry[region].freebie) {
      entry[region].freebie = offer;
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
    if (!entry.image && (zh?.image || en?.image)) entry.image = zh?.image ?? en?.image ?? null;
    if (zh && zh.currency === "CNY" && !entry.zh.steamLow) entry.zh.steamLow = zh;
    if (en && en.currency === "USD" && !entry.en.steamLow) entry.en.steamLow = en;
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
    addAll(entry.genres, rel.genres);
    addAll(entry.genresEn, rel.genresEn);
    addAll(entry.developers, rel.developers);
    addAll(entry.publishers, rel.publishers);
    if (!entry.releaseDate && rel.releaseDate) entry.releaseDate = rel.releaseDate;
    if (!entry.releaseWindow && rel.releaseWindow) entry.releaseWindow = rel.releaseWindow;
    if (rel.comingSoon && !(rel.releaseDate && rel.releaseDate < today)) entry.comingSoon = true;
    if (!entry.storeUrl && rel.storeUrl) entry.storeUrl = rel.storeUrl;
    if (!entry.shortDescription && rel.summary) entry.shortDescription = rel.summary;
    if (!entry.shortDescriptionEn && rel.summaryEn) entry.shortDescriptionEn = rel.summaryEn;
    if (!entry.image && rel.image) entry.image = rel.image;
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
      entry.genres.add(genre.label);
      entry.genresEn.add(genre.labelEn);
      if (!entry.releaseDate && (zh?.releaseDate || en?.releaseDate)) entry.releaseDate = zh?.releaseDate ?? en?.releaseDate ?? null;
      if (!entry.storeUrl) entry.storeUrl = zh?.url ?? en?.url ?? null;
      if (!entry.image && (zh?.image || en?.image)) entry.image = zh?.image ?? en?.image ?? null;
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
    if (!entry.image && (zh?.image || en?.image)) entry.image = zh?.image ?? en?.image ?? null;
    if (zh && zh.currency === "CNY" && !entry.zh.steamWatch) entry.zh.steamWatch = zh;
    if (en && en.currency === "USD" && !entry.en.steamWatch) entry.en.steamWatch = en;
  }

  // Normalize stale comingSoon flags for any entry whose release date has already passed.
  const activeEntries = entries.filter((entry) => alive.has(entry));
  for (const entry of activeEntries) {
    if (entry.releaseDate && entry.releaseDate < today) {
      entry.comingSoon = false;
    }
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
  const games: GameHubDetail[] = [];

  for (const entry of kept) {
    const slug = slugByEntry.get(entry)!;
    const zhSummary = toRegionSummary(entry.zh);
    const rankings = [...entry.rankings.values()].sort((a, b) => a.rank - b.rank || a.genreSlug.localeCompare(b.genreSlug));
    const searchQuery = (entry.title && HAN_RE.test(entry.title) ? entry.title : entry.titleEn).trim();
    const detail: GameHubDetail = {
      slug,
      appid: entry.appid,
      title: entry.title,
      titleEn: entry.titleEn,
      platforms: [...entry.platforms],
      genres: [...entry.genres],
      genresEn: [...entry.genresEn],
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
    for (const k of entry.keys) {
      if (!byKey.has(k)) byKey.set(k, slug);
    }
  }

  const summaries: GameHubSummary[] = sortGamesForDisplay(games.map((g) => ({
    slug: g.slug,
    appid: g.appid,
    title: g.title,
    titleEn: g.titleEn,
    platforms: g.platforms,
    genres: g.genres,
    genresEn: g.genresEn,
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
    inRankings: g.inRankings,
    inPicks: g.inPicks,
    inReleases: g.inReleases,
    topRank: g.topRank,
    latestPickYear: g.latestPickYear,
    regions: {
      zh: toRegionSummary(kept.find((e) => slugByEntry.get(e) === g.slug)!.zh),
      en: toRegionSummary(kept.find((e) => slugByEntry.get(e) === g.slug)!.en),
    },
  })), "zh", today);

  const resolveSlug: BuiltCatalog["resolveSlug"] = (input) => {
    const appid = Number.isSafeInteger(input.appid) && (input.appid ?? 0) > 0
      ? input.appid!
      : extractSteamAppid(input.url);
    if (appid && byAppid.has(appid)) return byAppid.get(appid);
    for (const key of pickKey(input.title, input.titleEn)) {
      if (byKey.has(key)) return byKey.get(key);
    }
    return undefined;
  };

  return { games, summaries, bySlug, byAppid, byKey, resolveSlug };
}

/** 按指定语言区域的商业活跃度排序：限免 > 本区史低 > 热销上榜 > 近期即将发售 > 推荐/TGA 近作 > 跟踪价/TBA > 无图无价老旧项沉底。 */
export function sortGamesForDisplay(games: readonly GameHubSummary[], lang: SiteLang, today = beijingDate(Date.now())): GameHubSummary[] {
  const regionOf = (g: GameHubSummary) => {
    const r = g.regions?.[lang];
    if (r) return r;
    const expected = lang === "zh" ? "CNY" : "USD";
    const match = !g.currency || g.currency.toUpperCase() === expected;
    return {
      hasFreebie: match && Boolean(g.hasFreebie),
      hasSteamLow: match && Boolean(g.hasSteamLow),
      discountPercent: match ? (g.discountPercent ?? null) : null,
      finalPrice: match ? (g.finalPrice ?? null) : null,
      normalPrice: match ? (g.normalPrice ?? null) : null,
      currency: match ? (g.currency ?? null) : null,
    };
  };

  const bucketOf = (g: GameHubSummary): number => {
    const r = regionOf(g);
    const hasPrice = r.finalPrice !== null && r.finalPrice !== undefined;
    const upcoming = Boolean(g.comingSoon) && !(g.releaseDate && g.releaseDate < today);
    if (r.hasFreebie) return 0;
    if (r.hasSteamLow) return 1;
    if (g.inRankings) return 2;
    if (upcoming && g.releaseDate) return 3;
    if (g.inPicks && (g.image || hasPrice || (g.latestPickYear ?? 0) >= 2020)) return 4;
    if (hasPrice || upcoming) return 5;
    return 6;
  };

  return [...games].sort((a, b) => {
    const ba = bucketOf(a);
    const bb = bucketOf(b);
    if (ba !== bb) return ba - bb;
    const ra = regionOf(a);
    const rb = regionOf(b);
    if (ba === 1) {
      return (rb.discountPercent ?? 0) - (ra.discountPercent ?? 0)
        || (a.topRank ?? 999) - (b.topRank ?? 999);
    }
    if (ba === 2) {
      return (a.topRank ?? 999) - (b.topRank ?? 999)
        || Number(rb.hasSteamLow) - Number(ra.hasSteamLow);
    }
    if (ba === 3) {
      return (a.releaseDate ?? "9999-99-99").localeCompare(b.releaseDate ?? "9999-99-99");
    }
    if (ba === 4 || ba === 6) {
      const hasPriceA = ra.finalPrice !== null && ra.finalPrice !== undefined ? 0 : 1;
      const hasPriceB = rb.finalPrice !== null && rb.finalPrice !== undefined ? 0 : 1;
      return (b.latestPickYear ?? 0) - (a.latestPickYear ?? 0)
        || hasPriceA - hasPriceB
        || Number(Boolean(b.image)) - Number(Boolean(a.image))
        || (a.titleEn || a.title).localeCompare(b.titleEn || b.title);
    }
    if (ba === 5) {
      return Number(Boolean(b.image)) - Number(Boolean(a.image))
        || (rb.discountPercent ?? 0) - (ra.discountPercent ?? 0)
        || (a.titleEn || a.title).localeCompare(b.titleEn || b.title);
    }
    return (a.titleEn || a.title).localeCompare(b.titleEn || b.title);
  });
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
