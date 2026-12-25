// Deterministic five-dimension scoring for the v2 analysis harness.
// Weights mirror industry/prompts/selection-score.md exactly (each row sums to 10, yielding 0–100 integer).
import type { ITEM_TYPES } from "@gamesnews/industry/taxonomy";

export const HARNESS_WEIGHT_VERSION = "v2-selection-score-2026";
export const BORDERLINE_DELTA = 4;
export const DIMENSION_KEYS = ["sig", "nov", "cred", "reson", "act"] as const;

export type DimensionKey = (typeof DIMENSION_KEYS)[number];

export interface HarnessDimensions {
  sig: number;
  nov: number;
  cred: number;
  reson: number;
  act: number;
}

export const ITEM_TYPE_WEIGHTS: Readonly<Record<(typeof ITEM_TYPES)[number], readonly [number, number, number, number, number]>> = {
  game_release: [3, 2, 2, 2, 1],
  game_update: [2, 2, 1, 2, 3],
  game_deal: [1, 2, 2, 2, 3],
  hardware_platform: [2, 2, 2, 2, 2],
  industry_event: [3, 1, 2, 4, 0],
  review_analysis: [2, 3, 1, 3, 1],
  guide_tutorial: [1, 1, 1, 3, 4],
};

export function weightsForItemType(itemType: string): Record<DimensionKey, number> | null {
  const row = ITEM_TYPE_WEIGHTS[itemType as keyof typeof ITEM_TYPE_WEIGHTS];
  if (!row) return null;
  return {
    sig: row[0],
    nov: row[1],
    cred: row[2],
    reson: row[3],
    act: row[4],
  };
}

export function computeAttentionScore(itemType: string, d: HarnessDimensions): number {
  const w = weightsForItemType(itemType);
  if (!w) throw new Error(`Unknown itemType for harness scoring: ${itemType}`);
  const raw = d.sig * w.sig + d.nov * w.nov + d.cred * w.cred + d.reson * w.reson + d.act * w.act;
  return Math.max(0, Math.min(100, Math.round(raw)));
}

export function isBorderlineScore(score: number, threshold: number | null, band = BORDERLINE_DELTA): boolean {
  return threshold !== null && band > 0 && Math.abs(score - threshold) <= band;
}

export function aggregateBorderlineScores(first: number, second: number): number {
  return Math.floor((first + second) / 2);
}

export interface DimensionValidationError {
  field: string;
  code: string;
  message: string;
  hint: string;
}

export function validateDimensionsObject(
  raw: unknown,
  prefix = "dimensions",
): { ok: true; dimensions: HarnessDimensions } | { ok: false; errors: DimensionValidationError[] } {
  const errors: DimensionValidationError[] = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      ok: false,
      errors: [{
        field: prefix,
        code: "schema_invalid",
        message: `${prefix} 必须是包含 sig/nov/cred/reson/act 的对象`,
        hint: "五个维度均填 0–10 的整数。",
      }],
    };
  }
  const obj = raw as Record<string, unknown>;
  const keySet = new Set<string>(DIMENSION_KEYS);
  for (const key of Object.keys(obj)) {
    if (!keySet.has(key)) {
      errors.push({
        field: `${prefix}.${key}`,
        code: "schema_invalid",
        message: `${prefix} 不认识的维度 ${key}`,
        hint: `只允许：${DIMENSION_KEYS.join("、")}`,
      });
    }
  }
  const out: Partial<HarnessDimensions> = {};
  for (const key of DIMENSION_KEYS) {
    if (!(key in obj)) {
      errors.push({
        field: `${prefix}.${key}`,
        code: "missing_field",
        message: `缺少维度 ${prefix}.${key}`,
        hint: "填 0–10 的整数。",
      });
      continue;
    }
    const value = obj[key];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 10) {
      errors.push({
        field: `${prefix}.${key}`,
        code: "schema_invalid",
        message: `${prefix}.${key} 必须是 0–10 的整数`,
        hint: "只使用 0 到 10 之间的整数分。",
      });
      continue;
    }
    out[key] = value;
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, dimensions: out as HarnessDimensions };
}
