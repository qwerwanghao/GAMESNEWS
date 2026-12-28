// 全类型游戏热度排行榜的只读快照读取与原子更新。页面只读 PostgreSQL settings 快照，不请求外部接口。
import type { GenreRankingGame, GenreRankingView, RankingResponse, RankingsResponse } from "../../contracts.ts";
import { GENRE_RANKINGS, genreBySlug, RANKING_GROUPS, RANKINGS_SOURCE } from "../../rankings.ts";
import { sql } from "@gamesnews/backend/db";
import { imageView, type ImageSource } from "@gamesnews/backend/publication/images";

export interface StoredGenreGame extends Omit<GenreRankingGame, "image"> {
  image: ImageSource | null;
}

export interface StoredGenreBucket {
  fetchedAt: string | null;
  items: StoredGenreGame[];
  fetchedAtEn?: string | null;
  itemsEn?: StoredGenreGame[];
}

export interface RankingsSnapshot {
  fetchedAt: string | null;
  fetchedAtEn?: string | null;
  genres: Record<string, StoredGenreBucket>;
}

const SETTINGS_KEY = "rankings.snapshot";

export function emptyRankingsSnapshot(): RankingsSnapshot {
  return { fetchedAt: null, fetchedAtEn: null, genres: {} };
}

function validTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function validGame(entry: unknown, expectedCurrency: "CNY" | "USD" = "CNY"): entry is StoredGenreGame {
  if (!entry || typeof entry !== "object") return false;
  const g = entry as Partial<StoredGenreGame>;
  if (!Number.isSafeInteger(g.rank) || (g.rank ?? 0) < 1 || (g.rank ?? 0) > RANKINGS_SOURCE.topLimit) return false;
  if (!Number.isSafeInteger(g.appid) || (g.appid ?? 0) <= 0) return false;
  if (typeof g.title !== "string" || g.title.trim() === "") return false;
  const url = typeof g.url === "string" ? URL.parse(g.url) : null;
  if (!url || url.protocol !== "https:" || url.hostname !== "store.steampowered.com" || url.username || url.password
    || !url.pathname.startsWith(`/app/${g.appid}`)) return false;
  if (typeof g.isFree !== "boolean" || g.currency !== expectedCurrency) return false;
  if (g.isFree) {
    if (g.finalPrice !== null || g.normalPrice !== null || g.discountPercent !== 0) return false;
  } else {
    if (!Number.isSafeInteger(g.finalPrice) || (g.finalPrice ?? 0) <= 0) return false;
    if (g.normalPrice !== null && (!Number.isSafeInteger(g.normalPrice) || g.normalPrice! < g.finalPrice!)) return false;
    if (!Number.isSafeInteger(g.discountPercent) || g.discountPercent! < 0 || g.discountPercent! > 100) return false;
  }
  return true;
}

function normalizeSnapshot(raw: unknown): RankingsSnapshot {
  if (!raw || typeof raw !== "object") return emptyRankingsSnapshot();
  const data = raw as Partial<RankingsSnapshot>;
  const fetchedAt = validTimestamp(data.fetchedAt) ? data.fetchedAt : null;
  const fetchedAtEn = validTimestamp(data.fetchedAtEn) ? data.fetchedAtEn : null;
  const genres: Record<string, StoredGenreBucket> = {};
  if (data.genres && typeof data.genres === "object") {
    for (const cfg of GENRE_RANKINGS) {
      const bucket = data.genres[cfg.slug];
      if (!bucket || typeof bucket !== "object" || (!Array.isArray(bucket.items) && !Array.isArray(bucket.itemsEn))) continue;
      const items = (Array.isArray(bucket.items) ? bucket.items : []).filter((entry) => validGame(entry, "CNY")).slice(0, RANKINGS_SOURCE.topLimit)
        .map((item, idx) => ({ ...item, rank: idx + 1 }));
      const itemsEn = (Array.isArray(bucket.itemsEn) ? bucket.itemsEn : []).filter((entry) => validGame(entry, "USD")).slice(0, RANKINGS_SOURCE.topLimit)
        .map((item, idx) => ({ ...item, rank: idx + 1 }));
      genres[cfg.slug] = {
        fetchedAt: validTimestamp(bucket.fetchedAt) ? bucket.fetchedAt : null,
        items,
        ...(bucket.fetchedAtEn !== undefined || itemsEn.length > 0
          ? {
            fetchedAtEn: validTimestamp(bucket.fetchedAtEn) ? bucket.fetchedAtEn : null,
            itemsEn,
          }
          : {}),
      };
    }
  }
  return { fetchedAt, ...(fetchedAtEn ? { fetchedAtEn } : {}), genres };
}

