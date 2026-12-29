// 发售日历后台采集任务：通过 guardedFetch 拉取 Steam 即将发售与近期热销新游，并用 IStoreBrowseService/GetItems/v1/ 双语补全详情后写入 settings 快照。
import { setTimeout as sleep } from "node:timers/promises";
import { logError } from "@gamesnews/backend/lib/log-error";
import { guardedFetch, requireOk } from "@gamesnews/backend/lib/http-fetch";
import { shutdownSignal } from "@gamesnews/backend/lib/shutdown";
import {
  CURATED_RELEASES,
  extractAppidsFromSteamSearchHtml,
  interleaveUniqueAppids,
  mergeRetiredCuratedKeys,
  parseSteamReleaseItems,
  RELEASES_SOURCE,
  steamSearchUrl,
  type ReleasesSnapshot,
  type SteamBrowseReleaseItem,
  type StoredReleaseItem,
} from "../../releases.ts";
import { loadReleasesSnapshot, saveReleasesSnapshot } from "../publication/releases.ts";

async function fetchJson<T>(url: string, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  const res = requireOk(
    await guardedFetch(url, {
      timeoutMs: 20_000,
      maxBytes: 4 * 1024 * 1024,
      headers: { "user-agent": RELEASES_SOURCE.userAgent, accept: "application/json" },
    }),
    url,
  );
  signal.throwIfAborted();
  return JSON.parse(res.text()) as T;
}

async function fetchSearchAppids(url: string, signal: AbortSignal): Promise<number[]> {
  const data = await fetchJson<{ results_html?: string }>(url, signal);
  return extractAppidsFromSteamSearchHtml(data.results_html ?? "");
}

async function fetchBrowseItems(
  appids: readonly number[],
  language: "schinese" | "english",
  country: "CN" | "US",
  signal: AbortSignal,
): Promise<SteamBrowseReleaseItem[]> {
  if (!appids.length) return [];
  const all: SteamBrowseReleaseItem[] = [];
  const batchSize = RELEASES_SOURCE.browseBatchSize;
  for (let i = 0; i < appids.length; i += batchSize) {
    const batch = appids.slice(i, i + batchSize);
    const inputJson = JSON.stringify({
      ids: batch.map((appid) => ({ appid })),
      context: { language, country_code: country, steam_realm: 1 },
      data_request: {
        include_assets: true,
        include_release: true,
        include_basic_info: true,
        include_platforms: true,
      },
    });
    const url = `${RELEASES_SOURCE.steamBrowseItems}?input_json=${encodeURIComponent(inputJson)}`;
    const data = await fetchJson<{ response?: { store_items?: SteamBrowseReleaseItem[] } }>(url, signal);
    const items = data.response?.store_items;
    if (!Array.isArray(items)) throw new Error(`Steam browse releases (${country}): invalid store_items response`);
    all.push(...items);
    if (i + batchSize < appids.length && RELEASES_SOURCE.pauseMs > 0) {
      await sleep(RELEASES_SOURCE.pauseMs, undefined, { signal });
    }
  }
  return all;
}

export interface CollectSteamReleasesDeps {
  fetchSearchAppids: (url: string, signal: AbortSignal) => Promise<number[]>;
  fetchBrowseItems: (
    appids: readonly number[],
    language: "schinese" | "english",
    country: "CN" | "US",
    signal: AbortSignal,
  ) => Promise<SteamBrowseReleaseItem[]>;
  signal: AbortSignal;
  pauseMs?: number;
}

export interface CollectSteamReleasesResult {
  items: StoredReleaseItem[];
  zhItems: SteamBrowseReleaseItem[];
  enItems: SteamBrowseReleaseItem[];
}

