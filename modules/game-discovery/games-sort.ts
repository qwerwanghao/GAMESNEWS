// 游戏库浏览器安全排序、筛选、分页与区域摘要 helper（零 Node 依赖，供 API、SSR 与客户端共用）。
import type { SiteLang } from "@gamesnews/contracts/locale";
import { beijingDate } from "@gamesnews/contracts/time";
import type { GameHubRegionSummary, GameHubSummary, ReleaseCalendarItem } from "./contracts.ts";
import { GENRE_RANKINGS, genreBySlug } from "./rankings.ts";

export type GameSortMode = "default" | "discount" | "price_asc" | "rating" | "upcoming";

export interface GameFilterOptions {
  filter?: string;
  genre?: string;
  platform?: string;
  query?: string;
  lang: SiteLang;
  asOfDay?: string;
}

export interface ReleaseFilterOptions {
  bucket?: string;
  platform?: string;
  focus?: boolean;
}

export interface PaginatedResult<T> {
  items: T[];
  page: number;
  totalPages: number;
  total: number;
  startIndex: number;
  endIndex: number;
}

/** 判断限免活动在指定时间戳下是否尚未开始。 */
export function isUpcomingFreebie(startsAt: string | null | undefined, nowMs: number): boolean {
  if (!startsAt) return false;
  const startMs = Date.parse(startsAt);
  return Number.isFinite(startMs) && startMs > nowMs;
}

/** 返回严格晚于 nowMs 的最近一个有效活动切换时间戳（毫秒），无则 null。 */
export function nextFreebieTransitionMs(
  timestamps: readonly (string | null | undefined)[],
  nowMs: number,
): number | null {
  if (!Number.isFinite(nowMs)) return null;
  let soonest = Infinity;
  for (const raw of timestamps) {
    if (!raw) continue;
    const ms = Date.parse(raw);
    if (Number.isFinite(ms) && ms > nowMs && ms < soonest) soonest = ms;
  }
  return Number.isFinite(soonest) ? soonest : null;
}

/** 规范化游戏库检索文本：NFKC + 小写 + 汉字与拉丁词边界切分（与 pool.ts / static.js 一致）。 */
export function normalizeGameSearchText(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/(\p{Script=Han})(?=[a-z])/gu, "$1 ")
    .replace(/([a-z][a-z0-9]*)(?=\p{Script=Han})/gu, "$1 ");
}

/** 过滤与当前语言区域冲突的 Epic 商店地区 URL（保留无地区前缀的 /p/...）。 */
export function compatibleStoreUrl(url: string | null | undefined, lang: SiteLang): string | null {
  if (!url) return null;
  const parsed = URL.parse(url.trim());
  if (parsed && parsed.hostname === "store.epicgames.com") {
    const segments = parsed.pathname.split("/").filter(Boolean);
    const pIdx = segments.findIndex((seg) => seg.toLowerCase() === "p");
    const prefix = pIdx >= 0 ? segments.slice(0, pIdx) : segments;
    for (const seg of prefix) {
      if (!/^(zh|en)(?:-[a-z0-9]+)*$/i.test(seg)) continue;
      const lower = seg.toLowerCase();
      if (lang === "en" && lower.startsWith("zh")) return null;
      if (lang === "zh" && lower.startsWith("en")) return null;
    }
  }
  return url;
}

/** 按北京自然日判断游戏是否仍处于“即将发售”状态。 */
export function isGameUpcoming(
  game: Pick<GameHubSummary, "comingSoon" | "releaseDate">,
  today = beijingDate(Date.now()),
): boolean {
  return Boolean(game.comingSoon) && !(game.releaseDate && game.releaseDate < today);
}

/** 判断游戏平台列表是否匹配指定的平台筛选值（all / PC / PlayStation / Switch / Xbox 等）。 */
export function matchesGamePlatform(platforms: readonly string[], filter: string): boolean {
  const clean = filter.trim();
  if (!clean || clean === "all") return true;
  const target = clean.toLowerCase();
  return platforms.some((p) => {
    const lower = p.toLowerCase();
    if (target === "switch") return lower.includes("switch") || lower.includes("nintendo");
    if (target === "playstation") return lower.includes("playstation") || lower.startsWith("ps");
    if (target === "pc") return lower.includes("pc") || lower.includes("windows") || lower.includes("macos") || lower.includes("linux");
    return lower.includes(target);
  });
}

function matchesGameGenre(game: GameHubSummary, genreSlug: string): boolean {
  const clean = genreSlug.trim();
  if (!clean || clean === "all") return true;
  if (game.genreSlugs?.includes(clean)) return true;
  const cfg = genreBySlug(clean);
  if (!cfg) return false;
  const targetEn = cfg.labelEn.toLowerCase();
  return game.genres.includes(cfg.label) || game.genresEn.some((g) => g.toLowerCase() === targetEn);
}

