// Offers are read from a single transactional snapshot in PostgreSQL. Page reads never contact stores,
// invoke models or write: a snapshot written before this version's format is migrated in memory, and a
// legacy JSON file is imported once by the worker (workerStart), never by a request.
import { readFile } from "node:fs/promises";
import path from "node:path";
import type {
  FreeOffer, OffersResponse, RegionalOffersView, SteamHistoricalLow, SteamHistoricalLowDeal, SteamPriceWatch,
} from "../../contracts.ts";
import { OFFERS } from "../../offers.ts";
import { config } from "@gamesnews/backend/config";
import { sql } from "@gamesnews/backend/db";
import { logError } from "@gamesnews/backend/lib/log-error";
import { imageView } from "@gamesnews/backend/publication/images";

const snapshotPath = () => path.join(config.dataDir, "offers.json");

/**
 * Version of the stored snapshot's shape. A snapshot says which one it is; an older one goes through
 * normalizeSnapshot, which keeps only what the current version defines, and a newer one is refused
 * rather than read as if it were this one. Bump when a stored field's meaning changes.
 */
export const SNAPSHOT_VERSION = 2;

export interface RegionalOffersSnapshot {
  freeFetchedAt: string | null;
  freeSources?: OffersResponse["freeSources"];
  pricesFetchedAt: string | null;
  priceSince: string | null;
  lowsFetchedAt?: string | null;
  steamLowTotal?: number;
  steamLowOrder?: "topsellers";
  free: FreeOffer[];
  steam: SteamPriceWatch[];
  steamHistory?: SteamPriceWatch[];
  steamLows?: SteamHistoricalLowDeal[];
  pricesStatus?: PriceWatchStatus;
}

/** Previous observations are kept separately from the current top-list deals. */
export interface OffersSnapshot extends Omit<OffersResponse, "lowsFetchedAt" | "steamLowTotal" | "steamLows" | "regions"> {
  version?: number;
  steamHistory?: SteamPriceWatch[];
  /** Missing on snapshots written before the current Steam-low list existed. */
  lowsFetchedAt?: string | null;
  steamLowTotal?: number;
  steamLows?: SteamHistoricalLowDeal[];
  /** Older snapshots were sorted by discount and cannot be presented as top sellers. */
  steamLowOrder?: "topsellers";
  /** How the last price reading went, so a partial one is visible to the operator beside the kept entries. */
  pricesStatus?: PriceWatchStatus;
  /** US/USD/English regional snapshot (`en`). */
  en?: RegionalOffersSnapshot;
}

/**
 * A price reading that could not read every tracked game. The entries it could not read keep their
 * previous values (and their own timestamps); failures name the app and the reason, never a key.
 */
export interface PriceWatchStatus {
  at: string;
  status: "ok" | "partial";
  /** Games freshly read and published this run. */
  read: number;
  /** Tracked entries the store no longer offers, or no longer prices in China: dropped. */
  delisted: number;
  /** Tracked entries a transient failure could not read: kept from the previous snapshot. */
  kept: number;
  failed: Array<{ appid: number; error: string }>;
}

/** Sources retired from the free-claim page; their rows must not reappear from old snapshots. */
const RETIRED_FREE_SOURCES = new Set(["freetogame", "gamerpower", "playstation-plus"]);

/** The stores whose links a stored row may carry. */
const STORE_HOSTS: Record<string, string> = { epic: "store.epicgames.com", steam: "store.steampowered.com" };

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const isPositiveInt = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const isNonNegativeInt = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isDateTime = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));

/** A stored store link must use HTTPS and the store's own host, without credentials. */
function storeUrl(raw: unknown, store: string): URL | null {
  if (!isText(raw)) return null;
  const url = URL.parse(raw);
  const host = STORE_HOSTS[store];
  if (!url || !host || url.protocol !== "https:" || url.hostname !== host || url.username || url.password) return null;
  return url;
}

function validImage(value: unknown): boolean {
  return value === undefined || value === null || (isRecord(value) && isText(value.url));
}

