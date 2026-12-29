// 游戏详情聚合页（Game Detail Hub）只读发布层：
// 聚合 picks、offers、releases、rankings 与 games.metadata 构建统一目录（60s TTL + settings updated_at 校验），
// 并在详情页按 listedCondition() 与 news-match 正则精准匹配标题与摘要（不扫描 p.search_text 或正文全文）。
import { beijingDate } from "@gamesnews/contracts/time";
import type {
  GameDetailResponse,
  GameHubDetail,
  GameHubNewsItem,
  GameHubPricePoint,
  GameHubSummary,
  GamesIndexResponse,
  OffersResponse,
  RankingsResponse,
  RegionalOffersView,
  ReleasesResponse,
  SteamPriceWatch,
} from "../../contracts.ts";
import { buildGameCatalog, sortGamesForDisplay, type BuiltCatalog } from "../../games.ts";
import { buildGameNewsSqlPatterns } from "../../news-match.ts";
import { sql } from "@gamesnews/backend/db";
import { toSimplifiedZh, toSimplifiedZhNullable } from "@gamesnews/backend/lib/zh-simplified";
import { listedCondition } from "@gamesnews/backend/publication/scope";
import { publicSourceName } from "@gamesnews/backend/publication/rules";
import { imageView } from "@gamesnews/backend/publication/images";
import { loadCatalogMetadataSnapshot } from "../jobs/catalog-metadata.ts";
import { emptyOffers, loadOffersSnapshot, projectOffersSnapshot, type OffersSnapshot } from "./offers.ts";
import { loadPicks } from "./picks.ts";
import { loadRankingsSnapshot, projectRankingsSnapshot } from "./rankings.ts";
import { loadReleasesSnapshot, projectReleasesSnapshot } from "./releases.ts";

const CATALOG_TTL_MS = 60_000;

interface CachedCatalog {
  builtAt: number;
  builtAtIso: string;
  asOfDay: string;
  stamp: string;
  updatedAt: string | null;
  catalog: BuiltCatalog;
  offersSnapshot: OffersSnapshot | null;
}

let cachedCatalog: CachedCatalog | null = null;

async function readSettingsStamp(): Promise<{ stamp: string; updatedAt: string | null }> {
  const rows = await sql<{ key: string; updated_at: Date | string }[]>`
    SELECT key, updated_at FROM settings
    WHERE key IN ('offers.snapshot', 'rankings.snapshot', 'releases.snapshot', 'games.metadata')
    ORDER BY key`;
  let latestMs = 0;
  let latestIso: string | null = null;
  const parts: string[] = [];
  for (const row of rows) {
    const ms = new Date(row.updated_at).getTime();
    if (Number.isFinite(ms) && ms > latestMs) {
      latestMs = ms;
      latestIso = new Date(ms).toISOString();
    }
    parts.push(`${row.key}:${Number.isFinite(ms) ? ms : 0}`);
  }
  return { stamp: parts.join("|"), updatedAt: latestIso };
}

async function loadCatalog(): Promise<CachedCatalog> {
  const { stamp, updatedAt } = await readSettingsStamp();
  const now = Date.now();
  const asOfDay = beijingDate(now);
  if (
    cachedCatalog
    && cachedCatalog.stamp === stamp
    && cachedCatalog.asOfDay === asOfDay
    && now - cachedCatalog.builtAt < CATALOG_TTL_MS
  ) {
    return cachedCatalog;
  }

  const [offersSnapshot, rankingsSnapshot, releasesSnapshot, metadataSnapshot] = await Promise.all([
    loadOffersSnapshot().catch(() => null),
    loadRankingsSnapshot().catch(() => null),
    loadReleasesSnapshot().catch(() => ({ fetchedAt: null, items: [] })),
    loadCatalogMetadataSnapshot().catch(() => null),
  ]);

  const offers = offersSnapshot ? projectOffersSnapshot(offersSnapshot) : emptyOffers();
  const rankings = rankingsSnapshot ? projectRankingsSnapshot(rankingsSnapshot) : null;
  const releases = projectReleasesSnapshot(releasesSnapshot, now);
  const { picks } = loadPicks();

  const projectedMetadata = metadataSnapshot ? {
    ...metadataSnapshot,
    items: Object.fromEntries(
      Object.entries(metadataSnapshot.items).map(([k, entry]) => [
        k,
        {
          ...entry,
          image: entry.image ? imageView(entry.image, `https://store.steampowered.com/app/${entry.appid}/`) : null,
        },
      ]),
    ),
  } : null;

  const catalog = buildGameCatalog({ offers, rankings, releases, picks, metadata: projectedMetadata }, now);
  cachedCatalog = {
    builtAt: now,
    builtAtIso: new Date(now).toISOString(),
    asOfDay,
    stamp,
    updatedAt: updatedAt ?? offers.pricesFetchedAt ?? offers.freeFetchedAt ?? rankings?.fetchedAt ?? releases.fetchedAt ?? null,
    catalog,
    offersSnapshot,
  };
  return cachedCatalog;
}

