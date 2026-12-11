import type { HotEntryView } from "@gamesnews/contracts/site";
import { t, useLang } from "../../lib/i18n";

/** Change against six hours before the ranking: up in the hot tone, down quiet, new stories marked new, none while sources are behind. */
export function Delta({ trend, pct, className = "" }: { trend: HotEntryView["trend"]; pct: number | null; className?: string }) {
  const lang = useLang();
  const base = `inline-flex h-[22px] shrink-0 items-center gap-0.5 rounded-full px-2 text-[11.5px] font-medium tabular-nums ${className}`;
  if (trend === "unknown") return <span className={`${base} bg-well text-ink-4`} title={t(lang, "Some sources are lagging behind; skipping 6h comparison", "部分信源的采集暂时落后，先不和 6 小时前比较")}>{t(lang, "Pending", "暂不比较")}</span>;
  if (trend === "new" || pct === null) return <span className={`${base} bg-accent-soft text-accent`}>{t(lang, "New", "新上榜")}</span>;
  if (trend === "flat") return <span className={`${base} bg-well text-ink-4`} title={t(lang, "vs 6h ago", "较 6 小时前")}>{t(lang, "Steady", "持平")}</span>;
  const up = trend === "up";
  return (
    <span className={`${base} ${up ? "bg-hot-soft text-hot" : "bg-well text-ink-4"}`} title={t(lang, "vs 6h ago", "较 6 小时前")}>
      {up ? "↑" : "↓"} {Math.abs(Math.round(pct))}%
    </span>
  );
}
