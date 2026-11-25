// 游戏推荐：直接展示当前推荐专题，顶部通过短标签胶囊切换不同推荐与历年 TGA 年度游戏。
import { data as routeData, Link, useLoaderData } from "react-router";
import type { Route } from "./+types/picks";
import type { PickCollectionView, PickResponse, PickReviewView, PicksResponse, PickYearView } from "@aihot/contracts/site";
import { SITE } from "@aihot/site";
import { apiGet, cachedPage, loadOr404 } from "../lib/api.server";
import { gameNewsHref } from "../lib/game-links";
import { pageReuse } from "../lib/page-reuse";
import { pageMeta } from "../lib/seo";
import { PhoneBar } from "../components/shell/PhoneBar";
import { navUp } from "../components/shell/nav";
import { IntentLink } from "../components/ui/IntentLink";
import { ContentImage } from "../components/ui/ContentImage";
import { IconChart, IconChevronRight, IconExternal, IconSearch } from "../components/icons";
import type { Screen } from "../components/shell/screens";

export const handle: Screen = { home: navUp("/picks").tab, name: "游戏推荐" };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

function toTabSummary(pick: PickCollectionView): PickCollectionView {
  return {
    slug: pick.slug,
    kind: pick.kind,
    label: pick.label,
    title: pick.title,
    description: pick.description,
    updatedAt: pick.updatedAt,
  };
}

export async function loader({ params, request }: Route.LoaderArgs) {
  if (!params.slug) {
    const listing = await apiGet<PicksResponse>("/api/site/picks", { signal: request.signal });
    const active = listing.picks[0];
    if (!active) throw routeData({ message: "not_found" }, { status: 404 });
    return cachedPage(300, { pick: active, tabs: listing.picks.map(toTabSummary), isDetail: false });
  }
  const [detail, listing] = await Promise.all([
    loadOr404<PickResponse>(`/api/site/picks/${encodeURIComponent(params.slug)}`, { signal: request.signal }),
    apiGet<PicksResponse>("/api/site/picks", { signal: request.signal }).catch(() => null),
  ]);
  const tabs: PickCollectionView[] = Array.isArray(listing?.picks) && listing.picks.length > 0 ? listing.picks.map(toTabSummary) : [toTabSummary(detail.pick)];
  return cachedPage(300, { pick: detail.pick, tabs, isDetail: true });
}

export function meta({ loaderData }: Route.MetaArgs) {
  if (!loaderData?.pick || !loaderData.isDetail) {
    return pageMeta({
      title: "游戏推荐：必玩清单与权威深度评测简述",
      description: `${SITE.name} 游戏推荐专题：覆盖历年 TGA 年度游戏、3A 入门、单人剧情、国产精品、耐刷杀时间、掌机与 Steam Deck、低配爽玩、情侣双人、多人派对与儿童 Switch 等 10 套必玩清单，每款均附权威媒体深度评测核心简述与原文链接。`,
      path: "/picks",
      image: "/og/pages/picks.png",
      jsonLd: {
        "@context": "https://schema.org",
        "@type": "CollectionPage",
        name: "游戏推荐",
        numberOfItems: loaderData?.tabs?.length ?? 10,
      },
    });
  }
  const { pick } = loaderData;
  return pageMeta({
    title: `${pick.title}：游戏推荐与深度评测简述`,
    description: pick.description,
    path: `/picks/${pick.slug}`,
    image: "/og/pages/picks.png",
  });
}

