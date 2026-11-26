// 喜加一：Epic 免费领取、Steam 国区当前史低和本站热门游戏跟踪。
// 数据由 worker 写入快照，页面只读；没有数据时说明正在建立，而不是显示空白表格。
import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import type { FreeOffer, OffersResponse, SteamHistoricalLowDeal, SteamPriceWatch } from "../../contracts.ts";
import { SITE } from "@aihot/site";
import { OFFERS, steamLowPageCount } from "../../offers.ts";
import { apiGet, cachedPage } from "@aihot/web/lib/api.server.ts";
import { gameNewsHref } from "../game-links.ts";
import { pageReuse } from "@aihot/web/lib/page-reuse.ts";
import { pageMeta } from "@aihot/web/lib/seo.ts";
import { fullDateTime, monthDayTime } from "@aihot/web/lib/format.ts";
import { beijingDate, beijingDay } from "@aihot/contracts/time";
import { PhoneBar } from "@aihot/web/components/shell/PhoneBar.tsx";
import { PillTabs } from "@aihot/web/components/ui/Tabs.tsx";
import { EmptyState } from "@aihot/web/components/ui/Page.tsx";
import { ContentImage } from "@aihot/web/components/ui/ContentImage.tsx";
import { IconExternal, IconSearch } from "@aihot/web/components/icons.tsx";
import { Pagination } from "@aihot/web/features/feed/DayList.tsx";
import type { Screen } from "@aihot/web/components/shell/screens.ts";

export const handle: Screen = { tab: "freebies", name: "喜加一" };
export { pageHeaders as headers } from "@aihot/web/lib/api.server.ts";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ request }: LoaderFunctionArgs) {
  const url = new URL(request.url);
  const steam = url.pathname.replace(/\/+$/, "").endsWith("/steam");
  const raw = await apiGet<OffersResponse>("/api/site/offers", { signal: request.signal });
  const lows = (raw.steamLows ?? []).slice(0, OFFERS.steamLowLimit);
  const pageCount = steam ? steamLowPageCount(lows.length) : 1;
  const requested = Number(url.searchParams.get("page") ?? "1");
  const page = Number.isSafeInteger(requested) && requested > 0 ? Math.min(requested, pageCount) : 1;
  const offset = (page - 1) * OFFERS.steamLowPageSize;
  const data = { ...raw, steamLows: steam ? lows.slice(offset, offset + OFFERS.steamLowPageSize) : [] };
  return cachedPage(120, { data, steam, page, pageCount, displayedCount: lows.length });
}

export function meta({ loaderData }: { loaderData?: Awaited<ReturnType<typeof loader>>["data"] }) {
  const steam = loaderData?.steam ?? false;
  return pageMeta({
    title: steam ? "Steam 史低：国区当前史低与价格跟踪" : "喜加一：Epic 与 Steam 限时免费领取的游戏",
    description: steam
      ? `${SITE.name} 按 Steam 国区热销顺序展示最多 ${OFFERS.steamLowLimit} 款达到 ITAD 记录史低的游戏。记录仅代表提供方收录范围，不保证覆盖自发售以来全部历史；本站跟踪价不包含此前历史。`
      : `Epic Games Store 当前可在国区免费领取的游戏，同步核查 Steam 官方限时 -100% 永久入库活动，含原价、截止时间与商店链接；另附第三方赠品汇总入口。`,
    path: steam ? "/freebies/steam" : "/freebies",
    image: "/og/pages/freebies.png",
  });
}

