import { enqueue, QUEUES } from "@gamesnews/backend/jobs/queue";
import { logError } from "@gamesnews/backend/lib/log-error";
import { shutdownSignal } from "@gamesnews/backend/lib/shutdown";
import type { Scheduled } from "@gamesnews/backend/modules";
import { importLegacyOffers } from "../publication/offers.ts";
import { primeCatalogMetadata, refreshCatalogMetadata } from "./catalog-metadata.ts";
import { primeOffers, refreshFreeOffers, refreshSteamFreeOffers, refreshSteamPrices, refreshSteamStoreLows } from "./offers.ts";
import { primeRankings, refreshGenreRankings } from "./rankings.ts";
import { primeReleases, refreshReleases } from "./releases.ts";

const collecting = () => process.env.COLLECT_ENABLED === "true";
type Surface = "offers" | "rankings" | "picks" | "releases";

function warm(surface: Surface) {
  return enqueue(QUEUES.prepareMedia, { surface }, { singletonKey: `surface-media:${surface}` });
}

/**
 * A scheduled refresh, stopped by the worker's shutdown: store requests, waits and the snapshot write all
 * check the shared signal, so a stopping worker does not hold its 470-second drain budget on a refresh
 * that cannot finish. The media warm-up is skipped as well (nothing to warm for a paused surface).
 */
async function refresh<T>(surface: Surface, run: (signal: AbortSignal) => Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  const result = await run(signal);
  signal.throwIfAborted();
  await warm(surface);
  return result;
}

/** Every entry checks the worker's shutdown signal before fetching, while waiting and before writing. */
const scheduled = (surface: Surface, run: (signal: AbortSignal) => Promise<unknown>) => () => refresh(surface, run, shutdownSignal.signal);
const scheduledMetadata = (run: (signal: AbortSignal) => Promise<unknown>) => () => {
  shutdownSignal.signal.throwIfAborted();
  return run(shutdownSignal.signal);
};

export const schedules: Scheduled[] = [
  { name: "offers.free", cron: "0 */3 * * *", when: collecting, run: scheduled("offers", (signal) => refreshFreeOffers(signal)) },
  { name: "offers.steam-free", cron: "5 */3 * * *", when: collecting, run: scheduled("offers", (signal) => refreshSteamFreeOffers(signal)) },
  { name: "offers.steam-prices", cron: "10 9 * * *", missed: "once", when: collecting, run: scheduled("offers", (signal) => refreshSteamPrices(signal)) },
  { name: "offers.steam-lows", cron: "40 9 * * *", missed: "once", when: collecting, run: scheduled("offers", (signal) => refreshSteamStoreLows(signal)) },
  { name: "rankings.steam-genres", cron: "25 9 * * *", missed: "once", when: collecting, run: scheduled("rankings", (signal) => refreshGenreRankings({ signal })) },
  { name: "releases.steam-upcoming", cron: "50 9 * * *", missed: "once", when: collecting, run: scheduled("releases", (signal) => refreshReleases(signal)) },
  { name: "catalog.steam-metadata", cron: "55 9 * * *", missed: "once", when: collecting, run: scheduledMetadata((signal) => refreshCatalogMetadata(signal)) },
];

/** Prime the first snapshots alongside normal work so they do not wait until the next cron slot. */
export async function primeGameDiscovery(): Promise<void> {
  // The one-time legacy import belongs to the worker's startup even when collection is off: a reader's
  // page never reads the old file or writes the snapshot.
  await importLegacyOffers().catch((error) => {
    console.error(JSON.stringify({ level: "warn", msg: "legacy offers import failed", err: logError(error) }));
  });
  if (!collecting()) return;
  await Promise.allSettled([
    primeOffers().then(() => warm("offers")).catch((error) => console.error(JSON.stringify({ level: "warn", msg: "prime failed", surface: "offers", err: logError(error) }))),
    primeRankings().then(() => warm("rankings")).catch((error) => console.error(JSON.stringify({ level: "warn", msg: "prime failed", surface: "rankings", err: logError(error) }))),
    primeReleases().then(() => warm("releases")).catch((error) => console.error(JSON.stringify({ level: "warn", msg: "prime failed", surface: "releases", err: logError(error) }))),
    primeCatalogMetadata(shutdownSignal.signal).catch((error) => console.error(JSON.stringify({ level: "warn", msg: "prime failed", surface: "catalog-metadata", err: logError(error) }))),
    warm("picks").catch((error) => console.error(JSON.stringify({ level: "warn", msg: "prime failed", surface: "picks", err: logError(error) }))),
  ]);
}
