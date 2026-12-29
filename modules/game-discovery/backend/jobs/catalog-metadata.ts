// 统一游戏目录 Steam 元数据后台补全任务：批量拉取 IStoreBrowseService/GetItems/v1/（中英文双区），
// 将 Steam 标签映射至站内 20 个官方类型，写入 settings 表 games.metadata 快照。
import { setTimeout as sleep } from "node:timers/promises";
import { beijingDate } from "@gamesnews/contracts/time";
import { sql } from "@gamesnews/backend/db";
import { guardedFetch, requireOk } from "@gamesnews/backend/lib/http-fetch";
import { logError } from "@gamesnews/backend/lib/log-error";
import { shutdownSignal } from "@gamesnews/backend/lib/shutdown";
import type { CatalogMetadataEntry, CatalogMetadataSnapshot } from "../../contracts.ts";
import { extractSteamAppid, MAX_CATALOG_GAMES } from "../../games.ts";
import { resolveSteamCoverAsset, type SteamCoverAssets } from "../../steam-cover.ts";
import { GENRE_RANKINGS, translateSteamReviewLabel } from "../../rankings.ts";
import { loadOffersSnapshot } from "../publication/offers.ts";
import { loadRankingsSnapshot } from "../publication/rankings.ts";
import { loadReleasesSnapshot } from "../publication/releases.ts";

const SETTINGS_KEY = "games.metadata";
const STEAM_BROWSE_ITEMS_URL = "https://api.steampowered.com/IStoreBrowseService/GetItems/v1/";
const BATCH_SIZE = 50;
const PAUSE_MS = 400;
const MAX_METADATA_APPIDS = MAX_CATALOG_GAMES;
const USER_AGENT = "GAMESNEWSBot/1.0 (+catalog-metadata)";
const HAN_RE = /\p{Script=Han}/u;

interface SteamBrowseMetadataItem {
  appid?: number;
  type?: number;
  name?: string;
  tagids?: number[];
  content_descriptorids?: number[];
  release?: {
    steam_release_date?: number;
  };
  platforms?: {
    windows?: boolean;
    mac?: boolean;
    linux?: boolean;
  };
  basic_info?: {
    short_description?: string;
    developers?: Array<{ name?: string }>;
    publishers?: Array<{ name?: string }>;
  };
  reviews?: {
    summary_filtered?: {
      review_count?: number;
      percent_positive?: number;
      review_score_label?: string;
    };
  };
  assets?: SteamCoverAssets;
}

/** 将 Steam 优先级有序标签映射为站内 20 个官方类型（最多返回 3 个，按主标签出现位置升序且不重复 slug）。 */
export function mapSteamTagsToGenres(tagIds: readonly number[]): {
  genres: string[];
  genresEn: string[];
  genreSlugs: string[];
} {
  if (!tagIds.length) return { genres: [], genresEn: [], genreSlugs: [] };
  const tagSet = new Set(tagIds);
  const matches: Array<{ pos: number; order: number; slug: string; label: string; labelEn: string }> = [];

  for (let order = 0; order < GENRE_RANKINGS.length; order++) {
    const cfg = GENRE_RANKINGS[order]!;
    if (cfg.excludeTagIds?.some((id) => tagSet.has(id))) continue;
    if (!cfg.mustTagIds.every((group) => group.some((id) => tagSet.has(id)))) continue;
    const topSlice = tagIds.slice(0, cfg.primaryTopN);
    const pos = topSlice.findIndex((id) => cfg.primaryTagIds.includes(id));
    if (pos === -1) continue;
    matches.push({ pos, order, slug: cfg.slug, label: cfg.label, labelEn: cfg.labelEn });
  }

  matches.sort((a, b) => a.pos - b.pos || a.order - b.order);
  const picked: typeof matches = [];
  const seen = new Set<string>();
  for (const m of matches) {
    if (seen.has(m.slug)) continue;
    seen.add(m.slug);
    picked.push(m);
    if (picked.length >= 3) break;
  }
  return {
    genres: picked.map((m) => m.label),
    genresEn: picked.map((m) => m.labelEn),
    genreSlugs: picked.map((m) => m.slug),
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isDateTime = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));
const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

function stringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((v): v is string => typeof v === "string").map((v) => v.trim()).filter(Boolean))];
}