function validFreeOffer(value: unknown): value is FreeOffer {
  if (!isRecord(value)) return false;
  const store = String(value.store);
  if (!(store in STORE_HOSTS) || !isText(value.title) || !isText(value.storeName)) return false;
  if (!storeUrl(value.url, store)) return false;
  if (!(value.originalPrice === null || isPositiveInt(value.originalPrice))) return false;
  if (typeof value.currency !== "string" || !value.currency) return false;
  if (!(value.startsAt === null || value.startsAt === undefined || isDateTime(value.startsAt))) return false;
  if (!(value.endsAt === null || value.endsAt === undefined || isDateTime(value.endsAt))) return false;
  if (value.sourceId !== undefined && value.sourceId !== store) return false;
  if (value.mystery !== undefined && typeof value.mystery !== "boolean") return false;
  return validImage(value.image);
}

function validPriceWatch(value: unknown, expectedCurrency: "CNY" | "USD" = "CNY"): value is SteamPriceWatch {
  if (!isRecord(value)) return false;
  if (!isPositiveInt(value.appid) || !isText(value.title)) return false;
  const url = storeUrl(value.url, "steam");
  if (!url || !url.pathname.startsWith(`/app/${value.appid}`)) return false;
  // Each region's price watch only accepts its own native currency.
  if (value.currency !== expectedCurrency) return false;
  if (!isPositiveInt(value.normalPrice) || !isPositiveInt(value.finalPrice) || value.finalPrice > value.normalPrice) return false;
  if (!isNonNegativeInt(value.discountPercent) || value.discountPercent > 100) return false;
  if (!isPositiveInt(value.trackedLow) || !isDateTime(value.trackedLowAt)) return false;
  if (value.isNewLow !== undefined && typeof value.isNewLow !== "boolean") return false;
  return validImage(value.image);
}

function verifiedHistoricalLow(
  low: SteamPriceWatch["historicalLow"],
  expectedCountry: "CN" | "US" = "CN",
  expectedCurrency: "CNY" | "USD" = "CNY",
): low is SteamHistoricalLow {
  const url = typeof low?.url === "string" ? URL.parse(low.url) : null;
  return !!low && low.source === "itad" && low.country === expectedCountry && low.currency === expectedCurrency && low.shop === "Steam"
    && typeof low.itadId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(low.itadId)
    && Number.isSafeInteger(low.price) && low.price >= 0 && low.coverageSince === null
    && typeof low.at === "string" && Number.isFinite(Date.parse(low.at))
    && typeof low.checkedAt === "string" && Number.isFinite(Date.parse(low.checkedAt))
    && !!url && url.protocol === "https:" && url.hostname === "isthereanydeal.com" && !url.username && !url.password
    && url.pathname.startsWith("/game/") && !url.searchParams.has("key");
}

