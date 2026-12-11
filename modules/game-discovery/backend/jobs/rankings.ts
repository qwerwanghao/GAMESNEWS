// 全类型热度榜采集：从 Steam 官方 IStoreQueryService 双语双区（US/USD/EN + CN/CNY/ZH）拉取 20 个游戏类型当前热销前 10，写入 settings 快照。
import { setTimeout as sleep } from "node:timers/promises";
import { beijingDate } from "@gamesnews/contracts/time";
import { GENRE_RANKINGS, RANKINGS_SOURCE, translateSteamReviewLabel, type GenreRankingConfig } from "../../rankings.ts";
import { logError } from "@gamesnews/backend/lib/log-error";
import { shutdownSignal } from "@gamesnews/backend/lib/shutdown";
import { isNonArticleImage } from "@gamesnews/backend/lib/image-url";
import {
  loadRankingsSnapshot,
  updateRankings,
  type RankingsSnapshot,
  type StoredGenreBucket,
  type StoredGenreGame,
} from "../publication/rankings.ts";

interface SteamQueryStoreItem {
  appid?: number;
  type?: number;
  name?: string;
  is_free?: boolean;
  tagids?: number[];
  content_descriptorids?: number[];
  release?: {
    is_coming_soon?: boolean;
    steam_release_date?: number;
  };
  best_purchase_option?: {
    final_price_in_cents?: string | number;
    original_price_in_cents?: string | number;
    formatted_final_price?: string;
    discount_pct?: number;
    package_group?: string;
    recurrence_info?: unknown;
  };
  assets?: {
    asset_url_format?: string;
    header?: string;
    small_capsule?: string;
  };
  reviews?: {
    summary_filtered?: {
      review_count?: number;
      percent_positive?: number;
      review_score_label?: string;
    };
  };
}

interface SteamQueryResponse {
  response?: {
    store_items?: SteamQueryStoreItem[];
  };
}

export type RankingRegion = "zh" | "en";

const REGION_CONTEXT: Record<RankingRegion, { language: "schinese" | "english"; country_code: "CN" | "US"; currency: "CNY" | "USD"; symbol: "¥" | "$"; foreign: RegExp }> = {
  zh: {
    language: "schinese",
    country_code: "CN",
    currency: "CNY",
    symbol: "¥",
    foreign: /[$€£₽₩฿₫₴₦₱₲₵₡₸₼₾]|\b(?:USD|EUR|GBP|JPY)\b/i,
  },
  en: {
    language: "english",
    country_code: "US",
    currency: "USD",
    symbol: "$",
    foreign: /[¥€£₽₩฿₫₴₦₱₲₵₡₸₼₾]|\b(?:CNY|RMB|EUR|GBP|JPY)\b/i,
  },
};

function validHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = URL.parse(value);
  return !!parsed && parsed.protocol === "https:" && !parsed.username && !parsed.password;
}

function buildQueryInput(genre: GenreRankingConfig, region: RankingRegion): string {
  const ctx = REGION_CONTEXT[region];
  return JSON.stringify({
    query: {
      start: 0,
      count: RANKINGS_SOURCE.queryCount,
      sort: 10,
      filters: {
        type_filters: { include_games: true },
        released_only: true,
        content_descriptors_excluded: [3, 4],
        tagids_must_match: genre.mustTagIds.map((tagids) => ({ tagids })),
        tagids_exclude: genre.excludeTagIds ?? [9130],
      },
    },
    context: { language: ctx.language, country_code: ctx.country_code, steam_realm: 1 },
    data_request: {
      include_assets: true,
      include_reviews: true,
      include_basic_info: true,
      include_release: true,
      include_tag_count: 10,
    },
  });
}

async function fetchGenreQuery(genre: GenreRankingConfig, region: RankingRegion, retryDelayMs: number, signal?: AbortSignal): Promise<SteamQueryStoreItem[]> {
  const url = `${RANKINGS_SOURCE.queryApi}?input_json=${encodeURIComponent(buildQueryInput(genre, region))}`;
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, {
        headers: { "user-agent": RANKINGS_SOURCE.userAgent, accept: "application/json" },
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
      });
      if (response.status === 429 || response.status >= 500) {
        const retry = Number(response.headers.get("retry-after") ?? 0);
        const waitMs = retryDelayMs > 0
          ? (Number.isFinite(retry) && retry > 0 ? Math.min(retry, 30) * 1000 : retryDelayMs * (attempt + 1))
          : 0;
        lastError = new Error(`Steam genre ${genre.slug}: HTTP ${response.status}`);
        if (attempt < 2 && waitMs > 0) await sleep(waitMs, undefined, { signal });
        continue;
      }
      if (!response.ok) throw new Error(`Steam genre ${genre.slug}: HTTP ${response.status}`);
      const json = await response.json() as SteamQueryResponse;
      const items = json.response?.store_items;
      if (!Array.isArray(items)) throw new Error(`Steam genre ${genre.slug}: invalid store_items response`);
      return items;
    } catch (error) {
      signal?.throwIfAborted();
      lastError = error;
      if (attempt < 2 && retryDelayMs > 0) await sleep(retryDelayMs * (attempt + 1), undefined, { signal });
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`Steam genre ${genre.slug} failed`);
}

