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

/** Active offers first by deadline, then upcoming by start time — one order for every refresh. */
function sortFreeOffers(offers: FreeOffer[]): FreeOffer[] {
  return [...offers].sort((a, b) => {
    const aStarted = !a.startsAt || Date.parse(a.startsAt) <= Date.now();
    const bStarted = !b.startsAt || Date.parse(b.startsAt) <= Date.now();
    if (aStarted !== bStarted) return aStarted ? -1 : 1;
    return (a.endsAt ? Date.parse(a.endsAt) : Number.MAX_SAFE_INTEGER) - (b.endsAt ? Date.parse(b.endsAt) : Number.MAX_SAFE_INTEGER);
  });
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
  const previous = await loadOffersSnapshot();
  // Stores other than Epic are owned by refreshMoreFreeOffers; an Epic refresh never drops them.
  const others = previous.free.filter((offer) => offer.store !== "epic");
  const next: OffersResponse = { ...previous, free: sortFreeOffers([...unique.values(), ...others]), freeFetchedAt: new Date().toISOString() };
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
    is_free?: boolean;
    package_groups?: Array<{ subs?: Array<{ is_free_license?: boolean }> }>;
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

interface CheapSharkMatch { gameID?: string | number; steamAppID?: string }

interface CheapSharkDetail { cheapestPriceEver?: { price?: string | number; date?: number } }

/**
 * Annotates the price watch with CheapShark's cross-store all-time low in USD, matched by Steam appid.
 * A clean miss is recorded as null; a failed lookup leaves the entry untouched, so price data is never lost.
 * The USD figure is a separate scale from the site's CNY tracking low; the page shows both, unconverted.
 */
export async function refreshAllTimeLows(): Promise<OffersResponse> {
  const previous = await loadOffersSnapshot();
  const steam: SteamPriceWatch[] = [];
  for (const game of previous.steam) {
    try {
      const matches = await getJson<CheapSharkMatch[]>(`${OFFERS.cheapsharkGames}?steamAppID=${game.appid}&limit=1`);
      const id = matches[0]?.gameID;
      let low: SteamPriceWatch["usdAllTimeLow"] = null;
      if (id !== undefined && id !== "") {
        const detail = await getJson<CheapSharkDetail>(`${OFFERS.cheapsharkGames}?id=${id}`);
        const cents = Math.round(Number(detail.cheapestPriceEver?.price) * 100);
        if (Number.isFinite(cents) && cents > 0) {
          const seconds = detail.cheapestPriceEver?.date;
          low = { price: cents, at: seconds && seconds > 0 ? new Date(seconds * 1000).toISOString() : null };
        }
      }
      steam.push({ ...game, usdAllTimeLow: low });
    } catch {
      // One lookup failing must not lose the price data it annotates.
      steam.push(game);
    }
    await sleep(OFFERS.cheapsharkPauseMs);
  }
  const next: OffersSnapshot = { ...previous, steam };
  await saveOffers(next);
  return next;
}

/** Platforms that already have an official feed here; aggregator entries touching them are duplicates. */
const OFFICIAL_FREE_PLATFORMS = new Set(["pc", "steam", "epic-games-store"]);

const STORE_BY_PLATFORM: Record<string, { store: FreeOffer["store"]; name: string }> = {
  "ps4": { store: "playstation", name: "PlayStation" },
  "ps5": { store: "playstation", name: "PlayStation" },
  "ps-vr": { store: "playstation", name: "PlayStation" },
  "xbox-one": { store: "xbox", name: "Xbox" },
  "xbox-series-x": { store: "xbox", name: "Xbox" },
  "xbox-series-s": { store: "xbox", name: "Xbox" },
  "switch": { store: "nintendo", name: "Nintendo Switch" },
  "android": { store: "mobile", name: "Android / iOS" },
  "ios": { store: "mobile", name: "Android / iOS" },
  "itch.io": { store: "itch", name: "itch.io" },
  "gog": { store: "gog", name: "GOG" },
};

function parseSteamFreeAppids(html: string): number[] {
  const appids: number[] = [];
  for (const segment of html.split(/data-ds-appid="/).slice(1)) {
    const appid = Number(segment.slice(0, segment.indexOf('"')));
    if (appid > 0 && !appids.includes(appid)) appids.push(appid);
  }
  return appids.slice(0, OFFERS.steamFreeLimit);
}

/** Steam's own storefront search lists 100%-off specials; appdetails tells a limited free license from a permanently free game. */
async function collectSteamFree(): Promise<FreeOffer[]> {
  const search = await getJson<{ success?: number; results_html?: string }>(
    `${OFFERS.steamFreeSearch}?query&start=0&count=50&dynamic_data=&sort_by=&sort_order=0&specials=1&maxprice=free&infinite=1&cc=cn&l=schinese`);
  const collected: FreeOffer[] = [];
  for (const appid of parseSteamFreeAppids(search.results_html ?? "")) {
    try {
      const details = await getJson<Record<string, SteamAppDetails>>(`${OFFERS.steamAppDetails}?appids=${appid}&cc=cn&l=schinese`);
      const entry = details[String(appid)];
      const data = entry?.data;
      // A giveaway is a paid game handing out free licenses; free-to-play and demos are not promos.
      if (!entry?.success || !data?.name?.trim() || data.is_free) continue;
      const limitedFree = (data.package_groups ?? []).some((group) => (group.subs ?? []).some((sub) => sub.is_free_license));
      if (!limitedFree) continue;
      const title = data.name.trim();
      const url = `https://store.steampowered.com/app/${appid}/`;
      collected.push({
        store: "steam", storeName: "Steam", title, url,
        image: validImageUrl(data.header_image) ? { url: data.header_image, width: null, height: null, alt: title, sourceUrl: url, type: "game-cover" } : null,
        originalPrice: typeof data.price_overview?.initial === "number" ? data.price_overview.initial : null,
        currency: data.price_overview?.currency ?? "CNY",
        // Steam's public interfaces expose no promotion deadline; the store page stays authoritative.
        startsAt: null, endsAt: null, kind: "keep", sourceNote: null,
      });
    } catch {
      // One app failing (removed, region-locked) must not lose the rest.
    }
    await sleep(OFFERS.steamPauseMs);
  }
  return collected;
}

interface GamerPowerItem {
  title?: string;
  worth?: string;
  image?: string;
  open_giveaway_url?: string;
  gamerpower_url?: string;
  platforms?: string;
  type?: string;
  end_date?: string;
  status?: string;
  open_gift?: boolean;
}

/** GamerPower's dates are UTC with a space separator ("2099-01-15 16:00:00"); anything else parses to null. */
function gamerPowerEndsAt(value: string | undefined): string | null {
  if (!value) return null;
  const parsed = Date.parse(`${value.replace(" ", "T")}Z`);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function gamerPowerWorth(worth: string | undefined): { originalPrice: number | null; kind: "keep" | "f2p" } {
  const match = /^\$?([\d,]+(?:\.\d+)?)$/.exec((worth ?? "").trim());
  if (!match) return { originalPrice: null, kind: "f2p" };
  return { originalPrice: Math.round(Number(match[1].replace(/,/g, "")) * 100), kind: "keep" };
}

/** The aggregator covers the platforms without an official feed here (GOG, consoles, mobile, itch.io); its PC-store rows duplicate Epic/Steam. */
async function collectGamerPower(): Promise<FreeOffer[]> {
  const items = await getJson<GamerPowerItem[]>(OFFERS.gamerPowerGiveaways);
  const collected: FreeOffer[] = [];
  for (const item of items) {
    const title = item.title?.trim();
    const platforms = (item.platforms ?? "").split(",").map((platform) => platform.trim()).filter(Boolean);
    if (!title || item.status !== "Active" || item.open_gift === false) continue;
    if (item.type !== "Game" && item.type !== "Beta") continue; // Loot, keys and DLC are not free games.
    if (platforms.some((platform) => OFFICIAL_FREE_PLATFORMS.has(platform))) continue;
    const url = validImageUrl(item.open_giveaway_url) ? item.open_giveaway_url!
      : validImageUrl(item.gamerpower_url) ? item.gamerpower_url! : null;
    if (!url || collected.some((offer) => offer.url === url)) continue;
    const store = platforms.map((platform) => STORE_BY_PLATFORM[platform]).find(Boolean);
    const perk = platforms.includes("amazon-prime");
    const worth = gamerPowerWorth(item.worth);
    collected.push({
      store: perk ? "other" : store?.store ?? "other",
      storeName: perk ? "Prime Gaming" : store?.name ?? "社区聚合",
      title, url,
      image: validImageUrl(item.image) ? { url: item.image, width: null, height: null, alt: title, sourceUrl: item.gamerpower_url ?? url, type: "game-cover" } : null,
      originalPrice: worth.originalPrice,
      currency: "USD",
      startsAt: null, endsAt: gamerPowerEndsAt(item.end_date),
      kind: item.type === "Beta" ? "trial" : perk ? "perk" : worth.kind,
      sourceNote: "GamerPower（社区聚合）",
    });
  }
  return collected;
}

/**
 * Fills the stores Epic's official feed does not cover. Epic entries pass through untouched;
 * every other store is replaced by this run, so promotions that ended disappear instead of going stale.
 */
export async function refreshMoreFreeOffers(): Promise<OffersResponse> {
  const previous = await loadOffersSnapshot();
  const epic = previous.free.filter((offer) => offer.store === "epic");
  const collected: FreeOffer[] = [];
  for (const collect of [collectSteamFree, collectGamerPower]) {
    try {
      collected.push(...await collect());
    } catch (error) {
      console.error("[offers] more-free", error);
    }
  }
  const next: OffersSnapshot = { ...previous, free: sortFreeOffers([...epic, ...collected]), freeFetchedAt: new Date().toISOString() };
  await saveOffers(next);
  return next;
}
