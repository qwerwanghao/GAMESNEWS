// 游戏库与详情页的纯展示计算（零 Node / JSX 依赖，便于 SSR、客户端与 standalone 测试共用）。
import type { SiteLang } from "@gamesnews/contracts/locale";
import { beijingDate } from "@gamesnews/contracts/time";
import type { GameHubPricePoint } from "../contracts.ts";

const HAN_RE = /\p{Script=Han}/u;
const LATIN_OR_NUM_RE = /^[\p{Script=Latin}\p{Number}]/u;

function graphemes(text: string): string[] {
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    return Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text), (s) => s.segment);
  }
  return Array.from(text);
}

/** 按字素切分生成 1–2 字符的占位徽标：跳过 emoji 与标点，避免孤立代理项与混合汉字截错。 */
export function coverMonogram(title: string): string {
  const clean = title.replace(/[《》〈〉「」『』【】™®©℠:：—–-]+/g, " ").trim();
  if (!clean) return "G";
  const all = graphemes(clean);
  const hanChars = all.filter((g) => HAN_RE.test(g));
  const firstValid = all.find((g) => HAN_RE.test(g) || LATIN_OR_NUM_RE.test(g));
  if (!firstValid) return "G";

  if (HAN_RE.test(firstValid)) {
    return hanChars.slice(0, 2).join("") || "游";
  }

  const latinWords = clean
    .split(/\s+/)
    .map((word) => graphemes(word).filter((g) => LATIN_OR_NUM_RE.test(g)))
    .filter((word) => word.length > 0);
  const latinChars = latinWords.flat();
  // Mixed titles with only one leading Latin letter (e.g. "A 星露谷") fall back to the first 2 Han characters.
  if (latinChars.length < 2 && hanChars.length > 0) {
    return hanChars.slice(0, 2).join("");
  }
  if (latinWords.length >= 2) {
    return `${latinWords[0]![0]!}${latinWords[1]![0]!}`.toUpperCase();
  }
  return latinChars.slice(0, 2).join("").toUpperCase() || "G";
}

export function formatHubPrice(cents: number, currency: string, lang: SiteLang): string {
  try {
    return new Intl.NumberFormat(lang === "zh" ? "zh-CN" : "en-US", {
      style: "currency",
      currency,
      maximumFractionDigits: 2,
    }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}

export type PriceTrendSummary =
  | { mode: "hidden" }
  | { mode: "flat"; label: string; message: string }
  | { mode: "two-point"; label: string; message: string }
  | { mode: "chart"; minP: number; maxP: number };

/** 判定价格走势视图模式：仅 minP === maxP 报告暂无波动；两点异价显式展示首末价变化。 */
export function describePriceTrend(
  points: readonly GameHubPricePoint[],
  currency: string | null | undefined,
  lang: SiteLang,
): PriceTrendSummary {
  if (points.length < 2 || !currency) return { mode: "hidden" };
  const prices = points.map((p) => p.price);
  const minP = Math.min(...prices);
  const maxP = Math.max(...prices);
  const first = points[0]!;
  const last = points[points.length - 1]!;

  if (minP === maxP) {
    return {
      mode: "flat",
      label: `${beijingDate(first.at)} – ${beijingDate(last.at)} · ${formatHubPrice(last.price, currency, lang)}`,
      message: lang === "en" ? "No price fluctuation recorded yet — tracking continues" : "价格暂无波动，持续跟踪中",
    };
  }
  if (points.length === 2) {
    return {
      mode: "two-point",
      label: `${beijingDate(first.at)} ${formatHubPrice(first.price, currency, lang)} → ${beijingDate(last.at)} ${formatHubPrice(last.price, currency, lang)}`,
      message: lang === "en" ? "2 price points recorded — tracking continues" : "已记录 2 个价格点，持续跟踪中",
    };
  }
  return { mode: "chart", minP, maxP };
}
