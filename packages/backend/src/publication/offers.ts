// 喜加一：免费领取与 Steam 价格跟踪。读取层读 worker 写下的快照 JSON（shared data volume），
// 页面不访问商店接口，采集失败时仍是上一份数据。
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { OffersResponse } from "@aihot/contracts/site";
import { config } from "../config.ts";

const snapshotPath = () => path.join(config.dataDir, "offers.json");

export function emptyOffers(): OffersResponse {
  return { freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, free: [], steam: [] };
}

function valid(data: unknown): data is OffersResponse {
  if (!data || typeof data !== "object") return false;
  const d = data as Partial<OffersResponse>;
  return Array.isArray(d.free) && Array.isArray(d.steam);
}

export async function loadOffers(): Promise<OffersResponse> {
  try {
    const parsed: unknown = JSON.parse(await readFile(snapshotPath(), "utf8"));
    if (!valid(parsed)) return emptyOffers();
    // The price page is for deals: a game at its normal price is not a low, and "0% off" is noise.
    return { ...parsed, steam: parsed.steam.filter((game) => game.discountPercent > 0) };
  } catch {
    return emptyOffers();
  }
}

/** Write the whole snapshot, then swap it in: a reader never sees half a file. */
export async function saveOffers(snapshot: OffersResponse): Promise<void> {
  const file = snapshotPath();
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(snapshot), "utf8");
  await rename(temporary, file);
}