function price(cents: number, currency: string): string {
  try {
    return new Intl.NumberFormat("zh-CN", { style: "currency", currency, maximumFractionDigits: 2 }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}

function deadline(offer: FreeOffer): string | null {
  if (!offer.endsAt) return null;
  const at = Date.parse(offer.endsAt);
  if (!Number.isFinite(at)) return null;
  return monthDayTime(offer.endsAt);
}

function FreeCard({ offer, index }: { offer: FreeOffer; index: number }) {
  const upcoming = !!offer.startsAt && Date.parse(offer.startsAt) > Date.now();
  const from = upcoming ? monthDayTime(offer.startsAt!) : null;
  const until = deadline(offer);
  return (
    <article className="card flex flex-col gap-3 p-4 lg:p-5">
      <ContentImage image={offer.image} alt={offer.title} priority={index === 0} eager={index === 1} maxWidth={1200} className="w-full" sizes="(min-width: 1280px) 560px, (min-width: 640px) calc(50vw - 44px), calc(100vw - 64px)" />
      <div className="flex items-center gap-2 text-[12px]">
        <span className="rounded-full bg-accent-soft px-2 py-0.5 font-semibold text-accent">{offer.storeName}</span>
        {upcoming ? <span className="text-ink-4">即将开始</span> : <span className="text-ok">现在可领</span>}
      </div>
      <h2 className="text-[17px] font-semibold leading-snug text-ink">{offer.title}</h2>
      <div className="mt-auto flex flex-wrap items-end justify-between gap-3">
        <div className="text-[13px] text-ink-3">
          {offer.originalPrice !== null && (
            <p><span className="text-ink-4 line-through">{price(offer.originalPrice, offer.currency)}</span> <span className="font-semibold text-accent">免费</span></p>
          )}
          {from && <p className="mt-0.5 text-ink-4">开始 {from}</p>}
          {until && <p className="mt-0.5 text-ink-4">截至 {until}</p>}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Link to={gameNewsHref(offer.title)}
            className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-full border border-line px-3 text-[12.5px] font-medium text-ink-2 hover:border-accent hover:text-accent">
            <IconSearch size={13} />
            站内动态
          </Link>
          <a href={offer.url} target="_blank" rel="noopener noreferrer nofollow"
            className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-full bg-accent px-3.5 text-[13px] font-semibold text-white">
            去领取
            <IconExternal size={14} />
          </a>
        </div>
      </div>
    </article>
  );
}

function LowRow({ deal, index }: { deal: SteamHistoricalLowDeal; index: number }) {
  return (
    <li className={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-4 py-3 lg:grid-cols-[minmax(0,1fr)_56px_110px_minmax(0,200px)] lg:px-5${index >= 4 ? " cv-row" : ""}`}>
      <div className="flex min-w-0 items-center gap-3">
        <ContentImage image={deal.image} alt={deal.title} priority={index === 0} eager={index > 0 && index < 5} maxWidth={336} className="w-20 sm:w-24" sizes="96px" />
        <a href={deal.url} target="_blank" rel="noopener noreferrer nofollow" className="min-w-0 text-[14.5px] font-medium text-ink hover:text-accent">
          <span className="line-clamp-2">{deal.title}</span>
        </a>
      </div>
      <span className="justify-self-end rounded-full bg-hot/10 px-2 py-0.5 text-[12px] font-bold text-hot lg:justify-self-center">-{deal.discountPercent}%</span>
      <div className="col-span-2 flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-[13px] text-ink-3 lg:col-span-1 lg:justify-end">
        <span className="lg:hidden">现价</span>
        <span className="num text-[15px] font-semibold text-ink">{price(deal.finalPrice, deal.currency)}</span>
        {deal.normalPrice > deal.finalPrice && <span className="text-[12px] text-ink-4 line-through">{price(deal.normalPrice, deal.currency)}</span>}
      </div>
      <div className="col-span-2 min-w-0 space-y-1 text-[12px] leading-relaxed text-ink-4 lg:col-span-1 lg:text-right">
        <p>ITAD 记录史低 <span className="num font-semibold text-ink">{price(deal.lowPrice, deal.currency)}</span></p>
        <p>低价发生 <time dateTime={deal.lowAt}>{beijingDate(deal.lowAt)}</time></p>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 lg:justify-end">
          <a href={deal.itadUrl} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-accent hover:underline">
            ITAD 原始页面 <IconExternal size={12} />
          </a>
          <Link to={gameNewsHref(deal.title)} className="inline-flex items-center gap-1 text-ink-3 hover:text-accent hover:underline">
            <IconSearch size={11} />
            站内动态
          </Link>
        </div>
      </div>
    </li>
  );
}

function verifiedHistory(game: SteamPriceWatch) {
  const low = game.historicalLow;
  if (!low || low.source !== "itad" || low.country !== "CN" || low.currency !== "CNY" || low.shop !== "Steam"
    || !Number.isSafeInteger(low.price) || low.price < 0 || typeof low.itadId !== "string" || !low.itadId.trim()) return null;
  if ([low.at, low.checkedAt].some(at => typeof at !== "string" || !Number.isFinite(Date.parse(at)))) return null;
  try {
    const url = new URL(low.url);
    if (url.protocol !== "https:" || url.hostname !== "isthereanydeal.com" || !url.pathname.startsWith("/game/")) return null;
  } catch { return null; }
  return low;
}

function SteamRow({ game }: { game: SteamPriceWatch }) {
  const newLow = game.isNewLow === true;
  const historicalLow = verifiedHistory(game);
  return (
    <li className="cv-row grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-4 py-3 lg:grid-cols-[minmax(0,1fr)_48px_100px_minmax(0,180px)] lg:px-5">
      <div className="flex min-w-0 items-center gap-3">
        <ContentImage image={game.image} alt={game.title} maxWidth={336} className="w-20 sm:w-24" sizes="96px" />
        <a href={game.url} target="_blank" rel="noopener noreferrer nofollow" className="min-w-0 text-[14.5px] font-medium text-ink hover:text-accent">
          <span className="line-clamp-2">{game.title}</span>
        </a>
      </div>
      <span className="justify-self-end rounded-full bg-hot/10 px-2 py-0.5 text-[12px] font-bold text-hot lg:justify-self-center">-{game.discountPercent}%</span>
      <div className="col-span-2 flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-[13px] text-ink-3 lg:col-span-1 lg:justify-end">
        <span className="lg:hidden">现价</span>
        <span className="num text-[15px] font-semibold text-ink">{price(game.finalPrice, game.currency)}</span>
        {game.normalPrice > game.finalPrice && <span className="text-[12px] text-ink-4 line-through">{price(game.normalPrice, game.currency)}</span>}
      </div>
      <div className="col-span-2 min-w-0 space-y-2 text-[12px] leading-relaxed text-ink-4 lg:col-span-1 lg:text-right">
        {historicalLow ? <div>
          <p>ITAD 记录史低 <span className="num font-semibold text-ink">{price(historicalLow.price, historicalLow.currency)}</span></p>
          <p>Steam 国区 · CNY</p>
          <p>低价发生 <time dateTime={historicalLow.at}>{beijingDate(historicalLow.at)}</time></p>
          <a href={historicalLow.url} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-accent hover:underline">
            ITAD 原始页面 <IconExternal size={12} />
          </a>
        </div> : <p>暂无已核实历史价</p>}
        <div>
          <p>本站跟踪最低 <span className="num">{price(game.trackedLow, game.currency)}</span></p>
          <p>{beijingDay(game.trackedLowAt)}{newLow ? " · 跟踪期新低" : ""}</p>
        </div>
        <div className="flex flex-wrap items-center lg:justify-end">
          <Link to={gameNewsHref(game.title)} className="inline-flex items-center gap-1 text-ink-3 hover:text-accent hover:underline">
            <IconSearch size={11} />
            站内动态
          </Link>
        </div>
      </div>
    </li>
  );
}

function MoreFreeGames() {
  const more = SITE.moreFreeGames;
  if (!more) return null;
  return (
    <section className="card mt-6 p-4 lg:p-5" aria-label="更多赠品">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-[17px] font-semibold text-ink">更多赠品</h2>
          <p className="mt-1 text-[12px] leading-relaxed text-ink-4">{more.note}。本站不逐项核实，也不把它计入上方已核实的官方活动。</p>
        </div>
        <a href={more.url} target="_blank" rel="noopener noreferrer nofollow"
          className="inline-flex min-h-9 shrink-0 items-center gap-1 self-start rounded-full border border-line-strong px-3.5 text-[13px] font-semibold text-ink hover:border-accent hover:text-accent sm:self-auto">
          打开 {more.name}
          <IconExternal size={14} />
        </a>
      </div>
    </section>
  );
}

export default function FreebiesPage() {
  const { data, steam, page, pageCount, displayedCount } = useLoaderData<typeof loader>();
  const steamLows = data.steamLows ?? [];
  const tab = steam ? "steam" : "free";
  return (
    <div className="pb-8">
      <PhoneBar title="喜加一" large />
      <div className="hidden items-end justify-between gap-4 lg:flex">
        <div>
          <h1 className="text-[24px] font-semibold leading-[1.3] text-ink">喜加一</h1>
          <p className="mt-1 text-[13px] text-ink-3">能白拿的先拿，想买的等史低。领取条件、地区与期限以商店为准。</p>
        </div>
        <span className="text-[12px] text-ink-4">
          {tab === "steam"
            ? data.pricesFetchedAt ? `价格更新于 ${fullDateTime(data.pricesFetchedAt)}` : "价格数据正在建立"
            : data.freeFetchedAt ? `免费名单更新于 ${fullDateTime(data.freeFetchedAt)}` : "名单正在建立"}
        </span>
      </div>

      <div className="mb-5 mt-3 lg:mt-4">
        <PillTabs
          layoutId="freebies-tabs"
          label="喜加一栏目"
          active={tab}
          items={[
            { key: "free", label: "免费领取", to: "/freebies" },
            { key: "steam", label: "Steam 史低", to: "/freebies/steam" },
          ]}
        />
      </div>

      {tab === "free" && <>
        <div className="mb-5 space-y-1 text-[12px] leading-relaxed text-ink-4" aria-label="免费活动来源状态">
          {(data.freeSources ?? []).map(source => <p key={source.id}>
            <a href={source.url} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">{source.name}</a>
            {` · ${source.status === "error" ? "更新失败，保留仍有效的旧记录" : source.count ? `已收录 ${source.count} 项` : "核查成功，暂无符合条件的条目"}`}
            {` · 最近核查 ${fullDateTime(source.checkedAt)} · 最后成功 ${source.fetchedAt ? fullDateTime(source.fetchedAt) : "尚无成功记录"}`}
          </p>)}
          {!data.freeSources?.some(source => source.id === "epic") && <p>Epic · {data.freeFetchedAt ? `最后成功 ${fullDateTime(data.freeFetchedAt)}` : "尚无成功记录"}</p>}
        </div>
        {data.free.length ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:gap-4">
            {data.free.map((offer, index) => <FreeCard key={`${offer.sourceId ?? offer.store}-${offer.url}-${offer.startsAt ?? ""}`} offer={offer} index={index} />)}
          </div>
        ) : (
          <EmptyState title="当前没有已核实的免费领取活动">
            暂无符合条件的 Epic 周免或 Steam 官方限时 -100% 永久入库活动；其他平台不定期，未核实的不展示。也可以到 <Link to="/picks" className="text-accent hover:underline">游戏推荐</Link> 看看值得玩的。
          </EmptyState>
        )}
        <MoreFreeGames />
        <p className="mt-4 text-[12px] leading-relaxed text-ink-4">
          上方只收录已核实的 Epic Games Store 周免与 Steam 官方限时 -100% 永久入库活动（确认原价 &gt; 0、现价 = 0、非免费周末试玩与长期 F2P、带明确截止时间）；领取条件、地区与期限以商店页面为准。其他平台不定期赠送，未取得可靠来源的活动不展示。
        </p>
      </>}

      {tab === "steam" && <>
        <section className="mb-8" aria-label="正在史低">
          <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h2 className="text-[17px] font-semibold text-ink">正在史低 · {displayedCount ?? steamLows.length} 款</h2>
              <p className="mt-1 text-[12px] leading-relaxed text-ink-4">
                按 Steam 国区热销顺序，最多展示 {OFFERS.steamLowLimit} 款当前价格不高于 ITAD 记录史低的游戏。
              </p>
              <p className="mt-1 text-[12px] text-ink-4">
                {data.lowsFetchedAt ? `名单更新于 ${fullDateTime(data.lowsFetchedAt)}` : "名单正在建立"}
              </p>
            </div>
            <a href="https://isthereanydeal.com/" target="_blank" rel="noopener noreferrer nofollow"
              className="inline-flex min-h-9 shrink-0 items-center gap-1 self-start rounded-full border border-line-strong px-3.5 text-[13px] font-semibold text-ink hover:border-accent hover:text-accent">
              去 IsThereAnyDeal 看更多优惠 <IconExternal size={14} />
            </a>
          </div>
          {steamLows.length ? (
            <div className="card overflow-hidden">
              <div className="hidden grid-cols-[minmax(0,1fr)_56px_110px_minmax(0,200px)] gap-x-3 border-b border-line-soft px-5 py-2.5 text-[12px] font-semibold text-ink-4 lg:grid">
                <span>游戏 · Steam 国区</span><span className="text-center">折扣</span><span className="text-right">现价 · CNY</span><span className="text-right">ITAD 记录史低</span>
              </div>
              <ul className="divide-y divide-line-soft">
                {steamLows.map((deal, index) => <LowRow key={deal.appid} deal={deal} index={index} />)}
              </ul>
            </div>
          ) : (
            <EmptyState title={data.lowsFetchedAt ? "热销游戏中暂无已核实的 Steam 国区史低" : "国区热销史低名单正在建立"}>
              只展示与 Steam 国区历史低价核对过的游戏，不用估算或跨店价格填充。
            </EmptyState>
          )}
          {pageCount > 1 && <Pagination page={page} pageCount={pageCount} href={n => n === 1 ? "/freebies/steam" : `/freebies/steam?page=${n}`} />}
        </section>

        <details className="card p-4" aria-label="热门游戏跟踪">
          <summary className="cursor-pointer text-[15px] font-semibold text-ink">热门游戏价格跟踪 · {data.steam.length} 款</summary>
          <div className="mb-3 mt-2">
            <p className="mt-1 text-[12px] leading-relaxed text-ink-4">Steam 最热玩前 100 中当前有折扣的游戏；本站从 {data.priceSince ?? "开始跟踪"} 起记录国区最低到手价。</p>
          </div>
          {data.steam.length ? (
            <div className="card overflow-hidden">
              <div className="hidden grid-cols-[minmax(0,1fr)_48px_100px_minmax(0,180px)] gap-x-3 border-b border-line-soft px-5 py-2.5 text-[12px] font-semibold text-ink-4 lg:grid">
                <span>游戏 · Steam 国区</span><span className="text-center">折扣</span><span className="text-right">现价 · CNY</span><span className="text-right">ITAD 记录史低 / 本站跟踪最低</span>
              </div>
              <ul className="divide-y divide-line-soft">
                {data.steam.map((game) => <SteamRow key={game.appid} game={game} />)}
              </ul>
            </div>
          ) : (
            <EmptyState title="还在建立价格档案">
              Steam 价格每天读取一次，第一次完成后这里会列出热门游戏的折扣与跟踪最低价。
            </EmptyState>
          )}
        </details>

        <div className="mt-4 space-y-1 text-[12px] leading-relaxed text-ink-4">
          <p>“正在史低”只统计当前 Steam 国区在售且价格不高于 ITAD 记录的 Steam 商店史低的游戏；历史覆盖起点未知，不保证覆盖自发售以来的全部历史。DLC、捆绑包和跨店价格不参与。</p>
          <p>“热门游戏跟踪”是本站从 {data.priceSince ?? "开始跟踪"} 起记录的 Steam 中国区最低到手价，不包含此前历史；实际购买价以商店结算为准。</p>
        </div>
      </>}
    </div>
  );
}
