// 游戏库浏览器安全排序与区域摘要 helper（零 Node 依赖，供 API、SSR 与客户端共用）。
import type { SiteLang } from "@gamesnews/contracts/locale";
import { beijingDate } from "@gamesnews/contracts/time";
import type { GameHubRegionSummary, GameHubSummary } from "./contracts.ts";

/** 读取指定语言区域的价格与促销摘要；无 regions 时仅在币种匹配本区时回退顶层字段。 */
export function regionSummaryFor(game: GameHubSummary, lang: SiteLang): GameHubRegionSummary {
  const region = game.regions?.[lang];
  if (region) return region;
  const expected = lang === "zh" ? "CNY" : "USD";
  const matches = !game.currency || game.currency.toUpperCase() === expected;
  return {
    hasFreebie: matches && Boolean(game.hasFreebie),
    hasSteamLow: matches && Boolean(game.hasSteamLow),
    discountPercent: matches ? (game.discountPercent ?? null) : null,
    finalPrice: matches ? (game.finalPrice ?? null) : null,
    normalPrice: matches ? (game.normalPrice ?? null) : null,
    currency: matches ? (game.currency ?? null) : null,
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
