// 游戏详情聚合页（Game Detail Hub）只读发布层：
// 聚合 picks、offers、releases、rankings 构建统一目录（60s TTL + settings updated_at 校验），
// 并在详情页按 listedCondition() 严格匹配站内近期资讯。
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
import { buildGameCatalog, gameSearchTerms, type BuiltCatalog } from "../../games.ts";
import { sql } from "@gamesnews/backend/db";
import { toSimplifiedZh, toSimplifiedZhNullable } from "@gamesnews/backend/lib/zh-simplified";
import { listedCondition } from "@gamesnews/backend/publication/scope";
import { publicSourceName } from "@gamesnews/backend/publication/rules";
import { emptyOffers, loadOffersSnapshot, projectOffersSnapshot, type OffersSnapshot } from "./offers.ts";
import { loadPicks } from "./picks.ts";
import { loadRankingsSnapshot, projectRankingsSnapshot } from "./rankings.ts";
import { loadReleasesSnapshot, projectReleasesSnapshot } from "./releases.ts";

const CATALOG_TTL_MS = 60_000;

interface CachedCatalog {
  builtAt: number;
  stamp: string;
  updatedAt: string | null;
  catalog: BuiltCatalog;
  offersSnapshot: OffersSnapshot | null;
}

let cachedCatalog: CachedCatalog | null = null;

