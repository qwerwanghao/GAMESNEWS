// 喜加一：Epic 免费活动、Steam 热门游戏价格/历史低，以及 Steam 国区当前史低列表。
// 商店公开接口及可选的 ITAD 正式 API，不调用模型；来源失败由 job_runs 记录。
import * as cheerio from "cheerio";
import type {
  FreeOffer, OffersResponse, SteamHistoricalLow, SteamHistoricalLowDeal, SteamPriceWatch,
} from "@aihot/contracts/site";
import { beijingDate } from "@aihot/contracts/time";
import { OFFERS } from "@aihot/industry/offers";
import { credential } from "../config.ts";
import { isNonArticleImage } from "../lib/image-url.ts";
import { isCurrentFreeOffer, loadOffersSnapshot, updateOffers, type OffersSnapshot } from "../publication/offers.ts";

const timeout = 20_000;
const DAY = 86_400_000;
/** Keep the public list and Pages bounded; the full count is still published as steamLowTotal. */
const MAX_STEAM_LOWS = 1_000;

async function getJson<T>(url: string, init?: RequestInit, timeoutMs = timeout): Promise<T> {
  const response = await fetch(url, { ...init, headers: { "user-agent": OFFERS.userAgent, accept: "application/json", ...(init?.headers ?? {}) }, signal: AbortSignal.timeout(timeoutMs) });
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

export async function refreshFreeOffers(): Promise<OffersSnapshot> {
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
    type?: string;
    header_image?: string;
    is_free?: boolean;
    package_groups?: Array<{ subs?: Array<{ is_free_license?: boolean }> }>;
    price_overview?: { currency?: string; initial?: number; final?: number; discount_percent?: number };
  };
}

export async function refreshSteamPrices(): Promise<OffersSnapshot> {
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
  lows?: Array<{
    shop?: { id?: number };
    price?: { amount?: number; amountInt?: number; currency?: string };
    regular?: { amountInt?: number };
    timestamp?: string;
  }>;
}

