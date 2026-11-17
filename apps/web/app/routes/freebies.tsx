// 喜加一：Epic 等商店当前可领取的免费游戏，以及本站跟踪的 Steam 热门游戏最低价。
// 数据由 worker 写入快照，页面只读；没有数据时说明正在建立，而不是显示空白表格。
import { Link, useLoaderData } from "react-router";
import type { Route } from "./+types/freebies";
import type { FreeOffer, OffersResponse, SteamPriceWatch } from "@aihot/contracts/site";
import { SITE } from "@aihot/site";
import { apiGet, cachedPage } from "../lib/api.server";
import { pageReuse } from "../lib/page-reuse";
import { pageMeta } from "../lib/seo";
import { fullDateTime, monthDayTime } from "../lib/format";
import { beijingDay } from "@aihot/contracts/time";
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
    title: steam ? "Steam 史低：热门游戏价格跟踪" : "喜加一：免费领取的游戏",
    description: steam
      ? `${SITE.name} 跟踪 Steam 热门游戏的到手价，按本站记录的最低价格标出折扣；不包含站点开始跟踪前的历史。`
      : `当前可在 Epic 等商店免费领取的游戏，含原价与截止时间；领取条件、地区与期限以商店为准。`,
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

function FreeCard({ offer }: { offer: FreeOffer }) {
  const until = deadline(offer);
  const upcoming = offer.startsAt ? Date.parse(offer.startsAt) > Date.now() : false;
  const from = upcoming ? deadline({ ...offer, endsAt: offer.startsAt }) : null;
  return (
    <article className="card flex flex-col gap-3 p-4 lg:p-5">
      <ContentImage image={offer.image} alt={offer.title} className="w-full" sizes="(min-width: 640px) 360px, calc(100vw - 64px)" />
      <div className="flex items-center gap-2 text-[12px]">
        <span className="rounded-full bg-accent-soft px-2 py-0.5 font-semibold text-accent">{offer.storeName}</span>
        {upcoming ? <span className="text-ink-4">即将开始</span> : <span className="text-ok">现在可领</span>}
      </div>
      <h2 className="text-[17px] font-semibold leading-snug text-ink">{offer.title}</h2>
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
          去领取
          <IconExternal size={14} />
        </a>
      </div>
    </article>
  );
}

function SteamRow({ game }: { game: SteamPriceWatch }) {
  const newLow = game.isNewLow === true;
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-3 lg:grid-cols-[minmax(0,1fr)_64px_96px_110px] lg:px-5">
      <div className="flex min-w-0 items-center gap-3">
      <ContentImage image={game.image} alt={game.title} className="w-20 sm:w-24" sizes="96px" />
      <a href={game.url} target="_blank" rel="noopener noreferrer nofollow" className="min-w-0 text-[14.5px] font-medium text-ink hover:text-accent">
        <span className="line-clamp-2">{game.title}</span>
      </a>
      </div>
      <span className="justify-self-end rounded-full bg-hot/10 px-2 py-0.5 text-[12px] font-bold text-hot lg:justify-self-center">-{game.discountPercent}%</span>
      <span className="col-span-2 flex items-baseline gap-2 text-[13px] text-ink-3 lg:col-span-1 lg:justify-self-end">
        <span className="num text-[15px] font-semibold text-ink">{price(game.finalPrice, game.currency)}</span>
        {game.normalPrice > game.finalPrice && <span className="text-[12px] text-ink-4 line-through">{price(game.normalPrice, game.currency)}</span>}
        <span className="lg:hidden">跟踪最低 {price(game.trackedLow, game.currency)}{newLow ? " · 新低" : ""}</span>
      </span>
      <span className="hidden text-right text-[12px] text-ink-4 lg:block">
        {price(game.trackedLow, game.currency)}
        <br />
        {newLow ? "跟踪期新低" : beijingDay(game.trackedLowAt)}
      </span>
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
            : data.freeFetchedAt ? `名单更新于 ${fullDateTime(data.freeFetchedAt)}` : "名单正在建立"}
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

      {tab === "free" ? (
        data.free.length ? (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:gap-4">
              {data.free.map((offer) => <FreeCard key={`${offer.store}-${offer.title}`} offer={offer} />)}
            </div>
            <p className="mt-4 text-[12px] leading-relaxed text-ink-4">
              名单来自商店公开的免费活动，通常只覆盖 Epic；Steam、GOG 的限免以站内资讯为准。领取后是否永久保留、是否需要订阅，以商店页面为准。
            </p>
          </>
        ) : (
          <EmptyState title="当前没有可领取的免费游戏">
            商店暂时没有进行中的免费活动。名单每 3 小时刷新一次；也可以到 <Link to="/all?section=picks" className="text-accent hover:underline">游戏推荐</Link> 看看值得玩的。
          </EmptyState>
        )
      ) : data.steam.length ? (
        <>
          <div className="card overflow-hidden">
            <div className="hidden grid-cols-[minmax(0,1fr)_64px_96px_110px] gap-x-3 border-b border-line-soft px-5 py-2.5 text-[12px] font-semibold text-ink-4 lg:grid">
              <span>游戏</span><span className="text-center">折扣</span><span className="text-right">现价</span><span className="text-right">跟踪最低</span>
            </div>
            <ul className="divide-y divide-line-soft">
              {data.steam.map((game) => <SteamRow key={game.appid} game={game} />)}
            </ul>
          </div>
          <p className="mt-4 text-[12px] leading-relaxed text-ink-4">
            “史低”是本站从 {data.priceSince ?? "开始跟踪"} 起记录的最低到手价，不包含此前历史；跟踪越久越准。价格取自 Steam 中国区，按降幅排序，实际购买价以商店结算为准。
          </p>
        </>
      ) : (
        <EmptyState title="还在建立价格档案">
          Steam 价格每天读取一次，第一次完成后这里会列出热门游戏的折扣与跟踪最低价。
        </EmptyState>
      )}
    </div>
  );
}
