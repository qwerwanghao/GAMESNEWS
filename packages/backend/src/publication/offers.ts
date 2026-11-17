// 喜加一：免费领取与 Steam 价格跟踪。读取层读 worker 写下的快照 JSON（shared data volume），
// 页面不访问商店接口，采集失败时仍是上一份数据。
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { OffersResponse, SteamPriceWatch } from "@aihot/contracts/site";
import { config } from "../config.ts";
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
  const d = data as Partial<OffersResponse>;
  return Array.isArray(d.free) && Array.isArray(d.steam);
}

/** The worker needs the complete snapshot, including undiscounted prices. */
export async function loadOffersSnapshot(): Promise<OffersSnapshot> {
  try {
    const parsed: unknown = JSON.parse(await readFile(snapshotPath(), "utf8"));
    if (!valid(parsed)) return emptyOffers();
    return parsed;
  } catch {
    return emptyOffers();
  }
}

export async function loadOffers(): Promise<OffersResponse> {
  const snapshot = await loadOffersSnapshot();
  const { steamHistory: _history, ...publicSnapshot } = snapshot;
  // The public page shows deals, not full-price games.
  return {
    ...publicSnapshot,
    free: snapshot.free.filter((game) => !game.endsAt || Date.parse(game.endsAt) > Date.now())
      .map((game) => ({ ...game, kind: game.kind ?? ("keep" as const), image: imageView(game.image, game.url) })),
    steam: snapshot.steam.filter((game) => game.discountPercent > 0).map((game) => ({ ...game, image: imageView(game.image, game.url) })),
  };
}

/** Write the whole snapshot, then swap it in: a reader never sees half a file. */
export async function saveOffers(snapshot: OffersSnapshot): Promise<void> {
  const file = snapshotPath();
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(snapshot), "utf8");
  await rename(temporary, file);
}
