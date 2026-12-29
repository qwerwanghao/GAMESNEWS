// 发售日历后台采集任务：通过 guardedFetch 拉取 Steam 即将发售与近期热销新游，并用 IStoreBrowseService/GetItems/v1/ 双语补全详情后写入 settings 快照。
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { config } from "@gamesnews/backend/config";
import { modelFor } from "@gamesnews/backend/editorial/models";
import { logError } from "@gamesnews/backend/lib/log-error";
import { guardedFetch, requireOk } from "@gamesnews/backend/lib/http-fetch";
import { shutdownSignal } from "@gamesnews/backend/lib/shutdown";
import { toSimplifiedZh } from "@gamesnews/backend/lib/zh-simplified";
import { chatTurn, extractJson, type ChatTurnOptions, type ChatTurnResult } from "@gamesnews/backend/providers/llm";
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
import { mapSteamTagsToGenres } from "./catalog-metadata.ts";

const HAN_RE = /\p{Script=Han}/u;
const TRANSLATE_BATCH_SIZE = 10;
const TRANSLATE_PROMPT_VERSION = "release-summary-zh-v1";
const TRANSLATE_SYSTEM_PROMPT = [
  "你是游戏行业资讯编辑。把输入的 Steam 英文游戏短简介翻译成自然、克制的简体中文。",
  "严格要求：",
  "1. 仅输出合法 JSON 对象，格式为 {\"translations\": {\"<appid>\": \"<简体中文简介>\"}}。",
  "2. 每条译文不超过 120 个汉字/字符，忠实原意，不要添加原文没有的评价、发售日或营销口号。",
  "3. 保留专有名词与英文游戏名/系列名的通用写法，不要逐字生硬直译。",
].join("\n");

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
        include_tag_count: 10,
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

