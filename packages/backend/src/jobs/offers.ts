// 喜加一：商店免费活动与 Steam 热门游戏的国区价格、历史记录。
// 商店公开接口及可选的 ITAD 正式 API，不调用模型；来源失败由 job_runs 记录。
import { XMLParser, XMLValidator } from "fast-xml-parser";
import * as cheerio from "cheerio";
import type { FreeOffer, OffersResponse, SteamHistoricalLow, SteamPriceWatch } from "@aihot/contracts/site";
import { beijingDate } from "@aihot/contracts/time";
import { OFFERS } from "@aihot/industry/offers";
import { credential } from "../config.ts";
import { isNonArticleImage } from "../lib/image-url.ts";
import { isCurrentFreeOffer, loadOffersSnapshot, updateOffers } from "../publication/offers.ts";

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

async function collectEpicFreeOffers(): Promise<FreeOffer[]> {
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
      store: "epic", storeName: "Epic Games Store", title, sourceId: "epic",
      url,
      image: cover ? { url: cover.url!, width: cover.width ?? null, height: cover.height ?? null, alt: title, sourceUrl: url, type: "game-cover" } : null,
      originalPrice: typeof price.originalPrice === "number" ? price.originalPrice : null,
      currency: price.currencyCode ?? "CNY",
      startsAt, endsAt: window.endDate ?? null,
    });
  }
  const unique = new Map(offers.map((offer) => [`${offer.url}:${offer.startsAt}`, offer]));
  return [...unique.values()];
}

export async function refreshFreeOffers(): Promise<OffersResponse> {
  return refreshFreeSource({ id: "epic", name: "Epic Games Store", url: "https://store.epicgames.com/free-games" }, collectEpicFreeOffers);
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
  const snapshot = await updateOffers((current) => {
    const history = new Map([...(current.steamHistory ?? []), ...current.steam].filter((game) => game.currency === "CNY").map((game) => [game.appid, game]));
    const merged = games.map((game) => {
      const old = history.get(game.appid);
      const isNewLow = !!old && game.finalPrice < old.trackedLow;
      const next = { ...game, historicalLow: old?.historicalLow, trackedLow: isNewLow ? game.finalPrice : old?.trackedLow ?? game.finalPrice,
        trackedLowAt: isNewLow ? now.toISOString() : old?.trackedLowAt ?? now.toISOString(), isNewLow };
      history.set(game.appid, next);
      return next;
    });
    return { ...current, steam: merged, steamHistory: [...history.values()], priceSince: current.priceSince ?? since, pricesFetchedAt: new Date().toISOString() };
  });
  const key = credential("collectors", "ITAD_API_KEY");
  return key ? refreshSteamHistoricalLows(snapshot.steam, key) : snapshot;
}

interface ItadStoreLow {
  id?: string;
  lows?: Array<{ shop?: { id?: number }; price?: { amount?: number; amountInt?: number; currency?: string }; timestamp?: string }>;
}

