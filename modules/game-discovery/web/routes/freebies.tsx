// 喜加一：Epic 免费领取、Steam 国区当前史低和本站热门游戏跟踪。
// 数据由 worker 写入快照，页面只读；没有数据时说明正在建立，而不是显示空白表格。
import { useEffect, useState } from "react";
import { Link, useLoaderData, type LoaderFunctionArgs, type MetaArgs } from "react-router";
import type { SiteLang } from "@gamesnews/contracts/locale";
import type { FreeOffer, OffersResponse, RegionalOffersView, SteamHistoricalLowDeal, SteamPriceWatch } from "../../contracts.ts";
import { siteCopy } from "@gamesnews/site";
import { OFFERS, steamLowPageCount } from "../../offers.ts";
import { apiGet, cachedPage } from "@gamesnews/web/lib/api.server.ts";
import { metaLang, t, useDocumentTitle, useLang } from "@gamesnews/web/lib/i18n.tsx";
import { gameHubHref, gameNewsHref } from "../game-links.ts";
import { pageReuse } from "@gamesnews/web/lib/page-reuse.ts";
import { pageMeta, titled } from "@gamesnews/web/lib/seo.ts";
import { fullDateTime, monthDayTime } from "@gamesnews/web/lib/format.ts";
import { beijingDate, beijingDay } from "@gamesnews/contracts/time";
import { PhoneBar } from "@gamesnews/web/components/shell/PhoneBar.tsx";
import { IntentLink } from "@gamesnews/web/components/ui/IntentLink.tsx";
import { PillTabs } from "@gamesnews/web/components/ui/Tabs.tsx";
import { EmptyState } from "@gamesnews/web/components/ui/Page.tsx";
import { ContentImage } from "@gamesnews/web/components/ui/ContentImage.tsx";
import { IconExternal, IconSearch } from "@gamesnews/web/components/icons.tsx";
import { Pagination } from "@gamesnews/web/features/feed/DayList.tsx";
import type { Screen } from "@gamesnews/web/components/shell/screens.ts";

export const handle: Screen = { tab: "freebies", name: "喜加一", nameEn: "Freebies" };
export { pageHeaders as headers } from "@gamesnews/web/lib/api.server.ts";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

function sliceRegionLows(reg: RegionalOffersView, steam: boolean, page: number): RegionalOffersView {
  const allLows = (reg.steamLows ?? []).slice(0, OFFERS.steamLowLimit);
  const offset = (page - 1) * OFFERS.steamLowPageSize;
  return {
    ...reg,
    steamLowTotal: reg.steamLowTotal || allLows.length,
    steamLows: steam ? allLows.slice(offset, offset + OFFERS.steamLowPageSize) : [],
  };
}

export async function loader({ request }: LoaderFunctionArgs) {
  const url = new URL(request.url);
  const steam = url.pathname.replace(/\/+$/, "").endsWith("/steam");
  const raw = await apiGet<OffersResponse>("/api/site/offers", { signal: request.signal });
  const lows = (raw.steamLows ?? []).slice(0, OFFERS.steamLowLimit);
  const enLowsCount = Math.min(raw.regions?.en.steamLows?.length ?? 0, OFFERS.steamLowLimit);
  const maxLows = Math.max(lows.length, enLowsCount);
  const pageCount = steam ? steamLowPageCount(maxLows) : 1;
  const requested = Number(url.searchParams.get("page") ?? "1");
  const page = Number.isSafeInteger(requested) && requested > 0 ? Math.min(requested, pageCount) : 1;
  const offset = (page - 1) * OFFERS.steamLowPageSize;
  const data: OffersResponse = {
    ...raw,
    steamLows: steam ? lows.slice(offset, offset + OFFERS.steamLowPageSize) : [],
    ...(raw.regions
      ? {
          regions: {
            en: sliceRegionLows(raw.regions.en, steam, page),
            zh: sliceRegionLows(raw.regions.zh, steam, page),
          },
        }
      : {}),
  };
  return cachedPage(120, { data, steam, page, pageCount, displayedCount: lows.length });
}

function freebiesPageTitle(steam: boolean, lang: SiteLang): string {
  if (lang === "en") {
    return steam ? "Steam Historical Lows: US Store Deals & Price Tracker" : "Freebies: Epic & Steam Free-to-Keep Games";
  }
  return steam ? "Steam 史低：国区当前史低与价格跟踪" : "喜加一：Epic 与 Steam 限时免费领取的游戏";
}

