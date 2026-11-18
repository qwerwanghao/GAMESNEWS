import { Link, useLoaderData } from "react-router";
import { SITE, subjectAfter, withSubject } from "@aihot/site";
import { GENRE_RANKINGS } from "@aihot/industry/rankings";
import type { Route } from "./+types/topics";
import type { PicksResponse, TopicSummary, TopicsResponse } from "@aihot/contracts/site";
import { apiGet, cachedPage } from "../lib/api.server";
import { pageReuse } from "../lib/page-reuse";
import { breadcrumbLd, pageMeta, siteUrl } from "../lib/seo";
import { relativeTime } from "../lib/format";
import { IconChevronRight } from "../components/icons";
import { IntentLink } from "../components/ui/IntentLink";
import { BrandMark } from "../components/BrandMark";
import { PhoneBar } from "../components/shell/PhoneBar";
import { navUp } from "../components/shell/nav";
import type { Screen } from "../components/shell/screens";

export const handle: Screen = { home: navUp("/topics").tab, name: "主题" };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ request }: { request: Request }) {
  const [topics, picks] = await Promise.all([
    apiGet<TopicsResponse>("/api/site/topics", { signal: request.signal }),
    apiGet<PicksResponse>("/api/site/picks", { signal: request.signal }),
  ]);
  return cachedPage(300, { ...topics, picks: picks.picks });
}

export function meta({ loaderData }: Route.MetaArgs) {
  if (!loaderData) return pageMeta({ title: SITE.topicsTitle, path: "/topics", image: "/og/pages/topics.png" });
  const { groups, topics } = loaderData;
  const by = groups.map((g) => g.name).join("、");
  const indexed = topics.filter((t) => t.indexable);
  const named = indexed.slice(0, 6).map((t) => t.name.split(" / ")[0]).join("、");
  const base = siteUrl();
  return pageMeta({
    title: SITE.topicsTitle,
    description: `按${by}${subjectAfter("追踪", "最新动态")}：${named ? `${named}等 ` : ""}${topics.length} 个主题，浏览最新精选与重要进展，持续更新。`,
    path: "/topics",
    image: "/og/pages/topics.png",
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "CollectionPage",
        "@id": `${base}/topics#collection`,
        url: `${base}/topics`,
        name: withSubject("主题"),
        inLanguage: SITE.locale,
        isPartOf: { "@id": `${base}/#website` },
        mainEntity: {
          "@type": "ItemList",
          numberOfItems: indexed.length,
          itemListElement: indexed.map((t, i) => ({ "@type": "ListItem", position: i + 1, name: t.name, url: `${base}/topics/${t.slug}` })),
        },
      },
      breadcrumbLd([{ name: SITE.name, path: "/" }, { name: "主题", path: "/topics" }]),
    ],
  });
}

/** Phones: a row per topic in a grouped list; wider screens: a card per topic. */
function TopicCard({ t }: { t: TopicSummary }) {
  return (
    <IntentLink
      viewTransition
      to={`/topics/${t.slug}`}
      className="group flex items-center gap-3 py-3 pl-4 pr-3 transition-colors active:bg-bg-sunk lg:card lg:card-hover lg:h-full lg:flex-col lg:items-stretch lg:gap-0 lg:px-5 lg:py-4 lg:active:bg-surface"
    >
      {t.brand && (
        <span className="flex shrink-0 lg:hidden">
          <BrandMark brand={t.brand} size={30} />
        </span>
      )}
      <span className="min-w-0 flex-1 lg:flex lg:flex-col">
        <span className="flex items-center gap-2.5 text-[15.5px] font-semibold text-ink transition-colors group-hover:text-accent lg:text-[15px] lg:font-bold">
          {t.brand && (
            <span className="hidden lg:flex">
              <BrandMark brand={t.brand} size={22} />
            </span>
          )}
          {t.name}
        </span>
        <span className="mt-0.5 line-clamp-1 text-[12.5px] leading-[1.6] text-ink-4 lg:mt-1.5 lg:line-clamp-2 lg:flex-1 lg:text-[13px] lg:leading-[1.65] lg:text-ink-2">
          {t.latest?.title ?? t.definition}
        </span>
        <span className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11.5px] text-ink-4 lg:mt-3 lg:justify-between">
          {t.latest && <time dateTime={t.latest.at} suppressHydrationWarning>{relativeTime(t.latest.at)}</time>}
          <span>
            {t.recent > 0 ? (
              <>
                近 30 天 <span className="num font-semibold text-ink-3">{t.recent}</span> 条
              </>
            ) : (
              "近 30 天暂无新精选"
            )}
          </span>
        </span>
      </span>
      <IconChevronRight size={16} className="shrink-0 text-ink-4 lg:hidden" />
    </IntentLink>
  );
}

