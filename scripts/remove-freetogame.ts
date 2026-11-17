// One-off removal of the retired directory from the durable snapshot only.
// Defaults to dry-run. Run after deploying the collector removal; back up first.
import { sql, closeDb } from "@aihot/backend/db";
import { withoutFreeToGame, type OffersSnapshot } from "@aihot/backend/publication/offers";

try {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== "--apply") || args.length > 1) throw new Error("Usage: node scripts/remove-freetogame.ts [--apply]");
  const apply = args.includes("--apply");
  const result = await sql.begin(async tx => {
    const [row] = await tx<{ value: OffersSnapshot }[]>`SELECT value FROM settings WHERE key = 'offers.snapshot' FOR UPDATE`;
    if (!row) return { mode: apply ? "apply" : "dry-run", found: false, removedOffers: 0, removedSources: 0 };
    const current = row.value;
    if (!current || !Array.isArray(current.free) || !Array.isArray(current.steam)
      || (current.freeSources !== undefined && !Array.isArray(current.freeSources))) throw new Error("Invalid offers snapshot; no changes made");
    // Do not use updateOffers: its general normalization also changes unrelated legacy prices.
    const next = withoutFreeToGame(current);
    const removedOffers = current.free.length - next.free.length;
    const removedSources = (current.freeSources?.length ?? 0) - (next.freeSources?.length ?? 0);
    if (apply && (removedOffers || removedSources)) {
      await tx`UPDATE settings SET value = ${tx.json(next as never)}, updated_at = now() WHERE key = 'offers.snapshot'`;
      const [stored] = await tx<{ value: OffersSnapshot }[]>`SELECT value FROM settings WHERE key = 'offers.snapshot'`;
      if (stored.value.free.some(offer => String(offer.sourceId) === "freetogame")
        || stored.value.freeSources?.some(source => String(source.id) === "freetogame")) throw new Error("FreeToGame cleanup verification failed");
    }
    return { mode: apply ? "apply" : "dry-run", found: true, removedOffers, removedSources,
      remainingOffers: next.free.length, remainingSources: next.freeSources?.length ?? 0 };
  });
  console.log(JSON.stringify(result));
} finally {
  await closeDb();
}
