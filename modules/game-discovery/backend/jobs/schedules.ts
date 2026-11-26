import { enqueue, QUEUES } from "@aihot/backend/jobs/queue";
import { logError } from "@aihot/backend/lib/log-error";
import type { Scheduled } from "@aihot/backend/modules";
import { primeOffers, refreshFreeOffers, refreshSteamFreeOffers, refreshSteamPrices, refreshSteamStoreLows } from "./offers.ts";
import { primeRankings, refreshGenreRankings } from "./rankings.ts";

const collecting = () => process.env.COLLECT_ENABLED === "true";
type Surface = "offers" | "rankings" | "picks";

function warm(surface: Surface) {
  return enqueue(QUEUES.prepareMedia, { surface }, { singletonKey: `surface-media:${surface}` });
}

async function refresh<T>(surface: Surface, run: () => Promise<T>): Promise<T> {
  const result = await run();
  await warm(surface);
  return result;
}

export const schedules: Scheduled[] = [
  { name: "offers.free", cron: "0 */3 * * *", when: collecting, run: () => refresh("offers", refreshFreeOffers) },
  { name: "offers.steam-free", cron: "5 */3 * * *", when: collecting, run: () => refresh("offers", refreshSteamFreeOffers) },
  { name: "offers.steam-prices", cron: "10 9 * * *", missed: "once", when: collecting, run: () => refresh("offers", refreshSteamPrices) },
  { name: "offers.steam-lows", cron: "40 9 * * *", missed: "once", when: collecting, run: () => refresh("offers", refreshSteamStoreLows) },
  { name: "rankings.steam-genres", cron: "25 9 * * *", missed: "once", when: collecting, run: () => refresh("rankings", refreshGenreRankings) },
];

/** Prime the first snapshots alongside normal work so they do not wait until the next cron slot. */
export async function primeGameDiscovery(): Promise<void> {
  if (!collecting()) return;
  await Promise.allSettled([
    primeOffers().then(() => warm("offers")).catch((error) => console.error(JSON.stringify({ level: "warn", msg: "prime failed", surface: "offers", err: logError(error) }))),
    primeRankings().then(() => warm("rankings")).catch((error) => console.error(JSON.stringify({ level: "warn", msg: "prime failed", surface: "rankings", err: logError(error) }))),
    warm("picks").catch((error) => console.error(JSON.stringify({ level: "warn", msg: "prime failed", surface: "picks", err: logError(error) }))),
  ]);
}
