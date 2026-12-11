// One-off removal of retired free-claim sources from the durable snapshot only.
// Defaults to dry-run. Run after deploying the collector removal; back up first.
import { closeDb, sql } from "@gamesnews/backend/db";
import { verifiedSteamFreeOffer, withoutRetiredFreeSources, type OffersSnapshot } from "@gamesnews/game-discovery/backend/publication/offers";

const RETIRED = ["freetogame", "gamerpower", "playstation-plus"] as const;

try {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--apply") || args.length > 1) throw new Error("Usage: node scripts/retire-offer-sources.ts [--apply]");
  const apply = args.includes("--apply");
  const result = await sql.begin(async (tx) => {
    const [row] = await tx<{ value: OffersSnapshot }[]>`SELECT value FROM settings WHERE key = 'offers.snapshot' FOR UPDATE`;
    if (!row) return { mode: apply ? "apply" : "dry-run", found: false, removedOffers: 0, removedSources: 0, bySource: {} };
    const current = row.value;
    if (!current || !Array.isArray(current.free) || !Array.isArray(current.steam)
      || (current.freeSources !== undefined && !Array.isArray(current.freeSources))) throw new Error("Invalid offers snapshot; no changes made");
    const bySource: Record<string, { offers: number; sources: number }> = {};
    for (const source of RETIRED) bySource[source] = { offers: 0, sources: 0 };
    for (const offer of current.free) {
      const source = String(offer.sourceId ?? "");
      if ((RETIRED as readonly string[]).includes(source)) bySource[source]!.offers++;
      else if (offer.store !== "epic" && !verifiedSteamFreeOffer(offer)) {
        bySource.legacy ??= { offers: 0, sources: 0 };
        bySource.legacy.offers++;
      }
    }
    for (const source of current.freeSources ?? []) {
      const id = String(source.id);
      if ((RETIRED as readonly string[]).includes(id)) bySource[id]!.sources++;
      else if (id !== "epic" && id !== "steam") {
        bySource.legacy ??= { offers: 0, sources: 0 };
        bySource.legacy.sources++;
      }
    }
    const next = withoutRetiredFreeSources(current);
    const removedOffers = current.free.length - next.free.length;
    const removedSources = (current.freeSources?.length ?? 0) - (next.freeSources?.length ?? 0);
    const steamUnchanged = JSON.stringify({
      steam: current.steam, steamHistory: current.steamHistory, priceSince: current.priceSince,
      pricesFetchedAt: current.pricesFetchedAt, steamLows: current.steamLows, lowsFetchedAt: current.lowsFetchedAt,
    }) === JSON.stringify({
      steam: next.steam, steamHistory: next.steamHistory, priceSince: next.priceSince,
      pricesFetchedAt: next.pricesFetchedAt, steamLows: next.steamLows, lowsFetchedAt: next.lowsFetchedAt,
    });
    if (!steamUnchanged) throw new Error("Steam state changed during cleanup; no changes made");
    if (apply && (removedOffers || removedSources)) {
      await tx`UPDATE settings SET value = ${tx.json(next as never)}, updated_at = now() WHERE key = 'offers.snapshot'`;
      const [stored] = await tx<{ value: OffersSnapshot }[]>`SELECT value FROM settings WHERE key = 'offers.snapshot'`;
      if (stored.value.free.some((offer) => (RETIRED as readonly string[]).includes(String(offer.sourceId)))
        || stored.value.freeSources?.some((source) => (RETIRED as readonly string[]).includes(String(source.id)))
        || stored.value.free.some((offer) => offer.store !== "epic" && !verifiedSteamFreeOffer(offer))) throw new Error("Retired-source cleanup verification failed");
    }
    return {
      mode: apply ? "apply" : "dry-run", found: true, removedOffers, removedSources, bySource,
      remainingOffers: next.free.length, remainingSources: next.freeSources?.length ?? 0, steamUnchanged,
    };
  });
  console.log(JSON.stringify(result));
} finally {
  await closeDb();
}
