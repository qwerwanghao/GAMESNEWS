import { DEFAULT_LANG, type SiteLang } from "@gamesnews/contracts/locale";
import { beijingDate, beijingTime, beijingWeekdayShort, monthDay as engineMonthDay } from "@gamesnews/contracts/time";

/**
 * Formats a calendar date (YYYY-MM-DD) for the active language, adding the year when it differs from `now` (Beijing).
 */
export function monthDay(date: string, now: number = Date.now(), lang: SiteLang = DEFAULT_LANG): string {
  return engineMonthDay(date, beijingDate(now), lang);
}

/** A list cut into runs of the same Beijing day, in the list's own order. */
export function byBeijingDay<T>(list: readonly T[], at: (entry: T) => string): Array<{ day: string; entries: T[] }> {
  const days: Array<{ day: string; entries: T[] }> = [];
  for (const entry of list) {
    const day = beijingDate(at(entry));
    const last = days.at(-1);
    if (last?.day === day) last.entries.push(entry);
    else days.push({ day, entries: [entry] });
  }
  return days;
}

/** Short weekday label ("Sat" or "周六") for a calendar date (YYYY-MM-DD). */
export function weekdayShort(date: string, lang: SiteLang = DEFAULT_LANG): string {
  return beijingWeekdayShort(date, lang);
}

export function relativeTime(iso: string, now = Date.now(), lang: SiteLang = DEFAULT_LANG): string {
  return timeAgo(iso, now, lang) ?? (lang === "zh" ? beijingDate(iso) : monthDay(beijingDate(iso), now, lang));
}

/** Compact relative age while under a month, else null. */
export function timeAgo(iso: string, now = Date.now(), lang: SiteLang = DEFAULT_LANG): string | null {
  const t = Date.parse(iso);
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (lang === "en") {
    if (s < 60) return "Just now";
    const m = Math.round(s / 60);
    if (m < 60) return `${m}m ago`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h}h ago`;
    const d = Math.round(h / 24);
    return d < 30 ? `${d}d ago` : null;
  }
  if (s < 60) return "刚刚";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} 分钟前`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} 小时前`;
  const d = Math.round(h / 24);
  return d < 30 ? `${d} 天前` : null;
}

export function fullDateTime(iso: string, lang: SiteLang = DEFAULT_LANG): string {
  if (lang === "en") {
    const day = beijingDate(iso);
    const label = engineMonthDay(day, "0000-01-01", "en");
    return `${label} ${beijingTime(iso)} CST`;
  }
  return `${beijingDate(iso)} ${beijingTime(iso)}`;
}

/** "Dec 6 10:51" / "12月6日 10:51" (Beijing), for lists that span days. */
export function monthDayTime(iso: string, lang: SiteLang = DEFAULT_LANG): string {
  return `${monthDay(beijingDate(iso), Date.now(), lang)} ${beijingTime(iso)}`;
}

export function formatCount(value: number, lang: SiteLang = DEFAULT_LANG): string {
  return value.toLocaleString(lang === "zh" ? "zh-CN" : "en-US");
}

export function sourceInitial(name: string): string {
  const s = name.replace(/^[^\p{L}\p{N}]+/u, "");
  return (s[0] ?? "A").toUpperCase();
}