export async function loadRankingsSnapshot(): Promise<RankingsSnapshot> {
  const [row] = await sql<{ value: unknown }[]>`SELECT value FROM settings WHERE key = ${SETTINGS_KEY}`;
  return row ? normalizeSnapshot(row.value) : emptyRankingsSnapshot();
}

export function projectRankingsSnapshot(snapshot: RankingsSnapshot): RankingsResponse {
  const projectItems = (list: StoredGenreGame[] | undefined): GenreRankingGame[] => (list ?? []).map((item) => ({
    ...item,
    image: item.image ? imageView(item.image, item.url) : null,
  }));
  const genres: GenreRankingView[] = GENRE_RANKINGS.map((cfg) => {
    const bucket = snapshot.genres[cfg.slug];
    const items = projectItems(bucket?.items);
    const itemsEn = projectItems(bucket?.itemsEn);
    return {
      slug: cfg.slug,
      label: cfg.label,
      labelEn: cfg.labelEn,
      title: cfg.title,
      titleEn: cfg.titleEn,
      group: cfg.group,
      description: cfg.description,
      descriptionEn: cfg.descriptionEn,
      sourceUrl: cfg.sourceUrl,
      sourceUrlEn: cfg.sourceUrlEn,
      fetchedAt: bucket?.fetchedAt ?? null,
      fetchedAtEn: bucket?.fetchedAtEn ?? null,
      items,
      itemsEn,
      itemsByLang: { en: itemsEn, zh: items },
    };
  });
  return {
    fetchedAt: snapshot.fetchedAt,
    fetchedAtEn: snapshot.fetchedAtEn ?? null,
    groups: [...RANKING_GROUPS],
    genres,
  };
}

export async function loadRankings(): Promise<RankingsResponse> {
  const snapshot = await loadRankingsSnapshot();
  const projected = projectRankingsSnapshot(snapshot);
  const hasAny = projected.genres.some((g) => g.items.length > 0 || (g.itemsEn?.length ?? 0) > 0);
  if (!hasAny) return projected;
  const { attachRankingsSlugs } = await import("./games.ts");
  return attachRankingsSlugs(projected);
}

export async function loadRanking(slug: string): Promise<RankingResponse | null> {
  if (!genreBySlug(slug)) return null;
  const all = await loadRankings();
  const genre = all.genres.find((g) => g.slug === slug);
  return genre ? { fetchedAt: all.fetchedAt, fetchedAtEn: all.fetchedAtEn ?? null, genre } : null;
}

/** Lock and update the rankings snapshot atomically inside a transaction. */
export async function updateRankings(update: (current: RankingsSnapshot) => RankingsSnapshot): Promise<RankingsSnapshot> {
  return sql.begin(async (tx) => {
    let [row] = await tx<{ value: unknown }[]>`SELECT value FROM settings WHERE key = ${SETTINGS_KEY} FOR UPDATE`;
    if (!row) {
      const initial = emptyRankingsSnapshot();
      await tx`INSERT INTO settings (key, value) VALUES (${SETTINGS_KEY}, ${tx.json(initial as never)}) ON CONFLICT (key) DO NOTHING`;
      [row] = await tx<{ value: unknown }[]>`SELECT value FROM settings WHERE key = ${SETTINGS_KEY} FOR UPDATE`;
    }
    const current = normalizeSnapshot(row?.value);
    const next = normalizeSnapshot(update(current));
    await tx`UPDATE settings SET value = ${tx.json(next as never)}, updated_at = now() WHERE key = ${SETTINGS_KEY}`;
    return next;
  }) as Promise<RankingsSnapshot>;
}