function normalizeEntry(key: string, raw: unknown): CatalogMetadataEntry | null {
  if (!isRecord(raw)) return null;
  const appid = typeof raw.appid === "number" && Number.isSafeInteger(raw.appid) && raw.appid > 0
    ? raw.appid
    : Number.parseInt(key, 10);
  if (!Number.isSafeInteger(appid) || appid <= 0) return null;
  const reviewPercent = typeof raw.reviewPercent === "number" && Number.isSafeInteger(raw.reviewPercent)
    && raw.reviewPercent >= 0 && raw.reviewPercent <= 100
    ? raw.reviewPercent
    : null;
  const reviewCount = typeof raw.reviewCount === "number" && Number.isSafeInteger(raw.reviewCount) && raw.reviewCount >= 0
    ? raw.reviewCount
    : null;
  return {
    appid,
    titleZh: typeof raw.titleZh === "string" && raw.titleZh.trim() ? raw.titleZh.trim() : null,
    titleEn: typeof raw.titleEn === "string" && raw.titleEn.trim() ? raw.titleEn.trim() : null,
    genres: stringArray(raw.genres),
    genresEn: stringArray(raw.genresEn),
    genreSlugs: stringArray(raw.genreSlugs),
    platforms: stringArray(raw.platforms),
    developers: stringArray(raw.developers),
    publishers: stringArray(raw.publishers),
    releaseDate: isDay(raw.releaseDate) ? raw.releaseDate : null,
    shortDescription: typeof raw.shortDescription === "string" && raw.shortDescription.trim() ? raw.shortDescription.trim() : null,
    shortDescriptionEn: typeof raw.shortDescriptionEn === "string" && raw.shortDescriptionEn.trim() ? raw.shortDescriptionEn.trim() : null,
    reviewPercent,
    reviewCount,
    reviewLabel: typeof raw.reviewLabel === "string" && raw.reviewLabel.trim() ? raw.reviewLabel.trim() : null,
    image: normalizeRawCover(raw.image),
  };
}

