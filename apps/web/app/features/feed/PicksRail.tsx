// 游戏推荐一级标签页顶部的编辑榜单入口：情侣双人、小朋友的 Switch 游戏、3A 入门。
import { Link } from "react-router";
import { useEffect, useState } from "react";
import type { RankingView, RankingsResponse } from "@aihot/contracts/site";
import { ContentImage } from "../../components/ui/ContentImage";

export function PicksRail() {
  const [rankings, setRankings] = useState<readonly RankingView[] | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/site/rankings", { signal: controller.signal })
      .then((response) => response.ok ? response.json() as Promise<RankingsResponse> : null)
      .then((data) => { if (data) setRankings(data.rankings); })
      .catch(() => { /* The directory remains reachable when the API is unavailable. */ });
    return () => controller.abort();
  }, []);
  const lists = rankings?.filter((r) => r.kind === "editorial") ?? [];
  return (
    <section aria-labelledby="picks-lists" className="mb-5 rounded-card border border-line-soft bg-surface px-3 py-3 lg:px-4">
      <div className="mb-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <h2 id="picks-lists" className="text-[13px] font-semibold text-ink">编辑推荐</h2>
        <span className="text-[12px] text-ink-4">不是销量或评分榜，按场景挑的游戏</span>
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        {!lists.length && <Link to="/rankings" className="rounded-tile bg-well px-3 py-2.5 text-[13.5px] font-semibold text-ink hover:bg-bg-muted">查看排行榜 →</Link>}
        {lists.map((list) => (
          <Link key={list.slug} to={`/rankings/${list.slug}`} className="rounded-tile bg-well px-3 py-2.5 transition-colors hover:bg-bg-muted">
            <span className="flex min-w-0 items-center gap-3">
              <ContentImage image={list.image ?? list.items?.find((item) => item.image)?.image} alt={list.title} linked={false} className="w-20" sizes="80px" />
              <span className="min-w-0">
                <span className="block text-[13.5px] font-semibold text-ink">{list.title}</span>
                <span className="mt-0.5 line-clamp-1 block text-[12px] text-ink-4">{list.description}</span>
              </span>
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}