function ReviewBox({ review, newsQuery }: { review?: PickReviewView | null; newsQuery?: string }) {
  if (!review) {
    if (!newsQuery) return null;
    return (
      <div className="mt-2">
        <Link
          to={gameNewsHref(newsQuery)}
          className="inline-flex items-center gap-1 text-[12.5px] font-medium text-ink-3 hover:text-accent hover:underline"
        >
          <IconSearch size={12} className="shrink-0" />
          <span>站内动态</span>
        </Link>
      </div>
    );
  }
  return (
    <div className="mt-3 rounded-tile border border-line-soft bg-bg-sunk/60 p-3.5 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[12px] font-semibold text-accent">
          深度评测简述 · {review.source}
        </span>
      </div>
      <p className="mt-1.5 text-[13.5px] leading-relaxed text-ink-2">{review.summary}</p>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <a
          href={review.url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex max-w-full items-center gap-1 break-words text-[12.5px] font-medium text-accent hover:underline"
        >
          <span>阅读《{review.title}》原文</span>
          <IconExternal size={13} className="shrink-0" />
        </a>
        {newsQuery && (
          <Link
            to={gameNewsHref(newsQuery)}
            className="inline-flex items-center gap-1 text-[12.5px] font-medium text-ink-3 hover:text-accent hover:underline"
          >
            <IconSearch size={12} className="shrink-0" />
            <span>站内动态</span>
          </Link>
        )}
      </div>
    </div>
  );
}

function YearBlock({ year, first = false }: { year: PickYearView; first?: boolean }) {
  const title = year.winnerZh && year.winnerZh !== year.winner ? `${year.winnerZh}（${year.winner}）` : year.winner;
  return (
    <section className={`card p-5 lg:p-6${first ? "" : " cv-year"}`}>
      <div className="flex items-baseline gap-3 border-b border-line-soft pb-3">
        <h2 className="num text-[20px] font-bold text-ink">{year.year}</h2>
        <span className="text-[12px] text-ink-4">年度游戏必玩推荐</span>
      </div>
      <div className="mt-3.5 flex items-center gap-3 sm:gap-4">
        <ContentImage image={year.winnerImage} alt={year.winnerZh || year.winner} priority={first} maxWidth={480} className="w-24 shrink-0 sm:w-36" sizes="144px" />
        <p className="min-w-0 break-words text-[16px] font-semibold text-accent sm:text-[17px]">{title}</p>
      </div>
      <ReviewBox review={year.review} newsQuery={year.winnerZh || year.winner} />
      {year.nominees.length > 0 && (
        <>
          <p className="mt-4 text-[12px] font-semibold text-ink-4">其余提名</p>
          <ul className="mt-2 grid grid-cols-2 gap-3 text-[13.5px] text-ink-3 sm:grid-cols-3 lg:grid-cols-4">
            {year.nominees.map((nominee, nomineeIndex) => (
              <li key={nominee.name} className="min-w-0">
                <ContentImage image={nominee.image} alt={nominee.zh || nominee.name} eager={Boolean(first && nomineeIndex < 4)} maxWidth={720} className="w-full" sizes="(min-width: 1280px) 240px, (min-width: 640px) 30vw, 45vw" />
                <p className="mt-1 break-words">{nominee.zh && nominee.zh !== nominee.name ? `${nominee.zh}（${nominee.name}）` : nominee.name}</p>
                <Link
                  to={gameNewsHref(nominee.zh || nominee.name)}
                  className="mt-1 inline-flex items-center gap-0.5 text-[11.5px] text-ink-4 hover:text-accent"
                >
                  <IconSearch size={11} className="shrink-0" />
                  <span>站内动态</span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
      {year.sourceUrl && (
        <a href={year.sourceUrl} target="_blank" rel="noopener noreferrer nofollow" className="mt-4 inline-block text-[12px] text-ink-4 hover:text-accent">
          奖项来源
        </a>
      )}
    </section>
  );
}

export default function PicksPage() {
  const { pick, tabs = [] } = useLoaderData<typeof loader>();
  const switcherTabs = tabs.length > 0 ? tabs : [pick];
  return (
    <div className="pb-10">
      <PhoneBar back={{ to: "/more", label: "我的" }} title="游戏推荐" />
      <div className="mb-5 mt-2 lg:mt-0">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2.5">
          <nav aria-label="推荐专题切换" className="flex max-w-full min-w-0 items-center gap-1.5 overflow-x-auto pb-1 sm:flex-wrap sm:overflow-visible sm:pb-0">
            {switcherTabs.map((tab) => {
              const active = tab.slug === pick.slug;
              return (
                <IntentLink
                  key={tab.slug}
                  to={`/picks/${tab.slug}`}
                  preventScrollReset
                  aria-current={active ? "page" : undefined}
                  className={`inline-flex min-h-8 shrink-0 items-center rounded-full border px-3 py-1 text-[12.5px] font-medium transition-colors ${
                    active
                      ? "border-accent bg-accent font-semibold text-accent-contrast"
                      : "border-line bg-surface text-ink-2 hover:border-line-strong hover:text-ink"
                  }`}
                >
                  {tab.label ?? tab.title}
                </IntentLink>
              );
            })}
          </nav>
          <IntentLink
            to="/rankings"
            className="hidden items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1 text-[12px] font-medium text-ink-3 transition-colors hover:border-line-strong hover:text-accent sm:inline-flex"
          >
            <IconChart size={14} />
            <span>全类型热度排行榜</span>
            <IconChevronRight size={12} />
          </IntentLink>
        </div>
        <h1 data-page-title="" className="mt-3.5 text-[24px] font-semibold leading-[1.3] text-ink">{pick.title}</h1>
        <p className="mt-1 max-w-[46em] text-[13px] leading-relaxed text-ink-3">{pick.description}</p>
        <p className="mt-1 text-[12px] text-ink-4">
          更新于 {pick.updatedAt}
          {pick.sourceUrl && (
            <>
              {" · "}
              <a href={pick.sourceUrl} target="_blank" rel="noopener noreferrer nofollow" className="hover:text-accent">
                数据来源
              </a>
            </>
          )}
        </p>
      </div>

      {pick.years ? (
        <div className="space-y-3 lg:space-y-4">
          {[...pick.years].sort((a, b) => b.year - a.year).map((year, index) => (
            <YearBlock key={year.year} year={year} first={index === 0} />
          ))}
        </div>
      ) : (
        <ol className="card divide-y divide-line-soft">
          {(pick.items ?? []).map((item, index) => (
            <li key={`${item.rank}-${item.name}`} className={`grid grid-cols-[26px_minmax(0,1fr)] gap-x-3 px-4 py-4 sm:grid-cols-[28px_minmax(0,1fr)] sm:px-5 sm:py-5${index > 0 ? " cv-pick-row" : ""}`}>
              <span className={`num pt-0.5 text-[15px] font-black ${item.rank <= 3 ? "text-accent" : "text-ink-4"}`}>
                {item.rank}
              </span>
              <div className="min-w-0">
                <div className="flex min-w-0 items-start gap-3 sm:gap-4">
                  <ContentImage image={item.image} alt={item.zh || item.name} priority={index === 0} eager={index > 0 && index < 4} maxWidth={480} className="w-20 shrink-0 sm:w-32" sizes="(min-width: 640px) 128px, 80px" />
                  <div className="min-w-0">
                    <p className="break-words text-[15.5px] font-semibold text-ink sm:text-[16px]">
                      {item.zh && item.zh !== item.name ? `${item.zh}（${item.name}）` : item.name}
                    </p>
                    {item.platforms?.length ? (
                      <p className="mt-0.5 text-[12px] text-ink-4">{item.platforms.join(" · ")}</p>
                    ) : null}
                    {item.note && (
                      <p className="mt-1.5 text-[13.5px] leading-relaxed text-ink-3">{item.note}</p>
                    )}
                  </div>
                </div>
                <ReviewBox review={item.review} newsQuery={item.zh || item.name} />
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