async function readSettingsStamp(): Promise<{ stamp: string; updatedAt: string | null }> {
  const rows = await sql<{ key: string; updated_at: Date | string }[]>`
    SELECT key, updated_at FROM settings
    WHERE key IN ('offers.snapshot', 'rankings.snapshot', 'releases.snapshot')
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
  if (cachedCatalog && cachedCatalog.stamp === stamp && now - cachedCatalog.builtAt < CATALOG_TTL_MS) {
    return cachedCatalog;
  }

  const [offersSnapshot, rankingsSnapshot, releasesSnapshot] = await Promise.all([
    loadOffersSnapshot().catch(() => null),
    loadRankingsSnapshot().catch(() => null),
    loadReleasesSnapshot().catch(() => ({ fetchedAt: null, items: [] })),
  ]);

  const offers = offersSnapshot ? projectOffersSnapshot(offersSnapshot) : emptyOffers();
  const rankings = rankingsSnapshot ? projectRankingsSnapshot(rankingsSnapshot) : null;
  const releases = projectReleasesSnapshot(releasesSnapshot, now);
  const { picks } = loadPicks();

  const catalog = buildGameCatalog({ offers, rankings, releases, picks });
  cachedCatalog = {
    builtAt: now,
    stamp,
    updatedAt: updatedAt ?? offers.pricesFetchedAt ?? offers.freeFetchedAt ?? rankings?.fetchedAt ?? releases.fetchedAt ?? null,
    catalog,
    offersSnapshot,
  };
  return cachedCatalog;
}

/** 获取全部游戏目录摘要（最多 400 款，空库安全返回 HTTP 200）。 */
export async function loadGamesIndex(): Promise<GamesIndexResponse> {
  const { catalog, updatedAt } = await loadCatalog();
  return {
    updatedAt,
    total: catalog.summaries.length,
    games: catalog.summaries,
  };
}

function escapeLike(term: string): string {
  return `%${term.replace(/[\\%_]/g, "\\$&")}%`;
}

function extractPriceHistoryForRegion(
  game: GameHubDetail,
  offersSnapshot: OffersSnapshot | null,
  region: "zh" | "en",
): GameHubPricePoint[] {
  if (!game.appid || !offersSnapshot) return [];
  const expectedCurrency = region === "zh" ? "CNY" : "USD";
  const matches = (list: SteamPriceWatch[] | undefined) => (list ?? []).filter((row) => row.appid === game.appid && row.currency === expectedCurrency);
  const rows = region === "zh"
    ? [...matches(offersSnapshot.steamHistory), ...matches(offersSnapshot.steam)]
    : [...matches(offersSnapshot.en?.steamHistory), ...matches(offersSnapshot.en?.steam)];
  const regionLow = game.regions?.[region]?.steamLow ?? (region === "zh" ? game.steamLow : null);
  const validLow = regionLow && regionLow.currency === expectedCurrency ? regionLow : null;
  if (!rows.length && !validLow) return [];

  const points = new Map<string, GameHubPricePoint>();
  const push = (at: string | null | undefined, price: number | null | undefined, discountPercent: number | null | undefined) => {
    if (!at || !Number.isFinite(Date.parse(at)) || typeof price !== "number" || !Number.isSafeInteger(price) || price < 0) return;
    const key = new Date(at).toISOString().slice(0, 10);
    const prev = points.get(key);
    const next: GameHubPricePoint = {
      at: new Date(at).toISOString(),
      price,
      discountPercent: typeof discountPercent === "number" && Number.isFinite(discountPercent) ? discountPercent : 0,
    };
    if (!prev || next.price < prev.price) points.set(key, next);
  };

  for (const row of rows) {
    if (row.historicalLow?.at && row.historicalLow.currency === expectedCurrency) {
      push(row.historicalLow.at, row.historicalLow.price, row.normalPrice > 0 ? Math.max(0, Math.round((1 - row.historicalLow.price / row.normalPrice) * 100)) : 0);
    }
    push(row.trackedLowAt, row.trackedLow, row.normalPrice > 0 ? Math.max(0, Math.round((1 - row.trackedLow / row.normalPrice) * 100)) : 0);
    push(
      region === "en" ? offersSnapshot.en?.pricesFetchedAt : offersSnapshot.pricesFetchedAt,
      row.finalPrice,
      row.discountPercent,
    );
  }
  if (validLow) {
    push(validLow.lowAt, validLow.lowPrice, validLow.normalPrice > 0 ? Math.max(0, Math.round((1 - validLow.lowPrice / validLow.normalPrice) * 100)) : validLow.discountPercent);
    push(validLow.checkedAt, validLow.finalPrice, validLow.discountPercent);
  }

  return [...points.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

async function queryRelatedNews(game: GameHubDetail): Promise<GameHubNewsItem[]> {
  const terms = gameSearchTerms({ title: game.title, titleEn: game.titleEn });
  if (!terms.length) return [];
  const patterns = terms.map(escapeLike);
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
    SELECT p.article_id AS id, p.title, p.title_en, p.summary, p.summary_en,
           p.category, p.timeline_at, s.name AS source_name, p.selected
    FROM publications p
    JOIN sources s ON s.id = p.source_id
    WHERE ${listedCondition(now)}
      AND EXISTS (
        SELECT 1 FROM unnest(${patterns}::text[]) AS pat
        WHERE p.search_text ILIKE pat ESCAPE '\\'
           OR p.title ILIKE pat ESCAPE '\\'
           OR COALESCE(p.title_en, '') ILIKE pat ESCAPE '\\'
      )
    ORDER BY
      CASE
        WHEN EXISTS (
          SELECT 1 FROM unnest(${patterns}::text[]) AS pat
          WHERE p.title ILIKE pat ESCAPE '\\' OR COALESCE(p.title_en, '') ILIKE pat ESCAPE '\\'
        ) THEN 0
        WHEN EXISTS (
          SELECT 1 FROM unnest(${patterns}::text[]) AS pat
          WHERE COALESCE(p.summary, '') ILIKE pat ESCAPE '\\' OR COALESCE(p.summary_en, '') ILIKE pat ESCAPE '\\'
        ) THEN 1
        ELSE 2
      END ASC,
      p.selected DESC,
      p.timeline_at DESC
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
      scored.push({
        summary: catalog.summaries.find((s) => s.slug === candidate.slug)!,
        score,
      });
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
  const { catalog, offersSnapshot } = await loadCatalog();
  const base = catalog.bySlug.get(clean);
  if (!base) return null;

  const [news] = await Promise.all([
    queryRelatedNews(base).catch(() => [] as GameHubNewsItem[]),
  ]);
  const zhPriceHistory = extractPriceHistoryForRegion(base, offersSnapshot, "zh");
  const enPriceHistory = extractPriceHistoryForRegion(base, offersSnapshot, "en");
  const related = findRelatedGames(base, catalog);

  return {
    game: {
      ...base,
      priceHistory: zhPriceHistory,
      ...(base.regions ? {
        regions: {
          zh: { ...base.regions.zh, priceHistory: zhPriceHistory },
          en: { ...base.regions.en, priceHistory: enPriceHistory },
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
