// 喜加一：Epic 免费活动、Steam 热门游戏价格/历史低，以及 Steam 美区/国区当前史低列表（双区独立容错）。
// 商店公开接口及可选的 ITAD 正式 API，不调用模型；来源失败由 job_runs 记录。
import { setTimeout as sleep } from "node:timers/promises";
import * as cheerio from "cheerio";
import type {
  FreeOffer, OffersResponse, SteamHistoricalLow, SteamHistoricalLowDeal, SteamPriceWatch,
} from "../../contracts.ts";
import { beijingDate } from "@gamesnews/contracts/time";
import { OFFERS, OFFERS_REGIONS, type OffersRegionConfig, type OffersRegionKey } from "../../offers.ts";
import { resolveSteamCoverAsset, type RawGameCover, type SteamCoverAssets } from "../../steam-cover.ts";
import { credential } from "@gamesnews/backend/config";
import { logError } from "@gamesnews/backend/lib/log-error";
import { shutdownSignal } from "@gamesnews/backend/lib/shutdown";
import { isNonArticleImage } from "@gamesnews/backend/lib/image-url";
import {
  importLegacyOffers, isCurrentFreeOffer, loadOffersSnapshot, updateOffers,
  type OffersSnapshot, type PriceWatchStatus, type RegionalOffersSnapshot,
} from "../publication/offers.ts";

const timeout = 20_000;
const DAY = 86_400_000;
const REGION_ORDER: readonly OffersRegionKey[] = ["zh", "en"];

function emptyRegionalSnapshot(): RegionalOffersSnapshot {
  return { freeFetchedAt: null, pricesFetchedAt: null, priceSince: null, lowsFetchedAt: null, steamLowTotal: 0, free: [], steam: [], steamLows: [] };
}

function readRegion(snapshot: OffersSnapshot, region: OffersRegionKey): RegionalOffersSnapshot {
  if (region === "zh") return snapshot;
  return snapshot.en ?? emptyRegionalSnapshot();
}

function writeRegion(
  snapshot: OffersSnapshot,
  region: OffersRegionKey,
  update: (current: RegionalOffersSnapshot) => RegionalOffersSnapshot,
): OffersSnapshot {
  if (region === "zh") {
    const next = update(snapshot);
    return { ...snapshot, ...next };
  }
  return { ...snapshot, en: update(snapshot.en ?? emptyRegionalSnapshot()) };
}

async function runDualRegion(
  surface: string,
  run: (region: OffersRegionKey) => Promise<OffersSnapshot>,
  regions: readonly OffersRegionKey[] = REGION_ORDER,
  signal?: AbortSignal,
): Promise<OffersSnapshot> {
  const failures: Array<{ region: OffersRegionKey; error: unknown }> = [];
  let latest: OffersSnapshot | null = null;
  for (const region of regions) {
    signal?.throwIfAborted();
    try {
      latest = await run(region);
    } catch (error) {
      signal?.throwIfAborted();
      failures.push({ region, error });
    }
  }
  if (latest !== null) {
    for (const { region, error } of failures) {
      console.error(JSON.stringify({ level: "warn", msg: "offers region failed; retained previous snapshot", surface, region, err: logError(error) }));
    }
    return latest;
  }
  const primary = failures[0]?.error;
  throw primary instanceof Error ? primary : new Error(`${surface} failed`);
}

