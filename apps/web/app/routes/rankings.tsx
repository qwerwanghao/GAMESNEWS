// 排行榜目录：TGA 年度游戏与编辑推荐榜单。数据在 industry/rankings.ts，人工维护。
import { Link, useLoaderData } from "react-router";
import type { Route } from "./+types/rankings";
import { RANKINGS } from "@aihot/industry/rankings";
import { SITE } from "@aihot/site";
import { pageMeta } from "../lib/seo";
import { PhoneBar } from "../components/shell/PhoneBar";
import { navUp } from "../components/shell/nav";
import { IconChevronRight } from "../components/icons";
import type { Screen } from "../components/shell/screens";

export const handle: Screen = { home: navUp("/rankings").tab, name: "排行榜" };

export async function loader() {
  return { rankings: RANKINGS };
}

export function meta({ loaderData }: Route.MetaArgs) {
  const count = loaderData?.rankings.length ?? 0;
  return pageMeta({
    title: "排行榜：TGA 年度游戏与编辑推荐",
    description: `${SITE.name} 的榜单：TGA 2014 年以来的年度游戏获奖者与提名，以及按场景整理的编辑推荐（情侣双人、小朋友的 Switch 游戏、3A 入门）。`,
    path: "/rankings",
    image: "/og/pages/topics.png",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: "排行榜",
      numberOfItems: count,
    },
  });
}

export default function RankingsPage() {
  const { rankings } = useLoaderData<typeof loader>();
  return (
    <div className="pb-8">
      <PhoneBar title="排行榜" large />
      <div className="hidden lg:block">
        <h1 className="text-[24px] font-semibold leading-[1.3] text-ink">排行榜</h1>
        <p className="mb-5 mt-1 text-[13px] text-ink-3">TGA 历年年度游戏，以及按场景整理的编辑推荐。榜单人工维护，来源与更新时间写在榜内。</p>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:mt-0 lg:gap-4">
        {rankings.map((ranking) => (
          <Link key={ranking.slug} to={`/rankings/${ranking.slug}`} className="card group flex flex-col gap-2 p-5 transition-colors hover:border-line-strong">
            <span className="text-[12px] font-semibold text-accent">{ranking.kind === "tga" ? "TGA" : "编辑推荐"}</span>
            <h2 className="text-[17px] font-semibold text-ink group-hover:text-accent">{ranking.title}</h2>
            <p className="text-[13px] leading-relaxed text-ink-3">{ranking.description}</p>
            <span className="mt-auto flex items-center gap-1 pt-1 text-[12px] text-ink-4">
              {ranking.years ? `${ranking.years.length} 届` : `${ranking.items?.length ?? 0} 款`} · 更新于 {ranking.updatedAt}
              <IconChevronRight size={14} />
            </span>
          </Link>
        ))}
      </div>
    </div>
  );
}
