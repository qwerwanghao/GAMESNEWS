import { prepareRenditions, proxiedRenditions, type PrepareMediaResult } from "@gamesnews/backend/media/prepare";
import { loadOffers } from "./publication/offers.ts";
import { loadPicks } from "./publication/picks.ts";
import { loadRankings } from "./publication/rankings.ts";
import { loadReleasesSnapshot, projectReleasesSnapshot } from "./publication/releases.ts";

const EMPTY_RESULT: PrepareMediaResult = { renditions: 0, failed: 0, animatedSaved: 0, avifSaved: 0 };

const CARD_1200 = new Set(["card", "card-480", "thumb", "image-1200"]);

export async function prepareOffersMedia(): Promise<PrepareMediaResult> {
  if (process.env.COLLECT_ENABLED !== "true") return { ...EMPTY_RESULT };
  const offers = await loadOffers();
  const en = offers.regions?.en;
  const renditions = [
    ...proxiedRenditions([...offers.free, ...(en?.free ?? [])].map((item) => item.image)).filter((r) => CARD_1200.has(r.mode)),
    ...proxiedRenditions([
      ...offers.steamLows.map((deal) => deal.image),
      ...offers.steam.map((game) => game.image),
      ...(en?.steamLows ?? []).map((deal) => deal.image),
      ...(en?.steam ?? []).map((game) => game.image),
    ]).filter((r) => CARD_1200.has(r.mode)),
  ];
  return prepareRenditions(renditions);
}

export async function prepareRankingsMedia(): Promise<PrepareMediaResult> {
  if (process.env.COLLECT_ENABLED !== "true") return { ...EMPTY_RESULT };
  const rankings = await loadRankings();
  const renditions = proxiedRenditions(rankings.genres.flatMap((g) => [...g.items, ...(g.itemsEn ?? [])].map((item) => item.image)))
    .filter((r) => CARD_1200.has(r.mode));
  return prepareRenditions(renditions);
}

export async function preparePicksMedia(): Promise<PrepareMediaResult> {
  if (process.env.COLLECT_ENABLED !== "true") return { ...EMPTY_RESULT };
  const { picks } = loadPicks();
  const targets = picks.flatMap((p) => [
    ...(p.years ?? []).map((y) => y.winnerImage),
    ...(p.items ?? []).map((i) => i.image),
    ...(p.years ?? []).flatMap((y) => y.nominees.map((n) => n.image)),
  ]);
  return prepareRenditions(proxiedRenditions(targets).filter((r) => CARD_1200.has(r.mode)));
}

export async function prepareReleasesMedia(): Promise<PrepareMediaResult> {
  if (process.env.COLLECT_ENABLED !== "true") return { ...EMPTY_RESULT };
  const snapshot = await loadReleasesSnapshot();
  const releases = projectReleasesSnapshot(snapshot);
  const renditions = proxiedRenditions(releases.items.map((item) => item.image)).filter((r) => CARD_1200.has(r.mode));
  return prepareRenditions(renditions);
}
