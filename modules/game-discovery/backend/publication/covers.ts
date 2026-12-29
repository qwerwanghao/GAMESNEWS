// 共享游戏官方封面图查找：基于 game-images.json 按精确名、归一键与别名匹配，重名候选宁缺毋滥。
import { readFileSync } from "node:fs";
import type { ImageView } from "@gamesnews/contracts/site";
import { imageView, type ImageSource } from "@gamesnews/backend/publication/images";
import { normalizeGameKey } from "../../games.ts";

type Candidate = Omit<ImageSource, "alt"> & {
  name: string;
  aliases?: string[];
  storeId?: number;
};

let cachedLookups: {
  byExact: Map<string, Candidate | null>;
  byNormalized: Map<string, Candidate | null>;
} | null = null;

function loadLookups() {
  if (cachedLookups) return cachedLookups;
  const candidates = JSON.parse(readFileSync(new URL("../../game-images.json", import.meta.url), "utf8")) as Candidate[];
  const byExact = new Map<string, Candidate | null>();
  const byNormalized = new Map<string, Candidate | null>();

  const registerExact = (key: string, candidate: Candidate) => {
    const clean = key.trim();
    if (!clean) return;
    const prev = byExact.get(clean);
    if (prev === undefined) byExact.set(clean, candidate);
    else if (prev !== candidate) byExact.set(clean, null);
  };

  const registerNormalized = (key: string, candidate: Candidate) => {
    const norm = normalizeGameKey(key);
    if (norm.length < 2) return;
    const prev = byNormalized.get(norm);
    if (prev === undefined) byNormalized.set(norm, candidate);
    else if (prev !== candidate) byNormalized.set(norm, null);
  };

  for (const candidate of candidates) {
    registerExact(candidate.name, candidate);
    registerNormalized(candidate.name, candidate);
    for (const alias of candidate.aliases ?? []) {
      registerExact(alias, candidate);
      registerNormalized(alias, candidate);
    }
  }

  cachedLookups = { byExact, byNormalized };
  return cachedLookups;
}

/** 仅在测试替换或热重载时清空内存缓存（正常运行时只读一次）。 */
export function resetCoverLookupCache(): void {
  cachedLookups = null;
}

/** 按候选游戏名列表查找唯一匹配的官方封面图；若出现重名歧义则返回 null。 */
export function coverForGame(names: readonly (string | null | undefined)[], alt?: string): ImageView | null {
  const { byExact, byNormalized } = loadLookups();
  const cleaned = names.map((n) => n?.trim()).filter((n): n is string => Boolean(n));
  if (!cleaned.length) return null;

  for (const name of cleaned) {
    const exact = byExact.get(name);
    if (exact) return imageView({ ...exact, alt: alt ?? name, type: "game-cover" });
    if (exact === null) return null;
  }
  for (const name of cleaned) {
    const norm = normalizeGameKey(name);
    if (norm.length < 2) continue;
    const hit = byNormalized.get(norm);
    if (hit) return imageView({ ...hit, alt: alt ?? name, type: "game-cover" });
    if (hit === null) return null;
  }
  return null;
}