function requestSignal(signal?: AbortSignal | null, timeoutMs = timeout): AbortSignal {
  const deadline = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

async function getJson<T>(url: string, init?: RequestInit, timeoutMs = timeout): Promise<T> {
  init?.signal?.throwIfAborted();
  const response = await fetch(url, { ...init, headers: { "user-agent": OFFERS.userAgent, accept: "application/json", ...(init?.headers ?? {}) }, signal: requestSignal(init?.signal, timeoutMs) });
  if (!response.ok) throw new Error(`${new URL(url).host}: HTTP ${response.status}`);
  return await response.json() as T;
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
  customAttributes?: Array<{ key?: string; value?: string }>;
  catalogNs?: { mappings?: Array<{ pageSlug?: string; pageType?: string }> };
  keyImages?: Array<{ type?: string; url?: string; width?: number; height?: number }>;
  price?: { totalPrice?: { originalPrice?: number; discountPrice?: number; currencyCode?: string } | null } | null;
  promotions?: {
    promotionalOffers?: Array<{ promotionalOffers?: EpicWindow[] }>;
    upcomingPromotionalOffers?: Array<{ promotionalOffers?: EpicWindow[] }>;
  } | null;
}

const MYSTERY_TITLE_RE = /^(?:mystery game\b|神秘游戏)/i;

function isEpicVaultElement(element: EpicElement, title: string): boolean {
  if (element.customAttributes?.some((attr) => typeof attr.key === "string" && attr.key.startsWith("com.epicgames.app.freegames.vault."))) {
    return true;
  }
  if (element.keyImages?.some((img) => img.type === "VaultClosed")) return true;
  return MYSTERY_TITLE_RE.test(title);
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

async function collectEpicFreeOffers(cfg: OffersRegionConfig, signal?: AbortSignal): Promise<FreeOffer[]> {
  const data = await getJson<{ data?: { Catalog?: { searchStore?: { elements?: EpicElement[] } } } }>(cfg.epicFreeGames, { signal });
  const elements = data.data?.Catalog?.searchStore?.elements;
  if (!Array.isArray(elements)) throw new Error("Epic free games response is invalid");
  const now = Date.now();
  const offers: FreeOffer[] = [];
  for (const element of elements) {
    const title = element.title?.trim();
    const price = element.price?.totalPrice;
    if (!title || !price) continue;
    const vault = isEpicVaultElement(element, title);
    const hasPositiveOriginal = typeof price.originalPrice === "number" && price.originalPrice > 0;
    if (!hasPositiveOriginal && !(vault && price.discountPrice === 0)) continue;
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
    const rawProductSlug = (element.catalogNs?.mappings?.find((mapping) => mapping.pageType === "productHome")?.pageSlug
      ?? element.productSlug ?? "").replace(/\/home$/, "");
    const validProductSlug = /^[a-zA-Z0-9_-]+$/.test(rawProductSlug) ? rawProductSlug : null;
    const rawUrlSlug = !vault ? (element.urlSlug ?? "").replace(/\/home$/, "") : "";
    const slug = validProductSlug ?? (/^[a-zA-Z0-9_-]+$/.test(rawUrlSlug) ? rawUrlSlug : null);
    const upcoming = !!startsAt && Date.parse(startsAt) > now;
    const vaultClosed = element.customAttributes?.some((attr) => attr.key === "com.epicgames.app.freegames.vault.close" && attr.value === "true")
      || element.keyImages?.some((img) => img.type === "VaultClosed")
      || false;
    const mystery = vault && upcoming && (vaultClosed || !validProductSlug || MYSTERY_TITLE_RE.test(title));
    if (!mystery && !slug) continue;
    const url = mystery ? cfg.epicFreeGamesPage : `${cfg.epicProductBase}${slug}`;
    const cover = ["OfferImageWide", "DieselStoreFrontWide", "VaultClosed", "OfferImageTall", "DieselStoreFrontTall"]
      .flatMap((type) => (element.keyImages ?? []).filter((image) => image.type === type))
      .find((image) => validImageUrl(image.url) && !isNonArticleImage(image.url, image.width == null ? undefined : String(image.width), image.height == null ? undefined : String(image.height)));
    offers.push({
      store: "epic", storeName: "Epic Games Store", title, sourceId: "epic",
      url,
      ...(mystery ? { mystery: true } : {}),
      image: cover ? { url: cover.url!, width: cover.width ?? null, height: cover.height ?? null, alt: title, sourceUrl: url, type: "game-cover" } : null,
      originalPrice: hasPositiveOriginal ? price.originalPrice! : null,
      currency: price.currencyCode ?? cfg.currency,
      startsAt, endsAt: window.endDate ?? null,
    });
  }
  const unique = new Map(offers.map((offer) => [`${offer.url}:${offer.startsAt ?? ""}:${offer.title}`, offer]));
  return [...unique.values()];
}

export async function refreshFreeOffers(signal?: AbortSignal, regions: readonly OffersRegionKey[] = REGION_ORDER): Promise<OffersSnapshot> {
  return runDualRegion(
    "offers.free",
    (region) => {
      const cfg = OFFERS_REGIONS[region];
      return refreshFreeSource(
        region,
        { id: "epic", name: "Epic Games Store", url: cfg.epicFreeGamesPage },
        (sig) => collectEpicFreeOffers(cfg, sig),
        signal,
      );
    },
    regions,
    signal,
  );
}

interface SteamBrowseStoreItem {
  appid?: number;
  type?: number;
  name?: string;
  is_free?: boolean;
  is_coming_soon?: boolean;
  unvailable_for_country_restriction?: boolean;
  release?: { is_coming_soon?: boolean };
  free_weekend?: { start_time?: number; end_time?: number };
  assets?: SteamCoverAssets;
  best_purchase_option?: SteamBrowsePurchaseOption;
  purchase_options?: SteamBrowsePurchaseOption[];
}

interface SteamBrowsePurchaseOption {
  packageid?: number;
  bundleid?: number;
  final_price_in_cents?: string | number;
  original_price_in_cents?: string | number;
  price_to_base_discount_on?: string | number;
  formatted_final_price?: string;
  formatted_original_price?: string;
  discount_pct?: number;
  is_free_to_keep?: boolean;
  free_to_keep_ends?: number;
  free_to_keep_base_package?: number;
  is_free_license?: boolean;
  is_commercial_license?: boolean;
  free_with_master_sub_appid?: number;
  package_group?: string;
  recurrence_info?: unknown;
  active_discounts?: Array<{ discount_end_date?: number }>;
}

const FOREIGN_PRICE_BY_REGION: Record<OffersRegionKey, RegExp> = {
  zh: /[$€£₽₩฿₫₴₦₱₲₵₡₸₼₾]|\b(?:USD|EUR|GBP|JPY)\b/i,
  en: /[¥€£₽₩฿₫₴₦₱₲₵₡₸₼₾]|\b(?:CNY|RMB|EUR|GBP|JPY)\b/i,
};

function parseNonNegativeCents(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
  if (typeof raw === "string" && /^\d+$/.test(raw)) {
    const parsed = Number.parseInt(raw, 10);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

function parsePositiveCents(raw: unknown): number | null {
  const value = parseNonNegativeCents(raw);
  return value !== null && value > 0 ? value : null;
}

function parsePriceTextCents(text: string, symbol: "¥" | "$"): number | null {
  if (!text.includes(symbol)) return null;
  const cleaned = text.trim();
  const pattern = symbol === "¥" ? /^¥\s*[\d,.]+$/ : /^(?:US)?\$\s*[\d,.]+$/;
  if (!pattern.test(cleaned)) return null;
  const cents = Math.round(Number(cleaned.replace(/[^0-9.]/g, "")) * 100);
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

function hasForeignPrice(text: unknown, region: OffersRegionKey): boolean {
  return typeof text === "string" && FOREIGN_PRICE_BY_REGION[region].test(text);
}

function isActiveFreeWeekend(fw: SteamBrowseStoreItem["free_weekend"], now: number): boolean {
  if (!fw) return false;
  return typeof fw.end_time !== "number" || !Number.isFinite(fw.end_time) || fw.end_time * 1000 > now;
}

async function fetchSteamJsonWithRetry<T>(url: string, label: string, signal?: AbortSignal): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, {
        headers: { "user-agent": OFFERS.userAgent, accept: "application/json" },
        signal: requestSignal(signal),
      });
      if (response.status === 429 || response.status >= 500) {
        const retry = Number(response.headers.get("retry-after") ?? 0);
        if (attempt < 2) await sleep((Number.isFinite(retry) && retry > 0 ? Math.min(retry, 30) : 5 * (attempt + 1)) * 1000, undefined, { signal });
        lastError = new Error(`${label}: HTTP ${response.status}`);
        continue;
      }
      if (!response.ok) throw new Error(`${label}: HTTP ${response.status}`);
      return await response.json() as T;
    } catch (error) {
      signal?.throwIfAborted();
      lastError = error;
      if (attempt < 2) await sleep(2000 * (attempt + 1), undefined, { signal });
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`${label} failed`);
}

function resolveSteamFreeOriginalPrice(
  cfg: OffersRegionConfig,
  opt: SteamBrowsePurchaseOption,
  allOptions: SteamBrowsePurchaseOption[],
  rowOriginalPrice: number | null,
): number | null {
  const sym = cfg.currencySymbol;
  if (hasForeignPrice(opt.formatted_original_price, cfg.lang) || hasForeignPrice(opt.formatted_final_price, cfg.lang)) return null;
  const directFormattedOk = typeof opt.formatted_original_price === "string"
    ? opt.formatted_original_price.includes(sym)
    : typeof opt.formatted_final_price === "string" && opt.formatted_final_price.includes(sym);
  if (directFormattedOk) {
    const direct = parsePositiveCents(opt.original_price_in_cents);
    if (direct !== null) return direct;
  }

  const itemHasRegionSymbol = allOptions.some((entry) =>
    (typeof entry.formatted_final_price === "string" && entry.formatted_final_price.includes(sym) && !hasForeignPrice(entry.formatted_final_price, cfg.lang))
    || (typeof entry.formatted_original_price === "string" && entry.formatted_original_price.includes(sym) && !hasForeignPrice(entry.formatted_original_price, cfg.lang)));
  if (itemHasRegionSymbol) {
    const baseDiscountOn = parsePositiveCents(opt.price_to_base_discount_on);
    if (baseDiscountOn !== null) return baseDiscountOn;
  }

  if (typeof opt.free_to_keep_base_package === "number" && Number.isSafeInteger(opt.free_to_keep_base_package) && opt.free_to_keep_base_package > 0) {
    const basePkg = allOptions.find((entry) => entry.packageid === opt.free_to_keep_base_package);
    if (basePkg && !hasForeignPrice(basePkg.formatted_original_price, cfg.lang) && !hasForeignPrice(basePkg.formatted_final_price, cfg.lang)) {
      const origCents = typeof basePkg.formatted_original_price === "string" && basePkg.formatted_original_price.includes(sym)
        ? parsePositiveCents(basePkg.original_price_in_cents)
        : null;
      if (origCents !== null) return origCents;
      const finalCents = typeof basePkg.formatted_final_price === "string" && basePkg.formatted_final_price.includes(sym)
        ? parsePositiveCents(basePkg.final_price_in_cents)
        : null;
      if (finalCents !== null) return finalCents;
    }
  }

  return rowOriginalPrice;
}

function resolveSteamFreeDeadline(opt: SteamBrowsePurchaseOption, now: number): string | null {
  let endSec: number | null = null;
  if (typeof opt.free_to_keep_ends === "number" && Number.isSafeInteger(opt.free_to_keep_ends) && opt.free_to_keep_ends > 0) {
    endSec = opt.free_to_keep_ends;
  } else {
    const ends = (opt.active_discounts ?? [])
      .map((entry) => entry?.discount_end_date)
      .filter((sec): sec is number => typeof sec === "number" && Number.isSafeInteger(sec) && sec > 0);
    if (ends.length > 0) endSec = Math.min(...ends);
  }
  if (endSec === null || endSec * 1000 <= now) return null;
  return new Date(endSec * 1000).toISOString();
}

function resolveSteamFreeCover(assets: SteamBrowseStoreItem["assets"], rowImage: string | null, title: string, storeUrl: string): FreeOffer["image"] {
  const hd = resolveSteamCoverAsset(assets, title, storeUrl, OFFERS.steamCdnBase);
  if (hd && !isNonArticleImage(hd.url)) return hd;
  if (rowImage && validImageUrl(rowImage) && !isNonArticleImage(rowImage)) {
    return { url: rowImage, width: null, height: null, alt: title, sourceUrl: storeUrl, type: "game-cover" };
  }
  return null;
}

async function fetchSteamBrowseCovers(
  appids: readonly number[],
  cfg: OffersRegionConfig,
  signal?: AbortSignal,
): Promise<Map<number, RawGameCover>> {
  const out = new Map<number, RawGameCover>();
  const unique = [...new Set(appids.filter((id) => Number.isSafeInteger(id) && id > 0))];
  for (let i = 0; i < unique.length; i += 50) {
    signal?.throwIfAborted();
    const batch = unique.slice(i, i + 50);
    const browseInput = JSON.stringify({
      ids: batch.map((appid) => ({ appid })),
      context: { language: cfg.steamLang, country_code: cfg.country, steam_realm: 1 },
      data_request: { include_assets: true },
    });
    try {
      const browse = await fetchSteamJsonWithRetry<{ response?: { store_items?: SteamBrowseStoreItem[] } }>(
        `${OFFERS.steamBrowseItems}?input_json=${encodeURIComponent(browseInput)}`,
        `Steam browse covers (${cfg.country})`, signal,
      );
      for (const item of browse.response?.store_items ?? []) {
        const appid = item.appid;
        if (!Number.isSafeInteger(appid) || !appid) continue;
        const storeUrl = `https://store.steampowered.com/app/${appid}/`;
        const cover = resolveSteamCoverAsset(item.assets, item.name?.trim() || `Steam #${appid}`, storeUrl, OFFERS.steamCdnBase);
        if (cover && !isNonArticleImage(cover.url)) out.set(appid, cover);
      }
    } catch {
      signal?.throwIfAborted();
      // Keep fallback cover URLs when the optional browse upgrade is unreachable (e.g. unit stubs).
    }
    if (i + 50 < unique.length) await sleep(200, undefined, { signal });
  }
  return out;
}

/**
 * Steam -100% limited-time free-to-keep promotions: discover with a single search request,
 * then verify base-game status, native original price, non-trial/non-F2P, and explicit deadline via IStoreBrowseService.
 */
async function collectSteamFreeOffers(cfg: OffersRegionConfig, signal?: AbortSignal): Promise<FreeOffer[]> {
  const search = await fetchSteamJsonWithRetry<{ total_count?: number; results_html?: string }>(
    cfg.steamFreeSpecials,
    `Steam free specials (${cfg.country})`, signal,
  );
  if (!Number.isSafeInteger(search.total_count) || (search.total_count ?? 0) < 0) {
    throw new Error("Steam free specials response is invalid");
  }
  if (search.total_count === 0) return [];

  const $ = cheerio.load(search.results_html ?? "");
  const candidates = new Map<number, { appid: number; rowOriginalPrice: number | null; rowImage: string | null }>();
  $("a.search_result_row").each((_, element) => {
    const rawAppid = ($(element).attr("data-ds-appid") ?? "").trim();
    if (!/^\d+$/.test(rawAppid)) return;
    const appid = Number(rawAppid);
    if (!Number.isSafeInteger(appid) || appid <= 0 || candidates.has(appid)) return;
    const discount = Math.abs(Number.parseInt(($(element).find(".discount_pct").text() || "").replace(/[^0-9-]/g, ""), 10));
    const finalAttr = $(element).find("[data-price-final]").first().attr("data-price-final");
    const finalPrice = finalAttr !== undefined && /^\d+$/.test(finalAttr.trim()) ? Number(finalAttr.trim()) : NaN;
    if (discount !== 100 || finalPrice !== 0) return;
    const rowOriginalPrice = parsePriceTextCents($(element).find(".discount_original_price").text(), cfg.currencySymbol);
    const rawImg = $(element).find("img").first().attr("src");
    const rowImage = validImageUrl(rawImg) && !isNonArticleImage(rawImg) ? rawImg : null;
    candidates.set(appid, { appid, rowOriginalPrice, rowImage });
  });
  if (candidates.size === 0) return [];

  const browseInput = JSON.stringify({
    ids: [...candidates.keys()].map((appid) => ({ appid })),
    context: { language: cfg.steamLang, country_code: cfg.country, steam_realm: 1 },
    data_request: {
      include_assets: true,
      include_release: true,
      include_basic_info: true,
      include_all_purchase_options: true,
    },
  });
  const browse = await fetchSteamJsonWithRetry<{ response?: { store_items?: SteamBrowseStoreItem[] } }>(
    `${OFFERS.steamBrowseItems}?input_json=${encodeURIComponent(browseInput)}`,
    `Steam browse items (${cfg.country})`, signal,
  );
  const storeItems = browse.response?.store_items;
  if (!Array.isArray(storeItems)) throw new Error("Steam browse response is invalid");

  const now = Date.now();
  const offers: FreeOffer[] = [];
  for (const item of storeItems) {
    const appid = item.appid;
    if (!Number.isSafeInteger(appid) || !appid || !candidates.has(appid)) continue;
    const candidate = candidates.get(appid)!;
    const title = item.name?.trim();
    if (!title || item.type !== 0 || item.is_coming_soon || item.release?.is_coming_soon || item.unvailable_for_country_restriction) continue;

    const freeWeekend = isActiveFreeWeekend(item.free_weekend, now);
    const seenPkg = new Set<number>();
    const allOptions: SteamBrowsePurchaseOption[] = [];
    for (const option of [item.best_purchase_option, ...(item.purchase_options ?? [])]) {
      if (!option || typeof option.packageid !== "number" || !Number.isSafeInteger(option.packageid) || option.packageid <= 0) continue;
      if (seenPkg.has(option.packageid)) continue;
      seenPkg.add(option.packageid);
      allOptions.push(option);
    }

    let verifiedOption: { originalPrice: number; endsAt: string } | null = null;
    for (const opt of allOptions) {
      if (opt.bundleid || opt.is_free_license || opt.is_commercial_license || opt.recurrence_info || opt.package_group === "subscriptions" || opt.free_with_master_sub_appid) continue;
      if (parseNonNegativeCents(opt.final_price_in_cents) !== 0) continue;
      const eligible = opt.is_free_to_keep === true || (opt.discount_pct === 100 && item.is_free !== true && !freeWeekend);
      if (!eligible) continue;
      const originalPrice = resolveSteamFreeOriginalPrice(cfg, opt, allOptions, candidate.rowOriginalPrice);
      if (originalPrice === null || originalPrice <= 0) continue;
      const endsAt = resolveSteamFreeDeadline(opt, now);
      if (!endsAt) continue;
      verifiedOption = { originalPrice, endsAt };
      break;
    }
    if (!verifiedOption) continue;

    const storeUrl = `https://store.steampowered.com/app/${appid}/`;
    offers.push({
      store: "steam",
      storeName: "Steam",
      title,
      sourceId: "steam",
      url: storeUrl,
      image: resolveSteamFreeCover(item.assets, candidate.rowImage, title, storeUrl),
      originalPrice: verifiedOption.originalPrice,
      currency: cfg.currency,
      startsAt: null,
      endsAt: verifiedOption.endsAt,
    });
  }
  return offers;
}

export async function refreshSteamFreeOffers(signal?: AbortSignal, regions: readonly OffersRegionKey[] = REGION_ORDER): Promise<OffersSnapshot> {
  return runDualRegion(
    "offers.steam-free",
    (region) => {
      const cfg = OFFERS_REGIONS[region];
      return refreshFreeSource(
        region,
        { id: "steam", name: "Steam", url: cfg.steamFreeGamesPage },
        (sig) => collectSteamFreeOffers(cfg, sig),
        signal,
      );
    },
    regions,
    signal,
  );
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

async function refreshSteamPricesForRegion(region: OffersRegionKey, appids: number[], signal?: AbortSignal): Promise<OffersSnapshot> {
  const cfg = OFFERS_REGIONS[region];
  const previousSnap = await loadOffersSnapshot();
  const previous = readRegion(previousSnap, region);
  const before = new Map([...(previous.steamHistory ?? []), ...previous.steam].filter((game) => game.currency === cfg.currency).map((game) => [game.appid, game]));
  const now = new Date();
  const since = previous.priceSince ?? beijingDate(now);
  const games: SteamPriceWatch[] = [];
  // Three different outcomes, kept apart: a game the store no longer offers is gone, a game without a
  // native-region price is not a deal, and a read that failed keeps the entry it had instead of losing it.
  let delisted = 0;
  const failed: Array<{ appid: number; error: string }> = [];
  for (const appid of appids) {
    try {
      const details = await getJson<Record<string, SteamAppDetails>>(`${OFFERS.steamAppDetails}?appids=${appid}&cc=${cfg.steamCc}&l=${cfg.steamLang}`, { signal });
      const data = details[String(appid)];
      const price = data?.data?.price_overview;
      const title = data?.data?.name?.trim();
      if (!data?.success || !title) { delisted += 1; continue; }
      if (!price || price.currency !== cfg.currency || typeof price.final !== "number" || typeof price.initial !== "number" || price.initial <= 0) continue;
      const old = before.get(appid);
      const isNewLow = !!old && price.final < old.trackedLow;
      games.push({
        appid, title,
        url: `https://store.steampowered.com/app/${appid}/`,
        image: validImageUrl(data.data?.header_image) ? { url: data.data.header_image, width: 460, height: 215, alt: title, sourceUrl: `https://store.steampowered.com/app/${appid}/`, type: "game-cover" } : null,
        currency: price.currency,
        normalPrice: price.initial,
        finalPrice: price.final,
        discountPercent: typeof price.discount_percent === "number" ? price.discount_percent : Math.max(0, Math.round((1 - price.final / price.initial) * 100)),
        trackedLow: isNewLow ? price.final : old?.trackedLow ?? price.final,
        trackedLowAt: isNewLow ? now.toISOString() : old?.trackedLowAt ?? now.toISOString(),
        isNewLow,
      });
    } catch (error) {
      signal?.throwIfAborted();
      const message = error instanceof Error ? error.message : String(error);
      if (/\bHTTP 404\b/.test(message)) delisted += 1;
      else failed.push({ appid, error: message.slice(0, 200) });
    }
    await sleep(OFFERS.steamPauseMs, undefined, { signal });
  }
  if (!games.length) throw new Error(`Steam price watch (${cfg.country}) read no prices`);
  const covers = await fetchSteamBrowseCovers(games.map((g) => g.appid), cfg, signal);
  for (const game of games) {
    const hd = covers.get(game.appid);
    if (hd) game.image = { ...hd, alt: game.title };
  }
  games.sort((a, b) => b.discountPercent - a.discountPercent || a.finalPrice - b.finalPrice);
  signal?.throwIfAborted();
  const kept = failed.flatMap(({ appid }) => (before.has(appid) ? [before.get(appid)!] : []));
  const status: PriceWatchStatus = {
    at: now.toISOString(),
    status: failed.length ? "partial" : "ok",
    read: games.length,
    delisted,
    kept: kept.length,
    failed,
  };
  const snapshot = await updateOffers((snap) => {
    signal?.throwIfAborted();
    return writeRegion(snap, region, (current) => {
      const history = new Map([...(current.steamHistory ?? []), ...current.steam].filter((game) => game.currency === cfg.currency).map((game) => [game.appid, game]));
      const merged: SteamPriceWatch[] = games.map((game) => {
        const old = history.get(game.appid);
        const isNewLow = !!old && game.finalPrice < old.trackedLow;
        const next = {
          ...game,
          historicalLow: old?.historicalLow,
          trackedLow: isNewLow ? game.finalPrice : old?.trackedLow ?? game.finalPrice,
          trackedLowAt: isNewLow ? now.toISOString() : old?.trackedLowAt ?? now.toISOString(),
          isNewLow,
        };
        history.set(game.appid, next);
        return next;
      });
      for (const game of kept) merged.push(history.get(game.appid) ?? game);
      merged.sort((a, b) => b.discountPercent - a.discountPercent || a.finalPrice - b.finalPrice);
      return {
        ...current,
        steam: merged,
        steamHistory: [...history.values()],
        priceSince: current.priceSince ?? since,
        pricesFetchedAt: new Date().toISOString(),
        pricesStatus: status,
      };
    });
  });
  const key = credential("collectors", "ITAD_API_KEY");
  const regionSteam = readRegion(snapshot, region).steam;
  return key ? refreshSteamHistoricalLows(region, regionSteam, key, signal) : snapshot;
}

export async function refreshSteamPrices(signal?: AbortSignal, regions: readonly OffersRegionKey[] = REGION_ORDER): Promise<OffersSnapshot> {
  const top = await getJson<SteamTopResponse>(OFFERS.steamTopPlayed, { signal });
  const appids = [...new Set((top.response?.ranks ?? []).map((r) => r.appid).filter((id): id is number => typeof id === "number" && id > 0))].slice(0, OFFERS.steamTopLimit);
  if (!appids.length) throw new Error("Steam top-played list was empty");
  signal?.throwIfAborted();
  return runDualRegion("offers.steam-prices", (region) => refreshSteamPricesForRegion(region, appids, signal), regions, signal);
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
async function refreshSteamHistoricalLows(region: OffersRegionKey, games: SteamPriceWatch[], key: string, signal?: AbortSignal): Promise<OffersSnapshot> {
  const cfg = OFFERS_REGIONS[region];
  const request = async <T>(path: string, body?: string[]): Promise<T> => {
    try {
      return await getJson<T>(`${OFFERS.itadApi}${path}`, {
        method: body ? "POST" : "GET", headers: { "content-type": "application/json", "ITAD-API-Key": key },
        redirect: "error", signal,
        ...(body ? { body: JSON.stringify(body) } : {}),
      }, 30_000);
    } catch (error) {
      signal?.throwIfAborted();
      // Fetch/header errors can include request details. Never put a key or raw provider body in logs.
      const status = error instanceof Error ? /HTTP (\d{3})$/.exec(error.message)?.[1] : undefined;
      throw new Error(`ITAD: ${status ? `HTTP ${status}` : "request failed"}`);
    }
  };
  const mapping = await request<Record<string, string | null>>("/lookup/id/shop/61/v1", games.map((game) => `app/${game.appid}`));
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)) throw new Error("ITAD: invalid Steam app mapping");
  const ids = [...new Set(games.map((game) => mapping[`app/${game.appid}`]).filter((id): id is string => typeof id === "string"))];
  signal?.throwIfAborted();
  if (!ids.length) return loadOffersSnapshot();
  const records = await request<ItadStoreLow[]>(`/games/storelow/v2?country=${cfg.country}&shops=61`, ids);
  if (!Array.isArray(records)) throw new Error("ITAD: invalid historical price response");
  const lows = new Map<number, SteamHistoricalLow>();
  const checkedAt = new Date().toISOString();
  for (const record of records) {
    if (!record?.id || !ids.includes(record.id) || !Array.isArray(record.lows)) throw new Error("ITAD: invalid historical price response");
    const low = record.lows.find((entry) => entry?.shop?.id === 61 && entry.price?.currency === cfg.currency);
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
    lows.set(game.appid, { source: "itad", country: cfg.country, currency: cfg.currency, shop: "Steam", itadId: record.id,
      price: cents, at, checkedAt, url: info.urls!.game!, coverageSince: null });
  }
  signal?.throwIfAborted();
  return updateOffers((snap) => {
    signal?.throwIfAborted();
    return writeRegion(snap, region, (current) => {
      const enrich = (game: SteamPriceWatch): SteamPriceWatch => {
        const low = lows.get(game.appid);
        if (!low || (game.historicalLow && Date.parse(low.checkedAt) <= Date.parse(game.historicalLow.checkedAt))) return game;
        return { ...game, historicalLow: low };
      };
      return { ...current, steam: current.steam.map(enrich), steamHistory: current.steamHistory?.map(enrich) };
    });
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

/** Fetch every page of Steam's regional game discounts. The store can throttle; retry with its Retry-After. */
async function collectSteamSpecials(cfg: OffersRegionConfig, signal?: AbortSignal): Promise<SteamSpecialRow[]> {
  const rows = new Map<number, SteamSpecialRow>();
  let total: number | null = null;
  const sym = cfg.currencySymbol;
  for (let start = 0, page = 0; total === null || start < total; start += 100, page++) {
    let data: { total_count?: number; results_html?: string } | null = null;
    let lastError: unknown;
    for (let attempt = 0; attempt < 5 && !data; attempt++) {
      try {
        const response = await fetch(cfg.steamSpecials.replace("{start}", String(start)), {
          headers: { "user-agent": OFFERS.userAgent, accept: "application/json" }, signal: requestSignal(signal, 30_000),
        });
        if (response.status === 429 || response.status >= 500) {
          const retry = Number(response.headers.get("retry-after") ?? 0);
          await sleep((Number.isFinite(retry) && retry > 0 ? Math.min(retry, 60) : 15) * 1000, undefined, { signal });
          lastError = new Error(`Steam specials: HTTP ${response.status}`);
          continue;
        }
        if (!response.ok) throw new Error(`Steam specials: HTTP ${response.status}`);
        data = await response.json() as { total_count?: number; results_html?: string };
      } catch (error) {
        signal?.throwIfAborted();
        lastError = error;
        if (attempt === 4) break;
        await sleep(3000 * (attempt + 1), undefined, { signal });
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
      if (!finalText.includes(sym) || !originalText.includes(sym)) return;
      if (hasForeignPrice(finalText, cfg.lang) || hasForeignPrice(originalText, cfg.lang)) return;
      const normalPrice = parsePriceTextCents(originalText, sym);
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
    await sleep(OFFERS.steamSpecialsPauseMs, undefined, { signal });
  }
  return [...rows.values()];
}

async function mapSteamApps(appids: number[], key: string, signal?: AbortSignal): Promise<Record<string, string | null>> {
  const mapping: Record<string, string | null> = {};
  for (let i = 0; i < appids.length; i += 200) {
    const batch = appids.slice(i, i + 200);
    const result = await getJson<Record<string, string | null>>(`${OFFERS.itadApi}/lookup/id/shop/61/v1`, {
      method: "POST", headers: { "content-type": "application/json", "ITAD-API-Key": key }, redirect: "error", signal,
      body: JSON.stringify(batch.map((appid) => `app/${appid}`)),
    }, 30_000);
    if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("ITAD: invalid Steam app mapping");
    Object.assign(mapping, result);
    await sleep(400, undefined, { signal });
  }
  return mapping;
}

async function fetchSteamStoreLows(cfg: OffersRegionConfig, ids: string[], key: string, signal?: AbortSignal): Promise<Map<string, ItadStoreLow["lows"]>> {
  const lows = new Map<string, ItadStoreLow["lows"]>();
  for (let i = 0; i < ids.length; i += 200) {
    const batch = ids.slice(i, i + 200);
    const records = await getJson<ItadStoreLow[]>(`${OFFERS.itadApi}/games/storelow/v2?country=${cfg.country}&shops=61`, {
      method: "POST", headers: { "content-type": "application/json", "ITAD-API-Key": key }, redirect: "error", signal,
      body: JSON.stringify(batch),
    }, 30_000);
    if (!Array.isArray(records)) throw new Error("ITAD: invalid historical price response");
    for (const record of records) {
      if (!record?.id || !batch.includes(record.id) || !Array.isArray(record.lows)) throw new Error("ITAD: invalid historical price response");
      lows.set(record.id, record.lows);
    }
    await sleep(400, undefined, { signal });
  }
  if (lows.size === 0) throw new Error("ITAD: no Steam store lows returned");
  return lows;
}

async function refreshSteamStoreLowsForRegion(region: OffersRegionKey, key: string, signal?: AbortSignal): Promise<OffersSnapshot> {
  const cfg = OFFERS_REGIONS[region];
  const specials = await collectSteamSpecials(cfg, signal);
  if (!specials.length) throw new Error(`Steam specials (${cfg.country}) returned no games`);
  const mapping = await mapSteamApps(specials.map((row) => row.appid), key, signal);
  const candidates = specials.flatMap((row) => {
    const id = mapping[`app/${row.appid}`];
    return typeof id === "string" ? [{ row, id }] : [];
  });
  const ids = [...new Set(candidates.map((entry) => entry.id))];
  const lows = await fetchSteamStoreLows(cfg, ids, key, signal);
  const checkedAt = new Date().toISOString();
  const verified: SteamHistoricalLowDeal[] = [];
  for (const { row, id } of candidates) {
    const low = lows.get(id)?.find((entry) => entry?.shop?.id === 61 && entry.price?.currency === cfg.currency);
    const amount = low?.price?.amount;
    const cents = low?.price?.amountInt;
    const at = low?.timestamp;
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0 || typeof cents !== "number" || !Number.isSafeInteger(cents)
      || cents !== Math.round(amount * 100) || typeof at !== "string" || !Number.isFinite(Date.parse(at))) continue;
    if (row.finalPrice > cents) continue;
    verified.push({
      appid: row.appid, title: row.title,
      url: `https://store.steampowered.com/app/${row.appid}/`,
      currency: cfg.currency, normalPrice: row.normalPrice, finalPrice: row.finalPrice,
      discountPercent: row.discountPercent,
      lowPrice: cents, lowAt: at, checkedAt, itadId: id,
      itadUrl: `https://isthereanydeal.com/game/${id}/`,
      image: { url: row.image, width: null, height: null, alt: row.title, sourceUrl: `https://store.steampowered.com/app/${row.appid}/`, type: "game-cover" },
    });
  }
  const steamLowTotal = verified.length;
  const steamLows = verified.slice(0, OFFERS.steamLowLimit);
  const covers = await fetchSteamBrowseCovers(steamLows.map((d) => d.appid), cfg, signal);
  for (const deal of steamLows) {
    const hd = covers.get(deal.appid);
    if (hd) deal.image = { ...hd, alt: deal.title };
  }
  signal?.throwIfAborted();
  return updateOffers((snap) => {
    signal?.throwIfAborted();
    return writeRegion(snap, region, (current) => ({ ...current, steamLows, steamLowTotal, lowsFetchedAt: checkedAt, steamLowOrder: "topsellers" }));
  });
}

/** 仅刷新已保存 offers 快照里 Steam 史低与跟踪价的封面至高清 16:9（不调用 ITAD）。 */
export async function upgradeStoredOfferCovers(signal: AbortSignal = shutdownSignal.signal): Promise<{ zhUpgraded: number; enUpgraded: number }> {
  const snap = await loadOffersSnapshot();
  const zhAppids = [...new Set([...snap.steam.map((g) => g.appid), ...(snap.steamLows ?? []).map((d) => d.appid)])];
  const enSnap = readRegion(snap, "en");
  const enAppids = [...new Set([...enSnap.steam.map((g) => g.appid), ...(enSnap.steamLows ?? []).map((d) => d.appid)])];
  const zhCovers = await fetchSteamBrowseCovers(zhAppids, OFFERS_REGIONS.zh, signal);
  const enCovers = await fetchSteamBrowseCovers(enAppids, OFFERS_REGIONS.en, signal);
  let zhUpgraded = 0;
  let enUpgraded = 0;
  await updateOffers((current) => {
    const apply = (reg: RegionalOffersSnapshot, map: Map<number, RawGameCover>, onHit: () => void): RegionalOffersSnapshot => ({
      ...reg,
      steam: reg.steam.map((g) => {
        const hd = map.get(g.appid);
        if (!hd) return g;
        onHit();
        return { ...g, image: { ...hd, alt: g.title } };
      }),
      steamHistory: reg.steamHistory?.map((g) => {
        const hd = map.get(g.appid);
        return hd ? { ...g, image: { ...hd, alt: g.title } } : g;
      }),
      steamLows: (reg.steamLows ?? []).map((d) => {
        const hd = map.get(d.appid);
        if (!hd) return d;
        onHit();
        return { ...d, image: { ...hd, alt: d.title } };
      }),
    });
    const nextZh = apply(current, zhCovers, () => { zhUpgraded++; });
    return {
      ...current,
      ...nextZh,
      ...(current.en ? { en: apply(current.en, enCovers, () => { enUpgraded++; }) } : {}),
    };
  });
  return { zhUpgraded, enUpgraded };
}

/**
 * "正在史低": current Steam game discounts at or below ITAD's Steam-store low (US/USD and CN/CNY).
 * Use the store's top-selling order, not the size of the discount.
 */
export async function refreshSteamStoreLows(signal?: AbortSignal, regions: readonly OffersRegionKey[] = REGION_ORDER): Promise<OffersSnapshot> {
  signal?.throwIfAborted();
  const key = credential("collectors", "ITAD_API_KEY");
  if (!key) return loadOffersSnapshot();
  return runDualRegion("offers.steam-lows", (region) => refreshSteamStoreLowsForRegion(region, key, signal), regions, signal);
}

/** On startup: the legacy JSON file (if any) is imported here, once, and never on a page read. */
export async function primeOffers(signal = shutdownSignal.signal): Promise<void> {
  signal.throwIfAborted();
  await importLegacyOffers().catch((error) => {
    console.error(JSON.stringify({ level: "warn", msg: "legacy offers import failed", err: logError(error) }));
  }).then((imported) => {
    if (imported) console.log(JSON.stringify({ level: "info", msg: "legacy offers snapshot imported" }));
  });
  signal.throwIfAborted();
  const current = await loadOffersSnapshot();
  const primeFailure = (step: string) => (error: unknown) => {
    signal.throwIfAborted();
    console.error(JSON.stringify({ level: "warn", msg: "prime failed", surface: "offers", step, err: logError(error) }));
  };
  const missingFree: OffersRegionKey[] = [
    ...(!current.freeFetchedAt ? (["zh"] as const) : []),
    ...(!current.en?.freeFetchedAt ? (["en"] as const) : []),
  ];
  if (missingFree.length) await refreshFreeOffers(signal, missingFree).catch(primeFailure("free"));
  const missingSteamFree: OffersRegionKey[] = [
    ...(!current.freeSources?.some((s) => s.id === "steam") ? (["zh"] as const) : []),
    ...(!current.en?.freeSources?.some((s) => s.id === "steam") ? (["en"] as const) : []),
  ];
  if (missingSteamFree.length) await refreshSteamFreeOffers(signal, missingSteamFree).catch(primeFailure("steam-free"));
  const missingPrices: OffersRegionKey[] = [
    ...(!current.pricesFetchedAt ? (["zh"] as const) : []),
    ...(!current.en?.pricesFetchedAt ? (["en"] as const) : []),
  ];
  if (missingPrices.length) await refreshSteamPrices(signal, missingPrices).catch(primeFailure("prices"));
  const missingLows: OffersRegionKey[] = [
    ...(!current.lowsFetchedAt || current.steamLowOrder !== "topsellers" ? (["zh"] as const) : []),
    ...(!current.en?.lowsFetchedAt || current.en?.steamLowOrder !== "topsellers" ? (["en"] as const) : []),
  ];
  if (missingLows.length) await refreshSteamStoreLows(signal, missingLows).catch(primeFailure("lows"));
  signal.throwIfAborted();
}

type FreeSource = NonNullable<OffersResponse["freeSources"]>[number];

async function refreshFreeSource(
  region: OffersRegionKey,
  source: Pick<FreeSource, "id" | "name" | "url">,
  collect: (signal?: AbortSignal) => Promise<FreeOffer[]>,
  signal?: AbortSignal,
): Promise<OffersSnapshot> {
  signal?.throwIfAborted();
  const checkedAt = new Date().toISOString();
  let offers: FreeOffer[] = [];
  let failure: unknown;
  try { offers = await collect(signal); } catch (error) { failure = error; }
  signal?.throwIfAborted();
  const snapshot = await updateOffers((snap) => {
    signal?.throwIfAborted();
    return writeRegion(snap, region, (previous) => {
      const before = previous.freeSources?.find((entry) => entry.id === source.id);
      const free = failure ? previous.free : sortFreeOffers([...previous.free.filter((offer) => offer.sourceId !== source.id), ...offers]);
      const status: FreeSource = {
        ...source,
        checkedAt,
        status: failure ? "error" : "ok",
        fetchedAt: failure ? before?.fetchedAt ?? (source.id === "epic" ? previous.freeFetchedAt : null) : new Date().toISOString(),
        count: free.filter((offer) => offer.sourceId === source.id && isCurrentFreeOffer(offer)).length,
      };
      return {
        ...previous,
        free,
        ...(!failure ? { freeFetchedAt: status.fetchedAt } : {}),
        freeSources: [...(previous.freeSources ?? []).filter((entry) => entry.id !== source.id), status],
      };
    });
  });
  if (failure) throw failure;
  return snapshot;
}
