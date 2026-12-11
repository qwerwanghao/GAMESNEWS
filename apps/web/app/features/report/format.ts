// Names, dates and grouping for daily, weekly and monthly reports.
import { DEFAULT_LANG, type SiteLang } from "@gamesnews/contracts/locale";
import { reportName, type ReportNavigationEntry, type ReportKind } from "@gamesnews/contracts/site";
import { beijingDate, beijingWeekday, isoWeekLabel, isoWeekRange, monthDay as engineMonthDay } from "@gamesnews/contracts/time";
import { editionWhen, reportsCopy, siteCopy, subjectAfter } from "@gamesnews/site";
import { RELEASE } from "@gamesnews/industry/taxonomy";
import { monthDay, weekdayShort } from "../../lib/format.ts";

export const KINDS: ReportKind[] = ["daily", "weekly", "monthly"];
export const KIND_PATH: Record<ReportKind, string> = { daily: "/daily", weekly: "/weekly", monthly: "/monthly" };

export function kindFromPath(pathname: string): ReportKind {
  if (pathname.startsWith("/weekly")) return "weekly";
  if (pathname.startsWith("/monthly")) return "monthly";
  return "daily";
}

/** The kind's RSS feed, announced in the page head so a reader given the page finds it. */
export const feedLink = (kind: ReportKind, lang: SiteLang = DEFAULT_LANG) => ({
  tagName: "link",
  rel: "alternate",
  type: "application/rss+xml",
  title: `${siteCopy(lang).name} ${reportName(kind, lang)}`,
  href: `/feed/${kind}.xml`,
}) as const;

export function reportPath(kind: ReportKind, key: string): string {
  return `${KIND_PATH[kind]}/${key}`;
}

const pad = (n: number) => String(n).padStart(2, "0");

