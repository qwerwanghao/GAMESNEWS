// Offers are read from a single transactional snapshot in PostgreSQL. The old JSON file is
// imported once; page reads never contact stores or invoke models.
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { FreeOffer, OffersResponse, SteamHistoricalLow, SteamHistoricalLowDeal, SteamPriceWatch } from "../../contracts.ts";
import { OFFERS } from "../../offers.ts";
import { config } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import { imageView } from "@aihot/backend/publication/images";

const snapshotPath = () => path.join(config.dataDir, "offers.json");

/** Previous observations are kept separately from the current top-list deals. */
export interface OffersSnapshot extends Omit<OffersResponse, "lowsFetchedAt" | "steamLowTotal" | "steamLows"> {
  steamHistory?: SteamPriceWatch[];
  /** Missing on snapshots written before the current Steam-low list existed. */
  lowsFetchedAt?: string | null;
  steamLowTotal?: number;
  steamLows?: SteamHistoricalLowDeal[];
  /** Older snapshots were sorted by discount and cannot be presented as top sellers. */
  steamLowOrder?: "topsellers";
}

/** Sources retired from the free-claim page; their rows must not reappear from old snapshots. */
const RETIRED_FREE_SOURCES = new Set(["freetogame", "gamerpower", "playstation-plus"]);

export function emptyOffers(): OffersResponse {
  return {
    freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, lowsFetchedAt: null,
    steamLowTotal: 0, free: [], steam: [], steamLows: [],
  };
}

function valid(data: unknown): data is OffersSnapshot {
  if (!data || typeof data !== "object") return false;
  const d = data as Partial<OffersSnapshot>;
  return Array.isArray(d.free) && Array.isArray(d.steam)
    && (d.steamHistory === undefined || Array.isArray(d.steamHistory))
    && (d.steamLows === undefined || Array.isArray(d.steamLows));
}

function verifiedHistoricalLow(low: SteamPriceWatch["historicalLow"]): low is SteamHistoricalLow {
  const url = typeof low?.url === "string" ? URL.parse(low.url) : null;
  return !!low && low.source === "itad" && low.country === "CN" && low.currency === "CNY" && low.shop === "Steam"
    && typeof low.itadId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(low.itadId)
    && Number.isSafeInteger(low.price) && low.price >= 0 && low.coverageSince === null
    && typeof low.at === "string" && Number.isFinite(Date.parse(low.at))
    && typeof low.checkedAt === "string" && Number.isFinite(Date.parse(low.checkedAt))
    && !!url && url.protocol === "https:" && url.hostname === "isthereanydeal.com" && !url.username && !url.password
    && url.pathname.startsWith("/game/") && !url.searchParams.has("key");
}

/** A public Steam-low row must still describe the same App, Steam shop and native CNY record. */
export function verifiedSteamLowDeal(deal: SteamHistoricalLowDeal): deal is SteamHistoricalLowDeal {
  const url = typeof deal?.url === "string" ? URL.parse(deal.url) : null;
  const itadUrl = typeof deal?.itadUrl === "string" ? URL.parse(deal.itadUrl) : null;
  return Number.isSafeInteger(deal?.appid) && deal.appid > 0
    && typeof deal.title === "string" && deal.title.trim() !== ""
    && !!url && url.protocol === "https:" && url.hostname === "store.steampowered.com"
    && !url.username && !url.password && url.pathname.startsWith(`/app/${deal.appid}`)
    && deal.currency === "CNY"
    && Number.isSafeInteger(deal.normalPrice) && deal.normalPrice > 0
    && Number.isSafeInteger(deal.finalPrice) && deal.finalPrice > 0 && deal.finalPrice <= deal.normalPrice
    && Number.isSafeInteger(deal.discountPercent) && deal.discountPercent >= 0 && deal.discountPercent <= 100
    && Number.isSafeInteger(deal.lowPrice) && deal.lowPrice >= deal.finalPrice
    && typeof deal.lowAt === "string" && Number.isFinite(Date.parse(deal.lowAt))
    && typeof deal.checkedAt === "string" && Number.isFinite(Date.parse(deal.checkedAt))
    && typeof deal.itadId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(deal.itadId)
    && !!itadUrl && itadUrl.protocol === "https:" && itadUrl.hostname === "isthereanydeal.com"
    && !itadUrl.username && !itadUrl.password && itadUrl.pathname.startsWith("/game/");
}