/** 抓取 Steam 双区即将发售与近期新游，并在预算与页数上限内交错去重与回填。 */
export async function collectSteamReleases(
  deps: CollectSteamReleasesDeps,
  nowMs = Date.now(),
): Promise<CollectSteamReleasesResult> {
  const { signal } = deps;
  signal.throwIfAborted();
  const pauseMs = deps.pauseMs ?? RELEASES_SOURCE.pauseMs;

  const upcomingZh = await deps.fetchSearchAppids(steamSearchUrl("upcoming", "zh", 0), signal);
  if (pauseMs > 0) await sleep(pauseMs, undefined, { signal });
  const upcomingEn = await deps.fetchSearchAppids(steamSearchUrl("upcoming", "en", 0), signal);
  if (pauseMs > 0) await sleep(pauseMs, undefined, { signal });
  const recentZh = await deps.fetchSearchAppids(steamSearchUrl("recent", "zh", 0), signal);
  if (pauseMs > 0) await sleep(pauseMs, undefined, { signal });
  const recentEn = await deps.fetchSearchAppids(steamSearchUrl("recent", "en", 0), signal);

  // Interleave ZH/EN search candidates so neither storefront starves the other, keeping separate pools
  // while reserving a candidate fetch budget larger than the final 45+25 output caps for bounded backfill.
  const upcomingPool = interleaveUniqueAppids(upcomingZh, upcomingEn);
  const seenSearchIds = new Set<number>(upcomingPool);
  const recentPool = interleaveUniqueAppids(recentZh, recentEn).filter((id) => !seenSearchIds.has(id));
  for (const id of recentPool) seenSearchIds.add(id);

  let upcomingSearchPage = 1;
  let recentSearchPage = 1;
  let upcomingExhausted = false;
  let recentExhausted = false;

  const initialUpcoming = upcomingPool.splice(0, RELEASES_SOURCE.maxUpcomingSteamItems);
  const initialRecent = recentPool.splice(0, RELEASES_SOURCE.maxRecentSteamItems);
  const initialBatch = [...initialUpcoming, ...initialRecent].slice(0, RELEASES_SOURCE.maxCandidateFetchBudget);

  if (!initialBatch.length) {
    throw new Error("Steam releases search returned no appids");
  }

  const fetchedOrder: number[] = [...initialBatch];
  let totalFetched = initialBatch.length;
  if (pauseMs > 0) await sleep(pauseMs, undefined, { signal });
  const zhItems = await deps.fetchBrowseItems(initialBatch, "schinese", "CN", signal);
  if (pauseMs > 0) await sleep(pauseMs, undefined, { signal });
  const enItems = await deps.fetchBrowseItems(initialBatch, "english", "US", signal);

  signal.throwIfAborted();
  let items = parseSteamReleaseItems(zhItems, enItems, nowMs, fetchedOrder);

  // Bounded backfill rounds when filtered detail items fall short of the 45 upcoming / 25 recent caps.
  for (let round = 0; round < RELEASES_SOURCE.maxBackfillBatches; round++) {
    const remainingBudget = RELEASES_SOURCE.maxCandidateFetchBudget - totalFetched;
    if (remainingBudget <= 0) break;
    const upcomingCount = items.filter((item) => item.comingSoon).length;
    const recentCount = items.length - upcomingCount;
    const needUpcoming = Math.max(0, RELEASES_SOURCE.maxUpcomingSteamItems - upcomingCount);
    const needRecent = Math.max(0, RELEASES_SOURCE.maxRecentSteamItems - recentCount);
    if (needUpcoming === 0 && needRecent === 0) break;

    while (needRecent > 0 && recentPool.length === 0 && !recentExhausted && recentSearchPage < RELEASES_SOURCE.maxSearchPages) {
      try {
        if (pauseMs > 0) await sleep(pauseMs, undefined, { signal });
        const nextZh = await deps.fetchSearchAppids(steamSearchUrl("recent", "zh", recentSearchPage * 35), signal);
        if (pauseMs > 0) await sleep(pauseMs, undefined, { signal });
        const nextEn = await deps.fetchSearchAppids(steamSearchUrl("recent", "en", recentSearchPage * 35), signal);
        recentSearchPage++;
        if (!nextZh.length && !nextEn.length) {
          recentExhausted = true;
          break;
        }
        for (const id of interleaveUniqueAppids(nextZh, nextEn)) {
          if (seenSearchIds.has(id)) continue;
          seenSearchIds.add(id);
          recentPool.push(id);
        }
      } catch {
        signal.throwIfAborted();
        recentExhausted = true;
        break;
      }
    }
    while (needUpcoming > 0 && upcomingPool.length === 0 && !upcomingExhausted && upcomingSearchPage < RELEASES_SOURCE.maxSearchPages) {
      try {
        if (pauseMs > 0) await sleep(pauseMs, undefined, { signal });
        const nextZh = await deps.fetchSearchAppids(steamSearchUrl("upcoming", "zh", upcomingSearchPage * 45), signal);
        if (pauseMs > 0) await sleep(pauseMs, undefined, { signal });
        const nextEn = await deps.fetchSearchAppids(steamSearchUrl("upcoming", "en", upcomingSearchPage * 45), signal);
        upcomingSearchPage++;
        if (!nextZh.length && !nextEn.length) {
          upcomingExhausted = true;
          break;
        }
        for (const id of interleaveUniqueAppids(nextZh, nextEn)) {
          if (seenSearchIds.has(id)) continue;
          seenSearchIds.add(id);
          upcomingPool.push(id);
        }
      } catch {
        signal.throwIfAborted();
        upcomingExhausted = true;
        break;
      }
    }

    const takeRecent = needRecent > 0 ? recentPool.splice(0, Math.min(remainingBudget, Math.max(needRecent, 15))) : [];
    const budgetAfterRecent = remainingBudget - takeRecent.length;
    const takeUpcoming = needUpcoming > 0 && budgetAfterRecent > 0
      ? upcomingPool.splice(0, Math.min(budgetAfterRecent, Math.max(needUpcoming, 15)))
      : [];
    const extraBatch = [...takeRecent, ...takeUpcoming];
    if (!extraBatch.length) break;

    let zhExtra: SteamBrowseReleaseItem[];
    let enExtra: SteamBrowseReleaseItem[];
    try {
      if (pauseMs > 0) await sleep(pauseMs, undefined, { signal });
      zhExtra = await deps.fetchBrowseItems(extraBatch, "schinese", "CN", signal);
      if (pauseMs > 0) await sleep(pauseMs, undefined, { signal });
      enExtra = await deps.fetchBrowseItems(extraBatch, "english", "US", signal);
    } catch {
      signal.throwIfAborted();
      break;
    }
    fetchedOrder.push(...extraBatch);
    totalFetched += extraBatch.length;
    zhItems.push(...zhExtra);
    enItems.push(...enExtra);
    signal.throwIfAborted();
    items = parseSteamReleaseItems(zhItems, enItems, nowMs, fetchedOrder);
  }

  if (!items.length) {
    throw new Error("Steam releases browse returned no valid games");
  }

  return { items, zhItems, enItems };
}

