// Images of a newly selected item, prepared as it is selected: every rendition its card and its
// page ask the image proxy for is fetched and resized once (a first reader otherwise waits seconds
// for the source site), animations are re-encoded, AVIF variants are made while the original is at
// hand, and the share image is rendered before the content push makes chat apps fetch it.
import type { ReportKind } from "@aihot/contracts/site";
import { AVIF_MODE_SUFFIX } from "@aihot/contracts/site";
import { convertAnimated, convertAvif, produceImage } from "./images.ts";
import { AVIF_MODES } from "./renditions.ts";
import { loadItemDetail } from "../publication/detail.ts";
import { toFeedItemSummary } from "../publication/items.ts";
import { loadItemOgCard } from "../publication/og.ts";
import { loadReport } from "../publication/reports.ts";
import { loadOffers } from "../publication/offers.ts";
import { loadRankings } from "../publication/rankings.ts";
import { loadPicks } from "../publication/picks.ts";
import { latestHotRanking, rankingExtras, rankingImages } from "../publication/hot.ts";
import { renderOg } from "./og.ts";
import { logError } from "../lib/log-error.ts";
import { ensureCardImage } from "../content/card-image.ts";

export type MediaSurface = "offers" | "rankings" | "picks" | "hot";

export interface PrepareMediaResult {
  renditions: number;
  failed: number;
  animatedSaved: number;
  avifSaved: number;
}

const EMPTY_RESULT: PrepareMediaResult = { renditions: 0, failed: 0, animatedSaved: 0, avifSaved: 0 };