const MONTHS_SHORT_EN = ["", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG_EN = ["", "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function entriesUnit(lang: SiteLang = DEFAULT_LANG): string {
  const { measure, noun } = reportsCopy(lang).entry;
  return lang === "en" ? noun : `${measure}${noun}`;
}

/** Localized lead fallback headline. */
export function headline(kind: ReportKind, key: string, count: number, lang: SiteLang = DEFAULT_LANG): string {
  const { measure, noun } = reportsCopy(lang).entry;
  if (lang === "en") {
    const phrase = count === 1 ? "1 notable story" : `${count} notable stories`;
    if (kind === "daily") return `${phrase} from today`;
    if (kind === "weekly") return `${phrase} this week`;
    return `${phrase} in ${MONTHS_LONG_EN[Number(key.slice(5, 7))] ?? key}`;
  }
  if (kind === "daily") return subjectAfter(`这一天的 ${count} ${measure}`, noun, "zh");
  if (kind === "weekly") return subjectAfter(`本周的 ${count} ${measure}`, noun, "zh");
  return subjectAfter(`${Number(key.slice(5, 7))} 月的 ${count} ${measure}`, noun, "zh");
}

/** "09.16" for a story inside a week or month. */
export function shortDay(iso: string): string {
  return beijingDate(iso).slice(5).replace("-", ".");
}

export interface ArchiveGroup {
  id: string;
  label: string;
  entries: Array<ReportNavigationEntry & { short: string }>;
}

/**
 * The archive column: days grouped by month, weeks by the month their Monday falls in, months by year.
 */
export function archiveGroups(kind: ReportKind, index: ReportNavigationEntry[], lang: SiteLang = DEFAULT_LANG): ArchiveGroup[] {
  const groups: ArchiveGroup[] = [];
  const push = (id: string, label: string, e: ReportNavigationEntry & { short: string }) => {
    const g = groups[groups.length - 1];
    if (g && g.id === id) g.entries.push(e);
    else groups.push({ id, label, entries: [e] });
  };
  if (kind === "weekly") {
    const byMonth = new Map<string, string[]>();
    for (const e of index) {
      const m = isoWeekRange(e.key)!.start.slice(0, 7);
      byMonth.set(m, [...(byMonth.get(m) ?? []), e.key]);
    }
    for (const e of index) {
      const m = isoWeekRange(e.key)!.start.slice(0, 7);
      const weeks = [...byMonth.get(m)!].sort();
      const wk = weeks.indexOf(e.key) + 1;
      const label = lang === "en" ? `${MONTHS_LONG_EN[Number(m.slice(5))]} ${m.slice(0, 4)}` : `${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月`;
      const short = lang === "en" ? `W${wk}` : `第${wk}周`;
      push(m, label, { ...e, short });
    }
    return groups;
  }
  for (const e of index) {
    if (kind === "daily") {
      const mNum = Number(e.key.slice(5, 7));
      const dNum = Number(e.key.slice(8, 10));
      const label = lang === "en" ? `${MONTHS_LONG_EN[mNum]} ${e.key.slice(0, 4)}` : `${e.key.slice(0, 4)} 年 ${mNum} 月`;
      const short = lang === "en" ? String(dNum) : `${dNum} 日`;
      push(e.key.slice(0, 7), label, { ...e, short });
    } else {
      const mNum = Number(e.key.slice(5, 7));
      const label = lang === "en" ? e.key.slice(0, 4) : `${e.key.slice(0, 4)} 年`;
      const short = lang === "en" ? MONTHS_SHORT_EN[mNum]! : `${mNum} 月`;
      push(e.key.slice(0, 4), label, { ...e, short });
    }
  }
  return groups;
}

/** An issue's mark in the archive column: a large number over a small word (a month's number stands alone). */
export function archiveMark(kind: ReportKind, key: string, lang: SiteLang = DEFAULT_LANG): { big: string; small: string | null } {
  if (kind === "daily") return { big: key.slice(8, 10), small: weekdayShort(key, lang) };
  if (kind === "weekly") {
    const { start } = isoWeekRange(key)!;
    const m = Number(start.slice(5, 7));
    const d = Number(start.slice(8, 10));
    return { big: key.slice(6), small: lang === "en" ? `${MONTHS_SHORT_EN[m]} ${d}` : `${m}.${d} 起` };
  }
  return { big: lang === "en" ? MONTHS_SHORT_EN[Number(key.slice(5, 7))]! : key.slice(5, 7), small: null };
}

/** Short chip label for the phone switcher. */
export function chipLabel(kind: ReportKind, key: string, index: ReportNavigationEntry[], today: string, lang: SiteLang = DEFAULT_LANG): string {
  if (kind === "daily") return key === today ? (lang === "en" ? "Today" : "今天") : engineMonthDay(key, today, lang);
  if (kind === "monthly") return lang === "en" ? MONTHS_SHORT_EN[Number(key.slice(5, 7))]! : `${Number(key.slice(5, 7))} 月`;
  const group = archiveGroups("weekly", index, lang).find((g) => g.entries.some((e) => e.key === key));
  const entry = group?.entries.find((e) => e.key === key);
  if (!group || !entry) return key;
  const m = Number(group.id.slice(5));
  return lang === "en" ? `${MONTHS_SHORT_EN[m]} ${entry.short}` : `${m}月${entry.short}`;
}

/**
 * "第 N 期": the issue's place in its series as the server counts it over every issue. The navigation
 * index holds only the newest issues, so its length cannot tell.
 */
export function issueNumber(index: ReportNavigationEntry[], key: string): number | null {
  return index.find((e) => e.key === key)?.issueNumber ?? null;
}

/** The masthead's date block: a large figure and two small lines beside it. */
export function dateMark(kind: ReportKind, key: string, lang: SiteLang = DEFAULT_LANG): { figure: string; top: string; bottom: string } {
  if (kind === "daily") {
    const m = Number(key.slice(5, 7));
    return {
      figure: key.slice(8, 10),
      top: lang === "en" ? `${MONTHS_SHORT_EN[m]} ${key.slice(0, 4)}` : `${key.slice(0, 4)} 年 ${m} 月`,
      bottom: beijingWeekday(key, lang),
    };
  }
  if (kind === "weekly") {
    const { start, end } = isoWeekRange(key)!;
    return {
      figure: key.slice(6),
      top: lang === "en" ? `Week ${Number(key.slice(6))}, ${key.slice(0, 4)}` : `${key.slice(0, 4)} 年第 ${Number(key.slice(6))} 周`,
      bottom: `${start.slice(5).replace("-", ".")} – ${end.slice(5).replace("-", ".")}`,
    };
  }
  const m = Number(key.slice(5, 7));
  return {
    figure: key.slice(5, 7),
    top: lang === "en" ? key.slice(0, 4) : `${key.slice(0, 4)} 年`,
    bottom: lang === "en" ? MONTHS_LONG_EN[m]! : `${m} 月`,
  };
}

/** When each kind comes out, for the masthead. */
export function editionText(kind: ReportKind, lang: SiteLang = DEFAULT_LANG): string {
  const when = editionWhen(lang);
  if (lang === "en") {
    return { daily: `Published ${when.daily} UTC+8`, weekly: `Published ${when.weekly}`, monthly: `Published ${when.monthly}` }[kind];
  }
  return { daily: `${when.daily} 出刊`, weekly: "每周一出刊", monthly: "每月 1 日出刊" }[kind];
}

export function metricItems(metrics: Record<string, number>, lang: SiteLang = DEFAULT_LANG): Array<{ value: number; unit: string }> {
  const units = reportsCopy(lang).metricUnits;
  const entryUnit = entriesUnit(lang);
  const defs: Array<[key: string, unit: string]> = [
    ["totalEvents", entryUnit],
    ["totalStories", entryUnit],
    ["sourcesCount", units.sourcesCount],
    ["firstPartyEvents", units.firstPartyEvents],
    ...(RELEASE ? [["modelsReleased", lang === "en" ? RELEASE.unitEn : RELEASE.unit] as [string, string]] : []),
    ["selectedCount", units.selectedCount],
    ["reportsCovered", units.reportsCovered],
  ];
  return defs.filter(([k]) => typeof metrics[k] === "number" && (k !== "modelsReleased" || metrics[k]! > 0)).map(([k, unit]) => ({ value: metrics[k]!, unit }));
}

export function neighbourLabel(kind: ReportKind, key: string, direction: "prev" | "next", now: number = Date.now(), lang: SiteLang = DEFAULT_LANG): string {
  if (lang === "en") {
    if (kind === "daily") return `${direction === "prev" ? "Previous day" : "Next day"} · ${monthDay(key, now, "en")}`;
    const which = direction === "prev" ? "Previous" : "Next";
    return kind === "weekly" ? `${which} · Week ${Number(key.slice(6))}` : `${which} · ${MONTHS_SHORT_EN[Number(key.slice(5, 7))]}`;
  }
  if (kind === "daily") return `${direction === "prev" ? "前一日" : "后一日"} · ${monthDay(key, now, "zh")}`;
  const which = direction === "prev" ? "上一期" : "下一期";
  return kind === "weekly" ? `${which} · 第 ${Number(key.slice(6))} 周` : `${which} · ${Number(key.slice(5, 7))} 月`;
}

const CN = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];
function cnNumber(n: number): string {
  if (n <= 10) return CN[n]!;
  if (n < 20) return `十${CN[n - 10]}`;
  return `${CN[Math.floor(n / 10)]}十${n % 10 ? CN[n % 10] : ""}`;
}