export default function TopicsPage() {
  const { groups, topics, picks = [] } = useLoaderData<typeof loader>();
  return (
    <div className="pb-10">
      <PhoneBar back={{ to: "/more", label: "我的" }} title="主题" />
      <header className="pb-2 pt-3 lg:pt-1">
        <h1 data-page-title="" className="text-[24px] font-semibold leading-[1.3] text-ink">{subjectAfter("按主题看")}</h1>
        <p className="mt-1.5 text-[13px] leading-relaxed text-ink-3">
          {`按${groups.map((g) => g.name).join("、")}浏览 `}
          <span className="num">{topics.length}</span> 个主题，追踪最新精选与重要进展。
        </p>
      </header>
      {groups.map((g) => {
        const allInGroup = topics.filter((t) => t.group === g.key);
        const activeTopics = [...allInGroup.filter((t) => t.recent > 0)].sort((a, b) => b.recent - a.recent);
        const quietTopics = allInGroup.filter((t) => t.recent === 0);
        const visibleTopics = activeTopics.length > 0 ? activeTopics : quietTopics;
        return (
          <section key={g.key} aria-labelledby={`topics-${g.key}`} className="pt-8">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
              <h2 id={`topics-${g.key}`} className="text-[15px] font-bold text-ink">
                {g.name}
              </h2>
              <p className="text-[12px] text-ink-4">{g.blurb}</p>
            </div>
            <ul className="mt-3 divide-y divide-line-soft overflow-hidden rounded-card border border-line bg-surface lg:mt-3.5 lg:grid lg:grid-cols-3 lg:gap-3 lg:divide-y-0 lg:overflow-visible lg:rounded-none lg:border-0 lg:bg-transparent xl:grid-cols-4">
              {visibleTopics.map((t) => (
                <li key={t.slug}>
                  <TopicCard t={t} />
                </li>
              ))}
            </ul>
            {activeTopics.length > 0 && quietTopics.length > 0 && (
              <details className="mt-3 rounded-card border border-line-soft bg-surface px-4 py-3">
                <summary className="cursor-pointer select-none text-[12.5px] font-medium text-ink-3 hover:text-accent">
                  暂无近 30 天精选的{g.name}（{quietTopics.length} 个，点击展开）
                </summary>
                <ul className="mt-3 divide-y divide-line-soft lg:grid lg:grid-cols-3 lg:gap-3 lg:divide-y-0 xl:grid-cols-4">
                  {quietTopics.map((t) => (
                    <li key={t.slug}>
                      <TopicCard t={t} />
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </section>
        );
      })}
      <section aria-labelledby="topics-picks" className="pt-10">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <h2 id="topics-picks" className="text-[15px] font-bold text-ink">游戏推荐</h2>
          <p className="text-[12px] text-ink-4">按场景精选的必玩清单与历年 TGA 年度游戏，附权威媒体深度评测简述</p>
        </div>
        <div className="card mt-3 flex flex-wrap items-center gap-2 p-4">
          {picks.map((pick) => (
            <IntentLink
              key={pick.slug}
              to={`/picks/${pick.slug}`}
              className="inline-flex min-h-8 items-center rounded-full border border-line bg-bg px-3 py-1 text-[12.5px] font-medium text-ink-2 transition-colors hover:border-line-strong hover:text-accent"
            >
              {pick.label ?? pick.title}
            </IntentLink>
          ))}
          <Link to="/picks" className="inline-flex min-h-8 items-center rounded-full border border-dashed border-line px-3 py-1 text-[12.5px] font-medium text-accent hover:bg-well">
            全部游戏推荐 →
          </Link>
        </div>
      </section>
      <section aria-labelledby="topics-rankings" className="pt-10">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <h2 id="topics-rankings" className="text-[15px] font-bold text-ink">排行榜</h2>
          <p className="text-[12px] text-ink-4">覆盖 20 个完整游戏类型的 Steam 当前热销前十</p>
        </div>
        <div className="card mt-3 flex flex-wrap items-center gap-2 p-4">
          {GENRE_RANKINGS.map((genre) => (
            <IntentLink
              key={genre.slug}
              to={`/rankings/${genre.slug}`}
              className="inline-flex min-h-8 items-center rounded-full border border-line bg-bg px-3 py-1 text-[12.5px] font-medium text-ink-2 transition-colors hover:border-line-strong hover:text-accent"
            >
              {genre.label}
            </IntentLink>
          ))}
          <Link to="/rankings" className="inline-flex min-h-8 items-center rounded-full border border-dashed border-line px-3 py-1 text-[12.5px] font-medium text-accent hover:bg-well">
            全部类型排行榜 →
          </Link>
        </div>
      </section>
    </div>
  );
}
