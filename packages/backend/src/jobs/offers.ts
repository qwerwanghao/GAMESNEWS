// 喜加一的两个定时任务：Epic 免费领取（每 3 小时）和 Steam 热门游戏价格（每日）。
// 只访问商店公开接口，不调用模型；失败时保留上一份快照，由 job_runs 记录。
import type { FreeOffer, OffersResponse, SteamPriceWatch } from "@aihot/contracts/site";
import { beijingDate } from "@aihot/contracts/time";
import { OFFERS } from "@aihot/industry/offers";
import { isNonArticleImage } from "../lib/image-url.ts";
import { loadOffersSnapshot, updateOffers } from "../publication/offers.ts";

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
  const elements = data.data?.Catalog?.searchStore?.elements;
  if (!Array.isArray(elements)) throw new Error("Epic free games response is invalid");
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
  return updateOffers((previous) => ({ ...previous,
    free: sortFreeOffers([...unique.values(), ...previous.free.filter((offer) => offer.store !== "epic")]),
    freeFetchedAt: new Date().toISOString() }));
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
  const before = new Map([...(previous.steamHistory ?? []), ...previous.steam].filter((game) => game.currency === "CNY").map((game) => [game.appid, game]));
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
      if (!data?.success || !title || !price || price.currency !== "CNY" || typeof price.final !== "number" || typeof price.initial !== "number" || price.initial <= 0) continue;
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
  return updateOffers((current) => {
    const history = new Map([...(current.steamHistory ?? []), ...current.steam].filter((game) => game.currency === "CNY").map((game) => [game.appid, game]));
    const merged = games.map((game) => {
      const old = history.get(game.appid);
      const isNewLow = !!old && game.finalPrice < old.trackedLow;
      const next = { ...game, trackedLow: isNewLow ? game.finalPrice : old?.trackedLow ?? game.finalPrice,
        trackedLowAt: isNewLow ? now.toISOString() : old?.trackedLowAt ?? now.toISOString(), isNewLow };
      history.set(game.appid, next);
      return next;
    });
    return { ...current, steam: merged, steamHistory: [...history.values()], priceSince: current.priceSince ?? since, pricesFetchedAt: new Date().toISOString() };
  });
}

/** On startup: fill a missing snapshot without waiting for the next schedule. */
export async function primeOffers(): Promise<void> {
  const current = await loadOffersSnapshot();
  if (!current.freeFetchedAt) await refreshFreeOffers().catch((error) => console.error("[offers] free", error));
  if (!current.pricesFetchedAt) await refreshSteamPrices().catch((error) => console.error("[offers] prices", error));
}

/** GamerPower's platforms field is a display string ("PC, Steam", "Xbox Series X|S"), not URL slugs; normalize it for matching. */
const PLATFORM_KEYS: Array<{ match: RegExp; key: string; store?: { store: FreeOffer["store"]; name: string } }> = [
  { match: /^pc$/i, key: "pc" },
  { match: /^steam$/i, key: "steam" },
  { match: /^epic games store$/i, key: "epic" },
  { match: /^drm-free$/i, key: "drm-free" },
  { match: /^vr$/i, key: "vr" },
  { match: /^(legacy|xbox 360)$/i, key: "legacy" },
  { match: /^playstation( 4| 5| vr2?)?$/i, key: "playstation", store: { store: "playstation", name: "PlayStation" } },
  { match: /^xbox( one| series [xs]\|s)?$/i, key: "xbox", store: { store: "xbox", name: "Xbox" } },
  { match: /^nintendo switch( 2)?$/i, key: "nintendo", store: { store: "nintendo", name: "Nintendo Switch" } },
  { match: /^android$/i, key: "mobile", store: { store: "mobile", name: "Android / iOS" } },
  { match: /^ios$/i, key: "mobile", store: { store: "mobile", name: "Android / iOS" } },
  { match: /^gog(\.com)?$/i, key: "gog", store: { store: "gog", name: "GOG" } },
  { match: /^itch\.io$/i, key: "itch", store: { store: "itch", name: "itch.io" } },
  { match: /^amazon prime( gaming)?$/i, key: "amazon-prime", store: { store: "other", name: "Prime Gaming" } },
];

/** PC-store rows (Steam, Epic, DRM-free key drops, VR keys) duplicate the official feeds here or are third-party key drops, not store promotions. */
const NON_PLATFORM_FEED_KEYS = new Set(["pc", "steam", "epic", "drm-free", "vr", "legacy"]);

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

function gamerPowerWorthCents(worth: string | undefined): number | null {
  const match = /^\$?([\d,]+(?:\.\d+)?)$/.exec((worth ?? "").trim());
  return match ? Math.round(Number(match[1].replace(/,/g, "")) * 100) : null;
}

/** The aggregator covers the platforms without an official feed here (GOG, consoles, mobile, itch.io); its PC-store rows duplicate Epic/Steam or are third-party key drops. */
async function collectGamerPower(): Promise<FreeOffer[]> {
  const items = await getJson<GamerPowerItem[]>(OFFERS.gamerPowerGiveaways);
  const collected: FreeOffer[] = [];
  for (const item of items) {
    const title = item.title?.trim();
    if (!title || item.status !== "Active" || item.open_gift === false) continue;
    if (item.type !== "Game" && item.type !== "Beta") continue; // Loot, keys and DLC are not free games.
    const tokens = (item.platforms ?? "").split(",").map((token) => token.trim()).filter(Boolean);
    const matched = tokens
      .map((token) => PLATFORM_KEYS.find((platform) => platform.match.test(token)))
      .filter((platform): platform is (typeof PLATFORM_KEYS)[number] => !!platform);
    if (matched.length === 0) continue; // a platform we cannot name is not a store promotion we can attribute
    if (matched.some((platform) => NON_PLATFORM_FEED_KEYS.has(platform.key))) continue;
    const store = matched.find((platform) => platform.store)?.store;
    if (!store) continue;
    const perk = matched.some((platform) => platform.key === "amazon-prime");
    if (item.type !== "Beta" && !perk) continue; // The feed does not establish permanent ownership.
    const url = validImageUrl(item.open_giveaway_url) ? item.open_giveaway_url!
      : validImageUrl(item.gamerpower_url) ? item.gamerpower_url! : null;
    if (!url || collected.some((offer) => offer.url === url)) continue;
    collected.push({
      store: store.store,
      storeName: store.name,
      title, url,
      image: validImageUrl(item.image) ? { url: item.image, width: null, height: null, alt: title, sourceUrl: item.gamerpower_url ?? url, type: "game-cover" } : null,
      originalPrice: gamerPowerWorthCents(item.worth),
      currency: "USD",
      startsAt: null, endsAt: gamerPowerEndsAt(item.end_date),
      kind: item.type === "Beta" ? "trial" : perk ? "perk" : "keep",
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
  const collected = await collectGamerPower();
  return updateOffers((previous) => ({ ...previous,
    free: sortFreeOffers([...previous.free.filter((offer) => offer.store === "epic"), ...collected]) }));
}