export async function refreshReleases(signal: AbortSignal = shutdownSignal.signal): Promise<ReleasesSnapshot> {
  const nowMs = Date.now();
  const existing = await loadReleasesSnapshot();
  const { items, zhItems, enItems } = await collectSteamReleases({
    fetchSearchAppids,
    fetchBrowseItems,
    signal,
  }, nowMs);
  const retiredCuratedKeys = mergeRetiredCuratedKeys(existing, zhItems, enItems, CURATED_RELEASES, nowMs);

  const snapshot: ReleasesSnapshot = {
    fetchedAt: new Date(nowMs).toISOString(),
    items,
    ...(retiredCuratedKeys.length ? { retiredCuratedKeys } : {}),
  };
  await saveReleasesSnapshot(snapshot);
  return snapshot;
}

/** Worker 启动时若尚未建立 releases 快照，后台补齐一次。 */
export async function primeReleases(signal: AbortSignal = shutdownSignal.signal): Promise<void> {
  signal.throwIfAborted();
  const current = await loadReleasesSnapshot();
  if (current.fetchedAt && current.items.length > 0) return;
  await refreshReleases(signal).catch((error) => {
    signal.throwIfAborted();
    console.error(JSON.stringify({ level: "warn", msg: "prime failed", surface: "releases", err: logError(error) }));
  });
}