/** 获取全部游戏目录摘要（最多 400 款，空库安全返回 HTTP 200），附带北京基准日 asOfDay 与缓存快照时间 asOfTime。 */
export async function loadGamesIndex(): Promise<GamesIndexResponse> {
  const { catalog, updatedAt, asOfDay, builtAtIso } = await loadCatalog();
  const games = sortGamesForDisplay(catalog.summaries, "zh", asOfDay);
  return {
    updatedAt,
    asOfDay,
    asOfTime: builtAtIso,
    total: games.length,
    games,
  };
}

/**
 * 提取指定区域的价格历史时间序列：
 * - 仅本轮 steam 有效现价行生成 pricesFetchedAt 现价点；
 * - steamHistory 历史行仅提取明确带时间戳的 historicalLow.at 与 trackedLowAt；
 * - 按北京日期 beijingDate(at) 分桶，同日保留时间戳最新的有效观察值。
 */
export function extractPriceHistoryForRegion(
  game: Pick<GameHubDetail, "appid" | "regions" | "steamLow">,
  offersSnapshot: OffersSnapshot | null,
  region: "zh" | "en",
): GameHubPricePoint[] {
  if (!game.appid || !offersSnapshot) return [];
  const expectedCurrency = region === "zh" ? "CNY" : "USD";
  const matches = (list: SteamPriceWatch[] | undefined) =>
    (list ?? []).filter((row) => row.appid === game.appid && row.currency === expectedCurrency);
  const currentRows = region === "zh" ? matches(offersSnapshot.steam) : matches(offersSnapshot.en?.steam);
  const historyRows = region === "zh" ? matches(offersSnapshot.steamHistory) : matches(offersSnapshot.en?.steamHistory);
  const status = region === "en" ? offersSnapshot.en?.pricesStatus : offersSnapshot.pricesStatus;
  const failedAppids = new Set((status?.failed ?? []).map((f) => f.appid));
  const fetchedAt = region === "en" ? offersSnapshot.en?.pricesFetchedAt : offersSnapshot.pricesFetchedAt;
  const regionLow = game.regions?.[region]?.steamLow ?? (region === "zh" ? game.steamLow : null);
  const validLow = regionLow && regionLow.currency === expectedCurrency ? regionLow : null;
  if (!currentRows.length && !historyRows.length && !validLow) return [];

  const points = new Map<string, GameHubPricePoint>();
  const push = (at: string | null | undefined, price: number | null | undefined, discountPercent: number | null | undefined) => {
    if (!at || typeof price !== "number" || !Number.isSafeInteger(price) || price < 0) return;
    const ms = Date.parse(at);
    if (!Number.isFinite(ms)) return;
    const key = beijingDate(ms);
    const prev = points.get(key);
    const next: GameHubPricePoint = {
      at: new Date(ms).toISOString(),
      price,
      discountPercent: typeof discountPercent === "number" && Number.isFinite(discountPercent) ? discountPercent : 0,
    };
    const prevMs = prev ? Date.parse(prev.at) : -Infinity;
    if (!prev || ms > prevMs || (ms === prevMs && next.price < prev.price)) {
      points.set(key, next);
    }
  };

  for (const row of historyRows) {
    if (row.historicalLow?.at && row.historicalLow.currency === expectedCurrency) {
      push(
        row.historicalLow.at,
        row.historicalLow.price,
        row.normalPrice > 0 ? Math.max(0, Math.round((1 - row.historicalLow.price / row.normalPrice) * 100)) : 0,
      );
    }
    push(
      row.trackedLowAt,
      row.trackedLow,
      row.normalPrice > 0 ? Math.max(0, Math.round((1 - row.trackedLow / row.normalPrice) * 100)) : 0,
    );
  }
  for (const row of currentRows) {
    if (row.historicalLow?.at && row.historicalLow.currency === expectedCurrency) {
      push(
        row.historicalLow.at,
        row.historicalLow.price,
        row.normalPrice > 0 ? Math.max(0, Math.round((1 - row.historicalLow.price / row.normalPrice) * 100)) : 0,
      );
    }
    push(
      row.trackedLowAt,
      row.trackedLow,
      row.normalPrice > 0 ? Math.max(0, Math.round((1 - row.trackedLow / row.normalPrice) * 100)) : 0,
    );
    if (!failedAppids.has(row.appid)) {
      push(fetchedAt, row.finalPrice, row.discountPercent);
    }
  }
  if (validLow) {
    push(
      validLow.lowAt,
      validLow.lowPrice,
      validLow.normalPrice > 0 ? Math.max(0, Math.round((1 - validLow.lowPrice / validLow.normalPrice) * 100)) : validLow.discountPercent,
    );
    push(validLow.checkedAt, validLow.finalPrice, validLow.discountPercent);
  }

  return [...points.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** 查询与游戏相关的公开资讯（仅用 news-match 正则匹配 title / title_en / summary / summary_en，绝不扫描 search_text 或正文全文）。 */
async function queryRelatedNews(game: GameHubDetail): Promise<GameHubNewsItem[]> {
  const sqlPatterns = buildGameNewsSqlPatterns({ title: game.title, titleEn: game.titleEn })
    .filter((p) => p.positiveRegex.trim().length > 0);
  if (!sqlPatterns.length) return [];
  const pos = sqlPatterns.map((p) => p.positiveRegex);
  const neg = sqlPatterns.map((p) => p.negativeRegex);
  const now = new Date();
  const rows = await sql<{
    id: string;
    title: string;
    title_en: string | null;
    summary: string | null;
    summary_en: string | null;
    category: string | null;
    timeline_at: Date;
    source_name: string;
    selected: boolean;
  }[]>`
    WITH pats(pos, neg) AS (
      SELECT * FROM unnest(${pos}::text[], ${neg}::text[])
    ),
    matched AS (
      SELECT p.article_id AS id, p.title, p.title_en, p.summary, p.summary_en,
             p.category, p.timeline_at, s.name AS source_name, p.selected,
             BOOL_OR(p.title ~* pats.pos OR COALESCE(p.title_en, '') ~* pats.pos) AS title_hit
      FROM publications p
      JOIN sources s ON s.id = p.source_id
      JOIN pats ON (
        (
          p.title ~* pats.pos
          OR COALESCE(p.title_en, '') ~* pats.pos
          OR COALESCE(p.summary, '') ~* pats.pos
          OR COALESCE(p.summary_en, '') ~* pats.pos
        )
        AND (
          pats.neg IS NULL
          OR concat_ws(E'\n', p.title, COALESCE(p.title_en, ''), COALESCE(p.summary, ''), COALESCE(p.summary_en, '')) !~* pats.neg
        )
      )
      WHERE ${listedCondition(now)}
      GROUP BY p.article_id, p.title, p.title_en, p.summary, p.summary_en,
               p.category, p.timeline_at, s.name, p.selected
    )
    SELECT id, title, title_en, summary, summary_en, category, timeline_at, source_name, selected
    FROM matched
    ORDER BY
      CASE WHEN title_hit THEN 0 ELSE 1 END ASC,
      selected DESC,
      timeline_at DESC,
      id DESC
    LIMIT 12`;
  return rows.map((r) => ({
    id: r.id,
    title: toSimplifiedZh(r.title),
    titleEn: r.title_en,
    summary: toSimplifiedZhNullable(r.summary) ?? "",
    summaryEn: r.summary_en,
    category: r.category ?? "",
    timelineAt: new Date(r.timeline_at).toISOString(),
    sourceName: publicSourceName(r.source_name),
    selected: Boolean(r.selected),
  }));
}

function findRelatedGames(game: GameHubDetail, catalog: BuiltCatalog): GameHubSummary[] {
  const genres = new Set([...game.genres, ...game.genresEn].map((g) => g.toLowerCase()));
  const picks = new Set(game.picks.map((p) => p.pickSlug));
  const devs = new Set(game.developers.map((d) => d.toLowerCase()));
  const platforms = new Set(game.platforms.map((p) => p.toLowerCase()));
  const summaryBySlug = new Map(catalog.summaries.map((s) => [s.slug, s]));

  const scored: Array<{ summary: GameHubSummary; score: number }> = [];
  for (const candidate of catalog.games) {
    if (candidate.slug === game.slug) continue;
    let score = 0;
    for (const p of candidate.picks) if (picks.has(p.pickSlug)) score += 4;
    for (const g of [...candidate.genres, ...candidate.genresEn]) if (genres.has(g.toLowerCase())) score += 3;
    for (const d of candidate.developers) if (devs.has(d.toLowerCase())) score += 2;
    for (const pl of candidate.platforms) if (platforms.has(pl.toLowerCase())) score += 1;
    if (candidate.image) score += 0.5;
    if (score >= 3) {
      const summary = summaryBySlug.get(candidate.slug);
      if (summary) scored.push({ summary, score });
    }
  }
  return scored
    .sort((a, b) => b.score - a.score || (a.summary.topRank ?? 999) - (b.summary.topRank ?? 999))
    .slice(0, 6)
    .map((entry) => entry.summary);
}

/** 按 slug 加载游戏详情聚合页；不存在则返回 null（由 API 返回 404）。 */
export async function loadGameDetail(slug: string): Promise<GameDetailResponse | null> {
  const clean = slug.trim().toLowerCase();
  if (!clean) return null;
  const { catalog, offersSnapshot, builtAtIso } = await loadCatalog();
  const base = catalog.bySlug.get(clean);
  if (!base) return null;

  const [news] = await Promise.all([
    queryRelatedNews(base).catch(() => [] as GameHubNewsItem[]),
  ]);
  const zhPriceHistory = extractPriceHistoryForRegion(base, offersSnapshot, "zh");
  const enPriceHistory = extractPriceHistoryForRegion(base, offersSnapshot, "en");
  const related = findRelatedGames(base, catalog);

  const zhPriceHistoryCurrency = zhPriceHistory.length ? "CNY" : null;
  const enPriceHistoryCurrency = enPriceHistory.length ? "USD" : null;

  return {
    asOfTime: builtAtIso,
    game: {
      ...base,
      priceHistory: zhPriceHistory,
      priceHistoryCurrency: zhPriceHistoryCurrency,
      ...(base.regions ? {
        regions: {
          zh: { ...base.regions.zh, priceHistory: zhPriceHistory, priceHistoryCurrency: zhPriceHistoryCurrency },
          en: { ...base.regions.en, priceHistory: enPriceHistory, priceHistoryCurrency: enPriceHistoryCurrency },
        },
      } : {}),
      news,
      related,
    },
  };
}

function attachRegionOfferSlugs(view: RegionalOffersView, catalog: BuiltCatalog): RegionalOffersView {
  return {
    ...view,
    free: view.free.map((offer) => {
      if (offer.mystery) return offer;
      const slug = catalog.resolveSlug({ title: offer.title, titleEn: offer.title, url: offer.url });
      return slug ? { ...offer, slug } : offer;
    }),
    steam: view.steam.map((watch) => {
      const slug = catalog.resolveSlug({ appid: watch.appid, title: watch.title, titleEn: watch.title, url: watch.url });
      return slug ? { ...watch, slug } : watch;
    }),
    steamLows: view.steamLows.map((deal) => {
      const slug = catalog.resolveSlug({ appid: deal.appid, title: deal.title, titleEn: deal.title, url: deal.url });
      return slug ? { ...deal, slug } : deal;
    }),
  };
}

export async function attachOfferSlugs(offers: OffersResponse): Promise<OffersResponse> {
  const { catalog } = await loadCatalog();
  const base = attachRegionOfferSlugs(offers, catalog);
  if (!offers.regions) return base;
  return {
    ...base,
    regions: {
      en: attachRegionOfferSlugs(offers.regions.en, catalog),
      zh: attachRegionOfferSlugs(offers.regions.zh, catalog),
    },
  };
}

export async function attachRankingsSlugs(rankings: RankingsResponse): Promise<RankingsResponse> {
  const { catalog } = await loadCatalog();
  const mapGame = <T extends { appid: number; title: string; url: string; currency: "CNY" | "USD"; slug?: string }>(game: T): T => {
    const slug = catalog.resolveSlug({ appid: game.appid, title: game.title, titleEn: game.title, url: game.url });
    return slug ? { ...game, slug } : game;
  };
  return {
    ...rankings,
    genres: rankings.genres.map((genre) => {
      const items = genre.items.map(mapGame);
      const itemsEn = genre.itemsEn?.map(mapGame);
      return {
        ...genre,
        items,
        ...(itemsEn ? { itemsEn } : {}),
        ...(genre.itemsByLang ? {
          itemsByLang: {
            en: genre.itemsByLang.en.map(mapGame),
            zh: genre.itemsByLang.zh.map(mapGame),
          },
        } : {}),
      };
    }),
  };
}

export async function attachReleaseSlugs(releases: ReleasesResponse): Promise<ReleasesResponse> {
  const { catalog } = await loadCatalog();
  return {
    ...releases,
    items: releases.items.map((item) => {
      const slug = catalog.resolveSlug({ appid: item.appid, title: item.title, titleEn: item.titleEn ?? item.title, url: item.storeUrl });
      return slug ? { ...item, slug } : item;
    }),
  };
}
