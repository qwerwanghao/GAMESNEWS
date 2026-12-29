// 游戏库浏览器安全排序与区域摘要 helper（零 Node 依赖，供 API、SSR 与客户端共用）。
import type { SiteLang } from "@gamesnews/contracts/locale";
import { beijingDate } from "@gamesnews/contracts/time";
import type { GameHubRegionSummary, GameHubSummary } from "./contracts.ts";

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
  };
}

/** 按指定语言区域的商业活跃度排序：限免 > 本区史低 > 热销上榜 > 近期即将发售 > 推荐/TGA 近作 > 跟踪价/TBA > 无图无价老旧项沉底。 */
export function sortGamesForDisplay(
  games: readonly GameHubSummary[],
  lang: SiteLang,
  today = beijingDate(Date.now()),
): GameHubSummary[] {
  const locale = lang === "zh" ? "zh-CN" : "en-US";
  const cmpTitle = (a: GameHubSummary, b: GameHubSummary) =>
    (a.titleEn || a.title).localeCompare(b.titleEn || b.title, locale);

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