/** A Steam limited-time giveaway must establish its CNY original price, store app URL, and deadline. */
export function verifiedSteamFreeOffer(offer: FreeOffer): boolean {
  const url = typeof offer?.url === "string" ? URL.parse(offer.url) : null;
  return offer?.store === "steam"
    && offer.sourceId === "steam"
    && typeof offer.title === "string" && offer.title.trim() !== ""
    && !!url && url.protocol === "https:" && url.hostname === "store.steampowered.com"
    && !url.username && !url.password && /^\/app\/\d+\/?$/.test(url.pathname)
    && offer.currency === "CNY"
    && typeof offer.originalPrice === "number" && Number.isSafeInteger(offer.originalPrice) && offer.originalPrice > 0
    && typeof offer.endsAt === "string" && Number.isFinite(Date.parse(offer.endsAt));
}

/**
 * Remove retired free-claim sources and their old fields. Only Epic's current store promotion format
 * and verified Steam -100% giveaways remain; old free-license guesses and aggregator rows never
 * established permanent ownership.
 */
export function withoutRetiredFreeSources(snapshot: OffersSnapshot): OffersSnapshot {
  const free: FreeOffer[] = snapshot.free.flatMap((offer): FreeOffer[] => {
    if (RETIRED_FREE_SOURCES.has(String(offer.sourceId))) return [];
    if (offer.store === "epic") {
      return [{
        store: offer.store,
        storeName: offer.storeName,
        title: offer.title,
        url: offer.url,
        originalPrice: offer.originalPrice ?? null,
        currency: offer.currency,
        startsAt: offer.startsAt ?? null,
        endsAt: offer.endsAt ?? null,
        sourceId: "epic" as const,
        ...(offer.image ? { image: offer.image } : {}),
      }];
    }
    if (verifiedSteamFreeOffer(offer)) {
      return [{
        store: "steam" as const,
        storeName: offer.storeName,
        title: offer.title,
        url: offer.url,
        originalPrice: offer.originalPrice,
        currency: offer.currency,
        startsAt: offer.startsAt ?? null,
        endsAt: offer.endsAt,
        sourceId: "steam" as const,
        ...(offer.image ? { image: offer.image } : {}),
      }];
    }
    return [];
  });
  const freeSources = snapshot.freeSources?.filter((source) => !RETIRED_FREE_SOURCES.has(String(source.id))
    && (String(source.id) === "epic" || String(source.id) === "steam"));
  return { ...snapshot, free, ...(freeSources ? { freeSources } : {}) };
}

function normalizeSnapshot(snapshot: OffersSnapshot): OffersSnapshot {
  snapshot = withoutRetiredFreeSources(snapshot);
  const clean = (games: SteamPriceWatch[]) => games.filter((game) => game.currency === "CNY").map((entry) => {
    const { usdAllTimeLow: _discarded, ...game } = entry as SteamPriceWatch & { usdAllTimeLow?: unknown };
    return { ...game, historicalLow: verifiedHistoricalLow(game.historicalLow) ? game.historicalLow : undefined };
  });
  const steam = clean(snapshot.steam);
  const steamHistory = snapshot.steamHistory ? clean(snapshot.steamHistory) : undefined;
  const removedAllPrices = snapshot.steam.length + (snapshot.steamHistory?.length ?? 0) > 0
    && steam.length + (steamHistory?.length ?? 0) === 0;
  const steamLows = (snapshot.steamLows ?? []).filter(verifiedSteamLowDeal);
  const storedTotal = snapshot.steamLowTotal ?? 0;
  const steamLowTotal = Number.isSafeInteger(storedTotal) && storedTotal >= steamLows.length ? storedTotal : steamLows.length;
  const lowsFetchedAt = typeof snapshot.lowsFetchedAt === "string" && Number.isFinite(Date.parse(snapshot.lowsFetchedAt))
    ? snapshot.lowsFetchedAt : null;
  return {
    ...snapshot,
    steam,
    ...(steamHistory ? { steamHistory } : {}),
    steamLows,
    steamLowTotal,
    lowsFetchedAt,
    priceSince: removedAllPrices ? null : snapshot.priceSince,
  };
}

