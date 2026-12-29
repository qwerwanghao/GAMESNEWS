// 发售日历只读发布层：读取 PostgreSQL settings 快照并合并人工维护的主机/多平台前瞻，空库安全返回 HTTP 200。
import type { ReleaseCalendarItem, ReleasesResponse } from "../../contracts.ts";
import { gameSearchTerms } from "../../games.ts";
import {
  CURATED_RELEASES,
  mergeReleases,
  sortReleases,
  type ReleasesSnapshot,
  type SteamReleaseRawImage,
  type StoredReleaseItem,
} from "../../releases.ts";
import { sql } from "@gamesnews/backend/db";
import { toSimplifiedZh } from "@gamesnews/backend/lib/zh-simplified";
import { imageView } from "@gamesnews/backend/publication/images";
import { listedCondition } from "@gamesnews/backend/publication/scope";

const SETTINGS_KEY = "releases.snapshot";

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

export function projectReleasesSnapshot(snapshot: ReleasesSnapshot, nowMs = Date.now()): ReleasesResponse {
  const steamProjected: ReleaseCalendarItem[] = snapshot.items.map((item) => ({
    slug: item.slug ?? "",
    appid: item.appid ?? null,
    title: item.title,
    ...(item.titleEn ? { titleEn: item.titleEn } : {}),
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
    image: item.image ? imageView(item.image, item.storeUrl ?? undefined) : null,
    relatedNewsCount: 0,
    summary: item.summary ?? null,
    summaryEn: item.summaryEn ?? null,
  }));
  const curatedProjected: ReleaseCalendarItem[] = CURATED_RELEASES.map((item) => ({
    ...item,
    slug: "",
    image: null,
    relatedNewsCount: 0,
  }));
  const retiredSet = snapshot.retiredCuratedKeys?.length ? new Set(snapshot.retiredCuratedKeys) : undefined;
  const items = mergeReleases(steamProjected, curatedProjected, nowMs, retiredSet);
  return { fetchedAt: snapshot.fetchedAt, items, total: items.length };
}

function escapeLike(term: string): string {
  return `%${term.replace(/[\\%_]/g, "\\$&")}%`;
}

async function countRelatedNews(items: readonly ReleaseCalendarItem[], now: Date): Promise<number[]> {
  if (!items.length) return [];
  const keys: string[] = [];
  const patterns: string[] = [];
  items.forEach((item, idx) => {
    const terms = gameSearchTerms({ title: item.title, titleEn: item.titleEn ?? item.title });
    const expanded = new Set<string>();
    for (const term of terms) {
      const simplified = toSimplifiedZh(term);
      if (simplified) expanded.add(simplified);
      if (term && term !== simplified) expanded.add(term);
    }
    for (const term of expanded) {
      keys.push(String(idx));
      patterns.push(escapeLike(term));
    }
  });
  if (!keys.length) return items.map(() => 0);
  const rows = await sql<{ k: string; cnt: number }[]>`
    WITH terms(k, pattern) AS (
      SELECT * FROM unnest(${keys}::text[], ${patterns}::text[])
    )
    SELECT t.k, count(DISTINCT p.article_id)::int AS cnt
    FROM terms t
    JOIN publications p ON ${listedCondition(now)}
      AND (p.search_text ILIKE t.pattern ESCAPE '\\' OR p.title ILIKE t.pattern ESCAPE '\\' OR COALESCE(p.title_en, '') ILIKE t.pattern ESCAPE '\\')
    GROUP BY t.k`;
  const counts = new Map(rows.map((r) => [Number(r.k), r.cnt]));
  return items.map((_, idx) => counts.get(idx) ?? 0);
}

export async function loadReleases(nowMs = Date.now()): Promise<ReleasesResponse> {
  const snapshot = await loadReleasesSnapshot();
  const base = projectReleasesSnapshot(snapshot, nowMs);
  const [counts, { attachReleaseSlugs }] = await Promise.all([
    countRelatedNews(base.items, new Date(nowMs)).catch(() => base.items.map(() => 0)),
    import("./games.ts"),
  ]);
  const withCounts: ReleasesResponse = {
    ...base,
    items: sortReleases(base.items.map((item, idx) => ({ ...item, relatedNewsCount: counts[idx] ?? 0 }))),
  };
  return attachReleaseSlugs(withCounts);
}