export interface TranslateReleaseSummariesDeps {
  modelCallsEnabled?: boolean;
  model?: () => Promise<string>;
  callTurn?: (opts: ChatTurnOptions) => Promise<Pick<ChatTurnResult, "content">>;
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function enrichReleaseGenres(
  items: readonly StoredReleaseItem[],
  zhItems: readonly SteamBrowseReleaseItem[],
  enItems: readonly SteamBrowseReleaseItem[],
): StoredReleaseItem[] {
  const tagsByAppid = new Map<number, number[]>();
  for (const row of zhItems) {
    if (row.appid && row.tagids?.length && !tagsByAppid.has(row.appid)) tagsByAppid.set(row.appid, row.tagids);
  }
  for (const row of enItems) {
    if (row.appid && row.tagids?.length) tagsByAppid.set(row.appid, row.tagids);
  }
  return items.map((item) => {
    if (item.source !== "steam" || !item.appid) return item;
    const tagids = tagsByAppid.get(item.appid);
    if (!tagids?.length) return item;
    const mapped = mapSteamTagsToGenres(tagids);
    if (!mapped.genres.length) return item;
    return {
      ...item,
      genres: mapped.genres,
      genresEn: mapped.genresEn,
    };
  });
}

function trimZhSummary(raw: string): string {
  const clean = toSimplifiedZh(raw.replace(/\s+/g, " ").trim());
  if (clean.length <= 120) return clean;
  return clean.slice(0, 119).replace(/[，、；,;\s]+$/, "") + "…";
}

/** 增量翻译缺少中文原生简介的 Steam 发售条目：命中 appid + summaryEnHash 缓存则零模型成本复用，失败仅记录告警不阻断刷新。 */
export async function translateReleaseSummaries(
  items: readonly StoredReleaseItem[],
  existingSnapshot: ReleasesSnapshot,
  deps?: TranslateReleaseSummariesDeps,
): Promise<StoredReleaseItem[]> {
  const cache = new Map<number, { hash: string; translated: string }>();
  for (const prev of existingSnapshot.items) {
    if (!prev.appid || !prev.summaryEnHash || !prev.summaryZhTranslated) continue;
    if (!HAN_RE.test(prev.summaryZhTranslated)) continue;
    cache.set(prev.appid, { hash: prev.summaryEnHash, translated: prev.summaryZhTranslated });
  }

  const out: StoredReleaseItem[] = items.map((item) => ({ ...item }));
  const pending: Array<{ idx: number; appid: number; title: string; sourceText: string; hash: string }> = [];

  for (let idx = 0; idx < out.length; idx++) {
    const item = out[idx]!;
    if (item.source !== "steam" || !item.appid) continue;
    if (item.summary && HAN_RE.test(item.summary)) continue;
    const sourceText = item.summaryEn?.trim() || item.summary?.trim() || "";
    if (!sourceText) continue;
    const hash = sha256Hex(sourceText);
    const cached = cache.get(item.appid);
    if (cached && cached.hash === hash) {
      out[idx] = { ...item, summaryZhTranslated: cached.translated, summaryEnHash: hash };
      continue;
    }
    pending.push({ idx, appid: item.appid, title: item.titleEn || item.title, sourceText, hash });
  }

  if (!pending.length) return out;
  const enabled = deps?.modelCallsEnabled ?? config.modelCallsEnabled;
  if (!enabled) return out;

  const callTurn = deps?.callTurn ?? chatTurn;
  let resolvedModel: string;
  try {
    resolvedModel = await (deps?.model ? deps.model() : modelFor("harness"));
  } catch (error) {
    console.error(JSON.stringify({ level: "warn", msg: "release summary translation model unavailable", surface: "releases", err: logError(error) }));
    return out;
  }

  for (let i = 0; i < pending.length; i += TRANSLATE_BATCH_SIZE) {
    const batch = pending.slice(i, i + TRANSLATE_BATCH_SIZE);
    const batchHash = sha256Hex(batch.map((b) => `${b.appid}:${b.hash}`).join("|")).slice(0, 16);
    try {
      const res = await callTurn({
        model: resolvedModel,
        purpose: "release_summary_translate",
        subject: `releases:translate:${batchHash}`,
        promptVersion: TRANSLATE_PROMPT_VERSION,
        messages: [
          { role: "system", content: TRANSLATE_SYSTEM_PROMPT },
          {
            role: "user",
            content: JSON.stringify({
              items: batch.map((b) => ({ appid: String(b.appid), title: b.title, summaryEn: b.sourceText })),
            }),
          },
        ],
        json: true,
        temperature: 0.1,
        omitReasoningHeadroom: true,
        maxTokens: 2048,
      });
      const parsed = extractJson(res.content);
      const translations = parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as { translations?: unknown }).translations
        : null;
      if (!translations || typeof translations !== "object" || Array.isArray(translations)) {
        throw new Error("invalid translations object in model output");
      }
      const map = translations as Record<string, unknown>;
      for (const entry of batch) {
        const raw = map[String(entry.appid)];
        if (typeof raw !== "string") continue;
        const clean = trimZhSummary(raw);
        if (!clean || !HAN_RE.test(clean)) continue;
        out[entry.idx] = {
          ...out[entry.idx]!,
          summaryZhTranslated: clean,
          summaryEnHash: entry.hash,
        };
      }
    } catch (error) {
      console.error(JSON.stringify({ level: "warn", msg: "release summary translation failed", surface: "releases", batchHash, err: logError(error) }));
    }
  }
  return out;
}

export async function refreshReleases(signal: AbortSignal = shutdownSignal.signal): Promise<ReleasesSnapshot> {
  const nowMs = Date.now();
  const existing = await loadReleasesSnapshot();
  const { items: rawItems, zhItems, enItems } = await collectSteamReleases({
    fetchSearchAppids,
    fetchBrowseItems,
    signal,
  }, nowMs);
  const itemsWithGenres = enrichReleaseGenres(rawItems, zhItems, enItems);
  const items = await translateReleaseSummaries(itemsWithGenres, existing);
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
