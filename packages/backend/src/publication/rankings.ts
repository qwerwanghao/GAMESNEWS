import { readFileSync } from "node:fs";
import path from "node:path";
import type { ImageView, RankingView, RankingsResponse } from "@aihot/contracts/site";
import { RANKINGS, type Ranking } from "@aihot/industry/rankings";
import { REPO_ROOT } from "../config.ts";
import { imageView, type ImageSource } from "./images.ts";

type Candidate = Omit<ImageSource, "alt"> & { name: string };
const candidates = JSON.parse(readFileSync(path.join(REPO_ROOT, "industry/game-images.json"), "utf8")) as Candidate[];
const byName = new Map<string, Candidate | null>();
for (const candidate of candidates) {
  // Ambiguous duplicate names are not sufficient evidence to choose a cover.
  byName.set(candidate.name, byName.has(candidate.name) ? null : candidate);
}

function cover(name: string, alt?: string): ImageView | null {
  const candidate = byName.get(name);
  if (!candidate) return null;
  return imageView({ ...candidate, alt: alt ?? name, type: "game-cover" });
}

function rankingView(ranking: Ranking): RankingView {
  return {
    ...ranking,
    ...(ranking.years && { years: ranking.years.map((year) => ({
      ...year,
      winnerImage: cover(year.winner, year.winnerZh),
      nominees: year.nominees.map((nominee) => ({ ...nominee, image: cover(nominee.name, nominee.zh) })),
    })) }),
    ...(ranking.items && { items: ranking.items.map((item) => ({ ...item, image: cover(item.name, item.zh) })) }),
  };
}

export function loadRankings(): RankingsResponse {
  return { rankings: RANKINGS.map(rankingView) };
}

export function loadRanking(slug: string): RankingView | null {
  const ranking = RANKINGS.find((entry) => entry.slug === slug);
  return ranking ? rankingView(ranking) : null;
}