function normalizeRawCover(raw: unknown): CatalogMetadataEntry["image"] {
  if (!isRecord(raw) || typeof raw.url !== "string" || typeof raw.sourceUrl !== "string") return null;
  const parsed = URL.parse(raw.url);
  if (!parsed || parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
  const source = URL.parse(raw.sourceUrl);
  if (!source || !/^https?:$/.test(source.protocol) || source.username || source.password) return null;
  return {
    url: raw.url,
    width: typeof raw.width === "number" && Number.isFinite(raw.width) && raw.width > 0 ? raw.width : null,
    height: typeof raw.height === "number" && Number.isFinite(raw.height) && raw.height > 0 ? raw.height : null,
    alt: typeof raw.alt === "string" ? raw.alt : null,
    sourceUrl: raw.sourceUrl,
    type: "game-cover",
  };
}

function normalizeSnapshot(raw: unknown): CatalogMetadataSnapshot {
  if (!isRecord(raw) || !isRecord(raw.items)) return { fetchedAt: null, items: {} };
  const items: Record<string, CatalogMetadataEntry> = {};
  for (const [key, value] of Object.entries(raw.items)) {
    const entry = normalizeEntry(key, value);
    if (entry) items[String(entry.appid)] = entry;
  }
  return {
    fetchedAt: isDateTime(raw.fetchedAt) ? raw.fetchedAt : null,
    items,
  };
}

export async function loadCatalogMetadataSnapshot(): Promise<CatalogMetadataSnapshot> {
  const [row] = await sql<{ value: unknown }[]>`SELECT value FROM settings WHERE key = ${SETTINGS_KEY}`;
  return row ? normalizeSnapshot(row.value) : { fetchedAt: null, items: {} };
}

export async function saveCatalogMetadataSnapshot(snapshot: CatalogMetadataSnapshot): Promise<void> {
  const clean = normalizeSnapshot(snapshot);
  await sql`INSERT INTO settings (key, value) VALUES (${SETTINGS_KEY}, ${sql.json(clean as never)})
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
}

async function fetchBrowseBatch(
  appids: readonly number[],
  language: "schinese" | "english",
  country: "CN" | "US",
  signal: AbortSignal,
): Promise<SteamBrowseMetadataItem[]> {
  signal.throwIfAborted();
  const inputJson = JSON.stringify({
    ids: appids.map((appid) => ({ appid })),
    context: { language, country_code: country, steam_realm: 1 },
    data_request: {
      include_basic_info: true,
      include_platforms: true,
      include_release: true,
      include_reviews: true,
      include_tag_count: 10,
      include_assets: true,
    },
  });
  const url = `${STEAM_BROWSE_ITEMS_URL}?input_json=${encodeURIComponent(inputJson)}`;
  const res = requireOk(
    await guardedFetch(url, {
      timeoutMs: 20_000,
      maxBytes: 4 * 1024 * 1024,
      headers: { "user-agent": USER_AGENT, accept: "application/json" },
    }),
    url,
  );
  signal.throwIfAborted();
  const data = JSON.parse(res.text()) as { response?: { store_items?: SteamBrowseMetadataItem[] } };
  const items = data.response?.store_items;
  if (!Array.isArray(items)) {
    throw new Error(`Steam catalog metadata (${country}): invalid store_items response`);
  }
  return items;
}

function parseMetadataPair(
  appid: number,
  zh: SteamBrowseMetadataItem | undefined,
  en: SteamBrowseMetadataItem | undefined,
): CatalogMetadataEntry | null {
  if ((zh?.type !== undefined && zh.type !== 0) || (en?.type !== undefined && en.type !== 0)) return null;
  const descriptors = [...(zh?.content_descriptorids ?? []), ...(en?.content_descriptorids ?? [])];
  if (descriptors.some((id) => id === 3 || id === 4)) return null;
  const rawTags = en?.tagids?.length ? en.tagids : (zh?.tagids ?? []);
  if (rawTags.slice(0, 3).includes(12095) || rawTags.includes(9130)) return null;

  const { genres, genresEn, genreSlugs } = mapSteamTagsToGenres(rawTags);
  const platSrc = zh?.platforms ?? en?.platforms;
  const platforms: string[] = [];
  if (platSrc?.windows || zh?.platforms?.windows || en?.platforms?.windows) platforms.push("PC");
  if (platSrc?.mac || zh?.platforms?.mac || en?.platforms?.mac) platforms.push("macOS");
  if (platSrc?.linux || zh?.platforms?.linux || en?.platforms?.linux) platforms.push("Linux");

  const devs = (zh?.basic_info?.developers?.length ? zh.basic_info.developers : en?.basic_info?.developers) ?? [];
  const pubs = (zh?.basic_info?.publishers?.length ? zh.basic_info.publishers : en?.basic_info?.publishers) ?? [];
  const developers = [...new Set(devs.map((d) => d.name?.trim()).filter((v): v is string => Boolean(v)))];
  const publishers = [...new Set(pubs.map((p) => p.name?.trim()).filter((v): v is string => Boolean(v)))];

  const releaseSec = zh?.release?.steam_release_date ?? en?.release?.steam_release_date;
  const releaseDate = typeof releaseSec === "number" && Number.isFinite(releaseSec) && releaseSec > 0
    ? beijingDate(releaseSec * 1000)
    : null;

  const rawShortZh = zh?.basic_info?.short_description?.trim() ?? "";
  const shortDescription = rawShortZh && HAN_RE.test(rawShortZh) ? rawShortZh : null;
  const shortDescriptionEn = en?.basic_info?.short_description?.trim() || null;

  const reviewZh = zh?.reviews?.summary_filtered;
  const reviewEn = en?.reviews?.summary_filtered;
  const review = (reviewZh?.review_count ?? 0) >= (reviewEn?.review_count ?? 0) ? (reviewZh ?? reviewEn) : (reviewEn ?? reviewZh);
  const reviewPercent = typeof review?.percent_positive === "number" && Number.isSafeInteger(review.percent_positive)
    && review.percent_positive >= 0 && review.percent_positive <= 100
    ? review.percent_positive
    : null;
  const reviewCount = typeof review?.review_count === "number" && Number.isSafeInteger(review.review_count) && review.review_count >= 0
    ? review.review_count
    : null;
  const rawLabel = reviewZh?.review_score_label ?? reviewEn?.review_score_label;
  const reviewLabel = translateSteamReviewLabel(rawLabel, "zh");

  const titleZh = zh?.name?.trim() || null;
  const titleEn = en?.name?.trim() || null;
  const storeUrl = `https://store.steampowered.com/app/${appid}/`;
  const image = resolveSteamCoverAsset(zh?.assets ?? en?.assets, titleZh ?? titleEn ?? `Steam #${appid}`, storeUrl);

  return {
    appid,
    titleZh,
    titleEn,
    genres,
    genresEn,
    genreSlugs,
    platforms,
    developers,
    publishers,
    releaseDate,
    shortDescription,
    shortDescriptionEn,
    reviewPercent,
    reviewCount,
    reviewLabel,
    image,
  };
}

async function collectCatalogAppids(): Promise<number[]> {
  const [offers, rankings, releases] = await Promise.all([
    loadOffersSnapshot().catch(() => null),
    loadRankingsSnapshot().catch(() => null),
    loadReleasesSnapshot().catch(() => null),
  ]);
  const seen = new Set<number>();
  const push = (id: number | null | undefined) => {
    if (seen.size >= MAX_METADATA_APPIDS) return;
    if (typeof id === "number" && Number.isSafeInteger(id) && id > 0) seen.add(id);
  };

  for (const offer of [...(offers?.free ?? []), ...(offers?.en?.free ?? [])]) {
    if (offer.store === "steam") push(extractSteamAppid(offer.url));
  }
  for (const deal of [...(offers?.steamLows ?? []), ...(offers?.en?.steamLows ?? [])]) push(deal.appid);
  for (const watch of [...(offers?.steam ?? []), ...(offers?.en?.steam ?? [])]) push(watch.appid);
  for (const rel of releases?.items ?? []) push(rel.appid);
  for (const bucket of Object.values(rankings?.genres ?? {})) {
    for (const item of bucket.items ?? []) push(item.appid);
    for (const item of bucket.itemsEn ?? []) push(item.appid);
  }
  return [...seen];
}

export async function refreshCatalogMetadata(signal: AbortSignal = shutdownSignal.signal): Promise<CatalogMetadataSnapshot> {
  signal.throwIfAborted();
  const existing = await loadCatalogMetadataSnapshot();
  const appids = await collectCatalogAppids();
  if (!appids.length) return existing;

  const nextItems: Record<string, CatalogMetadataEntry> = {};
  // Keep previous entries only for appids that are still in the catalog when a chunk fails.
  const activeSet = new Set(appids.map(String));
  for (const [k, v] of Object.entries(existing.items)) {
    if (activeSet.has(k)) nextItems[k] = v;
  }

  let succeededBatches = 0;
  let totalBatches = 0;
  let lastError: unknown = null;

  for (let i = 0; i < appids.length; i += BATCH_SIZE) {
    signal.throwIfAborted();
    totalBatches++;
    const batch = appids.slice(i, i + BATCH_SIZE);
    try {
      const zhList = await fetchBrowseBatch(batch, "schinese", "CN", signal);
      await sleep(PAUSE_MS, undefined, { signal });
      const enList = await fetchBrowseBatch(batch, "english", "US", signal);
      const zhById = new Map<number, SteamBrowseMetadataItem>();
      const enById = new Map<number, SteamBrowseMetadataItem>();
      for (const item of zhList) if (typeof item.appid === "number") zhById.set(item.appid, item);
      for (const item of enList) if (typeof item.appid === "number") enById.set(item.appid, item);
      for (const appid of batch) {
        const entry = parseMetadataPair(appid, zhById.get(appid), enById.get(appid));
        if (entry) nextItems[String(appid)] = entry;
      }
      succeededBatches++;
    } catch (error) {
      signal.throwIfAborted();
      lastError = error;
      console.error(JSON.stringify({
        level: "warn",
        msg: "catalog metadata batch failed",
        offset: i,
        size: batch.length,
        err: logError(error),
      }));
    }
    if (i + BATCH_SIZE < appids.length) {
      await sleep(PAUSE_MS, undefined, { signal });
    }
  }

  if (succeededBatches === 0 && totalBatches > 0) {
    throw lastError instanceof Error ? lastError : new Error("All Steam catalog metadata batches failed");
  }

  signal.throwIfAborted();
  const snapshot: CatalogMetadataSnapshot = {
    fetchedAt: new Date().toISOString(),
    items: nextItems,
  };
  await saveCatalogMetadataSnapshot(snapshot);
  return snapshot;
}

/** Worker 启动时若尚未建立 games.metadata 快照，后台补齐一次而不阻塞队列启动。 */
export async function primeCatalogMetadata(signal: AbortSignal = shutdownSignal.signal): Promise<void> {
  signal.throwIfAborted();
  const current = await loadCatalogMetadataSnapshot();
  if (current.fetchedAt && Object.keys(current.items).length > 0) return;
  await refreshCatalogMetadata(signal).catch((error) => {
    signal.throwIfAborted();
    console.error(JSON.stringify({ level: "warn", msg: "prime failed", surface: "catalog-metadata", err: logError(error) }));
  });
}
