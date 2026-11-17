// 喜加一：免费游戏、Steam 国区 ITAD 历史记录和本站跟踪期最低价。
// 数据由 worker 写入快照，页面只读；没有数据时说明正在建立，而不是显示空白表格。
import { Link, useLoaderData } from "react-router";
import type { Route } from "./+types/freebies";
import type { FreeOffer, OffersResponse, SteamPriceWatch } from "@aihot/contracts/site";
import { SITE } from "@aihot/site";
import { apiGet, cachedPage } from "../lib/api.server";
import { pageReuse } from "../lib/page-reuse";
import { pageMeta } from "../lib/seo";
import { fullDateTime, monthDayTime } from "../lib/format";
import { beijingDate, beijingDay } from "@aihot/contracts/time";
import { PhoneBar } from "../components/shell/PhoneBar";
import { PillTabs } from "../components/ui/Tabs";
import { EmptyState } from "../components/ui/Page";
import { ContentImage } from "../components/ui/ContentImage";
import { IconExternal } from "../components/icons";
import type { Screen } from "../components/shell/screens";

export const handle: Screen = { tab: "freebies", name: "喜加一" };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ request }: Route.LoaderArgs) {
  const steam = new URL(request.url).pathname.replace(/\/+$/, "").endsWith("/steam");
  return cachedPage(120, { data: await apiGet<OffersResponse>("/api/site/offers", { signal: request.signal }), steam });
}

