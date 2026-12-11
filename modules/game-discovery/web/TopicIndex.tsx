import { Link } from "react-router";
import { t, useLang } from "@gamesnews/web/lib/i18n.tsx";
import { IntentLink } from "@gamesnews/web/components/ui/IntentLink.tsx";
import { GENRE_RANKINGS } from "../rankings.ts";
import type { PickCollectionView } from "../contracts.ts";

type PickLink = Pick<PickCollectionView, "slug" | "label" | "labelEn" | "title" | "titleEn">;

export default function TopicIndex({ data }: { data: unknown }) {
  const lang = useLang();
  const picks = (data ?? []) as PickLink[];
  return (
    <>
      <section aria-labelledby="topics-picks" className="pt-10">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <h2 id="topics-picks" className="text-[15px] font-bold text-ink">{t(lang, "Game Picks", "游戏推荐")}</h2>
          <p className="text-[12px] text-ink-4">
            {t(lang, "Curated must-play lists & TGA GOTY winners with critic review summaries", "按场景精选的必玩清单与历年 TGA 年度游戏，附权威媒体深度评测简述")}
          </p>
        </div>
        <div className="card mt-3 flex flex-wrap items-center gap-2 p-4">
          {picks.map((pick) => (
            <IntentLink
              key={pick.slug}
              to={`/picks/${pick.slug}`}
              className="inline-flex min-h-8 items-center rounded-full border border-line bg-bg px-3 py-1 text-[12.5px] font-medium text-ink-2 transition-colors hover:border-line-strong hover:text-accent"
            >
              {t(lang, pick.labelEn ?? pick.titleEn ?? pick.label ?? pick.title, pick.label ?? pick.title)}
            </IntentLink>
          ))}
          <Link to="/picks" className="inline-flex min-h-8 items-center rounded-full border border-dashed border-line px-3 py-1 text-[12.5px] font-medium text-accent hover:bg-well">
            {t(lang, "All Game Picks →", "全部游戏推荐 →")}
          </Link>
        </div>
      </section>
      <section aria-labelledby="topics-rankings" className="pt-10">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <h2 id="topics-rankings" className="text-[15px] font-bold text-ink">{t(lang, "Rankings", "排行榜")}</h2>
          <p className="text-[12px] text-ink-4">
            {t(lang, "Current Steam top 10 sellers across all 20 game genres", "覆盖 20 个完整游戏类型的 Steam 当前热销前十")}
          </p>
        </div>
        <div className="card mt-3 flex flex-wrap items-center gap-2 p-4">
          {GENRE_RANKINGS.map((genre) => (
            <IntentLink
              key={genre.slug}
              to={`/rankings/${genre.slug}`}
              className="inline-flex min-h-8 items-center rounded-full border border-line bg-bg px-3 py-1 text-[12.5px] font-medium text-ink-2 transition-colors hover:border-line-strong hover:text-accent"
            >
              {t(lang, genre.labelEn, genre.label)}
            </IntentLink>
          ))}
          <Link to="/rankings" className="inline-flex min-h-8 items-center rounded-full border border-dashed border-line px-3 py-1 text-[12.5px] font-medium text-accent hover:bg-well">
            {t(lang, "All Genre Rankings →", "全部类型排行榜 →")}
          </Link>
        </div>
      </section>
    </>
  );
}
