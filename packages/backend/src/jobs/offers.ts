// 喜加一的两个定时任务：Epic 免费领取（每 3 小时）和 Steam 热门游戏价格（每日）。
// 只访问商店公开接口，不调用模型；失败时保留上一份快照，由 job_runs 记录。
import type { FreeOffer, OffersResponse, SteamPriceWatch } from "@aihot/contracts/site";
import { beijingDate } from "@aihot/contracts/time";
import { OFFERS } from "@aihot/industry/offers";
import { isNonArticleImage } from "../lib/image-url.ts";
import { loadOffersSnapshot, saveOffers, type OffersSnapshot } from "../publication/offers.ts";

const timeout = 20_000;
const DAY = 86_400_000;

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, headers: { "user-agent": OFFERS.userAgent, accept: "application/json", ...(init?.headers ?? {}) }, signal: AbortSignal.timeout(timeout) });
  if (!response.ok) throw new Error(`${new URL(url).host}: HTTP ${response.status}`);
  return await response.json() as T;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Epic's own storefront list: current and upcoming free promotions, no key needed. */
interface EpicWindow {
  startDate?: string;
  endDate?: string;
  discountSetting?: { discountType?: string; discountPercentage?: number };
}

interface EpicElement {
  title?: string;
  productSlug?: string | null;
  urlSlug?: string | null;
  catalogNs?: { mappings?: Array<{ pageSlug?: string; pageType?: string }> };
  keyImages?: Array<{ type?: string; url?: string; width?: number; height?: number }>;
  price?: { totalPrice?: { originalPrice?: number; discountPrice?: number; currencyCode?: string } | null } | null;
  promotions?: {
    promotionalOffers?: Array<{ promotionalOffers?: EpicWindow[] }>;
    upcomingPromotionalOffers?: Array<{ promotionalOffers?: EpicWindow[] }>;
  } | null;
}

export async function refreshFreeOffers(): Promise<OffersResponse> {
  const data = await getJson<{ data?: { Catalog?: { searchStore?: { elements?: EpicElement[] } } } }>(OFFERS.epicFreeGames);
  const elements = data.data?.Catalog?.searchStore?.elements ?? [];
  const now = Date.now();
  const offers: FreeOffer[] = [];
  for (const element of elements) {
    const title = element.title?.trim();
    const price = element.price?.totalPrice;
    if (!title || !price || !price.originalPrice || price.originalPrice <= 0) continue;
    const windows = [
      ...(element.promotions?.promotionalOffers ?? []).flatMap((p) => p.promotionalOffers ?? [])
        .filter((w) => price.discountPrice === 0 && (!w.discountSetting || isFreeWindow(w))),
      ...(element.promotions?.upcomingPromotionalOffers ?? []).flatMap((p) => p.promotionalOffers ?? []).filter(isFreeWindow),
    ].filter((w) => !!w.startDate && !!w.endDate && Number.isFinite(Date.parse(w.startDate))
      && Date.parse(w.endDate) > Math.max(now, Date.parse(w.startDate)));
    // The active window wins; otherwise the soonest upcoming one becomes "即将开始".
    const window = windows.filter((w) => !!w.startDate && Date.parse(w.startDate) <= now)
      .sort((a, b) => Date.parse(b.endDate!) - Date.parse(a.endDate!))[0]
      ?? windows.sort((a, b) => Date.parse(a.startDate ?? a.endDate!) - Date.parse(b.startDate ?? b.endDate!))[0];
    if (!window) continue;
    const startsAt = window.startDate && Number.isFinite(Date.parse(window.startDate)) ? window.startDate : null;
    // Ignore promotions listed but starting far in the future (the store lists the next batch early).
    if (startsLater(startsAt, now)) continue;
    const slug = (element.catalogNs?.mappings?.find((mapping) => mapping.pageType === "productHome")?.pageSlug
      ?? element.productSlug ?? element.urlSlug ?? "").replace(/\/home$/, "");
    if (!/^[a-zA-Z0-9_-]+$/.test(slug)) continue;
    const url = `https://store.epicgames.com/zh-CN/p/${slug}`;
    const cover = ["OfferImageWide", "DieselStoreFrontWide", "OfferImageTall", "DieselStoreFrontTall"]
      .flatMap((type) => (element.keyImages ?? []).filter((image) => image.type === type))
      .find((image) => validImageUrl(image.url) && !isNonArticleImage(image.url, image.width == null ? undefined : String(image.width), image.height == null ? undefined : String(image.height)));
    offers.push({
      store: "epic", storeName: "Epic Games Store", title,
      url,
      image: cover ? { url: cover.url!, width: cover.width ?? null, height: cover.height ?? null, alt: title, sourceUrl: url, type: "game-cover" } : null,
      originalPrice: typeof price.originalPrice === "number" ? price.originalPrice : null,
      currency: price.currencyCode ?? "CNY",
      startsAt, endsAt: window.endDate ?? null,
    });
  }
  const unique = new Map(offers.map((offer) => [`${offer.url}:${offer.startsAt}`, offer]));
  const sorted = [...unique.values()].sort((a, b) => {
    const aStarted = !a.startsAt || Date.parse(a.startsAt) <= Date.now();
    const bStarted = !b.startsAt || Date.parse(b.startsAt) <= Date.now();
    if (aStarted !== bStarted) return aStarted ? -1 : 1;
    return (a.endsAt ? Date.parse(a.endsAt) : Number.MAX_SAFE_INTEGER) - (b.endsAt ? Date.parse(b.endsAt) : Number.MAX_SAFE_INTEGER);
  });
  const previous = await loadOffersSnapshot();
  const next: OffersResponse = { ...previous, free: sorted, freeFetchedAt: new Date().toISOString() };
  await saveOffers(next);
  return next;
}