function parseCents(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isSafeInteger(raw) && raw > 0 ? raw : null;
  if (typeof raw === "string" && /^\d+$/.test(raw)) {
    const parsed = Number.parseInt(raw, 10);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function parseGenreItems(genre: GenreRankingConfig, rawItems: SteamQueryStoreItem[], region: RankingRegion): StoredGenreGame[] {
  const ctx = REGION_CONTEXT[region];
  const seen = new Set<number>();
  const out: StoredGenreGame[] = [];
  for (const item of rawItems) {
    const appid = item.appid;
    const title = item.name?.trim();
    if (!Number.isSafeInteger(appid) || (appid ?? 0) <= 0 || !title || seen.has(appid!)) continue;
    if (item.type !== 0 || item.release?.is_coming_soon) continue;

    // 过滤成人向标签与订阅壳（例如 EA Play）
    if ((item.content_descriptorids ?? []).some((id) => id === 3 || id === 4)) continue;
    const tagids = item.tagids ?? [];
    if (tagids.slice(0, 3).includes(12095) || tagids.includes(9130)) continue;
    if (!genre.primaryTagIds.some((tag) => tagids.slice(0, genre.primaryTopN).includes(tag))) continue;

    const bpo = item.best_purchase_option;
    if (bpo?.recurrence_info || bpo?.package_group === "subscriptions") continue;

    const isFree = item.is_free === true;
    let finalPrice: number | null = null;
    let normalPrice: number | null = null;
    let discountPercent = 0;

    if (!isFree) {
      if (typeof bpo?.formatted_final_price !== "string" || !bpo.formatted_final_price.includes(ctx.symbol) || ctx.foreign.test(bpo.formatted_final_price)) continue;
      finalPrice = parseCents(bpo.final_price_in_cents);
      if (finalPrice === null) continue;
      const orig = parseCents(bpo.original_price_in_cents);
      normalPrice = orig !== null && orig >= finalPrice ? orig : null;
      discountPercent = Number.isSafeInteger(bpo.discount_pct) && bpo.discount_pct! > 0 && bpo.discount_pct! <= 100
        ? bpo.discount_pct!
        : 0;
    }

    const storeUrl = `https://store.steampowered.com/app/${appid}/`;
    const format = item.assets?.asset_url_format;
    const filename = item.assets?.header || item.assets?.small_capsule;
    const rawImageUrl = format && filename ? `${RANKINGS_SOURCE.cdnBase}${format.replace("${FILENAME}", filename)}` : null;
    const image = validHttpsUrl(rawImageUrl) && !isNonArticleImage(rawImageUrl, "460", "215")
      ? { url: rawImageUrl, width: 460, height: 215, alt: title, sourceUrl: storeUrl, type: "game-cover" as const }
      : null;

    const summary = item.reviews?.summary_filtered;
    const reviewLabel = translateSteamReviewLabel(summary?.review_score_label, region);
    const percentPositive = typeof summary?.percent_positive === "number" && Number.isSafeInteger(summary.percent_positive)
      && summary.percent_positive >= 0 && summary.percent_positive <= 100
      ? summary.percent_positive
      : null;
    const reviewCount = typeof summary?.review_count === "number" && Number.isSafeInteger(summary.review_count)
      && summary.review_count >= 0
      ? summary.review_count
      : null;

    const releaseSec = item.release?.steam_release_date;
    const releaseDate = typeof releaseSec === "number" && Number.isFinite(releaseSec) && releaseSec > 0
      ? beijingDate(releaseSec * 1000)
      : null;

    seen.add(appid!);
    out.push({
      rank: out.length + 1,
      appid: appid!,
      title,
      url: storeUrl,
      isFree,
      finalPrice,
      normalPrice,
      discountPercent,
      currency: ctx.currency,
      reviewLabel,
      percentPositive,
      reviewCount,
      releaseDate,
      image,
    });
    if (out.length >= RANKINGS_SOURCE.topLimit) break;
  }
  return out;
}

interface RegionRunResult {
  region: RankingRegion;
  updatedGenres: Record<string, StoredGenreGame[]>;
  failures: string[];
  checkedAt: string;
}

async function collectRegionRankings(
  region: RankingRegion,
  pauseMs: number,
  retryDelayMs: number,
  signal?: AbortSignal,
): Promise<RegionRunResult> {
  const checkedAt = new Date().toISOString();
  const updatedGenres: Record<string, StoredGenreGame[]> = {};
  const failures: string[] = [];

  for (let i = 0; i < GENRE_RANKINGS.length; i++) {
    signal?.throwIfAborted();
    const genre = GENRE_RANKINGS[i]!;
    try {
      const rawItems = await fetchGenreQuery(genre, region, retryDelayMs, signal);
      const items = parseGenreItems(genre, rawItems, region);
      if (items.length === 0) throw new Error(`Steam genre ${genre.slug}: returned no valid games`);
      updatedGenres[genre.slug] = items;
    } catch (error) {
      signal?.throwIfAborted();
      failures.push(error instanceof Error ? error.message : `${genre.slug}: failed`);
    }
    if (i < GENRE_RANKINGS.length - 1 && pauseMs > 0) await sleep(pauseMs, undefined, { signal });
  }
  return { region, updatedGenres, failures, checkedAt };
}

export async function refreshGenreRankings(options?: {
  pauseMs?: number;
  retryDelayMs?: number;
  signal?: AbortSignal;
  regions?: readonly RankingRegion[];
}): Promise<RankingsSnapshot> {
  const pauseMs = options?.pauseMs ?? RANKINGS_SOURCE.pauseMs;
  const retryDelayMs = options?.retryDelayMs ?? 3_000;
  const signal = options?.signal;
  const regions = options?.regions ?? (["zh", "en"] as const);

  const results: RegionRunResult[] = [];
  for (const region of regions) {
    results.push(await collectRegionRankings(region, pauseMs, retryDelayMs, signal));
  }

  const healthyRegions = results.filter((r) => Object.keys(r.updatedGenres).length > 0);
  if (healthyRegions.length === 0) {
    const allFailures = results.flatMap((r) => r.failures);
    throw new Error(`All Steam genre rankings failed: ${allFailures.slice(0, 5).join("; ")}`);
  }

  signal?.throwIfAborted();
  const zhRes = results.find((r) => r.region === "zh");
  const enRes = results.find((r) => r.region === "en");

  const snapshot = await updateRankings((current) => {
    signal?.throwIfAborted();
    const nextGenres: Record<string, StoredGenreBucket> = { ...current.genres };
    for (const cfg of GENRE_RANKINGS) {
      const prev = nextGenres[cfg.slug];
      const zhItems = zhRes?.updatedGenres[cfg.slug];
      const enItems = enRes?.updatedGenres[cfg.slug];
      if (!prev && !zhItems && !enItems) continue;
      nextGenres[cfg.slug] = {
        fetchedAt: zhItems ? zhRes!.checkedAt : (prev?.fetchedAt ?? null),
        items: zhItems ?? prev?.items ?? [],
        ...(enItems || prev?.itemsEn
          ? {
            fetchedAtEn: enItems ? enRes!.checkedAt : (prev?.fetchedAtEn ?? null),
            itemsEn: enItems ?? prev?.itemsEn ?? [],
          }
          : {}),
      };
    }
    const fetchedAt = zhRes && Object.keys(zhRes.updatedGenres).length > 0 && (zhRes.failures.length === 0 || !current.fetchedAt)
      ? zhRes.checkedAt
      : current.fetchedAt;
    const fetchedAtEn = enRes && Object.keys(enRes.updatedGenres).length > 0 && (enRes.failures.length === 0 || !current.fetchedAtEn)
      ? enRes.checkedAt
      : (current.fetchedAtEn ?? null);
    return {
      fetchedAt,
      ...(fetchedAtEn ? { fetchedAtEn } : {}),
      genres: nextGenres,
    };
  });

  // Single-region full failure isolation: if one region succeeded completely and the other failed completely,
  // log the failed region and preserve its prior snapshot instead of failing the whole job.
  const partialFailures = healthyRegions.flatMap((r) => r.failures.map((msg) => ({ region: r.region, msg })));
  if (partialFailures.length > 0) {
    const first = healthyRegions.find((r) => r.failures.length > 0)!;
    const succeeded = Object.keys(first.updatedGenres).length;
    throw new Error(`Steam genre rankings incomplete (${succeeded}/${GENRE_RANKINGS.length}): ${first.failures.join("; ")}`);
  }
  for (const failedRegion of results.filter((r) => Object.keys(r.updatedGenres).length === 0)) {
    console.error(JSON.stringify({
      level: "warn",
      msg: "genre rankings region failed; retained previous snapshot",
      region: failedRegion.region,
      err: failedRegion.failures.slice(0, 5).join("; "),
    }));
  }
  return snapshot;
}

/** Worker 启动时若尚未建立或缺失部分类型快照，后台补齐而不阻塞队列启动。 */
export async function primeRankings(signal = shutdownSignal.signal): Promise<void> {
  signal.throwIfAborted();
  const current = await loadRankingsSnapshot();
  const missingZh = !current.fetchedAt || GENRE_RANKINGS.some((g) => !(current.genres[g.slug]?.items.length));
  const missingEn = !current.fetchedAtEn || GENRE_RANKINGS.some((g) => !(current.genres[g.slug]?.itemsEn?.length));
  const regions: RankingRegion[] = [
    ...(missingZh ? (["zh"] as const) : []),
    ...(missingEn ? (["en"] as const) : []),
  ];
  if (regions.length) {
    await refreshGenreRankings({ signal, regions }).catch((error) => {
      signal.throwIfAborted();
      console.error(JSON.stringify({ level: "warn", msg: "prime failed", surface: "rankings", err: logError(error) }));
    });
  }
  signal.throwIfAborted();
}
