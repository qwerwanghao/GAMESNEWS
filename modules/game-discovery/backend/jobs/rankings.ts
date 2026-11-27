// 全类型热度榜采集：从 Steam 官方 IStoreQueryService 拉取 20 个游戏类型当前热销前 10，写入 settings 快照。
import { setTimeout as sleep } from "node:timers/promises";
import { beijingDate } from "@aihot/contracts/time";
import { GENRE_RANKINGS, RANKINGS_SOURCE, type GenreRankingConfig } from "../../rankings.ts";
import { logError } from "@aihot/backend/lib/log-error";
import { shutdownSignal } from "@aihot/backend/lib/shutdown";
import { isNonArticleImage } from "@aihot/backend/lib/image-url";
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

function validHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = URL.parse(value);
  return !!parsed && parsed.protocol === "https:" && !parsed.username && !parsed.password;
}

function buildQueryInput(genre: GenreRankingConfig): string {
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
    context: { language: "schinese", country_code: "CN", steam_realm: 1 },
    data_request: {
      include_assets: true,
      include_reviews: true,
      include_basic_info: true,
      include_release: true,
      include_tag_count: 10,
    },
  });
}

async function fetchGenreQuery(genre: GenreRankingConfig, retryDelayMs: number, signal?: AbortSignal): Promise<SteamQueryStoreItem[]> {
  const url = `${RANKINGS_SOURCE.queryApi}?input_json=${encodeURIComponent(buildQueryInput(genre))}`;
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

function parseGenreItems(genre: GenreRankingConfig, rawItems: SteamQueryStoreItem[]): StoredGenreGame[] {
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
      if (typeof bpo?.formatted_final_price !== "string" || !bpo.formatted_final_price.includes("¥")) continue;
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
    const reviewLabel = summary?.review_score_label?.trim() || null;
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
      currency: "CNY",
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

export async function refreshGenreRankings(options?: { pauseMs?: number; retryDelayMs?: number; signal?: AbortSignal }): Promise<RankingsSnapshot> {
  const pauseMs = options?.pauseMs ?? RANKINGS_SOURCE.pauseMs;
  const retryDelayMs = options?.retryDelayMs ?? 3_000;
  const signal = options?.signal;
  const checkedAt = new Date().toISOString();
  const updatedGenres: Record<string, StoredGenreBucket> = {};
  const failures: string[] = [];

  for (let i = 0; i < GENRE_RANKINGS.length; i++) {
    signal?.throwIfAborted();
    const genre = GENRE_RANKINGS[i]!;
    try {
      const rawItems = await fetchGenreQuery(genre, retryDelayMs, signal);
      const items = parseGenreItems(genre, rawItems);
      if (items.length === 0) throw new Error(`Steam genre ${genre.slug}: returned no valid games`);
      updatedGenres[genre.slug] = { fetchedAt: checkedAt, items };
    } catch (error) {
      signal?.throwIfAborted();
      failures.push(error instanceof Error ? error.message : `${genre.slug}: failed`);
    }
    if (i < GENRE_RANKINGS.length - 1 && pauseMs > 0) await sleep(pauseMs, undefined, { signal });
  }

  const succeeded = Object.keys(updatedGenres).length;
  if (succeeded === 0) {
    throw new Error(`All Steam genre rankings failed: ${failures.slice(0, 5).join("; ")}`);
  }

  signal?.throwIfAborted();
  const snapshot = await updateRankings((current) => {
    signal?.throwIfAborted();
    return {
      fetchedAt: failures.length === 0 || !current.fetchedAt ? checkedAt : current.fetchedAt,
      genres: { ...current.genres, ...updatedGenres },
    };
  });

  if (failures.length > 0) {
    throw new Error(`Steam genre rankings incomplete (${succeeded}/${GENRE_RANKINGS.length}): ${failures.join("; ")}`);
  }
  return snapshot;
}

/** Worker 启动时若尚未建立或缺失部分类型快照，后台补齐而不阻塞队列启动。 */
export async function primeRankings(signal = shutdownSignal.signal): Promise<void> {
  signal.throwIfAborted();
  const current = await loadRankingsSnapshot();
  const missing = !current.fetchedAt || GENRE_RANKINGS.some((g) => !(current.genres[g.slug]?.items.length));
  if (missing) {
    await refreshGenreRankings({ signal }).catch((error) => {
      signal.throwIfAborted();
      console.error(JSON.stringify({ level: "warn", msg: "prime failed", surface: "rankings", err: logError(error) }));
    });
  }
  signal.throwIfAborted();
}
