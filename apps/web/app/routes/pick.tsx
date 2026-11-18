// 一份游戏推荐专题：场景推荐逐款展示封面、定位、权威深度评测简述及原文链接；TGA 历年专题额外列出提名。
import { data as routeData, useLoaderData } from "react-router";
import type { Route } from "./+types/pick";
import type { PickCollectionView, PickResponse, PickReviewView, PicksResponse, PickYearView } from "@aihot/contracts/site";
import { apiGet, cachedPage, loadOr404 } from "../lib/api.server";
import { pageReuse } from "../lib/page-reuse";
import { pageMeta } from "../lib/seo";
import { PhoneBar } from "../components/shell/PhoneBar";
import { navUp } from "../components/shell/nav";
import { IntentLink } from "../components/ui/IntentLink";
import { ContentImage } from "../components/ui/ContentImage";
import { IconExternal } from "../components/icons";
import type { Screen } from "../components/shell/screens";

export const handle: Screen = { home: navUp("/picks").tab, name: "游戏推荐" };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ params, request }: Route.LoaderArgs) {
  if (!params.slug) throw routeData({ message: "not_found" }, { status: 404 });
  const [detail, listing] = await Promise.all([
    loadOr404<PickResponse>(`/api/site/picks/${encodeURIComponent(params.slug)}`, { signal: request.signal }),
    apiGet<PicksResponse>("/api/site/picks", { signal: request.signal }).catch(() => null),
  ]);
  const tabs: PickCollectionView[] = Array.isArray(listing?.picks) ? listing.picks : [];
  return cachedPage(300, { pick: detail.pick, tabs });
}

export function meta({ loaderData }: Route.MetaArgs) {
  const pick = loaderData?.pick;
  if (!pick) return pageMeta({ title: "游戏推荐", path: "/picks" });
  return pageMeta({
    title: `${pick.title}：游戏推荐与深度评测简述`,
    description: pick.description,
    path: `/picks/${pick.slug}`,
    image: "/og/pages/topics.png",
  });
}

function ReviewBox({ review }: { review?: PickReviewView | null }) {
  if (!review) return null;
  return (
    <div className="mt-3 rounded-tile border border-line-soft bg-bg-sunk/60 p-3.5 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[12px] font-semibold text-accent">
          深度评测简述 · {review.source}
        </span>
      </div>
      <p className="mt-1.5 text-[13.5px] leading-relaxed text-ink-2">{review.summary}</p>
      <a
        href={review.url}
        target="_blank"
        rel="noopener noreferrer"
        className="mt-2 inline-flex max-w-full items-center gap-1 break-words text-[12.5px] font-medium text-accent hover:underline"
      >
        <span>阅读《{review.title}》原文</span>
        <IconExternal size={13} className="shrink-0" />
      </a>
    </div>
  );
}

function YearBlock({ year }: { year: PickYearView }) {
  const title = year.winnerZh && year.winnerZh !== year.winner ? `${year.winnerZh}（${year.winner}）` : year.winner;
  return (
    <section className="card p-5 lg:p-6">
      <div className="flex items-baseline gap-3 border-b border-line-soft pb-3">
        <h2 className="num text-[20px] font-bold text-ink">{year.year}</h2>
        <span className="text-[12px] text-ink-4">年度游戏必玩推荐</span>
      </div>
      <div className="mt-3.5 flex items-center gap-3 sm:gap-4">
        <ContentImage image={year.winnerImage} alt={year.winnerZh || year.winner} className="w-24 shrink-0 sm:w-36" sizes="144px" />
        <p className="min-w-0 break-words text-[16px] font-semibold text-accent sm:text-[17px]">{title}</p>
      </div>
      <ReviewBox review={year.review} />
      {year.nominees.length > 0 && (
        <>
          <p className="mt-4 text-[12px] font-semibold text-ink-4">其余提名</p>
          <ul className="mt-2 grid grid-cols-2 gap-3 text-[13.5px] text-ink-3 sm:grid-cols-3 lg:grid-cols-4">
            {year.nominees.map((nominee) => (
              <li key={nominee.name} className="min-w-0">
                <ContentImage image={nominee.image} alt={nominee.zh || nominee.name} className="w-full" sizes="(min-width: 1024px) 180px, 45vw" />
                <p className="mt-1 break-words">{nominee.zh && nominee.zh !== nominee.name ? `${nominee.zh}（${nominee.name}）` : nominee.name}</p>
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

export default function PickPage() {
  const { pick, tabs = [] } = useLoaderData<typeof loader>();
  return (
    <div className="pb-10">
      <PhoneBar back={{ to: "/picks", label: "游戏推荐" }} title={pick.title} />
      <div className="mb-5 mt-1 lg:mt-0">
        <IntentLink to="/picks" className="text-[12px] font-medium text-accent hover:underline">
          ← 全部游戏推荐
        </IntentLink>
        {tabs.length > 1 && (
          <nav aria-label="推荐专题切换" className="mt-3 flex flex-wrap gap-1.5">
            {tabs.map((tab) => {
              const active = tab.slug === pick.slug;
              return (
                <IntentLink
                  key={tab.slug}
                  to={`/picks/${tab.slug}`}
                  aria-current={active ? "page" : undefined}
                  className={`inline-flex min-h-8 items-center rounded-full border px-3 py-1 text-[12.5px] font-medium transition-colors ${
                    active
                      ? "border-accent bg-accent font-semibold text-accent-contrast"
                      : "border-line bg-surface text-ink-2 hover:border-line-strong hover:text-ink"
                  }`}
                >
                  {tab.title}
                </IntentLink>
              );
            })}
          </nav>
        )}
        <h1 className="mt-3 text-[24px] font-semibold leading-[1.3] text-ink">{pick.title}</h1>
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
          {[...pick.years].sort((a, b) => b.year - a.year).map((year) => (
            <YearBlock key={year.year} year={year} />
          ))}
        </div>
      ) : (
        <ol className="card divide-y divide-line-soft">
          {(pick.items ?? []).map((item) => (
            <li key={`${item.rank}-${item.name}`} className="grid grid-cols-[26px_minmax(0,1fr)] gap-x-3 px-4 py-4 sm:grid-cols-[28px_minmax(0,1fr)] sm:px-5 sm:py-5">
              <span className={`num pt-0.5 text-[15px] font-black ${item.rank <= 3 ? "text-accent" : "text-ink-4"}`}>
                {item.rank}
              </span>
              <div className="min-w-0">
                <div className="flex min-w-0 items-start gap-3 sm:gap-4">
                  <ContentImage image={item.image} alt={item.zh || item.name} className="w-20 shrink-0 sm:w-32" sizes="128px" />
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
                <ReviewBox review={item.review} />
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
