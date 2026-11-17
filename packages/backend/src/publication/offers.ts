// Offers are read from a single transactional snapshot in PostgreSQL. The old JSON file is
// imported once; page reads never contact stores or invoke models.
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { OffersResponse, SteamPriceWatch } from "@aihot/contracts/site";
import { config } from "../config.ts";
import { sql } from "../db.ts";
import { imageView } from "./images.ts";

const snapshotPath = () => path.join(config.dataDir, "offers.json");

/** Previous observations are kept separately from the current top-list deals. */
export interface OffersSnapshot extends OffersResponse {
  steamHistory?: SteamPriceWatch[];
}

export function emptyOffers(): OffersResponse {
  return { freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, free: [], steam: [] };
}

function valid(data: unknown): data is OffersResponse {
  if (!data || typeof data !== "object") return false;
  const d = data as Partial<OffersSnapshot>;
  return Array.isArray(d.free) && Array.isArray(d.steam) && (d.steamHistory === undefined || Array.isArray(d.steamHistory));
}

function normalizeSnapshot(snapshot: OffersSnapshot): OffersSnapshot {
  const clean = (games: SteamPriceWatch[]) => games.filter((game) => game.currency === "CNY").map((entry) => {
    const { usdAllTimeLow: _discarded, ...game } = entry as SteamPriceWatch & { usdAllTimeLow?: unknown };
    return game;
  });
  const steam = clean(snapshot.steam);
  const steamHistory = snapshot.steamHistory ? clean(snapshot.steamHistory) : undefined;
  const removedAllPrices = snapshot.steam.length + (snapshot.steamHistory?.length ?? 0) > 0
    && steam.length + (steamHistory?.length ?? 0) === 0;
  return { ...snapshot, steam, ...(steamHistory ? { steamHistory } : {}),
    priceSince: removedAllPrices ? null : snapshot.priceSince,
    // Retired free-license guesses and aggregator rows never established permanent ownership.
    free: snapshot.free.filter((offer) => offer.store !== "steam"
      && (!offer.sourceNote || (offer.kind !== undefined && offer.kind !== "keep"))),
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

export async function loadOffers(): Promise<OffersResponse> {
  const snapshot = await loadOffersSnapshot();
  const { steamHistory: _history, ...publicSnapshot } = snapshot;
  // The public page shows deals, not full-price games.
  return {
    ...publicSnapshot,
    free: snapshot.free.filter((game) => game.store !== "steam" && (!game.endsAt || Date.parse(game.endsAt) > Date.now()))
      .map((game) => ({ ...game, kind: game.kind ?? ("keep" as const), image: imageView(game.image, game.url) })),
    steam: snapshot.steam.filter((game) => game.discountPercent > 0).map((game) => ({ ...game, image: imageView(game.image, game.url) })),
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