/** The (source, mode) pairs the proxy URLs in these public answers point at. AVIF variants are made from their rendition. */
export function proxiedRenditions(answers: unknown[]): Array<{ url: string; mode: string }> {
  const text = JSON.stringify(answers).replaceAll("&amp;", "&").replaceAll("\\u0026", "&");
  const seen = new Map<string, { url: string; mode: string }>();
  for (const m of text.matchAll(/\/api\/img-proxy\?u=([^&"\s\\]+)&mode=([a-z0-9-]+)/g)) {
    if (m[2]!.endsWith(AVIF_MODE_SUFFIX)) continue;
    const url = decodeURIComponent(m[1]!);
    seen.set(`${m[2]}|${url}`, { url, mode: m[2]! });
  }
  return [...seen.values()];
}

async function prepareRenditions(renditions: Array<{ url: string; mode: string }>, concurrency = 2): Promise<PrepareMediaResult> {
  const unique = new Map<string, { url: string; mode: string }>();
  for (const r of renditions) unique.set(`${r.mode}|${r.url}`, r);
  const byUrl = new Map<string, string[]>();
  for (const { url, mode } of unique.values()) {
    const modes = byUrl.get(url);
    if (modes) modes.push(mode);
    else byUrl.set(url, [mode]);
  }
  const groups = [...byUrl.entries()];
  let failed = 0;
  let animatedSaved = 0;
  let avifSaved = 0;
  let next = 0;
  const run = async () => {
    while (next < groups.length) {
      const [url, modes] = groups[next++]!;
      const produced = await Promise.all(modes.map(async (mode) => {
        try {
          return { mode, image: await produceImage(url, mode) };
        } catch {
          // The request path tries again (and answers 502) if the source is still unavailable.
          failed += 1;
          return null;
        }
      }));
      for (const item of produced) {
        if (!item) continue;
        try {
          if (item.image.type === "image/gif") animatedSaved += await convertAnimated(url, item.mode);
          if ((AVIF_MODES as readonly string[]).includes(item.mode)) avifSaved += await convertAvif(url, item.mode);
        } catch {
          failed += 1;
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, groups.length) }, run));
  return { renditions: unique.size, failed, animatedSaved, avifSaved };
}

export async function prepareArticleMedia(articleId: string): Promise<PrepareMediaResult> {
  if (process.env.COLLECT_ENABLED !== "true") return { ...EMPTY_RESULT };
  // The representative card image first: what the detail below reads includes it, so its renditions
  // are prepared in the same run (content/card-image.ts).
  await ensureCardImage(articleId);
  const [zh, original] = await Promise.all([loadItemDetail(articleId), loadItemDetail(articleId, "original")]);
  if (zh.kind !== "found" || original.kind !== "found") return { ...EMPTY_RESULT };
  return prepareRenditions(proxiedRenditions([toFeedItemSummary(zh.row), zh.item, original.item]));
}

export async function prepareReportMedia(kind: ReportKind, key: string): Promise<PrepareMediaResult> {
  if (process.env.COLLECT_ENABLED !== "true") return { ...EMPTY_RESULT };
  const report = await loadReport(kind, key);
  if (!report) return { ...EMPTY_RESULT };
  const entries = report.sections.flatMap((s) => s.items).filter((item) => item.available);
  const renditions = [
    ...(report.cover ? proxiedRenditions([report.cover]) : []),
    ...proxiedRenditions(entries.map((item) => [item.sourceIconUrl, item.sourceIconSrcSet])),
    ...proxiedRenditions(entries.map((item) => item.image)).filter((r) => r.mode === "card" || r.mode === "card-480" || r.mode === "thumb"),
  ];
  return prepareRenditions(renditions);
}

const CARD_480 = new Set(["card", "card-480"]);
const CARD_THUMB = new Set(["card", "card-480", "thumb"]);
const CARD_1200 = new Set(["card", "card-480", "thumb", "image-1200"]);

export async function prepareOffersMedia(): Promise<PrepareMediaResult> {
  if (process.env.COLLECT_ENABLED !== "true") return { ...EMPTY_RESULT };
  const offers = await loadOffers();
  const renditions = [
    ...proxiedRenditions(offers.free.map((item) => item.image)).filter((r) => CARD_1200.has(r.mode)),
    ...proxiedRenditions([
      ...offers.steamLows.map((deal) => deal.image),
      ...offers.steam.map((game) => game.image),
    ]).filter((r) => r.mode === "card"),
  ];
  return prepareRenditions(renditions);
}

export async function prepareRankingsMedia(): Promise<PrepareMediaResult> {
  if (process.env.COLLECT_ENABLED !== "true") return { ...EMPTY_RESULT };
  const rankings = await loadRankings();
  const renditions = proxiedRenditions(rankings.genres.flatMap((g) => g.items.map((item) => item.image)))
    .filter((r) => CARD_480.has(r.mode));
  return prepareRenditions(renditions);
}

export async function preparePicksMedia(): Promise<PrepareMediaResult> {
  if (process.env.COLLECT_ENABLED !== "true") return { ...EMPTY_RESULT };
  const { picks } = loadPicks();
  const card480Targets = picks.flatMap((p) => [
    ...(p.years ?? []).map((y) => y.winnerImage),
    ...(p.items ?? []).map((i) => i.image),
  ]);
  const nomineeTargets = picks.flatMap((p) => (p.years ?? []).flatMap((y) => y.nominees.map((n) => n.image)));
  const renditions = [
    ...proxiedRenditions(card480Targets).filter((r) => CARD_480.has(r.mode)),
    ...proxiedRenditions(nomineeTargets).filter((r) => CARD_THUMB.has(r.mode)),
  ];
  return prepareRenditions(renditions);
}

export async function prepareHotMedia(): Promise<PrepareMediaResult> {
  if (process.env.COLLECT_ENABLED !== "true") return { ...EMPTY_RESULT };
  const ranking = await latestHotRanking();
  if (!ranking || !ranking.entries.length) return { ...EMPTY_RESULT };
  const [extras, images] = await Promise.all([rankingExtras(ranking), rankingImages(ranking)]);
  const renditions: Array<{ url: string; mode: string }> = [];
  for (const entry of ranking.entries) {
    const img = images.get(entry.storyId);
    const participants = extras.participants(entry);
    renditions.push(...proxiedRenditions(participants.map((p) => [p.iconUrl, p.iconSrcSet])));
    const allowed = entry.rank === 1 ? CARD_1200 : entry.rank <= 3 ? CARD_THUMB : CARD_480;
    if (img) renditions.push(...proxiedRenditions([img]).filter((r) => allowed.has(r.mode)));
  }
  return prepareRenditions(renditions);
}

export async function prepareSurfaceMedia(surface: MediaSurface): Promise<PrepareMediaResult> {
  if (surface === "offers") return prepareOffersMedia();
  if (surface === "rankings") return prepareRankingsMedia();
  if (surface === "picks") return preparePicksMedia();
  return prepareHotMedia();
}

/**
 * Renders the current public article card into the shared disk cache before chat apps unfurl the
 * pushed link. No serving process is required. Best effort.
 */
export async function warmShareImage(articleId: string): Promise<boolean> {
  try {
    const card = await loadItemOgCard(articleId);
    if (!card) return false;
    await renderOg(card);
    return true;
  } catch (error) {
    console.warn(JSON.stringify({ level: "warn", msg: "share image preparation failed", articleId, err: logError(error) }));
    return false;
  }
}