/** The worker needs the complete snapshot, including undiscounted prices. */
export async function loadOffersSnapshot(): Promise<OffersSnapshot> {
  const [row] = await sql<{ value: unknown }[]>`SELECT value FROM settings WHERE key = 'offers.snapshot'`;
  if (row) {
    if (!valid(row.value)) throw new Error("Invalid offers snapshot in database");
    return normalizeSnapshot(row.value);
  }
  return updateOffers((current) => current);
}

async function legacySnapshot(): Promise<OffersSnapshot> {
  let text: string;
  try {
    text = await readFile(snapshotPath(), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyOffers();
    throw error;
  }
  const parsed: unknown = JSON.parse(text);
  if (!valid(parsed)) throw new Error("Invalid legacy offers snapshot");
  return normalizeSnapshot(parsed);
}

export function isCurrentFreeOffer(offer: FreeOffer, now = Date.now()): boolean {
  if (!offer.endsAt) return true;
  const endsAt = Date.parse(offer.endsAt);
  return Number.isFinite(endsAt) && endsAt > now;
}

export async function loadOffers(): Promise<OffersResponse> {
  const snapshot = await loadOffersSnapshot();
  const { steamHistory: _history, steamLowOrder, ...publicSnapshot } = snapshot;
  const free = snapshot.free.filter((game) => isCurrentFreeOffer(game))
    .map((game) => ({ ...game, image: imageView(game.image, game.url) }));
  const steamLows = (steamLowOrder === "topsellers" ? snapshot.steamLows ?? [] : []).filter(verifiedSteamLowDeal)
    .slice(0, OFFERS.steamLowLimit)
    .map((deal) => ({ ...deal, image: imageView(deal.image, deal.url) }));
  // The public page shows deals, not full-price games.
  return {
    ...publicSnapshot,
    free,
    lowsFetchedAt: steamLowOrder === "topsellers" ? snapshot.lowsFetchedAt ?? null : null,
    steamLowTotal: steamLowOrder === "topsellers" ? snapshot.steamLowTotal ?? steamLows.length : 0,
    ...(snapshot.freeSources ? { freeSources: snapshot.freeSources.map(source => ({ ...source, count: free.filter(offer => offer.sourceId === source.id).length })) } : {}),
    steam: snapshot.steam.filter((game) => game.discountPercent > 0).map((game) => ({ ...game, image: imageView(game.image, game.url) })),
    steamLows,
  };
}

/** Lock and update the snapshot in the same transaction as its durable write. */
export async function updateOffers(update: (current: OffersSnapshot) => OffersSnapshot): Promise<OffersSnapshot> {
  return sql.begin(async (tx) => {
    let [row] = await tx<{ value: unknown }[]>`SELECT value FROM settings WHERE key = 'offers.snapshot' FOR UPDATE`;
    if (!row) {
      const legacy = await legacySnapshot();
      await tx`INSERT INTO settings (key, value) VALUES ('offers.snapshot', ${tx.json(legacy as never)}) ON CONFLICT (key) DO NOTHING`;
      [row] = await tx<{ value: unknown }[]>`SELECT value FROM settings WHERE key = 'offers.snapshot' FOR UPDATE`;
    }
    if (!row || !valid(row.value)) throw new Error("Invalid offers snapshot in database");
    const next = normalizeSnapshot(update(normalizeSnapshot(row.value)));
    await tx`UPDATE settings SET value = ${tx.json(next as never)}, updated_at = now() WHERE key = 'offers.snapshot'`;
    return next;
  }) as Promise<OffersSnapshot>;
}

export async function saveOffers(snapshot: OffersSnapshot): Promise<void> {
  await updateOffers(() => snapshot);
}