export function meta({ loaderData, matches, location }: MetaArgs & { loaderData?: Awaited<ReturnType<typeof loader>>["data"] }) {
  const lang = metaLang(matches, location);
  const steam = loaderData?.steam ?? false;
  const copy = siteCopy(lang);
  return pageMeta({
    lang,
    title: freebiesPageTitle(steam, lang),
    description: steam
      ? (lang === "en"
          ? `${copy.name} tracks up to ${OFFERS.steamLowLimit} Steam top sellers matching ITAD recorded historical lows, alongside Steam Top 100 price tracking.`
          : `${copy.name} 按 Steam 国区热销顺序展示最多 ${OFFERS.steamLowLimit} 款达到 ITAD 记录史低的游戏。记录仅代表提供方收录范围，不保证覆盖自发售以来全部历史；本站跟踪价不包含此前历史。`)
      : (lang === "en"
          ? "Verified Epic Games Store freebies and official Steam 100%-off free-to-keep giveaways with original price, deadlines, and store links."
          : `Epic Games Store 当前可在国区免费领取的游戏，同步核查 Steam 官方限时 -100% 永久入库活动，含原价、截止时间与商店链接；另附第三方赠品汇总入口。`),
    path: steam ? "/freebies/steam" : "/freebies",
    image: "/og/pages/freebies.png",
  });
}