function startsLater(startsAt: string | null, now: number): boolean {
  return !!startsAt && Date.parse(startsAt) > now + 14 * DAY;
}

function isFreeWindow(window: EpicWindow): boolean {
  // Epic expresses the payable percentage: zero is free, not a zero-percent discount.
  return window.discountSetting?.discountType === "PERCENTAGE" && window.discountSetting.discountPercentage === 0;
}

function validImageUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const url = URL.parse(value);
  return !!url && /^https?:$/.test(url.protocol) && !url.username && !url.password;
}

interface SteamTopResponse {
  response?: { ranks?: Array<{ appid?: number }> };
}

interface SteamAppDetails {
  success?: boolean;
  data?: {
    name?: string;
    header_image?: string;
    price_overview?: { currency?: string; initial?: number; final?: number; discount_percent?: number };
  };
}

export async function refreshSteamPrices(): Promise<OffersResponse> {
  const top = await getJson<SteamTopResponse>(OFFERS.steamTopPlayed);
  const appids = [...new Set((top.response?.ranks ?? []).map((r) => r.appid).filter((id): id is number => typeof id === "number" && id > 0))].slice(0, OFFERS.steamTopLimit);
  if (!appids.length) throw new Error("Steam top-played list was empty");
  const previous = await loadOffersSnapshot();
  const before = new Map([...(previous.steamHistory ?? []), ...previous.steam].map((game) => [game.appid, game]));
  const now = new Date();
  const since = previous.priceSince ?? beijingDate(now);
  const games: SteamPriceWatch[] = [];
  for (const appid of appids) {
    try {
      const details = await getJson<Record<string, SteamAppDetails>>(`${OFFERS.steamAppDetails}?appids=${appid}&cc=cn&l=schinese`);
      const data = details[String(appid)];
      const price = data?.data?.price_overview;
      const title = data?.data?.name?.trim();
      // Free-to-play games have no price overview; they are not a discount.
      if (!data?.success || !title || !price || typeof price.final !== "number" || typeof price.initial !== "number" || price.initial <= 0) continue;
      const old = before.get(appid);
      const isNewLow = !!old && price.final < old.trackedLow;
      games.push({
        appid, title,
        url: `https://store.steampowered.com/app/${appid}/`,
        image: validImageUrl(data.data?.header_image) ? { url: data.data.header_image, width: null, height: null, alt: title, sourceUrl: `https://store.steampowered.com/app/${appid}/`, type: "game-cover" } : null,
        currency: price.currency ?? "CNY",
        normalPrice: price.initial,
        finalPrice: price.final,
        discountPercent: typeof price.discount_percent === "number" ? price.discount_percent : Math.max(0, Math.round((1 - price.final / price.initial) * 100)),
        trackedLow: isNewLow ? price.final : old?.trackedLow ?? price.final,
        trackedLowAt: isNewLow ? now.toISOString() : old?.trackedLowAt ?? now.toISOString(),
        isNewLow,
      });
    } catch {
      // One app failing (removed, region-locked) must not lose the rest.
    }
    await sleep(OFFERS.steamPauseMs);
  }
  if (!games.length) throw new Error("Steam price watch read no prices");
  // Biggest discount first; the price watch is for spotting a deal, not a ranking.
  games.sort((a, b) => b.discountPercent - a.discountPercent || a.finalPrice - b.finalPrice);
  for (const game of games) before.set(game.appid, game);
  const next: OffersSnapshot = { ...previous, steam: games, steamHistory: [...before.values()], priceSince: since, pricesFetchedAt: new Date().toISOString() };
  await saveOffers(next);
  return next;
}

/** On startup: fill a missing snapshot without waiting for the next schedule. */
export async function primeOffers(): Promise<void> {
  const current = await loadOffersSnapshot();
  if (!current.freeFetchedAt) await refreshFreeOffers().catch((error) => console.error("[offers] free", error));
  if (!current.pricesFetchedAt) await refreshSteamPrices().catch((error) => console.error("[offers] prices", error));
}