/** A public Steam-low row must still describe the same App, Steam shop and native currency record. */
export function verifiedSteamLowDeal(
  deal: SteamHistoricalLowDeal,
  expectedCurrency: "CNY" | "USD" = "CNY",
): deal is SteamHistoricalLowDeal {
  const url = typeof deal?.url === "string" ? URL.parse(deal.url) : null;
  const itadUrl = typeof deal?.itadUrl === "string" ? URL.parse(deal.itadUrl) : null;
  return Number.isSafeInteger(deal?.appid) && deal.appid > 0
    && typeof deal.title === "string" && deal.title.trim() !== ""
    && !!url && url.protocol === "https:" && url.hostname === "store.steampowered.com"
    && !url.username && !url.password && url.pathname.startsWith(`/app/${deal.appid}`)
    && deal.currency === expectedCurrency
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

/** A Steam limited-time giveaway must establish its native original price, store app URL, and deadline. */
export function verifiedSteamFreeOffer(offer: FreeOffer, expectedCurrency: "CNY" | "USD" = "CNY"): boolean {
  const url = typeof offer?.url === "string" ? URL.parse(offer.url) : null;
  return offer?.store === "steam"
    && offer.sourceId === "steam"
    && typeof offer.title === "string" && offer.title.trim() !== ""
    && !!url && url.protocol === "https:" && url.hostname === "store.steampowered.com"
    && !url.username && !url.password && /^\/app\/\d+\/?$/.test(url.pathname)
    && offer.currency === expectedCurrency
    && typeof offer.originalPrice === "number" && Number.isSafeInteger(offer.originalPrice) && offer.originalPrice > 0
    && typeof offer.endsAt === "string" && Number.isFinite(Date.parse(offer.endsAt));
}

export function emptyOffers(): OffersResponse {
  return {
    freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, lowsFetchedAt: null,
    steamLowTotal: 0, free: [], steam: [], steamLows: [],
  };
}

/** The snapshot before anything was read: a shape the public projection answers with an empty page. */
function emptySnapshot(): OffersSnapshot {
  return { ...emptyOffers(), version: SNAPSHOT_VERSION };
}

/** Explicit copies: what a row holds beyond these fields never reaches a public answer. */
function publicFreeOffer(offer: FreeOffer): FreeOffer {
  return {
    store: offer.store,
    storeName: offer.storeName,
    title: offer.title,
    url: offer.url,
    originalPrice: offer.originalPrice,
    currency: offer.currency,
    startsAt: offer.startsAt,
    endsAt: offer.endsAt,
    sourceId: offer.sourceId,
    ...(offer.mystery ? { mystery: true } : {}),
    image: imageView(offer.image, offer.url),
  };
}

function publicPriceWatch(
  game: SteamPriceWatch,
  expectedCountry: "CN" | "US" = "CN",
  expectedCurrency: "CNY" | "USD" = "CNY",
): SteamPriceWatch {
  const low = verifiedHistoricalLow(game.historicalLow, expectedCountry, expectedCurrency) ? game.historicalLow : undefined;
  return {
    appid: game.appid,
    title: game.title,
    url: game.url,
    currency: game.currency,
    normalPrice: game.normalPrice,
    finalPrice: game.finalPrice,
    discountPercent: game.discountPercent,
    trackedLow: game.trackedLow,
    trackedLowAt: game.trackedLowAt,
    ...(game.isNewLow === undefined ? {} : { isNewLow: game.isNewLow }),
    ...(low ? { historicalLow: low } : {}),
    image: imageView(game.image, game.url),
  };
}

function publicSteamLow(deal: SteamHistoricalLowDeal): SteamHistoricalLowDeal {
  return {
    appid: deal.appid,
    title: deal.title,
    url: deal.url,
    currency: deal.currency,
    normalPrice: deal.normalPrice,
    finalPrice: deal.finalPrice,
    discountPercent: deal.discountPercent,
    lowPrice: deal.lowPrice,
    lowAt: deal.lowAt,
    checkedAt: deal.checkedAt,
    itadId: deal.itadId,
    itadUrl: deal.itadUrl,
    image: imageView(deal.image, deal.url),
  };
}

function validFreeSource(value: unknown): boolean {
  if (!isRecord(value) || (value.id !== "epic" && value.id !== "steam")) return false;
  return isText(value.name) && !!storeUrl(value.url, value.id) && isDateTime(value.checkedAt)
    && (value.fetchedAt === null || isDateTime(value.fetchedAt))
    && (value.status === "ok" || value.status === "error") && isNonNegativeInt(value.count);
}

function validPriceStatus(value: unknown): value is PriceWatchStatus {
  return isRecord(value) && isDateTime(value.at) && (value.status === "ok" || value.status === "partial")
    && isNonNegativeInt(value.read) && isNonNegativeInt(value.delisted) && isNonNegativeInt(value.kept)
    && Array.isArray(value.failed) && value.failed.every((entry) => isRecord(entry) && isPositiveInt(entry.appid) && typeof entry.error === "string");
}

/** The stored value as a snapshot of this version, invalid entries left out; null when it is not a snapshot at all. */
function parseSnapshot(value: unknown): OffersSnapshot | null {
  if (!isRecord(value) || !Array.isArray(value.free) || !Array.isArray(value.steam)) return null;
  const version = typeof value.version === "number" ? value.version : 0;
  if (!Number.isSafeInteger(version) || version < 0 || version > SNAPSHOT_VERSION) return null;
  // A field that is present with the wrong type is a snapshot this version cannot read: dropping it
  // would silently lose the history it holds. Individual rows are filtered by normalizeSnapshot.
  const lists = [value.steamHistory, value.steamLows, value.freeSources];
  if (lists.some((list) => list !== undefined && list !== null && !Array.isArray(list))) return null;
  return normalizeSnapshot(value as unknown as OffersSnapshot);
}

/**
 * Remove retired free-claim sources and their old fields. Only Epic's current store promotion format
 * and verified Steam -100% giveaways remain; old free-license guesses and aggregator rows never
 * established permanent ownership.
 */
export function withoutRetiredFreeSources(
  snapshot: OffersSnapshot,
  expectedCurrency: "CNY" | "USD" = "CNY",
): OffersSnapshot {
  const free: FreeOffer[] = snapshot.free.flatMap((offer): FreeOffer[] => {
    if (!validFreeOffer(offer) || RETIRED_FREE_SOURCES.has(String(offer.sourceId))) return [];
    if (offer.store === "epic") {
      return [{
        store: "epic",
        storeName: offer.storeName,
        title: offer.title,
        url: offer.url,
        originalPrice: offer.originalPrice ?? null,
        currency: offer.currency,
        startsAt: offer.startsAt ?? null,
        endsAt: offer.endsAt ?? null,
        sourceId: "epic",
        ...(offer.mystery ? { mystery: true } : {}),
        ...(offer.image ? { image: offer.image } : {}),
      }];
    }
    if (verifiedSteamFreeOffer(offer, expectedCurrency)) {
      return [{
        store: "steam",
        storeName: offer.storeName,
        title: offer.title,
        url: offer.url,
        originalPrice: offer.originalPrice,
        currency: offer.currency,
        startsAt: offer.startsAt ?? null,
        endsAt: offer.endsAt,
        sourceId: "steam",
        ...(offer.image ? { image: offer.image } : {}),
      }];
    }
    return [];
  });
  const freeSources = Array.isArray(snapshot.freeSources)
    ? snapshot.freeSources.filter((source) => validFreeSource(source) && !RETIRED_FREE_SOURCES.has(String(source.id)))
    : undefined;
  return { ...snapshot, free, ...(freeSources ? { freeSources } : { freeSources: undefined }) };
}

/** One version's shape: older snapshots lose fields this version does not define, and bad entries go. */
function cleanPriceWatchRow(
  entry: SteamPriceWatch,
  expectedCountry: "CN" | "US" = "CN",
  expectedCurrency: "CNY" | "USD" = "CNY",
): SteamPriceWatch {
  const low = verifiedHistoricalLow(entry.historicalLow, expectedCountry, expectedCurrency) ? entry.historicalLow : undefined;
  return {
    appid: entry.appid,
    title: entry.title,
    url: entry.url,
    currency: entry.currency,
    normalPrice: entry.normalPrice,
    finalPrice: entry.finalPrice,
    discountPercent: entry.discountPercent,
    trackedLow: entry.trackedLow,
    trackedLowAt: entry.trackedLowAt,
    ...(entry.isNewLow === undefined ? {} : { isNewLow: entry.isNewLow }),
    ...(low ? { historicalLow: low } : {}),
    ...(entry.image !== undefined ? { image: entry.image } : {}),
  };
}

function normalizeRegionalSnapshot(
  snapshot: RegionalOffersSnapshot,
  expectedCountry: "CN" | "US",
  expectedCurrency: "CNY" | "USD",
): RegionalOffersSnapshot {
  const cleaned = withoutRetiredFreeSources(snapshot as OffersSnapshot, expectedCurrency);
  const clean = (games: unknown) => (Array.isArray(games) ? games : [])
    .filter((entry) => validPriceWatch(entry, expectedCurrency))
    .map((entry) => cleanPriceWatchRow(entry, expectedCountry, expectedCurrency));
  const rawPriceCount = (Array.isArray(cleaned.steam) ? cleaned.steam.length : 0)
    + (Array.isArray(cleaned.steamHistory) ? cleaned.steamHistory.length : 0);
  const steam = clean(cleaned.steam);
  const steamHistory = cleaned.steamHistory === undefined ? undefined : clean(cleaned.steamHistory);
  const removedAllPrices = rawPriceCount > 0 && steam.length + (steamHistory?.length ?? 0) === 0;
  const steamLows = (Array.isArray(cleaned.steamLows) ? cleaned.steamLows : [])
    .filter((deal) => verifiedSteamLowDeal(deal, expectedCurrency));
  const storedTotal = cleaned.steamLowTotal ?? 0;
  const steamLowTotal = Number.isSafeInteger(storedTotal) && storedTotal >= steamLows.length ? storedTotal : steamLows.length;
  const lowsFetchedAt = isDateTime(cleaned.lowsFetchedAt) ? cleaned.lowsFetchedAt : null;
  return {
    free: cleaned.free,
    ...(cleaned.freeSources ? { freeSources: cleaned.freeSources } : {}),
    steam,
    ...(steamHistory ? { steamHistory } : {}),
    steamLows,
    steamLowTotal,
    lowsFetchedAt,
    ...(cleaned.steamLowOrder === "topsellers" ? { steamLowOrder: "topsellers" as const } : {}),
    freeFetchedAt: isDateTime(cleaned.freeFetchedAt) ? cleaned.freeFetchedAt : null,
    pricesFetchedAt: isDateTime(cleaned.pricesFetchedAt) ? cleaned.pricesFetchedAt : null,
    priceSince: removedAllPrices || !isDateTime(cleaned.priceSince) ? null : cleaned.priceSince,
    ...(cleaned.pricesStatus !== undefined && validPriceStatus(cleaned.pricesStatus) ? { pricesStatus: cleaned.pricesStatus } : {}),
  };
}

function normalizeSnapshot(snapshot: OffersSnapshot): OffersSnapshot {
  const zh = normalizeRegionalSnapshot(snapshot, "CN", "CNY");
  const en = snapshot.en && isRecord(snapshot.en) && Array.isArray(snapshot.en.free) && Array.isArray(snapshot.en.steam)
    ? normalizeRegionalSnapshot(snapshot.en, "US", "USD")
    : undefined;
  return {
    version: SNAPSHOT_VERSION,
    ...zh,
    ...(en ? { en } : {}),
  };
}

function storedSnapshot(value: unknown): OffersSnapshot {
  if (value === null || value === undefined) return emptySnapshot();
  const snapshot = parseSnapshot(value);
  if (!snapshot) throw new Error("Invalid offers snapshot in database");
  return snapshot;
}

/** The worker needs the complete snapshot, including undiscounted prices. Read-only. */
export async function loadOffersSnapshot(): Promise<OffersSnapshot> {
  const [row] = await sql<{ value: unknown }[]>`SELECT value FROM settings WHERE key = 'offers.snapshot'`;
  return row ? storedSnapshot(row.value) : emptySnapshot();
}

/** The JSON a deployment wrote before snapshots lived in settings; null when there is none. */
async function readLegacySnapshot(): Promise<OffersSnapshot | null> {
  let text: string;
  try {
    text = await readFile(snapshotPath(), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const parsed: unknown = JSON.parse(text);
  const snapshot = parseSnapshot(parsed);
  if (!snapshot) throw new Error("Invalid legacy offers snapshot");
  return snapshot;
}

/**
 * Imports the legacy JSON snapshot once, in the worker's startup (never on a page read). A file that
 * cannot be read or parsed is left where it is and the error is reported to the caller.
 */
export async function importLegacyOffers(): Promise<boolean> {
  const [existing] = await sql<{ key: string }[]>`SELECT key FROM settings WHERE key = 'offers.snapshot'`;
  if (existing) return false;
  const legacy = await readLegacySnapshot();
  if (!legacy) return false;
  const inserted = await sql`INSERT INTO settings (key, value) VALUES ('offers.snapshot', ${sql.json(legacy as never)}) ON CONFLICT (key) DO NOTHING RETURNING key`;
  return inserted.length > 0;
}

export function isCurrentFreeOffer(offer: FreeOffer, now = Date.now()): boolean {
  if (!offer.endsAt) return true;
  const endsAt = Date.parse(offer.endsAt);
  return Number.isFinite(endsAt) && endsAt > now;
}

function projectRegionView(
  snapshot: RegionalOffersSnapshot | undefined,
  expectedCountry: "CN" | "US",
  expectedCurrency: "CNY" | "USD",
): RegionalOffersView {
  if (!snapshot) return emptyOffers();
  const free = snapshot.free.filter((game) => isCurrentFreeOffer(game)).map(publicFreeOffer);
  const steamLows = (snapshot.steamLowOrder === "topsellers" ? snapshot.steamLows ?? [] : [])
    .filter((deal) => verifiedSteamLowDeal(deal, expectedCurrency))
    .slice(0, OFFERS.steamLowLimit)
    .map(publicSteamLow);
  return {
    freeFetchedAt: snapshot.freeFetchedAt,
    ...(snapshot.freeSources ? { freeSources: snapshot.freeSources.map(source => ({
      id: source.id, name: source.name, url: source.url, checkedAt: source.checkedAt, fetchedAt: source.fetchedAt,
      status: source.status, count: free.filter(offer => offer.sourceId === source.id).length,
    })) } : {}),
    pricesFetchedAt: snapshot.pricesFetchedAt,
    priceSince: snapshot.priceSince,
    lowsFetchedAt: snapshot.steamLowOrder === "topsellers" ? snapshot.lowsFetchedAt ?? null : null,
    steamLowTotal: snapshot.steamLowOrder === "topsellers" ? snapshot.steamLowTotal ?? steamLows.length : 0,
    free,
    steam: snapshot.steam.filter((game) => game.discountPercent > 0).map((g) => publicPriceWatch(g, expectedCountry, expectedCurrency)),
    steamLows,
  };
}

export function projectOffersSnapshot(snapshot: OffersSnapshot): OffersResponse {
  const zh = projectRegionView(snapshot, "CN", "CNY");
  const en = projectRegionView(snapshot.en, "US", "USD");
  return {
    ...zh,
    regions: { en, zh },
  };
}

export async function loadOffers(): Promise<OffersResponse> {
  let snapshot: OffersSnapshot;
  try {
    snapshot = await loadOffersSnapshot();
  } catch (error) {
    // A snapshot this version cannot read is a bug or a half-written row, not a reason to fail the page:
    // answer an empty snapshot and leave the error for the worker's log to report.
    console.error(JSON.stringify({ level: "warn", msg: "offers snapshot unreadable; serving an empty page", err: logError(error) }));
    return emptyOffers();
  }
  const projected = projectOffersSnapshot(snapshot);
  const hasAny = projected.free.length > 0 || projected.steam.length > 0 || projected.steamLows.length > 0
    || (projected.regions?.en.free.length ?? 0) > 0
    || (projected.regions?.en.steam.length ?? 0) > 0
    || (projected.regions?.en.steamLows.length ?? 0) > 0;
  if (!hasAny) return projected;
  const { attachOfferSlugs } = await import("./games.ts");
  return attachOfferSlugs(projected);
}

/** Lock and update the snapshot in the same transaction as its durable write. */
export async function updateOffers(update: (current: OffersSnapshot) => OffersSnapshot): Promise<OffersSnapshot> {
  return sql.begin(async (tx) => {
    let [row] = await tx<{ value: unknown }[]>`SELECT value FROM settings WHERE key = 'offers.snapshot' FOR UPDATE`;
    if (!row) {
      // Ensure the lock row exists before reading/modifying so concurrent writers serialize even on cold start.
      await tx`INSERT INTO settings (key, value) VALUES ('offers.snapshot', ${tx.json(emptySnapshot() as never)}) ON CONFLICT (key) DO NOTHING`;
      [row] = await tx<{ value: unknown }[]>`SELECT value FROM settings WHERE key = 'offers.snapshot' FOR UPDATE`;
    }
    const current = row ? storedSnapshot(row.value) : emptySnapshot();
    const next = normalizeSnapshot(update(current));
    await tx`INSERT INTO settings (key, value) VALUES ('offers.snapshot', ${tx.json(next as never)})
             ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
    return next;
  }) as Promise<OffersSnapshot>;
}

export async function saveOffers(snapshot: OffersSnapshot): Promise<void> {
  await updateOffers(() => snapshot);
}