export function dateLine(kind: ReportKind, key: string, lang: SiteLang = DEFAULT_LANG): string {
  const m = dateMark(kind, key, lang);
  if (lang === "en") {
    if (kind === "daily") {
      const monthName = MONTHS_LONG_EN[Number(key.slice(5, 7))]!;
      return `${monthName} ${Number(key.slice(8, 10))}, ${key.slice(0, 4)} · ${m.bottom}`;
    }
    return kind === "weekly" ? `${m.top} · ${m.bottom}` : `${m.bottom} ${m.top}`;
  }
  if (kind === "daily") return `${m.top} ${Number(key.slice(8, 10))} 日 · ${m.bottom}`;
  return kind === "weekly" ? `${m.top} · ${m.bottom}` : `${m.top} ${m.bottom}`;
}

export function mottoText(kind: ReportKind, lang: SiteLang = DEFAULT_LANG): string {
  const motto = reportsCopy(lang).motto;
  if (lang === "en") {
    return { daily: `${motto} · Daily Edition`, weekly: `${motto} · Weekly Roundup`, monthly: `${motto} · Monthly Review` }[kind];
  }
  return { daily: `${motto} · 每日要闻`, weekly: `${motto} · 每周综述`, monthly: `${motto} · 每月盘点` }[kind];
}