/** 按筛选 tab、类型、平台与关键词过滤游戏库条目。 */
export function filterGames(games: readonly GameHubSummary[], opts: GameFilterOptions): GameHubSummary[] {
  const filter = opts.filter ?? "all";
  const genre = opts.genre ?? "all";
  const platform = opts.platform ?? "all";
  const q = normalizeGameSearchText((opts.query ?? "").trim());
  const qWords = q ? q.split(/\s+/).filter(Boolean) : [];
  const today = opts.asOfDay ?? beijingDate(Date.now());

  return games.filter((game) => {
    const r = regionSummaryFor(game, opts.lang);
    if (filter === "deals" && !r.hasFreebie && !r.hasSteamLow) return false;
    if (filter === "rankings" && !game.inRankings) return false;
    if (filter === "picks" && !game.inPicks) return false;
    if (filter === "releases" && !isGameUpcoming(game, today)) return false;
    if (!matchesGameGenre(game, genre)) return false;
    if (!matchesGamePlatform(game.platforms, platform)) return false;
    if (!qWords.length) return true;
    const haystack = normalizeGameSearchText(
      [game.title, game.titleEn, ...game.genres, ...game.genresEn, ...game.platforms].join(" "),
    );
    return qWords.every((w) => haystack.includes(w));
  });
}

/** 按时间段、平台与高关注标记过滤发售日历条目。 */
export function filterReleases(items: readonly ReleaseCalendarItem[], opts: ReleaseFilterOptions): ReleaseCalendarItem[] {
  const bucket = opts.bucket ?? "all";
  const platform = opts.platform ?? "all";
  const focus = Boolean(opts.focus);
  return items.filter((item) => {
    if (bucket === "upcoming" && !item.comingSoon) return false;
    if (bucket === "recent" && item.comingSoon) return false;
    if (!matchesGamePlatform(item.platforms, platform)) return false;
    if (focus && !(item.highSignal === true || item.source === "curated" || (item.relatedNewsCount ?? 0) > 0)) return false;
    return true;
  });
}

/** 将数组按页码切片，自动夹紧越界页码。 */
export function paginateItems<T>(items: readonly T[], page: number, pageSize = 18): PaginatedResult<T> {
  const total = items.length;
  const safeSize = Math.max(1, Math.floor(pageSize));
  const totalPages = Math.max(1, Math.ceil(total / safeSize));
  const safePage = Number.isFinite(page) ? Math.min(totalPages, Math.max(1, Math.floor(page))) : 1;
  const startIndex = total === 0 ? 0 : (safePage - 1) * safeSize;
  const endIndex = total === 0 ? 0 : Math.min(total, startIndex + safeSize);
  return {
    items: items.slice(startIndex, endIndex),
    page: safePage,
    totalPages,
    total,
    startIndex,
    endIndex,
  };
}

/** 读取指定语言区域的价格与促销摘要；无 regions 时仅在币种匹配本区时回退顶层字段。 */
export function regionSummaryFor(game: GameHubSummary, lang: SiteLang): GameHubRegionSummary {
  const region = game.regions?.[lang];
  if (region) return region;
  const expected = lang === "zh" ? "CNY" : "USD";
  const currencyMatches = Boolean(game.currency) && game.currency!.toUpperCase() === expected;
  return {
    hasFreebie: currencyMatches && Boolean(game.hasFreebie),
    hasSteamLow: currencyMatches && Boolean(game.hasSteamLow),
    discountPercent: currencyMatches ? (game.discountPercent ?? null) : null,
    finalPrice: currencyMatches ? (game.finalPrice ?? null) : null,
    normalPrice: currencyMatches ? (game.normalPrice ?? null) : null,
    currency: currencyMatches ? (game.currency ?? null) : null,
    isFree: game.isFree,
  };
}

/** 解析某条游戏类型标签对应的官方榜单 slug（优先使用显式 genreSlugs）。 */
export function resolveGenreSlug(
  label: string,
  index: number,
  game: Pick<GameHubSummary, "genres" | "genresEn" | "genreSlugs">,
): string | null {
  const explicit = game.genreSlugs?.[index]?.trim();
  if (explicit) return explicit;
  const clean = label.trim().toLowerCase();
  const zh = game.genres[index]?.trim();
  const en = game.genresEn[index]?.trim().toLowerCase();
  const found = GENRE_RANKINGS.find(
    (g) => g.label === label.trim()
      || g.labelEn.toLowerCase() === clean
      || (zh && g.label === zh)
      || (en && g.labelEn.toLowerCase() === en),
  );
  return found?.slug ?? null;
}