/** Use the exact Steam app mapping, never a title search or another shop's Steam activation key. */
async function refreshSteamHistoricalLows(games: SteamPriceWatch[], key: string): Promise<OffersResponse> {
  const request = async <T>(path: string, body?: string[]): Promise<T> => {
    try {
      return await getJson<T>(`${OFFERS.itadApi}${path}`, {
        method: body ? "POST" : "GET", headers: { "content-type": "application/json", "ITAD-API-Key": key },
        redirect: "error",
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch (error) {
      // Fetch/header errors can include request details. Never put a key or raw provider body in logs.
      const status = error instanceof Error ? /HTTP (\d{3})$/.exec(error.message)?.[1] : undefined;
      throw new Error(`ITAD: ${status ? `HTTP ${status}` : "request failed"}`);
    }
  };
  const mapping = await request<Record<string, string | null>>("/lookup/id/shop/61/v1", games.map((game) => `app/${game.appid}`));
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)) throw new Error("ITAD: invalid Steam app mapping");
  const ids = [...new Set(games.map((game) => mapping[`app/${game.appid}`]).filter((id): id is string => typeof id === "string"))];
  if (!ids.length) return loadOffersSnapshot();
  const records = await request<ItadStoreLow[]>("/games/storelow/v2?country=CN&shops=61", ids);
  if (!Array.isArray(records)) throw new Error("ITAD: invalid historical price response");
  const lows = new Map<number, SteamHistoricalLow>();
  const checkedAt = new Date().toISOString();
  for (const record of records) {
    if (!record?.id || !ids.includes(record.id) || !Array.isArray(record.lows)) throw new Error("ITAD: invalid historical price response");
    const low = record.lows.find((entry) => entry?.shop?.id === 61 && entry.price?.currency === "CNY");
    const amount = low?.price?.amount;
    const cents = low?.price?.amountInt;
    const at = low?.timestamp;
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0 || typeof cents !== "number" || !Number.isSafeInteger(cents)
      || cents !== Math.round(amount * 100) || typeof at !== "string" || !Number.isFinite(Date.parse(at))) continue;
    const info = await request<{ id?: string; appid?: number; urls?: { game?: string } }>(`/games/info/v2?id=${encodeURIComponent(record.id)}`);
    const game = games.find((entry) => entry.appid === info?.appid && mapping[`app/${entry.appid}`] === record.id);
    const url = typeof info?.urls?.game === "string" ? URL.parse(info.urls.game) : null;
    if (!game || info?.id !== record.id || !url || url.protocol !== "https:" || url.hostname !== "isthereanydeal.com"
      || url.username || url.password || !url.pathname.startsWith("/game/")) continue;
    lows.set(game.appid, { source: "itad", country: "CN", currency: "CNY", shop: "Steam", itadId: record.id,
      price: cents, at, checkedAt, url: info.urls!.game!, coverageSince: null });
  }
  return updateOffers((current) => {
    const enrich = (game: SteamPriceWatch): SteamPriceWatch => {
      const low = lows.get(game.appid);
      if (!low || (game.historicalLow && Date.parse(low.checkedAt) <= Date.parse(game.historicalLow.checkedAt))) return game;
      return { ...game, historicalLow: low };
    };
    return { ...current, steam: current.steam.map(enrich), steamHistory: current.steamHistory?.map(enrich) };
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

/** Only explicit offsets establish an instant; the API does not document the timezone of its space-separated dates. */
function gamerPowerEndsAt(value: string | undefined): string | null {
  if (!value || !/(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const parsed = Date.parse(value.replace(" ", "T"));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function gamerPowerEndsOn(value: string | undefined): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(value)) return null;
  const day = value.slice(0, 10);
  const parsed = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === day ? day : null;
}

function gamerPowerWorthCents(worth: string | undefined): number | null {
  const match = /^\$?([\d,]+(?:\.\d+)?)$/.exec((worth ?? "").trim());
  return match ? Math.round(Number(match[1].replace(/,/g, "")) * 100) : null;
}

/** The aggregator covers the platforms without an official feed here (GOG, consoles, mobile, itch.io); its PC-store rows duplicate Epic/Steam or are third-party key drops. */
async function collectGamerPower(): Promise<FreeOffer[]> {
  const response = await fetch(OFFERS.gamerPowerGiveaways, { headers: { "user-agent": OFFERS.userAgent, accept: "application/json" }, signal: AbortSignal.timeout(timeout) });
  // Documented business status: no active giveaways, even when the body is not an array.
  if (response.status === 201) return [];
  if (!response.ok) throw new Error(`GamerPower: HTTP ${response.status}`);
  const items = await response.json() as GamerPowerItem[];
  if (!Array.isArray(items) || items.some(item => !item || typeof item.title !== "string" || !item.title.trim()
    || typeof item.type !== "string" || typeof item.status !== "string" || typeof item.platforms !== "string"
    || (item.end_date !== undefined && typeof item.end_date !== "string"))) throw new Error("GamerPower response is invalid");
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
    if (item.end_date && item.end_date !== "N/A" && !gamerPowerEndsAt(item.end_date) && !gamerPowerEndsOn(item.end_date)) {
      throw new Error("GamerPower: invalid deadline");
    }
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
      startsAt: null, endsAt: gamerPowerEndsAt(item.end_date), endsOn: gamerPowerEndsOn(item.end_date), rawEndDate: item.end_date ?? null,
      kind: item.type === "Beta" ? "trial" : "perk",
      sourceId: "gamerpower", sourceUrl: validImageUrl(item.gamerpower_url) ? item.gamerpower_url : "https://www.gamerpower.com/",
      condition: "社区聚合活动，资格、地区和实际期限以活动页为准；不代表无条件永久保留。",
      sourceNote: "GamerPower（社区聚合）",
    });
  }
  return collected;
}

interface FreeToGameItem {
  id: number;
  title: string;
  thumbnail: string;
  game_url: string;
  freetogame_profile_url: string;
  platform: string;
}

async function collectFreeToGame(): Promise<FreeOffer[]> {
  const items = await getJson<FreeToGameItem[]>(OFFERS.freeToGameWindows);
  if (!Array.isArray(items) || items.some(item => !item || !Number.isSafeInteger(item.id) || item.id <= 0
    || typeof item.title !== "string" || !item.title.trim() || !validImageUrl(item.game_url)
    || !validImageUrl(item.freetogame_profile_url) || new URL(item.freetogame_profile_url).hostname !== "www.freetogame.com"
    || !validImageUrl(item.thumbnail) || typeof item.platform !== "string" || !item.platform.includes("Windows"))) {
    throw new Error("FreeToGame response is invalid");
  }
  const unique = new Map(items.map(item => [item.id, item]));
  return [...unique.values()].map(item => ({
    sourceId: "freetogame", store: "other", storeName: "PC（Windows）", kind: "f2p",
    title: item.title.trim(), url: item.game_url, sourceUrl: item.freetogame_profile_url, sourceNote: "FreeToGame",
    image: { url: item.thumbnail, width: null, height: null, alt: item.title, sourceUrl: item.freetogame_profile_url, type: "game-cover" },
    originalPrice: null, currency: "USD", startsAt: null, endsAt: null,
    condition: "长期免费/F2P，可能内购、地区以官方为准；按 FreeToGame 目录收录，非本站逐项实领核验，不承诺永不收费或永久运营。",
  }));
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Strict, observed PS Blog monthly format. Persist public facts only, not the article body. */
async function collectPlayStationPlus(): Promise<FreeOffer[]> {
  const response = await fetch(OFFERS.playStationPlusFeed, { headers: { "user-agent": OFFERS.userAgent, accept: "application/rss+xml" }, signal: AbortSignal.timeout(timeout) });
  if (!response.ok) throw new Error(`PlayStation Plus: HTTP ${response.status}`);
  const xml = await response.text();
  if (XMLValidator.validate(xml) !== true) throw new Error("PlayStation Plus: invalid RSS");
  const doc = new XMLParser({ ignoreAttributes: false, processEntities: true, htmlEntities: true }).parse(xml);
  const entries = doc?.rss?.channel?.item;
  const items = Array.isArray(entries) ? entries : entries ? [entries] : [];
  const monthly = items.filter((item: { title?: string }) => typeof item.title === "string" && /^PlayStation Plus Monthly Games for /i.test(item.title));
  if (!monthly.length) throw new Error("PlayStation Plus: no recognizable monthly announcement");
  const offers: FreeOffer[] = [];
  for (const item of monthly) {
    const url = typeof item.link === "string" ? URL.parse(item.link) : null;
    const publication = url?.pathname.match(/^\/(\d{4})\/(\d{2})\/\d{2}\/playstation-plus-monthly-games-/);
    if (!url || url.protocol !== "https:" || url.hostname !== "blog.playstation.com" || !publication || typeof item["content:encoded"] !== "string") {
      throw new Error("PlayStation Plus: invalid monthly announcement");
    }
    const $ = cheerio.load(item["content:encoded"]);
    const intro = $("p").first().text().replace(/\s+/g, " ");
    const range = /\bfrom (?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),? (\w+) (\d{1,2}) (?:to|until) (?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),? (\w+) (\d{1,2})\b/.exec(intro);
    const titleMonth = /^PlayStation Plus Monthly Games for (\w+)/i.exec(item.title)?.[1];
    if (!range || range[1] !== titleMonth) throw new Error("PlayStation Plus: unknown monthly date format");
    const startMonth = MONTHS.indexOf(range[1]!);
    const endMonth = MONTHS.indexOf(range[3]!);
    const publishedYear = Number(publication[1]);
    const publishedMonth = Number(publication[2]) - 1;
    if (startMonth < 0 || endMonth < 0 || ![0, 1].includes((startMonth - publishedMonth + 12) % 12)
      || ![0, 1].includes((endMonth - startMonth + 12) % 12)) throw new Error("PlayStation Plus: ambiguous monthly year");
    const year = publishedYear + (startMonth < publishedMonth ? 1 : 0);
    const date = (y: number, month: number, day: string) => {
      const value = `${y}-${String(month + 1).padStart(2, "0")}-${day.padStart(2, "0")}`;
      const instant = Date.parse(`${value}T00:00:00Z`);
      if (!Number.isFinite(instant) || new Date(instant).toISOString().slice(0, 10) !== value) throw new Error("PlayStation Plus: invalid monthly date");
      return value;
    };
    const startsOn = date(year, startMonth, range[2]!);
    const endsOn = date(year + (endMonth < startMonth ? 1 : 0), endMonth, range[4]!);
    if (endsOn <= startsOn || Date.parse(endsOn) - Date.parse(startsOn) > 40 * DAY) throw new Error("PlayStation Plus: invalid monthly range");
    if (new Date(Date.now() + 14 * 3_600_000).toISOString().slice(0, 10) >= endsOn) continue;
    const headings = $("h2.wp-block-heading").filter((_, heading) => /\|\s*PS[45]/.test($(heading).text()));
    if (!headings.length) throw new Error("PlayStation Plus: unknown game headings");
    for (const heading of headings.toArray()) {
      const match = /^(.+?)\s*\|\s*(PS[45](?:,\s*PS[45])?)\s*$/.exec($(heading).text().trim());
      // In the verified format each game's artwork immediately precedes its heading (not follows it).
      const image = $(heading).prevAll("h2.wp-block-heading, .ps-image-modal__wrapper, figure.wp-block-image").first().find("img[src]").first();
      const imageUrl = image.attr("src");
      if (!match || !validImageUrl(imageUrl) || new URL(imageUrl).hostname !== "blog.playstation.com"
        || !new URL(imageUrl).pathname.startsWith("/tachyon/")) throw new Error("PlayStation Plus: missing edition artwork");
      const offer: FreeOffer = { sourceId: "playstation-plus", store: "playstation", storeName: "PlayStation Plus（美服）", kind: "perk",
        title: match[1]!.trim(), url: url.href, sourceUrl: url.href, sourceNote: "PlayStation Blog（美国）", region: "US",
        originalPrice: null, currency: "USD", startsAt: null, endsAt: null, startsOn, endsOn,
        condition: `美服 US · ${match[2]} · 需 PS Plus 会员，在有效订阅期间可玩；非无条件永久赠送。原文日期范围 ${startsOn} 至 ${endsOn}，末日截止时刻未知，本站提前停止标为当前可领取；其他地区以当地官方为准。`,
        image: { url: imageUrl, width: Number(image.attr("width")) || null, height: Number(image.attr("height")) || null, alt: match[1]!.trim(), sourceUrl: url.href, type: "game-cover" } };
      if (isCurrentFreeOffer(offer) && Date.parse(`${startsOn}T00:00:00Z`) <= Date.now() + 14 * DAY) offers.push(offer);
    }
  }
  return [...new Map(offers.map(offer => [`${offer.sourceUrl}:${offer.title}`, offer])).values()];
}

type FreeSource = NonNullable<OffersResponse["freeSources"]>[number];

async function refreshFreeSource(source: Pick<FreeSource, "id" | "name" | "url">, collect: () => Promise<FreeOffer[]>): Promise<OffersResponse> {
  const checkedAt = new Date().toISOString();
  let offers: FreeOffer[] = [];
  let failure: unknown;
  try { offers = await collect(); } catch (error) { failure = error; }
  const snapshot = await updateOffers(previous => {
    const before = previous.freeSources?.find(entry => entry.id === source.id);
    const free = failure ? previous.free : sortFreeOffers([...previous.free.filter(offer => offer.sourceId !== source.id), ...offers]);
    const status: FreeSource = { ...source, checkedAt, status: failure ? "error" : "ok",
      fetchedAt: failure ? before?.fetchedAt ?? (source.id === "epic" ? previous.freeFetchedAt : null) : new Date().toISOString(),
      count: free.filter(offer => offer.sourceId === source.id && isCurrentFreeOffer(offer)).length };
    return { ...previous, free, ...(source.id === "epic" && !failure ? { freeFetchedAt: status.fetchedAt } : {}),
      freeSources: [...(previous.freeSources ?? []).filter(entry => entry.id !== source.id), status] };
  });
  if (failure) throw failure;
  return snapshot;
}

/** Each source commits independently under the existing snapshot transaction. A failure cannot erase another source. */
export async function refreshMoreFreeOffers(): Promise<OffersResponse> {
  const results = await Promise.allSettled([
    refreshFreeSource({ id: "gamerpower", name: "GamerPower（社区聚合）", url: "https://www.gamerpower.com/" }, collectGamerPower),
    refreshFreeSource({ id: "freetogame", name: "FreeToGame", url: "https://www.freetogame.com/" }, collectFreeToGame),
    refreshFreeSource({ id: "playstation-plus", name: "PlayStation Plus（美服月度权益）", url: "https://blog.playstation.com/category/ps-plus/" }, collectPlayStationPlus),
  ]);
  const failures = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
  if (failures.length) throw new AggregateError(failures.map(result => result.reason), failures.map(result => String(result.reason)).join("; "));
  return loadOffersSnapshot();
}