export interface PeriodCell {
  key: string | null;
  label: string;
  state: "current" | "issue" | "none" | "pad";
}

export function periodGrid(kind: ReportKind, key: string, index: ReportNavigationEntry[], current: number, lang: SiteLang = DEFAULT_LANG): { title: string; note: string; columns: number; heads: string[] | null; cells: PeriodCell[] } {
  const exists = new Set(index.map((e) => e.key));
  const cell = (k: string, name: string): PeriodCell => {
    const n = k === key ? current : issueNumber(index, k);
    return {
      key: k,
      label: n
        ? (lang === "en" ? `${name} · Issue #${n}` : `${name} · 第 ${n} 期`)
        : (lang === "en" ? `${name} · No issue` : `${name} · 未出刊`),
      state: k === key ? "current" : exists.has(k) ? "issue" : "none",
    };
  };
  const count = (cells: PeriodCell[]) => cells.filter((c) => c.state === "issue" || c.state === "current").length;
  const year = key.slice(0, 4);
  if (kind === "daily") {
    const m = Number(key.slice(5, 7));
    const days = new Date(Date.UTC(Number(year), m, 0)).getUTCDate();
    const lead = (new Date(Date.UTC(Number(year), m - 1, 1)).getUTCDay() + 6) % 7;
    const cells: PeriodCell[] = [
      ...Array.from({ length: lead }, (): PeriodCell => ({ key: null, label: "", state: "pad" })),
      ...Array.from({ length: days }, (_, i) => {
        const day = `${key.slice(0, 7)}-${pad(i + 1)}`;
        return cell(day, monthDay(day, undefined, lang));
      }),
    ];
    return {
      title: lang === "en" ? MONTHS_LONG_EN[m]! : `${cnNumber(m)}月`,
      note: lang === "en" ? `${count(cells)} issues` : `本月 ${count(cells)} 期`,
      columns: 7,
      heads: lang === "en" ? ["M", "T", "W", "T", "F", "S", "S"] : ["一", "二", "三", "四", "五", "六", "日"],
      cells,
    };
  }
  if (kind === "weekly") {
    const weeks = Number(isoWeekLabel(`${year}-12-28`).slice(6));
    const cells = Array.from({ length: weeks }, (_, i) => {
      const k = `${year}-W${pad(i + 1)}`;
      const { start, end } = isoWeekRange(k)!;
      const name = lang === "en"
        ? `Week ${i + 1} (${start.slice(5).replace("-", ".")}–${end.slice(5).replace("-", ".")})`
        : `第 ${i + 1} 周（${start.slice(5).replace("-", ".")}—${end.slice(5).replace("-", ".")}）`;
      return cell(k, name);
    });
    return {
      title: lang === "en" ? year : `${year} 年`,
      note: lang === "en" ? `${count(cells)} issues` : `全年 ${count(cells)} 期`,
      columns: 13,
      heads: null,
      cells,
    };
  }
  const cells = Array.from({ length: 12 }, (_, i) => cell(`${year}-${pad(i + 1)}`, lang === "en" ? MONTHS_SHORT_EN[i + 1]! : `${i + 1} 月`));
  return {
    title: lang === "en" ? year : `${year} 年`,
    note: lang === "en" ? `${count(cells)} issues` : `全年 ${count(cells)} 期`,
    columns: 6,
    heads: null,
    cells,
  };
}