/** Use the exact Steam app mapping, never a title search or another shop's Steam activation key. */
async function refreshSteamHistoricalLows(games: SteamPriceWatch[], key: string): Promise<OffersSnapshot> {
  const request = async <T>(path: string, body?: string[]): Promise<T> => {
    try {
      return await getJson<T>(`${OFFERS.itadApi}${path}`, {
        method: body ? "POST" : "GET", headers: { "content-type": "application/json", "ITAD-API-Key": key },
        redirect: "error",
        ...(body ? { body: JSON.stringify(body) } : {}),
      }, 30_000);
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

interface SteamSpecialRow {
  appid: number;
  title: string;
  normalPrice: number;
  finalPrice: number;
  discountPercent: number;
  image: string;
}

/** Fetch every page of Steam's China-region game discounts. The store can throttle; retry with its Retry-After. */
async function collectSteamSpecials(): Promise<SteamSpecialRow[]> {
  const rows = new Map<number, SteamSpecialRow>();
  let total: number | null = null;
  for (let start = 0, page = 0; total === null || start < total; start += 100, page++) {
    let data: { total_count?: number; results_html?: string } | null = null;
    let lastError: unknown;
    for (let attempt = 0; attempt < 5 && !data; attempt++) {
      try {
        const response = await fetch(OFFERS.steamSpecials.replace("{start}", String(start)), {
          headers: { "user-agent": OFFERS.userAgent, accept: "application/json" }, signal: AbortSignal.timeout(30_000),
        });
        if (response.status === 429 || response.status >= 500) {
          const retry = Number(response.headers.get("retry-after") ?? 0);
          await sleep((Number.isFinite(retry) && retry > 0 ? Math.min(retry, 60) : 15) * 1000);
          lastError = new Error(`Steam specials: HTTP ${response.status}`);
          continue;
        }
        if (!response.ok) throw new Error(`Steam specials: HTTP ${response.status}`);
        data = await response.json() as { total_count?: number; results_html?: string };
      } catch (error) {
        lastError = error;
        if (attempt === 4) break;
        await sleep(3000 * (attempt + 1));
      }
    }
    if (!data) throw lastError instanceof Error ? lastError : new Error("Steam specials failed");
    if (total === null) {
      if (!Number.isSafeInteger(data.total_count) || (data.total_count ?? 0) < 0) throw new Error("Steam specials response is invalid");
      total = data.total_count!;
    }
    const $ = cheerio.load(data.results_html ?? "");
    let parsed = 0;
    $("a.search_result_row").each((_, element) => {
      parsed++;
      const appid = Number($(element).attr("data-ds-appid"));
      const title = $(element).find(".title").text().trim();
      const discount = Math.abs(Number.parseInt(($(element).find(".discount_pct").text() || "").replace(/[^0-9-]/g, ""), 10));
      const finalPrice = Number($(element).find("[data-price-final]").first().attr("data-price-final"));
      const finalText = $(element).find(".discount_final_price").text().trim();
      const originalText = $(element).find(".discount_original_price").text().trim();
      // cc=cn serves the China store; require its yuan symbol so a stray USD/JPY row is not relabelled CNY.
      if (!finalText.includes("¥") || !originalText.includes("¥")) return;
      const normalPrice = /^[¥$]?[\d,.]+$/.test(originalText) ? Math.round(Number(originalText.replace(/[^0-9.]/g, "")) * 100) : null;
      if (!Number.isSafeInteger(appid) || appid <= 0 || !title) return;
      if (!Number.isSafeInteger(finalPrice) || finalPrice <= 0) return;
      if (!Number.isSafeInteger(discount) || discount <= 0 || discount > 100) return;
      if (normalPrice === null || normalPrice <= finalPrice) return;
      const image = $(element).find("img").first().attr("src");
      if (!validImageUrl(image)) return;
      if (!rows.has(appid)) rows.set(appid, {
        appid, title, normalPrice, finalPrice, discountPercent: discount, image,
      });
    });
    if (parsed === 0) throw new Error(`Steam specials page ${page} is empty`);
    // No silent cap: the store's own total controls the loop.
    await sleep(OFFERS.steamSpecialsPauseMs);
  }
  return [...rows.values()];
}

async function mapSteamApps(appids: number[], key: string): Promise<Record<string, string | null>> {
  const mapping: Record<string, string | null> = {};
  for (let i = 0; i < appids.length; i += 200) {
    const batch = appids.slice(i, i + 200);
    const result = await getJson<Record<string, string | null>>(`${OFFERS.itadApi}/lookup/id/shop/61/v1`, {
      method: "POST", headers: { "content-type": "application/json", "ITAD-API-Key": key }, redirect: "error",
      body: JSON.stringify(batch.map((appid) => `app/${appid}`)),
    }, 30_000);
    if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("ITAD: invalid Steam app mapping");
    Object.assign(mapping, result);
    await sleep(400);
  }
  return mapping;
}

async function fetchSteamStoreLows(ids: string[], key: string): Promise<Map<string, ItadStoreLow["lows"]>> {
  const lows = new Map<string, ItadStoreLow["lows"]>();
  for (let i = 0; i < ids.length; i += 200) {
    const batch = ids.slice(i, i + 200);
    const records = await getJson<ItadStoreLow[]>(`${OFFERS.itadApi}/games/storelow/v2?country=CN&shops=61`, {
      method: "POST", headers: { "content-type": "application/json", "ITAD-API-Key": key }, redirect: "error",
      body: JSON.stringify(batch),
    }, 30_000);
    if (!Array.isArray(records)) throw new Error("ITAD: invalid historical price response");
    for (const record of records) {
      if (!record?.id || !batch.includes(record.id) || !Array.isArray(record.lows)) throw new Error("ITAD: invalid historical price response");
      lows.set(record.id, record.lows);
    }
    await sleep(400);
  }
  if (lows.size === 0) throw new Error("ITAD: no Steam store lows returned");
  return lows;
}

/**
 * "正在史低": current Steam China game discounts at or below ITAD's Steam-store low.
 * The list is bounded by the store's own current specials; no full catalogue is claimed.
 */
export async function refreshSteamStoreLows(): Promise<OffersSnapshot> {
  const key = credential("collectors", "ITAD_API_KEY");
  if (!key) return loadOffersSnapshot();
  const specials = await collectSteamSpecials();
  if (!specials.length) throw new Error("Steam specials returned no games");
  const mapping = await mapSteamApps(specials.map((row) => row.appid), key);
  const candidates = specials.flatMap((row) => {
    const id = mapping[`app/${row.appid}`];
    return typeof id === "string" ? [{ row, id }] : [];
  });
  const ids = [...new Set(candidates.map((entry) => entry.id))];
  const lows = await fetchSteamStoreLows(ids, key);
  const checkedAt = new Date().toISOString();
  const verified: SteamHistoricalLowDeal[] = [];
  for (const { row, id } of candidates) {
    const low = lows.get(id)?.find((entry) => entry?.shop?.id === 61 && entry.price?.currency === "CNY");
    const amount = low?.price?.amount;
    const cents = low?.price?.amountInt;
    const at = low?.timestamp;
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0 || typeof cents !== "number" || !Number.isSafeInteger(cents)
      || cents !== Math.round(amount * 100) || typeof at !== "string" || !Number.isFinite(Date.parse(at))) continue;
    if (row.finalPrice > cents) continue;
    verified.push({
      appid: row.appid, title: row.title,
      url: `https://store.steampowered.com/app/${row.appid}/`,
      currency: "CNY", normalPrice: row.normalPrice, finalPrice: row.finalPrice,
      discountPercent: row.discountPercent,
      lowPrice: cents, lowAt: at, checkedAt, itadId: id,
      itadUrl: `https://isthereanydeal.com/game/${id}/`,
      image: { url: row.image, width: null, height: null, alt: row.title, sourceUrl: `https://store.steampowered.com/app/${row.appid}/`, type: "game-cover" },
    });
  }
  verified.sort((a, b) => b.discountPercent - a.discountPercent || a.finalPrice - b.finalPrice || a.appid - b.appid);
  // The full count is published; the list is capped so the snapshot and Pages stay bounded.
  const steamLowTotal = verified.length;
  const steamLows = verified.slice(0, MAX_STEAM_LOWS);
  return updateOffers((current) => ({ ...current, steamLows, steamLowTotal, lowsFetchedAt: checkedAt }));
}

/** On startup: fill a missing snapshot without waiting for the next schedule. */
export async function primeOffers(): Promise<void> {
  const current = await loadOffersSnapshot();
  if (!current.freeFetchedAt) await refreshFreeOffers().catch((error) => console.error("[offers] free", error));
  if (!current.pricesFetchedAt) await refreshSteamPrices().catch((error) => console.error("[offers] prices", error));
  if (!current.lowsFetchedAt) await refreshSteamStoreLows().catch((error) => console.error("[offers] lows", error));
}

type FreeSource = NonNullable<OffersResponse["freeSources"]>[number];

async function refreshFreeSource(source: Pick<FreeSource, "id" | "name" | "url">, collect: () => Promise<FreeOffer[]>): Promise<OffersSnapshot> {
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
