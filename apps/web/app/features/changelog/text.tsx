import { DEFAULT_LANG, type SiteLang } from "@gamesnews/contracts/locale";
import { weekdayShort } from "../../lib/format";

const MONTHS_EN = ["", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Release notes carry a little Markdown: **bold** runs. */
export function Inline({ text }: { text: string }) {
  return <>{text.split(/\*\*(.+?)\*\*/g).map((part, i) => (i % 2 ? <b key={i} className="font-semibold text-ink-2">{part}</b> : part))}</>;
}

export function dateHeading(date: string, lang: SiteLang = DEFAULT_LANG): { label: string; weekday: string } {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const label = lang === "en" ? `${MONTHS_EN[m]} ${d}, ${y}` : `${y} 年 ${m} 月 ${d} 日`;
  return { label, weekday: weekdayShort(date, lang) };
}