export function meta({ loaderData }: Route.MetaArgs) {
  const steam = loaderData?.steam ?? false;
  return pageMeta({
    title: steam ? "Steam 史低：国区历史记录与价格跟踪" : "喜加一：免费领取的游戏",
    description: steam
      ? `${SITE.name} 跟踪 Steam 国区 CNY（人民币）价格；有已核实数据时展示 ITAD记录史低，仅限来源收录范围，不保证覆盖发售以来全历史；另列本站跟踪最低，不包含此前历史。`
      : `当前可在各平台免费领取的游戏，含原价、截止时间与活动类型；来源与期限以商店为准。`,
    path: steam ? "/freebies/steam" : "/freebies",
    image: "/og/pages/daily.png",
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

/** 活动类型在卡片的领取状态位置标出；keep 沿用“现在可领/即将开始”。 */
const KIND_LABEL: Record<Exclude<FreeOffer["kind"], undefined>, string> = { keep: "限时领取", f2p: "长期免费 / F2P", trial: "限时试玩", perk: "会员权益" };

function FreeCard({ offer }: { offer: FreeOffer }) {
  const until = deadline(offer);
  const upcoming = offer.startsAt ? Date.parse(offer.startsAt) > Date.now()
    : !!offer.startsOn && offer.startsOn > new Date(Date.now() - 12 * 3_600_000).toISOString().slice(0, 10);
  const from = upcoming ? deadline({ ...offer, endsAt: offer.startsAt }) : null;
  const kind = offer.kind ?? "keep";
  return (
    <article className="card flex flex-col gap-3 p-4 lg:p-5">
      <ContentImage image={offer.image} alt={offer.title} className="w-full" sizes="(min-width: 640px) 360px, calc(100vw - 64px)" />
      <div className="flex items-center gap-2 text-[12px]">
        <span className="rounded-full bg-accent-soft px-2 py-0.5 font-semibold text-accent">{offer.storeName}</span>
        {kind === "keep"
          ? (upcoming ? <span className="text-ink-4">即将开始</span> : <span className="text-ok">现在可领</span>)
          : <span className="text-ink-3">{KIND_LABEL[kind]}{upcoming ? " · 即将开始" : ""}</span>}
      </div>
      <h2 className="text-[17px] font-semibold leading-snug text-ink">{offer.title}</h2>
      {(offer.sourceNote || offer.sourceUrl) && <p className="-mt-2 text-[11px] text-ink-4">来源：{offer.sourceUrl
        ? <a href={offer.sourceUrl} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">{offer.sourceNote ?? "官方公告"}</a>
        : offer.sourceNote}</p>}
      {offer.condition && <p className="text-[12px] leading-relaxed text-ink-3">{offer.condition}</p>}
      {offer.region && <p className="text-[12px] text-ink-4">适用地区：{offer.region === "US" ? "US / 美服" : offer.region}</p>}
      {(offer.startsOn || offer.endsOn) && <p className="text-[12px] text-ink-4">原文日期：{offer.startsOn ?? "未注明"} 至 {offer.endsOn ?? "未注明"}（截止时刻未知，提前停止展示）</p>}
      {offer.rawEndDate && offer.rawEndDate !== "N/A" && !offer.endsAt && <p className="text-[12px] text-ink-4">原始截止：{offer.rawEndDate}（时区未注明）</p>}
      <div className="mt-auto flex items-end justify-between gap-3">
        <div className="text-[13px] text-ink-3">
          {offer.originalPrice !== null && (
            <p><span className="text-ink-4 line-through">{price(offer.originalPrice, offer.currency)}</span> <span className="font-semibold text-accent">免费</span></p>
          )}
          {from && <p className="mt-0.5 text-ink-4">开始 {from}</p>}
          {until && <p className="mt-0.5 text-ink-4">截至 {until}</p>}
        </div>
        <a href={offer.url} target="_blank" rel="noopener noreferrer nofollow"
          className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-full bg-accent px-3.5 text-[13px] font-semibold text-white">
          {kind === "perk" ? "查看权益" : kind === "trial" ? "查看活动" : kind === "f2p" ? "查看游戏" : "去领取"}
          <IconExternal size={14} />
        </a>
      </div>
    </article>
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
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-4 py-3 lg:grid-cols-[minmax(0,1fr)_48px_100px_minmax(0,180px)] lg:px-5">
      <div className="flex min-w-0 items-center gap-3">
        <ContentImage image={game.image} alt={game.title} className="w-20 sm:w-24" sizes="96px" />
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
          <p>ITAD记录史低 <span className="num font-semibold text-ink">{price(historicalLow.price, historicalLow.currency)}</span></p>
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
      </div>
    </li>
  );
}

export default function FreebiesPage() {
  const { data, steam } = useLoaderData<typeof loader>();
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
            : data.freeFetchedAt ? `Epic 名单更新于 ${fullDateTime(data.freeFetchedAt)}` : "名单正在建立"}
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

      {tab === "free" && <div className="mb-5 space-y-1 text-[12px] leading-relaxed text-ink-4" aria-label="免费活动来源状态">
        {(data.freeSources ?? []).map(source => <p key={source.id}>
          <a href={source.url} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">{source.name}</a>
          {` · ${source.status === "error" ? "更新失败，保留仍有效的旧记录" : source.count ? `已收录 ${source.count} 项` : "核查成功，暂无符合条件的条目"}`}
          {` · 最近核查 ${fullDateTime(source.checkedAt)} · 最后成功 ${source.fetchedAt ? fullDateTime(source.fetchedAt) : "尚无成功记录"}`}
        </p>)}
        {!data.freeSources?.some(source => source.id === "epic") && <p>Epic · {data.freeFetchedAt ? `最后成功 ${fullDateTime(data.freeFetchedAt)}` : "尚无成功记录"}</p>}
      </div>}
      {tab === "free" ? (
        data.free.length ? (
          <>
            {(["keep", "trial", "perk", "f2p"] as const).map(kind => {
              const offers = data.free.filter(offer => (offer.kind ?? "keep") === kind);
              if (!offers.length) return null;
              return <section key={kind} className="mb-6" aria-label={KIND_LABEL[kind]}>
                <h2 className="mb-3 text-[17px] font-semibold text-ink">{KIND_LABEL[kind]} · {offers.length}</h2>
                {kind === "f2p" && <p className="mb-3 text-[12px] leading-relaxed text-ink-4">长期免费/F2P，可能内购、地区以官方为准；按来源目录收录，非本站逐项实领核验，不保证永不收费或永久运营。</p>}
                <div className="grid gap-3 sm:grid-cols-2 lg:gap-4">
                  {offers.map(offer => <FreeCard key={`${offer.sourceId ?? offer.store}-${offer.url}-${offer.title}`} offer={offer} />)}
                </div>
              </section>;
            })}
            <p className="mt-4 text-[12px] leading-relaxed text-ink-4">
              名单包括 Epic 商店公开活动、PlayStation 美服月度会员权益、FreeToGame 的 Windows F2P 目录与 GamerPower 社区聚合活动，不保证覆盖所有平台。领取条件、地区与期限以商店页面为准。
            </p>
          </>
        ) : (
          <EmptyState title="当前没有可展示的活动">
            暂无已收录的免费活动，可能是来源暂不可用或暂无符合条件的结果；也可以到 <Link to="/all?section=picks" className="text-accent hover:underline">游戏推荐</Link> 看看值得玩的。
          </EmptyState>
        )
      ) : data.steam.length ? (
        <>
          <div className="card overflow-hidden">
            <div className="hidden grid-cols-[minmax(0,1fr)_48px_100px_minmax(0,180px)] gap-x-3 border-b border-line-soft px-5 py-2.5 text-[12px] font-semibold text-ink-4 lg:grid">
              <span>游戏 · Steam 国区</span><span className="text-center">折扣</span><span className="text-right">现价 · CNY</span><span className="text-right">ITAD记录史低 / 本站跟踪最低</span>
            </div>
            <ul className="divide-y divide-line-soft">
              {data.steam.map((game) => <SteamRow key={game.appid} game={game} />)}
            </ul>
          </div>
          <div className="mt-4 space-y-1 text-[12px] leading-relaxed text-ink-4">
            <p>“ITAD记录史低”仅在有已核实的 Steam 国区 CNY 数据时展示，属于 ITAD所收录的历史记录；历史覆盖起点未知，不保证覆盖自发售以来的全部历史。低价发生日期不代表历史覆盖起点。</p>
            <p>“本站跟踪最低”是本站从 {data.priceSince ?? "开始跟踪"} 起记录的 Steam 中国区最低到手价，不包含此前历史；实际购买价以商店结算为准。</p>
          </div>
        </>
      ) : (
        <EmptyState title="还在建立价格档案">
          Steam 价格每天读取一次，第一次完成后这里会列出热门游戏的折扣与跟踪最低价。
        </EmptyState>
      )}
    </div>
  );
}