function price(cents: number, currency: string, lang: SiteLang): string {
  try {
    return new Intl.NumberFormat(lang === "zh" ? "zh-CN" : "en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}

function formatStoreName(storeName: string, store: FreeOffer["store"], fallbackZh: boolean, lang: SiteLang): string {
  if (lang === "en") {
    if (store === "epic" || /epic/i.test(storeName)) return fallbackZh ? "Epic China Store" : "Epic Games Store";
    if (store === "steam" || /steam/i.test(storeName)) return fallbackZh ? "Steam China" : "Steam US";
  }
  return storeName;
}

function deadline(offer: FreeOffer, lang: SiteLang): string | null {
  if (!offer.endsAt) return null;
  const at = Date.parse(offer.endsAt);
  if (!Number.isFinite(at)) return null;
  return monthDayTime(offer.endsAt, lang);
}

/** Formats remaining time until an upcoming giveaway unlocks (`targetIso`). */
export function formatUnlockCountdown(targetIso: string, nowMs: number, lang: SiteLang): string | null {
  const target = Date.parse(targetIso);
  if (!Number.isFinite(target)) return null;
  const diffSec = Math.floor((target - nowMs) / 1000);
  if (diffSec <= 0) {
    return lang === "zh" ? "已到解锁时间，请前往商店查看" : "Unlock time reached — check the store";
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  const days = Math.floor(diffSec / 86_400);
  const hours = Math.floor((diffSec % 86_400) / 3_600);
  const minutes = Math.floor((diffSec % 3_600) / 60);
  const seconds = diffSec % 60;
  if (lang === "zh") {
    if (days > 0) return `距解锁还有 ${days} 天 ${pad(hours)} 小时 ${pad(minutes)} 分 ${pad(seconds)} 秒`;
    if (hours > 0) return `距解锁还有 ${hours} 小时 ${pad(minutes)} 分 ${pad(seconds)} 秒`;
    return `距解锁还有 ${minutes} 分 ${pad(seconds)} 秒`;
  }
  if (days > 0) return `Unlocks in ${days}d ${pad(hours)}h ${pad(minutes)}m ${pad(seconds)}s`;
  if (hours > 0) return `Unlocks in ${hours}h ${pad(minutes)}m ${pad(seconds)}s`;
  return `Unlocks in ${minutes}m ${pad(seconds)}s`;
}

function UnlockCountdown({ target, lang, nowMs }: { target: string; lang: SiteLang; nowMs: number }) {
  const text = formatUnlockCountdown(target, nowMs, lang);
  if (!text) return null;
  return (
    <p className="mt-0.5 num font-medium text-accent" data-countdown-to={target} suppressHydrationWarning>
      {text}
    </p>
  );
}

function FreeCard({ offer, index, fallbackZh }: { offer: FreeOffer; index: number; fallbackZh: boolean }) {
  const lang = useLang();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const upcoming = !!offer.startsAt && Date.parse(offer.startsAt) > nowMs;
  useEffect(() => {
    if (!offer.startsAt || Date.parse(offer.startsAt) <= Date.now()) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [offer.startsAt]);
  const from = upcoming ? monthDayTime(offer.startsAt!, lang) : null;
  const until = deadline(offer, lang);
  const storeLabel = formatStoreName(offer.storeName, offer.store, fallbackZh || offer.currency === "CNY", lang);
  const mystery = offer.mystery === true;
  return (
    <article className="card flex flex-col gap-3 p-4 lg:p-5">
      <ContentImage image={offer.image} alt={offer.title} priority={index === 0} eager={index === 1} maxWidth={1200} className="w-full" sizes="(min-width: 1280px) 560px, (min-width: 640px) calc(50vw - 44px), calc(100vw - 64px)" />
      <div className="flex flex-wrap items-center gap-2 text-[12px]">
        <span className="rounded-full bg-accent-soft px-2 py-0.5 font-semibold text-accent">{storeLabel}</span>
        {mystery && (
          <span className="rounded-full bg-well px-2 py-0.5 font-medium text-ink-2">{t(lang, "Mystery Game", "神秘游戏")}</span>
        )}
        {lang === "en" && (fallbackZh || offer.currency === "CNY") && (
          <span className="rounded-full border border-line bg-bg-sunk px-2 py-0.5 text-[11px] font-medium text-ink-3">CNY ¥ · China Store</span>
        )}
        {upcoming
          ? <span className="text-ink-4">{mystery ? t(lang, "Unlocking soon", "等待解锁") : t(lang, "Starting soon", "即将开始")}</span>
          : <span className="text-ok">{t(lang, "Claim now", "现在可领")}</span>}
      </div>
      <h2 className="text-[17px] font-semibold leading-snug text-ink">
        {mystery ? offer.title : (
          <IntentLink to={gameHubHref(offer.slug, offer.title)} className="hover:text-accent hover:underline">
            {offer.title}
          </IntentLink>
        )}
      </h2>
      <div className="mt-auto flex flex-wrap items-end justify-between gap-3">
        <div className="text-[13px] text-ink-3">
          {offer.originalPrice !== null && (
            <p>
              <span className="text-ink-4 line-through">{price(offer.originalPrice, offer.currency, lang)}</span>{" "}
              <span className="font-semibold text-accent">{t(lang, "Free", "免费")}</span>
            </p>
          )}
          {upcoming && offer.startsAt && <UnlockCountdown target={offer.startsAt} lang={lang} nowMs={nowMs} />}
          {from && <p className="mt-0.5 text-ink-4">{t(lang, `Starts ${from}`, `开始 ${from}`)}</p>}
          {until && <p className="mt-0.5 text-ink-4">{t(lang, `Ends ${until}`, `截至 ${until}`)}</p>}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {!mystery && (
            <Link to={gameNewsHref(offer.title)}
              className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-full border border-line px-3 text-[12.5px] font-medium text-ink-2 hover:border-accent hover:text-accent">
              <IconSearch size={13} />
              {t(lang, "Site news", "站内动态")}
            </Link>
          )}
          <a href={offer.url} target="_blank" rel="noopener noreferrer nofollow"
            className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-full bg-accent px-3.5 text-[13px] font-semibold text-white">
            {mystery ? t(lang, "View on Epic", "前往 Epic 查看") : t(lang, "Claim", "去领取")}
            <IconExternal size={14} />
          </a>
        </div>
      </div>
    </article>
  );
}

function LowRow({ deal, index }: { deal: SteamHistoricalLowDeal; index: number }) {
  const lang = useLang();
  return (
    <li className={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-4 py-3 lg:grid-cols-[minmax(0,1fr)_56px_110px_minmax(0,200px)] lg:px-5${index >= 4 ? " cv-row" : ""}`}>
      <div className="flex min-w-0 items-center gap-3">
        <ContentImage image={deal.image} alt={deal.title} priority={index === 0} eager={index > 0 && index < 5} maxWidth={720} className="w-24 sm:w-32" sizes="(min-width: 640px) 128px, 96px" />
        <IntentLink to={gameHubHref(deal.slug, deal.title)} className="min-w-0 text-[14.5px] font-medium text-ink hover:text-accent hover:underline">
          <span className="line-clamp-2">{deal.title}</span>
        </IntentLink>
      </div>
      <span className="justify-self-end rounded-full bg-hot/10 px-2 py-0.5 text-[12px] font-bold text-hot lg:justify-self-center">-{deal.discountPercent}%</span>
      <div className="col-span-2 flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-[13px] text-ink-3 lg:col-span-1 lg:justify-end">
        <span className="lg:hidden">{t(lang, "Now", "现价")}</span>
        <span className="num text-[15px] font-semibold text-ink">{price(deal.finalPrice, deal.currency, lang)}</span>
        {deal.normalPrice > deal.finalPrice && <span className="text-[12px] text-ink-4 line-through">{price(deal.normalPrice, deal.currency, lang)}</span>}
      </div>
      <div className="col-span-2 min-w-0 space-y-1 text-[12px] leading-relaxed text-ink-4 lg:col-span-1 lg:text-right">
        <p>{t(lang, "ITAD low", "ITAD 记录史低")} <span className="num font-semibold text-ink">{price(deal.lowPrice, deal.currency, lang)}</span></p>
        <p>{t(lang, "Low on", "低价发生")} <time dateTime={deal.lowAt}>{beijingDate(deal.lowAt)}</time></p>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 lg:justify-end">
          <a href={deal.url} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-ink-3 hover:text-accent hover:underline">
            Steam <IconExternal size={12} />
          </a>
          <a href={deal.itadUrl} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-accent hover:underline">
            {t(lang, "ITAD page", "ITAD 原始页面")} <IconExternal size={12} />
          </a>
          <Link to={gameNewsHref(deal.title)} className="inline-flex items-center gap-1 text-ink-3 hover:text-accent hover:underline">
            <IconSearch size={11} />
            {t(lang, "Site news", "站内动态")}
          </Link>
        </div>
      </div>
    </li>
  );
}

function verifiedHistory(game: SteamPriceWatch) {
  const low = game.historicalLow;
  const expectedCountry = game.currency === "USD" ? "US" : "CN";
  if (!low || low.source !== "itad" || low.country !== expectedCountry || low.currency !== game.currency || low.shop !== "Steam"
    || !Number.isSafeInteger(low.price) || low.price < 0 || typeof low.itadId !== "string" || !low.itadId.trim()) return null;
  if ([low.at, low.checkedAt].some(at => typeof at !== "string" || !Number.isFinite(Date.parse(at)))) return null;
  try {
    const url = new URL(low.url);
    if (url.protocol !== "https:" || url.hostname !== "isthereanydeal.com" || !url.pathname.startsWith("/game/")) return null;
  } catch { return null; }
  return low;
}

function SteamRow({ game }: { game: SteamPriceWatch }) {
  const lang = useLang();
  const newLow = game.isNewLow === true;
  const historicalLow = verifiedHistory(game);
  return (
    <li className="cv-row grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-4 py-3 lg:grid-cols-[minmax(0,1fr)_48px_100px_minmax(0,180px)] lg:px-5">
      <div className="flex min-w-0 items-center gap-3">
        <ContentImage image={game.image} alt={game.title} maxWidth={720} className="w-24 sm:w-32" sizes="(min-width: 640px) 128px, 96px" />
        <IntentLink to={gameHubHref(game.slug, game.title)} className="min-w-0 text-[14.5px] font-medium text-ink hover:text-accent hover:underline">
          <span className="line-clamp-2">{game.title}</span>
        </IntentLink>
      </div>
      <span className="justify-self-end rounded-full bg-hot/10 px-2 py-0.5 text-[12px] font-bold text-hot lg:justify-self-center">-{game.discountPercent}%</span>
      <div className="col-span-2 flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-[13px] text-ink-3 lg:col-span-1 lg:justify-end">
        <span className="lg:hidden">{t(lang, "Now", "现价")}</span>
        <span className="num text-[15px] font-semibold text-ink">{price(game.finalPrice, game.currency, lang)}</span>
        {game.normalPrice > game.finalPrice && <span className="text-[12px] text-ink-4 line-through">{price(game.normalPrice, game.currency, lang)}</span>}
      </div>
      <div className="col-span-2 min-w-0 space-y-2 text-[12px] leading-relaxed text-ink-4 lg:col-span-1 lg:text-right">
        {historicalLow ? <div>
          <p>{t(lang, "ITAD low", "ITAD 记录史低")} <span className="num font-semibold text-ink">{price(historicalLow.price, historicalLow.currency, lang)}</span></p>
          <p>{historicalLow.country === "US" ? t(lang, "Steam US · USD", "Steam 美区 · USD") : t(lang, "Steam China · CNY", "Steam 国区 · CNY")}</p>
          <p>{t(lang, "Low on", "低价发生")} <time dateTime={historicalLow.at}>{beijingDate(historicalLow.at)}</time></p>
          <a href={historicalLow.url} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-accent hover:underline">
            {t(lang, "ITAD page", "ITAD 原始页面")} <IconExternal size={12} />
          </a>
        </div> : <p>{t(lang, "No verified ITAD history yet", "暂无已核实历史价")}</p>}
        <div>
          <p>{t(lang, "Tracked low", "本站跟踪最低")} <span className="num">{price(game.trackedLow, game.currency, lang)}</span></p>
          <p>{beijingDay(game.trackedLowAt, lang)}{newLow ? t(lang, " · New tracked low", " · 跟踪期新低") : ""}</p>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 lg:justify-end">
          <a href={game.url} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-ink-3 hover:text-accent hover:underline">
            Steam <IconExternal size={12} />
          </a>
          <Link to={gameNewsHref(game.title)} className="inline-flex items-center gap-1 text-ink-3 hover:text-accent hover:underline">
            <IconSearch size={11} />
            {t(lang, "Site news", "站内动态")}
          </Link>
        </div>
      </div>
    </li>
  );
}

function MoreFreeGames() {
  const lang = useLang();
  const more = siteCopy(lang).moreFreeGames;
  if (!more) return null;
  return (
    <section className="card mt-6 p-4 lg:p-5" aria-label={t(lang, "More giveaways", "更多赠品")}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-[17px] font-semibold text-ink">{t(lang, "More Giveaways", "更多赠品")}</h2>
          <p className="mt-1 text-[12px] leading-relaxed text-ink-4">
            {t(lang, `${more.note}. Not individually verified by GAMESNEWS and excluded from the verified official freebies above.`, `${more.note}。本站不逐项核实，也不把它计入上方已核实的官方活动。`)}
          </p>
        </div>
        <a href={more.url} target="_blank" rel="noopener noreferrer nofollow"
          className="inline-flex min-h-9 shrink-0 items-center gap-1 self-start rounded-full border border-line-strong px-3.5 text-[13px] font-semibold text-ink hover:border-accent hover:text-accent sm:self-auto">
          {t(lang, `Open ${more.name}`, `打开 ${more.name}`)}
          <IconExternal size={14} />
        </a>
      </div>
    </section>
  );
}

export default function FreebiesPage() {
  const lang = useLang();
  const { data, steam, page, pageCount, displayedCount } = useLoaderData<typeof loader>();
  const tab = steam ? "steam" : "free";
  useDocumentTitle(titled(freebiesPageTitle(steam, lang), lang));

  const zhReg: RegionalOffersView = data.regions?.zh ?? data;
  const enReg: RegionalOffersView | undefined = data.regions?.en;

  const freeUsingZhFallback = lang === "en" && (!enReg || enReg.free.length === 0) && zhReg.free.length > 0;
  const freeView: RegionalOffersView = lang === "en" ? (enReg && enReg.free.length > 0 ? enReg : zhReg.free.length > 0 ? zhReg : (enReg ?? zhReg)) : zhReg;

  const lowsEnHasData = Boolean(enReg && ((enReg.steamLowTotal ?? 0) > 0 || (enReg.steamLows?.length ?? 0) > 0));
  const lowsZhHasData = (zhReg.steamLowTotal ?? 0) > 0 || (zhReg.steamLows?.length ?? 0) > 0;
  const lowsUsingZhFallback = lang === "en" && !lowsEnHasData && lowsZhHasData;
  const lowsView: RegionalOffersView = lang === "en" ? (lowsEnHasData ? enReg! : lowsZhHasData ? zhReg : (enReg ?? zhReg)) : zhReg;
  const steamLows = lowsView.steamLows ?? [];
  const lowsTotalCount = lowsView.steamLowTotal || displayedCount || steamLows.length;
  const lowsCurrency = steamLows[0]?.currency ?? (lowsUsingZhFallback || lang === "zh" ? "CNY" : "USD");

  const trackedEnHasData = Boolean(enReg && enReg.steam.length > 0);
  const trackedUsingZhFallback = lang === "en" && !trackedEnHasData && zhReg.steam.length > 0;
  const trackedView: RegionalOffersView = lang === "en" ? (trackedEnHasData ? enReg! : zhReg.steam.length > 0 ? zhReg : (enReg ?? zhReg)) : zhReg;
  const trackedCurrency = trackedView.steam[0]?.currency ?? (trackedUsingZhFallback || lang === "zh" ? "CNY" : "USD");

  const headerTimestamp = tab === "steam"
    ? (lowsView.pricesFetchedAt || trackedView.pricesFetchedAt)
    : freeView.freeFetchedAt;

  return (
    <div className="pb-8">
      <PhoneBar title={t(lang, "Freebies", "喜加一")} large />
      <div className="hidden items-end justify-between gap-4 lg:flex">
        <div>
          <h1 className="text-[24px] font-semibold leading-[1.3] text-ink">{t(lang, "Freebies & Deals", "喜加一")}</h1>
          <p className="mt-1 text-[13px] text-ink-3">
            {t(lang, "Claim free-to-keep giveaways right away, or wait for verified Steam historical lows. Terms, regions, and deadlines follow the store.", "能白拿的先拿，想买的等史低。领取条件、地区与期限以商店为准。")}
          </p>
        </div>
        <span className="text-[12px] text-ink-4">
          {tab === "steam"
            ? headerTimestamp ? t(lang, `Prices updated ${fullDateTime(headerTimestamp, lang)}`, `价格更新于 ${fullDateTime(headerTimestamp, lang)}`) : t(lang, "Syncing price data…", "价格数据正在建立")
            : headerTimestamp ? t(lang, `List updated ${fullDateTime(headerTimestamp, lang)}`, `免费名单更新于 ${fullDateTime(headerTimestamp, lang)}`) : t(lang, "Syncing freebies…", "名单正在建立")}
        </span>
      </div>

      <div className="mb-5 mt-3 lg:mt-4">
        <PillTabs
          layoutId="freebies-tabs"
          label={t(lang, "Freebies sections", "喜加一栏目")}
          active={tab}
          items={[
            { key: "free", label: t(lang, "Free Games", "免费领取"), to: "/freebies" },
            { key: "steam", label: t(lang, "Steam Historical Lows", "Steam 史低"), to: "/freebies/steam" },
          ]}
        />
      </div>

      {tab === "free" && <>
        <div className="mb-5 space-y-1 text-[12px] leading-relaxed text-ink-4" aria-label={t(lang, "Freebies source status", "免费活动来源状态")}>
          {(freeView.freeSources ?? []).map(source => <p key={source.id}>
            <a href={source.url} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">{source.name}</a>
            {` · ${source.status === "error"
              ? t(lang, "Update failed; keeping valid entries", "更新失败，保留仍有效的旧记录")
              : source.count
                ? t(lang, `${source.count} active`, `已收录 ${source.count} 项`)
                : t(lang, "Checked, none active right now", "核查成功，暂无符合条件的条目")}`}
            {` · ${t(lang, "Checked", "最近核查")} ${fullDateTime(source.checkedAt, lang)} · ${t(lang, "Last sync", "最后成功")} ${source.fetchedAt ? fullDateTime(source.fetchedAt, lang) : t(lang, "None yet", "尚无成功记录")}`}
          </p>)}
          {!freeView.freeSources?.some(source => source.id === "epic") && (
            <p>Epic · {freeView.freeFetchedAt ? `${t(lang, "Last sync", "最后成功")} ${fullDateTime(freeView.freeFetchedAt, lang)}` : t(lang, "None yet", "尚无成功记录")}</p>
          )}
        </div>
        {freeView.free.length ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:gap-4">
            {freeView.free.map((offer, index) => <FreeCard key={`${offer.sourceId ?? offer.store}-${offer.url}-${offer.startsAt ?? ""}`} offer={offer} index={index} fallbackZh={freeUsingZhFallback} />)}
          </div>
        ) : (
          <EmptyState title={t(lang, "No verified free giveaways right now", "当前没有已核实的免费领取活动")}>
            {t(
              lang,
              <>No Epic weekly freebies or official Steam -100% free-to-keep giveaways match right now; unverified promos are omitted. Browse <Link to="/picks" className="text-accent hover:underline">Game Picks</Link> for hand-picked recommendations.</>,
              <>暂无符合条件的 Epic 周免或 Steam 官方限时 -100% 永久入库活动；其他平台不定期，未核实的不展示。也可以到 <Link to="/picks" className="text-accent hover:underline">游戏推荐</Link> 看看值得玩的。</>,
            )}
          </EmptyState>
        )}
        <MoreFreeGames />
        <p className="mt-4 text-[12px] leading-relaxed text-ink-4">
          {t(
            lang,
            "Only verified Epic Games Store weekly/vault giveaways and official Steam -100% free-to-keep promotions (excluding free weekends and permanent F2P titles, with an explicit schedule window; Epic mystery games omit price before unlock) are listed above. Eligibility, region, and dates follow the store page.",
            "上方只收录已核实的 Epic Games Store 周免/假日神秘游戏与 Steam 官方限时 -100% 永久入库活动（排除免费周末试玩与长期免费 F2P 游戏，均带明确时间窗口；Epic 神秘游戏解锁前暂不展示原价）；领取条件、地区与期限以商店页面为准。其他平台不定期赠送，未取得可靠来源的活动不展示。",
          )}
        </p>
      </>}

      {tab === "steam" && <>
        <section className="mb-8" aria-label={t(lang, "Current historical lows", "正在史低")}>
          <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-[17px] font-semibold text-ink">
                  {t(lang, `Historical Lows · ${lowsTotalCount}`, `正在史低 · ${lowsTotalCount} 款`)}
                </h2>
                {lowsUsingZhFallback && (
                  <span className="rounded-full border border-line bg-bg-sunk px-2 py-0.5 text-[11px] font-medium text-ink-3">CNY ¥ · China Store</span>
                )}
              </div>
              <p className="mt-1 text-[12px] leading-relaxed text-ink-4">
                {lowsCurrency === "USD"
                  ? t(lang, `Sorted by Steam US top sellers, showing up to ${OFFERS.steamLowLimit} games at or below ITAD recorded historical lows.`, `按 Steam 美区热销顺序，最多展示 ${OFFERS.steamLowLimit} 款达到 ITAD 记录史低的游戏。`)
                  : t(lang, `Sorted by Steam China top sellers, showing up to ${OFFERS.steamLowLimit} games at or below ITAD recorded historical lows.`, `按 Steam 国区热销顺序，最多展示 ${OFFERS.steamLowLimit} 款当前价格不高于 ITAD 记录史低的游戏。`)}
              </p>
              <p className="mt-1 text-[12px] text-ink-4">
                {lowsView.lowsFetchedAt ? t(lang, `Updated ${fullDateTime(lowsView.lowsFetchedAt, lang)}`, `名单更新于 ${fullDateTime(lowsView.lowsFetchedAt, lang)}`) : t(lang, "Syncing list…", "名单正在建立")}
              </p>
            </div>
            <a href="https://isthereanydeal.com/" target="_blank" rel="noopener noreferrer nofollow"
              className="inline-flex min-h-9 shrink-0 items-center gap-1 self-start rounded-full border border-line-strong px-3.5 text-[13px] font-semibold text-ink hover:border-accent hover:text-accent">
              {t(lang, "More deals on IsThereAnyDeal", "去 IsThereAnyDeal 看更多优惠")} <IconExternal size={14} />
            </a>
          </div>
          {steamLows.length ? (
            <div className="card overflow-hidden">
              <div className="hidden grid-cols-[minmax(0,1fr)_56px_110px_minmax(0,200px)] gap-x-3 border-b border-line-soft px-5 py-2.5 text-[12px] font-semibold text-ink-4 lg:grid">
                <span>{lowsCurrency === "USD" ? t(lang, "Game · Steam US", "游戏 · Steam 美区") : t(lang, "Game · Steam China", "游戏 · Steam 国区")}</span>
                <span className="text-center">{t(lang, "Off", "折扣")}</span>
                <span className="text-right">{t(lang, `Price · ${lowsCurrency}`, `现价 · ${lowsCurrency}`)}</span>
                <span className="text-right">{t(lang, "ITAD Historical Low", "ITAD 记录史低")}</span>
              </div>
              <ul className="divide-y divide-line-soft">
                {steamLows.map((deal, index) => <LowRow key={deal.appid} deal={deal} index={index} />)}
              </ul>
            </div>
          ) : (
            <EmptyState title={lowsView.lowsFetchedAt ? t(lang, "No verified Steam historical lows among top sellers right now", "热销游戏中暂无已核实的 Steam 国区史低") : t(lang, "Building verified historical lows list", "热销史低名单正在建立")}>
              {t(lang, "Only games verified against native Steam store historical lows are displayed—never estimates or cross-store conversions.", "只展示与 Steam 商店历史低价核对过的游戏，不用估算或跨店价格填充。")}
            </EmptyState>
          )}
          {pageCount > 1 && <Pagination page={page} pageCount={pageCount} href={n => n === 1 ? "/freebies/steam" : `/freebies/steam?page=${n}`} />}
        </section>

        <details className="card p-4" aria-label={t(lang, "Top played price tracker", "热门游戏跟踪")}>
          <summary className="cursor-pointer text-[15px] font-semibold text-ink">
            {t(lang, `Top-Played Price Tracker · ${trackedView.steam.length}`, `热门游戏价格跟踪 · ${trackedView.steam.length} 款`)}
            {trackedUsingZhFallback && (
              <span className="ml-2 rounded-full border border-line bg-bg-sunk px-2 py-0.5 text-[11px] font-medium text-ink-3">CNY ¥ · China Store</span>
            )}
          </summary>
          <div className="mb-3 mt-2">
            <p className="mt-1 text-[12px] leading-relaxed text-ink-4">
              {t(
                lang,
                `Currently discounted titles from Steam's Top 100 most-played games; tracked lowest price recorded since ${trackedView.priceSince ?? "tracking began"}.`,
                `Steam 最热玩前 100 中当前有折扣的游戏；本站从 ${trackedView.priceSince ?? "开始跟踪"} 起记录${trackedCurrency === "USD" ? "美区" : "国区"}最低到手价。`,
              )}
            </p>
          </div>
          {trackedView.steam.length ? (
            <div className="card overflow-hidden">
              <div className="hidden grid-cols-[minmax(0,1fr)_48px_100px_minmax(0,180px)] gap-x-3 border-b border-line-soft px-5 py-2.5 text-[12px] font-semibold text-ink-4 lg:grid">
                <span>{trackedCurrency === "USD" ? t(lang, "Game · Steam US", "游戏 · Steam 美区") : t(lang, "Game · Steam China", "游戏 · Steam 国区")}</span>
                <span className="text-center">{t(lang, "Off", "折扣")}</span>
                <span className="text-right">{t(lang, `Price · ${trackedCurrency}`, `现价 · ${trackedCurrency}`)}</span>
                <span className="text-right">{t(lang, "ITAD Low / Tracked Low", "ITAD 记录史低 / 本站跟踪最低")}</span>
              </div>
              <ul className="divide-y divide-line-soft">
                {trackedView.steam.map((game) => <SteamRow key={game.appid} game={game} />)}
              </ul>
            </div>
          ) : (
            <EmptyState title={t(lang, "Building price history", "还在建立价格档案")}>
              {t(lang, "Steam prices are checked daily; discounted top-played games will appear here after the first sync.", "Steam 价格每天读取一次，第一次完成后这里会列出热门游戏的折扣与跟踪最低价。")}
            </EmptyState>
          )}
        </details>

        <div className="mt-4 space-y-1 text-[12px] leading-relaxed text-ink-4">
          <p>
            {t(
              lang,
              '"Historical Lows" counts base games currently at or below their ITAD-recorded Steam historical low. Coverage start dates are unknown and full history back to launch is not guaranteed; DLCs, bundles, and key-shop prices are excluded.',
              "“正在史低”只统计当前 Steam 在售且价格不高于 ITAD 记录的 Steam 商店史低的游戏；历史覆盖起点未知，不保证覆盖自发售以来的全部历史。DLC、捆绑包和跨店价格不参与。",
            )}
          </p>
          <p>
            {t(
              lang,
              `"Price Tracker" reflects the lowest price observed by GAMESNEWS since ${trackedView.priceSince ?? "tracking began"} (prior history is not included); store checkout governs final pricing.`,
              `“热门游戏跟踪”是本站从 ${trackedView.priceSince ?? "开始跟踪"} 起记录的 Steam 商店最低到手价，不包含此前历史；实际购买价以商店结算为准。`,
            )}
          </p>
        </div>
      </>}
    </div>
  );
}
