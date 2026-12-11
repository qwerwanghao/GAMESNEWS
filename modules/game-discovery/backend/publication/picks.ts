// 游戏推荐只读发布层：静态挂载权威媒体评测与精确匹配的官方封面图。
import { readFileSync } from "node:fs";
import type { ImageView } from "@gamesnews/contracts/site";
import type { PickCollectionView, PicksResponse } from "../../contracts.ts";
import { PICKS, type PickCollection } from "../../picks.ts";
import { imageView, type ImageSource } from "@gamesnews/backend/publication/images";

type Candidate = Omit<ImageSource, "alt"> & { name: string };
const candidates = JSON.parse(readFileSync(new URL("../../game-images.json", import.meta.url), "utf8")) as Candidate[];
const byName = new Map<string, Candidate | null>();
for (const candidate of candidates) {
  // 重名候选无法唯一确定所属作品时宁缺毋滥。
  byName.set(candidate.name, byName.has(candidate.name) ? null : candidate);
}

function cover(name: string, alt?: string): ImageView | null {
  const candidate = byName.get(name);
  if (!candidate) return null;
  return imageView({ ...candidate, alt: alt ?? name, type: "game-cover" });
}

function pickView(pick: PickCollection): PickCollectionView {
  return {
    ...pick,
    ...(pick.years && {
      years: pick.years.map((year) => ({
        ...year,
        winnerImage: cover(year.winner, year.winnerZh),
        nominees: year.nominees.map((nominee) => ({ ...nominee, image: cover(nominee.name, nominee.zh) })),
      })),
    }),
    ...(pick.items && {
      items: pick.items.map((item) => ({ ...item, image: cover(item.name, item.zh) })),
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
