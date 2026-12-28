// 发售日历后台采集任务：通过 guardedFetch 拉取 Steam 即将发售与近期热销新游，并用 IStoreBrowseService/GetItems/v1/ 双语补全详情后写入 settings 快照。
import { setTimeout as sleep } from "node:timers/promises";
import { logError } from "@gamesnews/backend/lib/log-error";
import { guardedFetch, requireOk } from "@gamesnews/backend/lib/http-fetch";
import { shutdownSignal } from "@gamesnews/backend/lib/shutdown";
import {
  extractAppidsFromSteamSearchHtml,
  interleaveUniqueAppids,
  parseSteamReleaseItems,
  RELEASES_SOURCE,
  type SteamBrowseReleaseItem,
} from "../../releases.ts";
import { loadReleasesSnapshot, saveReleasesSnapshot } from "../publication/releases.ts";
import type { ReleasesSnapshot } from "../../releases.ts";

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

export async function refreshReleases(signal: AbortSignal = shutdownSignal.signal): Promise<ReleasesSnapshot> {
  signal.throwIfAborted();
  const pauseMs = RELEASES_SOURCE.pauseMs;

  const upcomingZh = await fetchSearchAppids(RELEASES_SOURCE.popularComingSoonZh, signal);
  if (pauseMs > 0) await sleep(pauseMs, undefined, { signal });
  const upcomingEn = await fetchSearchAppids(RELEASES_SOURCE.popularComingSoonEn, signal);
  if (pauseMs > 0) await sleep(pauseMs, undefined, { signal });
  const recentZh = await fetchSearchAppids(RELEASES_SOURCE.recentReleasesZh, signal);
  if (pauseMs > 0) await sleep(pauseMs, undefined, { signal });
  const recentEn = await fetchSearchAppids(RELEASES_SOURCE.recentReleasesEn, signal);

  // Interleave ZH/EN search candidates so neither storefront starves the other, keeping separate pools
  // while reserving a candidate fetch budget larger than the final 45+25 output caps for bounded backfill.
  const upcomingPool = interleaveUniqueAppids(upcomingZh, upcomingEn);
  const upcomingSet = new Set(upcomingPool);
  const recentPool = interleaveUniqueAppids(recentZh, recentEn).filter((id) => !upcomingSet.has(id));

  const initialUpcoming = upcomingPool.splice(0, RELEASES_SOURCE.maxUpcomingSteamItems);
  const initialRecent = recentPool.splice(0, RELEASES_SOURCE.maxRecentSteamItems);
  const initialBatch = [...initialUpcoming, ...initialRecent].slice(0, RELEASES_SOURCE.maxCandidateFetchBudget);

  if (!initialBatch.length) {
    throw new Error("Steam releases search returned no appids");
  }

  const fetchedCount = initialBatch.length;
  let totalFetched = fetchedCount;
  if (pauseMs > 0) await sleep(pauseMs, undefined, { signal });
  const zhItems = await fetchBrowseItems(initialBatch, "schinese", "CN", signal);
  if (pauseMs > 0) await sleep(pauseMs, undefined, { signal });
  const enItems = await fetchBrowseItems(initialBatch, "english", "US", signal);

  signal.throwIfAborted();
  let items = parseSteamReleaseItems(zhItems, enItems);

  // Bounded backfill rounds when filtered detail items fall short of the 45 upcoming / 25 recent caps.
  for (let round = 0; round < RELEASES_SOURCE.maxBackfillBatches; round++) {
    const remainingBudget = RELEASES_SOURCE.maxCandidateFetchBudget - totalFetched;
    if (remainingBudget <= 0) break;
    const upcomingCount = items.filter((item) => item.comingSoon).length;
    const recentCount = items.length - upcomingCount;
    const needUpcoming = Math.max(0, RELEASES_SOURCE.maxUpcomingSteamItems - upcomingCount);
    const needRecent = Math.max(0, RELEASES_SOURCE.maxRecentSteamItems - recentCount);
    if (needUpcoming === 0 && needRecent === 0) break;

    const takeRecent = needRecent > 0 ? recentPool.splice(0, Math.min(remainingBudget, Math.max(needRecent, 15))) : [];
    const budgetAfterRecent = remainingBudget - takeRecent.length;
    const takeUpcoming = needUpcoming > 0 && budgetAfterRecent > 0
      ? upcomingPool.splice(0, Math.min(budgetAfterRecent, Math.max(needUpcoming, 15)))
      : [];
    const extraBatch = [...takeRecent, ...takeUpcoming];
    if (!extraBatch.length) break;

    totalFetched += extraBatch.length;
    if (pauseMs > 0) await sleep(pauseMs, undefined, { signal });
    const zhExtra = await fetchBrowseItems(extraBatch, "schinese", "CN", signal);
    if (pauseMs > 0) await sleep(pauseMs, undefined, { signal });
    const enExtra = await fetchBrowseItems(extraBatch, "english", "US", signal);
    zhItems.push(...zhExtra);
    enItems.push(...enExtra);
    signal.throwIfAborted();
    items = parseSteamReleaseItems(zhItems, enItems);
  }

  if (!items.length) {
    throw new Error("Steam releases browse returned no valid games");
  }

  const snapshot: ReleasesSnapshot = {
    fetchedAt: new Date().toISOString(),
    items,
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
