// 游戏推荐目录：按场景精选的必玩清单与历年 TGA 年度游戏必玩回顾。
import { useLoaderData } from "react-router";
import type { Route } from "./+types/picks";
import type { PicksResponse } from "@aihot/contracts/site";
import { SITE } from "@aihot/site";
import { apiGet, cachedPage } from "../lib/api.server";
import { pageReuse } from "../lib/page-reuse";
import { pageMeta } from "../lib/seo";
import { PhoneBar } from "../components/shell/PhoneBar";
import { navUp } from "../components/shell/nav";
import { IntentLink } from "../components/ui/IntentLink";
import { ContentImage } from "../components/ui/ContentImage";
import { IconChart, IconChevronRight } from "../components/icons";
import type { Screen } from "../components/shell/screens";

export const handle: Screen = { home: navUp("/picks").tab, name: "游戏推荐" };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ request }: Route.LoaderArgs) {
  return cachedPage(300, await apiGet<PicksResponse>("/api/site/picks", { signal: request.signal }));
}

export function meta({ loaderData }: Route.MetaArgs) {
  const count = loaderData?.picks.length ?? 0;
  return pageMeta({
    title: "游戏推荐：必玩清单与权威深度评测简述",
    description: `${SITE.name} 游戏推荐专题：覆盖情侣双人合作、小朋友的 Switch 游戏、3A 入门作以及历年 TGA 年度游戏，每款均附权威媒体深度评测核心简述与原文链接。`,
    path: "/picks",
    image: "/og/pages/topics.png",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: "游戏推荐",
      numberOfItems: count,
    },
  });
}

export default function PicksPage() {
  const { picks } = useLoaderData<typeof loader>();
  return (
    <div className="pb-10">
      <PhoneBar title="游戏推荐" large sub="必玩推荐专题 · 每款附权威媒体深度评测简述" />

      <div className="hidden lg:block">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <h1 className="text-[24px] font-semibold leading-[1.3] text-ink">游戏推荐</h1>
            <p className="mt-1 text-[13px] text-ink-3">
              按使用场景与历届年度桂冠整理的必玩清单，每款游戏均附对应媒体的深度评测核心简述与原文入口。
            </p>
          </div>
          <IntentLink
            to="/rankings"
            className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 py-1.5 text-[12.5px] font-medium text-ink-2 transition-colors hover:border-line-strong hover:text-accent"
          >
            <IconChart size={15} />
            全类型热度排行榜
            <IconChevronRight size={13} />
          </IntentLink>
        </div>
      </div>

      <IntentLink
        to="/rankings"
        className="mt-2 flex items-center justify-between rounded-card border border-line bg-surface px-3.5 py-2.5 text-[12.5px] font-medium text-ink-2 lg:hidden"
      >
        <span className="flex items-center gap-2">
          <IconChart size={16} className="text-accent" />
          <span>想看 20 大游戏类型的 Steam 当前热销前十？查看排行榜</span>
        </span>
        <IconChevronRight size={14} className="shrink-0 text-ink-4" />
      </IntentLink>

      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:mt-5 lg:gap-4">
        {picks.map((pick) => {
          const previewTitles = pick.items
            ? pick.items.slice(0, 3).map((item) => item.zh || item.name)
            : (pick.years ?? []).slice(-3).reverse().map((year) => year.winnerZh || year.winner);
          return (
            <IntentLink
              key={pick.slug}
              to={`/picks/${pick.slug}`}
              className="card group flex flex-col gap-2 p-5 transition-colors hover:border-line-strong"
            >
              <ContentImage
                image={pick.image ?? pick.years?.find((year) => year.winnerImage)?.winnerImage ?? pick.items?.find((item) => item.image)?.image}
                alt={pick.title}
                linked={false}
                className="w-full"
                sizes="auto, (min-width: 640px) 50vw, calc(100vw - 64px)"
              />
              <span className="text-[12px] font-semibold text-accent">
                {pick.kind === "tga" ? "TGA 年度推荐" : "场景精选"}
              </span>
              <h2 className="text-[17px] font-semibold text-ink group-hover:text-accent">{pick.title}</h2>
              <p className="text-[13px] leading-relaxed text-ink-3">{pick.description}</p>
              {previewTitles.length > 0 && (
                <p className="text-[12px] text-ink-4">代表作：{previewTitles.join("、")} 等</p>
              )}
              <span className="mt-auto flex items-center gap-1 pt-1 text-[12px] text-ink-4">
                {pick.years ? `${pick.years.length} 届` : `${pick.items?.length ?? 0} 款`} · 含深度评测 · 更新于 {pick.updatedAt}
                <IconChevronRight size={14} />
              </span>
            </IntentLink>
          );
        })}
      </div>
    </div>
  );
}
