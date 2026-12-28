// 游戏实体归一、URL slug 生成与站内检索词提取（纯函数，无数据库与网络副作用）。
import { createHash } from "node:crypto";
import type {
  FreeOffer,
  GameHubDetail,
  GameHubPickBadge,
  GameHubRankingBadge,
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
  freebie: FreeOffer | null;
  steamLow: SteamHistoricalLowDeal | null;
  steamWatch: SteamPriceWatch | null;
  rankings: Map<string, GameHubRankingBadge>;
  picks: GameHubPickBadge[];
  inReleases: boolean;
  topRank: number | null;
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

/** 构造统一游戏目录（上限 MAX_CATALOG_GAMES=400），按 picks > 免费/史低 > 即将发售 > 榜单热度 > 跟踪折扣 > 近期发售 排序与去重。 */
export function buildGameCatalog(sources: CatalogSources): BuiltCatalog {
  const entries: MutableGame[] = [];
  const byAppidInternal = new Map<number, MutableGame>();
  const byKeyInternal = new Map<string, MutableGame>();
  let seq = 0;

  function findOrCreate(opts: {
    tier: number;
    appid?: number | null;
    title?: string | null;
    titleEn?: string | null;
  }): MutableGame {
    const appid = Number.isSafeInteger(opts.appid) && (opts.appid ?? 0) > 0 ? opts.appid! : null;
    const keys = pickKey(opts.title, opts.titleEn);
    let existing = appid ? byAppidInternal.get(appid) : undefined;
    if (!existing) {
      for (const k of keys) {
        const candidate = byKeyInternal.get(k);
        if (!candidate) continue;
        // Two distinct Steam appids sharing the same normalized title must stay separate and disambiguate slugs.
        if (appid !== null && candidate.appid !== null && candidate.appid !== appid) continue;
        existing = candidate;
        break;
      }
    }
    if (existing) {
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
      freebie: null,
      steamLow: null,
      steamWatch: null,
      rankings: new Map(),
      picks: [],
      inReleases: false,
      topRank: null,
    };
    entries.push(created);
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

  // Tier 2 & 3: Offers (Freebies, ITAD Historical Lows, Price Watch).
  const offers = normalizeOfferViews(sources.offers);
  const attachFreebie = (offer: FreeOffer, isEn: boolean) => {
    if (offer.mystery) return;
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
    if (!entry.freebie || (!isEn && entry.freebie.currency !== "CNY")) entry.freebie = offer;
  };
  for (const offer of offers.zhFree) attachFreebie(offer, false);
  for (const offer of offers.enFree) attachFreebie(offer, true);

  const attachSteamLow = (deal: SteamHistoricalLowDeal, isEn: boolean) => {
    const entry = findOrCreate({
      tier: 3,
      appid: deal.appid,
      title: isEn ? undefined : deal.title,
      titleEn: isEn ? deal.title : (!HAN_RE.test(deal.title) ? deal.title : undefined),
    });
    entry.platforms.add("PC");
    if (!entry.storeUrl) entry.storeUrl = deal.url;
    if (!entry.image && deal.image) entry.image = deal.image;
    if (!entry.steamLow || (!isEn && entry.steamLow.currency !== "CNY")) entry.steamLow = deal;
  };
  for (const deal of offers.zhLows) attachSteamLow(deal, false);
  for (const deal of offers.enLows) attachSteamLow(deal, true);

  // Tier 4: Release Calendar (upcoming prioritized over recent releases).
  for (const rel of (sources.releases?.items ?? []) as ReleaseCalendarItem[]) {
    const entry = findOrCreate({
      tier: rel.comingSoon ? 4 : 6,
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
    if (rel.comingSoon) entry.comingSoon = true;
    if (!entry.storeUrl && rel.storeUrl) entry.storeUrl = rel.storeUrl;
    if (!entry.shortDescription && rel.summary) entry.shortDescription = rel.summary;
    if (!entry.shortDescriptionEn && rel.summaryEn) entry.shortDescriptionEn = rel.summaryEn;
    if (!entry.image && rel.image) entry.image = rel.image;
    entry.inReleases = true;
  }

  // Tier 5: Rankings (supports both array GenreRankingView[] and record map).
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
    const attachRankItem = (game: GenreRankingGame, isEn: boolean) => {
      const entry = findOrCreate({
        tier: game.rank <= 5 ? 5 : 6,
        appid: game.appid,
        title: isEn ? undefined : game.title,
        titleEn: isEn ? game.title : (!HAN_RE.test(game.title) ? game.title : undefined),
      });
      entry.platforms.add("PC");
      entry.genres.add(genre.label);
      entry.genresEn.add(genre.labelEn);
      if (!entry.releaseDate && game.releaseDate) entry.releaseDate = game.releaseDate;
      if (!entry.storeUrl) entry.storeUrl = game.url;
      if (!entry.image && game.image) entry.image = game.image;
      const existingBadge = entry.rankings.get(genre.slug);
      if (!existingBadge || game.rank < existingBadge.rank) {
        entry.rankings.set(genre.slug, {
          genreSlug: genre.slug,
          genreLabel: genre.label,
          genreLabelEn: genre.labelEn,
          rank: game.rank,
        });
      }
      if (entry.topRank === null || game.rank < entry.topRank) entry.topRank = game.rank;
    };
    for (const game of genre.items) attachRankItem(game, false);
    for (const game of genre.itemsEn) attachRankItem(game, true);
  }

  // Tier 6: Price Watch entries (enrich existing catalog items; add remaining only if under cap).
  const attachWatch = (watch: SteamPriceWatch, isEn: boolean) => {
    const entry = findOrCreate({
      tier: 7,
      appid: watch.appid,
      title: isEn ? undefined : watch.title,
      titleEn: isEn ? watch.title : (!HAN_RE.test(watch.title) ? watch.title : undefined),
    });
    entry.platforms.add("PC");
    if (!entry.storeUrl) entry.storeUrl = watch.url;
    if (!entry.image && watch.image) entry.image = watch.image;
    if (!entry.steamWatch || (!isEn && entry.steamWatch.currency !== "CNY")) entry.steamWatch = watch;
  };
  for (const watch of offers.zhWatch) attachWatch(watch, false);
  for (const watch of offers.enWatch) attachWatch(watch, true);

  // Cap deterministically at MAX_CATALOG_GAMES, prioritizing picks -> freebies -> lows -> upcoming -> rankings -> watch.
  const ordered = [...entries].sort((a, b) => a.tier - b.tier || a.order - b.order);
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
    const priceSource = entry.steamLow ?? entry.steamWatch;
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
      hasFreebie: Boolean(entry.freebie),
      hasSteamLow: Boolean(entry.steamLow),
      discountPercent: priceSource?.discountPercent ?? null,
      finalPrice: priceSource?.finalPrice ?? null,
      normalPrice: priceSource?.normalPrice ?? null,
      currency: entry.freebie?.currency ?? priceSource?.currency ?? null,
      inRankings: rankings.length > 0,
      inPicks: entry.picks.length > 0,
      inReleases: entry.inReleases,
      topRank: entry.topRank,
      developers: [...entry.developers],
      publishers: [...entry.publishers],
      storeUrl: entry.storeUrl,
      shortDescription: entry.shortDescription,
      shortDescriptionEn: entry.shortDescriptionEn,
      freebie: entry.freebie,
      steamLow: entry.steamLow,
      steamWatch: entry.steamWatch,
      priceHistory: [],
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

  const summaries: GameHubSummary[] = games.map((g) => ({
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
  }));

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
