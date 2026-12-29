// 发售日历只读发布层：读取 PostgreSQL settings 快照并合并人工维护的主机/多平台前瞻，空库安全返回 HTTP 200。
import { beijingDate } from "@gamesnews/contracts/time";
import type { ReleaseCalendarItem, ReleasesResponse } from "../../contracts.ts";
import { buildGameNewsSqlPatterns } from "../../news-match.ts";
import {
  CURATED_RELEASES,
  mergeReleases,
  resolveReleaseTitleDisplayZh,
  sortReleases,
  strictReleaseTitleKey,
  type ReleasesSnapshot,
  type SteamReleaseRawImage,
  type StoredReleaseItem,
} from "../../releases.ts";
import { sql } from "@gamesnews/backend/db";
import { imageView } from "@gamesnews/backend/publication/images";
import { listedCondition } from "@gamesnews/backend/publication/scope";
import { coverForGame } from "./covers.ts";
import { loadOffersSnapshot, type OffersSnapshot } from "./offers.ts";
import { loadRankingsSnapshot, type RankingsSnapshot } from "./rankings.ts";

const SETTINGS_KEY = "releases.snapshot";
const HAN_RE = /\p{Script=Han}/u;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isDateTime = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));
const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

function validImage(raw: unknown): SteamReleaseRawImage | null {
  if (!isRecord(raw) || typeof raw.url !== "string" || typeof raw.sourceUrl !== "string") return null;
  const parsed = URL.parse(raw.url);
  if (!parsed || parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
  return {
    url: raw.url,
    width: typeof raw.width === "number" && Number.isFinite(raw.width) ? raw.width : null,
    height: typeof raw.height === "number" && Number.isFinite(raw.height) ? raw.height : null,
    alt: typeof raw.alt === "string" ? raw.alt : "",
    sourceUrl: raw.sourceUrl,
    type: "game-cover",
  };
}

function validStoredItem(raw: unknown): StoredReleaseItem | null {
  if (!isRecord(raw) || typeof raw.title !== "string" || !raw.title.trim()) return null;
  if (raw.source !== "steam" && raw.source !== "curated") return null;
  const appid = typeof raw.appid === "number" && Number.isSafeInteger(raw.appid) && raw.appid > 0 ? raw.appid : null;
  const storeUrl = typeof raw.storeUrl === "string" && URL.parse(raw.storeUrl)?.protocol === "https:" ? raw.storeUrl : null;
  const platforms = Array.isArray(raw.platforms) ? raw.platforms.filter((p): p is string => typeof p === "string" && p.trim() !== "") : ["PC"];
  return {
    appid,
    title: raw.title.trim(),
    ...(typeof raw.titleEn === "string" && raw.titleEn.trim() ? { titleEn: raw.titleEn.trim() } : {}),
    releaseDate: isDay(raw.releaseDate) ? raw.releaseDate : null,
    releaseWindow: typeof raw.releaseWindow === "string" && raw.releaseWindow.trim() ? raw.releaseWindow.trim() : null,
    comingSoon: Boolean(raw.comingSoon),
    platforms: platforms.length ? platforms : ["PC"],
    ...(Array.isArray(raw.genres) ? { genres: raw.genres.filter((g): g is string => typeof g === "string") } : {}),
    ...(Array.isArray(raw.genresEn) ? { genresEn: raw.genresEn.filter((g): g is string => typeof g === "string") } : {}),
    ...(Array.isArray(raw.developers) ? { developers: raw.developers.filter((g): g is string => typeof g === "string") } : {}),
    ...(Array.isArray(raw.publishers) ? { publishers: raw.publishers.filter((g): g is string => typeof g === "string") } : {}),
    storeUrl,
    source: raw.source,
    image: validImage(raw.image),
    ...(typeof raw.summary === "string" ? { summary: raw.summary } : {}),
    ...(typeof raw.summaryEn === "string" ? { summaryEn: raw.summaryEn } : {}),
    ...(typeof raw.summaryZhTranslated === "string" && raw.summaryZhTranslated.trim() ? { summaryZhTranslated: raw.summaryZhTranslated.trim() } : {}),
    ...(typeof raw.summaryEnHash === "string" && raw.summaryEnHash.trim() ? { summaryEnHash: raw.summaryEnHash.trim() } : {}),
  };
}

function normalizeSnapshot(raw: unknown): ReleasesSnapshot {
  if (!isRecord(raw) || !Array.isArray(raw.items)) return { fetchedAt: null, items: [] };
  const retiredCuratedKeys = Array.isArray(raw.retiredCuratedKeys)
    ? [...new Set(raw.retiredCuratedKeys
      .filter((k): k is string => typeof k === "string")
      .map((k) => k.trim())
      .filter((k) => k.length > 0))]
    : [];
  return {
    fetchedAt: isDateTime(raw.fetchedAt) ? raw.fetchedAt : null,
    items: raw.items.map(validStoredItem).filter((item): item is StoredReleaseItem => item !== null),
    ...(retiredCuratedKeys.length ? { retiredCuratedKeys } : {}),
  };
}

export async function loadReleasesSnapshot(): Promise<ReleasesSnapshot> {
  const [row] = await sql<{ value: unknown }[]>`SELECT value FROM settings WHERE key = ${SETTINGS_KEY}`;
  return row ? normalizeSnapshot(row.value) : { fetchedAt: null, items: [] };
}

export async function saveReleasesSnapshot(snapshot: ReleasesSnapshot): Promise<void> {
  const clean = normalizeSnapshot(snapshot);
  await sql.begin(async (tx) => {
    let [row] = await tx<{ value: unknown }[]>`SELECT value FROM settings WHERE key = ${SETTINGS_KEY} FOR UPDATE`;
    if (!row) {
      await tx`INSERT INTO settings (key, value) VALUES (${SETTINGS_KEY}, ${tx.json({ fetchedAt: null, items: [] } as never)}) ON CONFLICT (key) DO NOTHING`;
      [row] = await tx<{ value: unknown }[]>`SELECT value FROM settings WHERE key = ${SETTINGS_KEY} FOR UPDATE`;
    }
    const existing = row ? normalizeSnapshot(row.value) : null;
    const retiredCuratedKeys = [...new Set([
      ...(existing?.retiredCuratedKeys ?? []),
      ...(clean.retiredCuratedKeys ?? []),
    ])].sort();
    const merged: ReleasesSnapshot = {
      ...clean,
      ...(retiredCuratedKeys.length ? { retiredCuratedKeys } : {}),
    };
    await tx`INSERT INTO settings (key, value) VALUES (${SETTINGS_KEY}, ${tx.json(merged as never)})
             ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
  });
}

/** 从排行榜与优惠快照推导已在售/已发售的运行期退役键（即使超出 45 天近期窗口也不再复活人工前瞻）。 */
export function collectRuntimeRetiredKeys(
  rankings: RankingsSnapshot | null | undefined,
  offers: OffersSnapshot | null | undefined,
  today: string,
): Set<string> {
  const retired = new Set<string>();
  const futureCuratedAppids = new Set<number>();
  for (const c of CURATED_RELEASES) {
    if (c.appid && c.releaseDate && c.releaseDate > today) futureCuratedAppids.add(c.appid);
  }
  const addIdAndTitle = (appid: number | null | undefined, title: string | null | undefined) => {
    if (appid && Number.isSafeInteger(appid) && appid > 0) retired.add(`appid:${appid}`);
    const key = title ? strictReleaseTitleKey(title) : "";
    if (key.length >= 2) {
      retired.add(key);
      retired.add(`curated:${key}`);
    }
  };

  if (rankings?.genres) {
    for (const bucket of Object.values(rankings.genres)) {
      for (const item of [...(bucket.items ?? []), ...(bucket.itemsEn ?? [])]) {
        const hasFutureReleaseDate = Boolean(item.releaseDate && item.releaseDate > today);
        if (hasFutureReleaseDate) continue;
        // Rankings rows with releaseDate <= today, player reviews, or no future date represent live released titles.
        if ((item.releaseDate && item.releaseDate <= today) || (item.reviewCount ?? 0) > 0 || !item.releaseDate) {
          addIdAndTitle(item.appid, item.title);
        }
      }
    }
  }

  const scanOffers = (region: {
    steam?: Array<{ appid: number; title: string; discountPercent: number; finalPrice: number }>;
    steamLows?: Array<{ appid: number; title: string }>;
    steamHistory?: Array<{ appid: number; title: string; discountPercent: number }>;
    free?: Array<{ title: string; store: string }>;
  } | null | undefined) => {
    if (!region) return;
    for (const deal of region.steamLows ?? []) {
      addIdAndTitle(deal.appid, deal.title);
    }
    for (const item of region.steam ?? []) {
      if (item.discountPercent > 0 || !futureCuratedAppids.has(item.appid)) {
        addIdAndTitle(item.appid, item.title);
      }
    }
    for (const item of region.steamHistory ?? []) {
      if (item.discountPercent > 0) addIdAndTitle(item.appid, item.title);
    }
    for (const offer of region.free ?? []) {
      addIdAndTitle(null, offer.title);
    }
  };
  scanOffers(offers);
  scanOffers(offers?.en);

  return retired;
}

function projectSummary(item: StoredReleaseItem): {
  summary: string | null;
  summaryEn: string | null;
  summarySource: "native" | "translated" | "en";
} {
  const rawSummary = item.summary?.trim() || null;
  const rawEn = item.summaryEn?.trim() || null;
  const rawTranslated = item.summaryZhTranslated?.trim() || null;
  const summaryEn = rawEn ?? (rawSummary && !HAN_RE.test(rawSummary) ? rawSummary : null);
  if (rawSummary && HAN_RE.test(rawSummary)) {
    return { summary: rawSummary, summaryEn, summarySource: "native" };
  }
  if (rawTranslated && HAN_RE.test(rawTranslated)) {
    return { summary: rawTranslated, summaryEn, summarySource: "translated" };
  }
  return { summary: null, summaryEn, summarySource: "en" };
}

export function projectReleasesSnapshot(
  snapshot: ReleasesSnapshot,
  nowMs = Date.now(),
  extraRetiredKeys?: ReadonlySet<string>,
): ReleasesResponse {
  const steamProjected: ReleaseCalendarItem[] = snapshot.items.map((item) => {
    const summaryFields = projectSummary(item);
    const titleDisplayZh = item.source === "steam" ? resolveReleaseTitleDisplayZh(item.title, item.titleEn) : undefined;
    return {
      slug: item.slug ?? "",
      appid: item.appid ?? null,
      title: item.title,
      ...(item.titleEn ? { titleEn: item.titleEn } : {}),
      ...(titleDisplayZh ? { titleDisplayZh } : {}),
      releaseDate: item.releaseDate,
      releaseWindow: item.releaseWindow ?? null,
      comingSoon: item.comingSoon,
      platforms: item.platforms,
      ...(item.genres?.length ? { genres: item.genres } : {}),
      ...(item.genresEn?.length ? { genresEn: item.genresEn } : {}),
      ...(item.developers?.length ? { developers: item.developers } : {}),
      ...(item.publishers?.length ? { publishers: item.publishers } : {}),
      storeUrl: item.storeUrl ?? null,
      source: item.source,
      image: item.image
        ? imageView(item.image, item.storeUrl ?? undefined)
        : coverForGame([item.titleEn, item.title], item.title),
      relatedNewsCount: 0,
      highSignal: item.source === "curated",
      ...summaryFields,
    };
  });
  const curatedProjected: ReleaseCalendarItem[] = CURATED_RELEASES.map((item) => ({
    ...item,
    slug: "",
    image: coverForGame([item.titleEn, item.title], item.title),
    relatedNewsCount: 0,
    highSignal: true,
    summarySource: item.summary && HAN_RE.test(item.summary) ? "native" : "en",
  }));
  const combinedRetired = new Set<string>(snapshot.retiredCuratedKeys ?? []);
  if (extraRetiredKeys?.size) {
    for (const key of extraRetiredKeys) combinedRetired.add(key);
  }
  const retiredSet = combinedRetired.size ? combinedRetired : undefined;
  const items = mergeReleases(steamProjected, curatedProjected, nowMs, retiredSet);
  return { fetchedAt: snapshot.fetchedAt, items, total: items.length };
}

async function countRelatedNews(items: readonly ReleaseCalendarItem[], now: Date): Promise<number[]> {
  if (!items.length) return [];
  const keys: string[] = [];
  const positives: string[] = [];
  const negatives: Array<string | null> = [];
  items.forEach((item, idx) => {
    const patterns = buildGameNewsSqlPatterns({ title: item.title, titleEn: item.titleEn ?? item.title })
      .filter((p) => p.positiveRegex.trim().length > 0);
    for (const p of patterns) {
      keys.push(String(idx));
      positives.push(p.positiveRegex);
      negatives.push(p.negativeRegex);
    }
  });
  if (!keys.length) return items.map(() => 0);
  const rows = await sql<{ k: string; cnt: number }[]>`
    WITH pats(k, pos, neg) AS (
      SELECT * FROM unnest(${keys}::text[], ${positives}::text[], ${negatives}::text[])
    )
    SELECT pats.k, count(DISTINCT p.article_id)::int AS cnt
    FROM pats
    JOIN publications p ON ${listedCondition(now)}
      AND (
        p.title ~* pats.pos
        OR COALESCE(p.title_en, '') ~* pats.pos
        OR COALESCE(p.summary, '') ~* pats.pos
        OR COALESCE(p.summary_en, '') ~* pats.pos
      )
      AND (
        pats.neg IS NULL
        OR concat_ws(E'\n', p.title, COALESCE(p.title_en, ''), COALESCE(p.summary, ''), COALESCE(p.summary_en, '')) !~* pats.neg
      )
    GROUP BY pats.k`;
  const counts = new Map(rows.map((r) => [Number(r.k), r.cnt]));
  return items.map((_, idx) => counts.get(idx) ?? 0);
}

export async function loadReleases(nowMs = Date.now()): Promise<ReleasesResponse> {
  const [snapshot, rankingsSnapshot, offersSnapshot] = await Promise.all([
    loadReleasesSnapshot(),
    loadRankingsSnapshot().catch(() => null),
    loadOffersSnapshot().catch(() => null),
  ]);
  const extraRetired = collectRuntimeRetiredKeys(rankingsSnapshot, offersSnapshot, beijingDate(nowMs));
  const base = projectReleasesSnapshot(snapshot, nowMs, extraRetired);
  const [counts, { attachReleaseSlugs }] = await Promise.all([
    countRelatedNews(base.items, new Date(nowMs)).catch(() => base.items.map(() => 0)),
    import("./games.ts"),
  ]);
  const withCounts: ReleasesResponse = {
    ...base,
    items: sortReleases(base.items.map((item, idx) => {
      const relatedNewsCount = counts[idx] ?? 0;
      return {
        ...item,
        relatedNewsCount,
        highSignal: Boolean(item.source === "curated" || relatedNewsCount > 0),
      };
    })),
  };
  return attachReleaseSlugs(withCounts);
}
