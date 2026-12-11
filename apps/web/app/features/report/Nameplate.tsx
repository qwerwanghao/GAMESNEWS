// The report nameplates (site/brand/nameplates/, made by scripts/nameplates.ts from the pack's
// subject word). Each logotype is cached on its own; the two paths take the theme's ink and accent.
import { useLang } from "../../lib/i18n";
import daily from "@gamesnews/site/brand/nameplates/daily.svg?url&no-inline";
import weekly from "@gamesnews/site/brand/nameplates/weekly.svg?url&no-inline";
import monthly from "@gamesnews/site/brand/nameplates/monthly.svg?url&no-inline";
import archive from "@gamesnews/site/brand/nameplates/archive.svg?url&no-inline";
import viewBoxes from "@gamesnews/site/brand/nameplates/index.json";

const NAMEPLATES = {
  daily: { url: daily, viewBox: viewBoxes.daily, enAccent: "GAME", enInk: "DAILY" },
  weekly: { url: weekly, viewBox: viewBoxes.weekly, enAccent: "GAME", enInk: "WEEKLY" },
  monthly: { url: monthly, viewBox: viewBoxes.monthly, enAccent: "GAME", enInk: "MONTHLY" },
  archive: { url: archive, viewBox: viewBoxes.archive, enAccent: "DAILY", enInk: "ARCHIVE" },
} as const;

export function Nameplate({ which, className = "" }: { which: keyof typeof NAMEPLATES; className?: string }) {
  const lang = useLang();
  const n = NAMEPLATES[which];
  if (lang === "en") {
    return (
      <span
        aria-hidden="true"
        className="inline-flex items-baseline gap-2.5 font-black uppercase tracking-[-0.04em] leading-none text-[34px] @[520px]:text-[44px] @[880px]:text-[56px] @[1040px]:text-[64px]"
      >
        <span className="text-accent">{n.enAccent}</span>
        <span className="text-ink">{n.enInk}</span>
      </span>
    );
  }
  return (
    <svg viewBox={n.viewBox} className={className} aria-hidden="true" focusable="false">
      <use href={`${n.url}#accent`} className="fill-accent" />
      <use href={`${n.url}#ink`} className="fill-ink" />
    </svg>
  );
}
