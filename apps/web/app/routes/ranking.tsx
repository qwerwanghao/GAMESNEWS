// 一份榜单：TGA 按年列出获奖者与提名；编辑推荐按名次列出游戏与一句话理由。
import { Link, useLoaderData } from "react-router";
import type { Route } from "./+types/ranking";
import type { RankingResponse, RankingYearView } from "@aihot/contracts/site";
import { cachedPage, loadOr404 } from "../lib/api.server";
import { pageReuse } from "../lib/page-reuse";
import { ContentImage } from "../components/ui/ContentImage";
import { pageMeta } from "../lib/seo";
import { PhoneBar } from "../components/shell/PhoneBar";
import { navUp } from "../components/shell/nav";
import type { Screen } from "../components/shell/screens";

export const handle: Screen = { home: navUp("/rankings").tab, name: "排行榜" };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ params, request }: Route.LoaderArgs) {
  if (!params.slug) throw new Response("Not Found", { status: 404 });
  return cachedPage(300, await loadOr404<RankingResponse>(`/api/site/rankings/${encodeURIComponent(params.slug)}`, { signal: request.signal }));
}

export function meta({ loaderData }: Route.MetaArgs) {
  const ranking = loaderData?.ranking;
  if (!ranking) return pageMeta({ title: "排行榜", path: "/rankings" });
  return pageMeta({
    title: ranking.title,
    description: ranking.description,
    path: `/rankings/${ranking.slug}`,
    image: "/og/pages/topics.png",
  });
}

function YearBlock({ year }: { year: RankingYearView }) {
  return (
    <section className="card p-5 lg:p-6">
      <div className="flex items-baseline gap-3 border-b border-line-soft pb-3">
        <h2 className="num text-[20px] font-bold text-ink">{year.year}</h2>
        <span className="text-[12px] text-ink-4">年度游戏</span>
      </div>
      <div className="mt-3 flex items-center gap-3">
        <ContentImage image={year.winnerImage} alt={year.winnerZh || year.winner} className="w-24 sm:w-32" sizes="128px" />
        <p className="min-w-0 text-[16px] font-semibold text-accent">
          {year.winnerZh && year.winnerZh !== year.winner ? `${year.winnerZh}（${year.winner}）` : year.winner}
        </p>
      </div>
      {year.nominees.length > 0 && (
        <>
          <p className="mt-4 text-[12px] font-semibold text-ink-4">其余提名</p>
          <ul className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 text-[13.5px] text-ink-3">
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
          来源
        </a>
      )}
    </section>
  );
}

export default function RankingPage() {
  const { ranking } = useLoaderData<typeof loader>();
  return (
    <div className="pb-8">
      <PhoneBar back={{ to: "/rankings", label: "排行榜" }} title={ranking.title} />
      <div className="mb-5 mt-1 lg:mt-0">
        <Link to="/rankings" className="text-[12px] font-medium text-accent hover:underline">← 全部排行榜</Link>
        <h1 className="mt-2 text-[24px] font-semibold leading-[1.3] text-ink">{ranking.title}</h1>
        <p className="mt-1 max-w-[46em] text-[13px] leading-relaxed text-ink-3">{ranking.description}</p>
        <p className="mt-1 text-[12px] text-ink-4">
          更新于 {ranking.updatedAt}
          {ranking.sourceUrl && <> · <a href={ranking.sourceUrl} target="_blank" rel="noopener noreferrer nofollow" className="hover:text-accent">数据来源</a></>}
        </p>
      </div>

      {ranking.years ? (
        <div className="space-y-3 lg:space-y-4">
          {[...ranking.years].sort((a, b) => b.year - a.year).map((year) => <YearBlock key={year.year} year={year} />)}
        </div>
      ) : (
        <ol className="card divide-y divide-line-soft">
          {(ranking.items ?? []).map((item) => (
            <li key={`${item.rank}-${item.name}`} className="grid grid-cols-[28px_minmax(0,1fr)] gap-x-3 px-5 py-4">
              <span className="num pt-0.5 text-[15px] font-black text-ink-4">{item.rank}</span>
              <div className="flex min-w-0 items-start gap-3">
                <ContentImage image={item.image} alt={item.zh || item.name} className="w-20 sm:w-32" sizes="128px" />
                <div className="min-w-0">
                <p className="text-[15px] font-semibold text-ink">{item.zh && item.zh !== item.name ? `${item.zh}（${item.name}）` : item.name}</p>
                {item.platforms?.length ? <p className="mt-0.5 text-[12px] text-ink-4">{item.platforms.join(" · ")}</p> : null}
                {item.note && <p className="mt-1 text-[13.5px] leading-relaxed text-ink-3">{item.note}</p>}
                </div>
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