/** 按指定语言区域与排序模式排序游戏列表。 */
export function sortGamesForDisplay(
  games: readonly GameHubSummary[],
  lang: SiteLang,
  today = beijingDate(Date.now()),
  mode: GameSortMode = "default",
): GameHubSummary[] {
  const locale = lang === "zh" ? "zh-CN" : "en-US";
  const cmpTitle = (a: GameHubSummary, b: GameHubSummary) =>
    (a.titleEn || a.title).localeCompare(b.titleEn || b.title, locale);

  if (mode === "discount") {
    return [...games].sort((a, b) => {
      const ra = regionSummaryFor(a, lang);
      const rb = regionSummaryFor(b, lang);
      return Number(rb.hasFreebie) - Number(ra.hasFreebie)
        || (rb.discountPercent ?? 0) - (ra.discountPercent ?? 0)
        || (a.topRank ?? 999) - (b.topRank ?? 999)
        || cmpTitle(a, b);
    });
  }

  if (mode === "price_asc") {
    const rankOf = (g: GameHubSummary): [number, number] => {
      const r = regionSummaryFor(g, lang);
      if (r.hasFreebie) return [0, 0];
      if (r.isFree || g.isFree) return [1, 0];
      if (r.finalPrice !== null && r.finalPrice !== undefined) return [2, r.finalPrice];
      return [3, Infinity];
    };
    return [...games].sort((a, b) => {
      const [ta, pa] = rankOf(a);
      const [tb, pb] = rankOf(b);
      return ta - tb
        || (pa === pb ? 0 : pa - pb)
        || (a.topRank ?? 999) - (b.topRank ?? 999)
        || cmpTitle(a, b);
    });
  }

  if (mode === "rating") {
    return [...games].sort((a, b) => {
      const hasA = a.reviewPercent !== null && a.reviewPercent !== undefined ? 0 : 1;
      const hasB = b.reviewPercent !== null && b.reviewPercent !== undefined ? 0 : 1;
      if (hasA !== hasB) return hasA - hasB;
      return (b.reviewPercent ?? 0) - (a.reviewPercent ?? 0)
        || (b.reviewCount ?? 0) - (a.reviewCount ?? 0)
        || (a.topRank ?? 999) - (b.topRank ?? 999)
        || cmpTitle(a, b);
    });
  }

  if (mode === "upcoming") {
    return [...games].sort((a, b) => {
      const ua = isGameUpcoming(a, today);
      const ub = isGameUpcoming(b, today);
      if (ua !== ub) return Number(ub) - Number(ua);
      if (ua) {
        const da = a.releaseDate ?? "9999-99-99";
        const db = b.releaseDate ?? "9999-99-99";
        return da.localeCompare(db, "en-US")
          || (a.topRank ?? 999) - (b.topRank ?? 999)
          || cmpTitle(a, b);
      }
      const da = a.releaseDate ?? "0000-00-00";
      const db = b.releaseDate ?? "0000-00-00";
      return db.localeCompare(da, "en-US")
        || (a.topRank ?? 999) - (b.topRank ?? 999)
        || cmpTitle(a, b);
    });
  }

  const bucketOf = (g: GameHubSummary): number => {
    const r = regionSummaryFor(g, lang);
    const hasPrice = r.finalPrice !== null && r.finalPrice !== undefined;
    const upcoming = isGameUpcoming(g, today);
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
    const ra = regionSummaryFor(a, lang);
    const rb = regionSummaryFor(b, lang);
    if (ba === 1) {
      return (rb.discountPercent ?? 0) - (ra.discountPercent ?? 0)
        || (a.topRank ?? 999) - (b.topRank ?? 999)
        || cmpTitle(a, b);
    }
    if (ba === 2) {
      return (a.topRank ?? 999) - (b.topRank ?? 999)
        || Number(rb.hasSteamLow) - Number(ra.hasSteamLow)
        || cmpTitle(a, b);
    }
    if (ba === 3) {
      return (a.releaseDate ?? "9999-99-99").localeCompare(b.releaseDate ?? "9999-99-99", "en-US")
        || cmpTitle(a, b);
    }
    if (ba === 4 || ba === 6) {
      const hasPriceA = ra.finalPrice !== null && ra.finalPrice !== undefined ? 0 : 1;
      const hasPriceB = rb.finalPrice !== null && rb.finalPrice !== undefined ? 0 : 1;
      return (b.latestPickYear ?? 0) - (a.latestPickYear ?? 0)
        || hasPriceA - hasPriceB
        || Number(Boolean(b.image)) - Number(Boolean(a.image))
        || cmpTitle(a, b);
    }
    if (ba === 5) {
      return Number(Boolean(b.image)) - Number(Boolean(a.image))
        || (rb.discountPercent ?? 0) - (ra.discountPercent ?? 0)
        || cmpTitle(a, b);
    }
    return cmpTitle(a, b);
  });
}
