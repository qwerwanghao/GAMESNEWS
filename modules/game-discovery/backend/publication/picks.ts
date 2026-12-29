// 游戏推荐只读发布层：静态挂载权威媒体评测与精确匹配的官方封面图。
import type { PickCollectionView, PicksResponse } from "../../contracts.ts";
import { buildGameCatalog } from "../../games.ts";
import { PICKS, type PickCollection } from "../../picks.ts";
import { coverForGame } from "./covers.ts";

// 预计算推荐游戏 slug（PICKS 为 Tier 1，与完整目录生成的 slug 完全一致，且保持零数据库依赖）。
const pickCatalog = buildGameCatalog({
  picks: PICKS.map((pick) => ({
    ...pick,
    ...(pick.years && { years: pick.years.map((year) => ({ ...year, nominees: [...year.nominees] })) }),
    ...(pick.items && { items: [...pick.items] }),
  })),
});

function pickSlug(titleEn: string, titleZh?: string): string | undefined {
  return pickCatalog.resolveSlug({ title: titleZh ?? titleEn, titleEn });
}

function pickView(pick: PickCollection): PickCollectionView {
  return {
    ...pick,
    ...(pick.years && {
      years: pick.years.map((year) => {
        const slug = pickSlug(year.winner, year.winnerZh);
        return {
          ...year,
          ...(slug ? { slug } : {}),
          winnerImage: coverForGame([year.winner, year.winnerZh], year.winnerZh ?? year.winner),
          nominees: year.nominees.map((nominee) => {
            const nomineeSlug = pickSlug(nominee.name, nominee.zh);
            return {
              ...nominee,
              ...(nomineeSlug ? { slug: nomineeSlug } : {}),
              image: coverForGame([nominee.name, nominee.zh], nominee.zh ?? nominee.name),
            };
          }),
        };
      }),
    }),
    ...(pick.items && {
      items: pick.items.map((item) => {
        const slug = pickSlug(item.name, item.zh);
        return {
          ...item,
          ...(slug ? { slug } : {}),
          image: coverForGame([item.name, item.zh], item.zh ?? item.name),
        };
      }),
    }),
  };
}

export function loadPicks(): PicksResponse {
  return { picks: PICKS.map(pickView) };
}

export function loadPick(slug: string): PickCollectionView | null {
  const pick = PICKS.find((entry) => entry.slug === slug);
  return pick ? pickView(pick) : null;
}
