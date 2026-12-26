// Offline China statutory holiday and makeup-workday calendar for harness off-peak gating.
// All Beijing-time conversions reuse @gamesnews/contracts/time (enforced by tests/architecture.test.ts).
//
// 2026 official primary source:
//   Title: 国务院办公厅关于2026年部分节假日安排的通知
//   Document No.: 国办发明电〔2025〕7号
//   Issued: 2025-11-04
//   URL: https://www.gov.cn/gongbao/2025/issue_12406/202511/content_7048922.html
//   Verified: 2026-12-25
//
// 2027 official primary source:
//   Title: 国务院办公厅关于2027年部分节假日安排的通知
//   Document No.: 国办发明电〔2026〕10号 (2026-11-05)
//   Verified: 2026-12-26 (every date's weekday verified locally; direct gov.cn URL not returned by search)
import { addDays, beijingAt, beijingDate, beijingTime, beijingWeekday, isValidDate } from "@gamesnews/contracts/time";

/** Default minimum remaining off-peak runway required before dispatching a new request. */
export const DEFAULT_PEAK_SAFETY_MARGIN_MS = 30_000;

export interface HolidayCalendarYear {
  year: number;
  holidays: readonly string[];
  makeupWorkdays: readonly string[];
}

export interface ValidatedHolidayYear {
  year: number;
  holidays: ReadonlySet<string>;
  makeupWorkdays: ReadonlySet<string>;
}

export const CHINA_HOLIDAY_CALENDARS: readonly HolidayCalendarYear[] = [
  {
    year: 2026,
    holidays: [
      // 元旦：1月1日（周四）至3日（周六）放假调休，共3天
      "2026-01-01", "2026-01-02", "2026-01-03",
      // 春节：2月15日（周日）至23日（周一）放假调休，共9天
      "2026-02-15", "2026-02-16", "2026-02-17", "2026-02-18", "2026-02-19",
      "2026-02-20", "2026-02-21", "2026-02-22", "2026-02-23",
      // 清明节：4月4日（周六）至6日（周一）放假，共3天
      "2026-04-04", "2026-04-05", "2026-04-06",
      // 劳动节：5月1日（周五）至5日（周二）放假调休，共5天
      "2026-05-01", "2026-05-02", "2026-05-03", "2026-05-04", "2026-05-05",
      // 端午节：6月19日（周五）至21日（周日）放假，共3天
      "2026-06-19", "2026-06-20", "2026-06-21",
      // 中秋节：9月25日（周五）至27日（周日）放假，共3天
      "2026-09-25", "2026-09-26", "2026-09-27",
      // 国庆节：10月1日（周四）至7日（周三）放假调休，共7天
      "2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04",
      "2026-10-05", "2026-10-06", "2026-10-07",
    ],
    makeupWorkdays: [
      // 元旦补班：1月4日（周日）
      "2026-01-04",
      // 春节补班：2月14日（周六）、2月28日（周六）
      "2026-02-14", "2026-02-28",
      // 劳动节补班：5月9日（周六）
      "2026-05-09",
      // 国庆节补班：9月20日（周日）、10月10日（周六）
      "2026-09-20", "2026-10-10",
    ],
  },
  {
    year: 2027,
    holidays: [
      // 元旦：1月1日（周五）至3日（周日）放假，共3天
      "2027-01-01", "2027-01-02", "2027-01-03",
      // 春节：2月5日（周五）至13日（周六）放假调休，共9天
      "2027-02-05", "2027-02-06", "2027-02-07", "2027-02-08", "2027-02-09",
      "2027-02-10", "2027-02-11", "2027-02-12", "2027-02-13",
      // 清明节：4月3日（周六）至5日（周一）放假，共3天
      "2027-04-03", "2027-04-04", "2027-04-05",
      // 劳动节：5月1日（周六）至5日（周三）放假调休，共5天
      "2027-05-01", "2027-05-02", "2027-05-03", "2027-05-04", "2027-05-05",
      // 端午节：6月9日（周三）放假，共1天
      "2027-06-09",
      // 中秋节：9月15日（周三）放假，共1天
      "2027-09-15",
      // 国庆节：10月1日（周五）至7日（周四）放假调休，共7天
      "2027-10-01", "2027-10-02", "2027-10-03", "2027-10-04",
      "2027-10-05", "2027-10-06", "2027-10-07",
    ],
    makeupWorkdays: [
      // 春节补班：1月31日（周日）、2月14日（周日）
      "2027-01-31", "2027-02-14",
      // 劳动节补班：5月8日（周六）
      "2027-05-08",
      // 国庆节补班：9月26日（周日）、10月9日（周六）
      "2027-09-26", "2027-10-09",
    ],
  },
];

function validateDateList(year: number, label: string, dates: readonly string[]): Set<string> {
  const seen = new Set<string>();
  const yearPrefix = `${year}-`;
  for (const date of dates) {
    if (!isValidDate(date)) {
      throw new Error(`holiday calendar ${year} ${label}: invalid ISO date "${date}"`);
    }
    if (!date.startsWith(yearPrefix)) {
      throw new Error(`holiday calendar ${year} ${label}: date "${date}" does not match year ${year}`);
    }
    if (seen.has(date)) {
      throw new Error(`holiday calendar ${year} ${label}: duplicate date "${date}"`);
    }
    seen.add(date);
  }
  return seen;
}

/** Validates offline holiday tables on load so corrupt or conflicting dates fail fast at startup. */
export function validateHolidayCalendar(entries: readonly HolidayCalendarYear[]): ReadonlyMap<number, ValidatedHolidayYear> {
  const map = new Map<number, ValidatedHolidayYear>();
  for (const entry of entries) {
    if (!Number.isInteger(entry.year) || entry.year < 2000 || entry.year > 2100) {
      throw new Error(`holiday calendar: invalid year ${String(entry.year)}`);
    }
    if (map.has(entry.year)) {
      throw new Error(`holiday calendar: duplicate year ${entry.year}`);
    }
    const holidays = validateDateList(entry.year, "holidays", entry.holidays);
    const makeupWorkdays = validateDateList(entry.year, "makeupWorkdays", entry.makeupWorkdays);
    for (const date of makeupWorkdays) {
      if (holidays.has(date)) {
        throw new Error(`holiday calendar ${entry.year}: conflict date "${date}" appears in both holidays and makeupWorkdays`);
      }
    }
    map.set(entry.year, { year: entry.year, holidays, makeupWorkdays });
  }
  return map;
}

const DEFAULT_CALENDAR = validateHolidayCalendar(CHINA_HOLIDAY_CALENDARS);

export type PeakDayKind =
  | "makeup_workday"
  | "holiday"
  | "weekend"
  | "workday"
  | "unknown_year_conservative";

export interface PeakWindowStatus {
  date: string;
  time: string;
  year: number;
  dayKind: PeakDayKind;
  unknownYear: boolean;
  peakEnforced: boolean;
  peak: boolean;
  msUntilNextPeak: number | null;
}

function classifyDay(date: string, calendar: ReadonlyMap<number, ValidatedHolidayYear>): {
  year: number;
  dayKind: PeakDayKind;
  unknownYear: boolean;
  peakEnforced: boolean;
} {
  const year = Number(date.slice(0, 4));
  const entry = calendar.get(year);
  if (!entry) {
    return { year, dayKind: "unknown_year_conservative", unknownYear: true, peakEnforced: true };
  }
  // Priority: makeup workday overrides weekend; statutory holiday overrides weekday.
  if (entry.makeupWorkdays.has(date)) {
    return { year, dayKind: "makeup_workday", unknownYear: false, peakEnforced: true };
  }
  if (entry.holidays.has(date)) {
    return { year, dayKind: "holiday", unknownYear: false, peakEnforced: false };
  }
  const weekday = beijingWeekday(date, "en");
  if (weekday === "Saturday" || weekday === "Sunday") {
    return { year, dayKind: "weekend", unknownYear: false, peakEnforced: false };
  }
  return { year, dayKind: "workday", unknownYear: false, peakEnforced: true };
}

/**
 * Evaluates whether `ms` is inside Beijing peak windows [09:00, 12:00) or [14:00, 18:00),
 * and calculates remaining off-peak milliseconds before the next peak window starts.
 */
export function evaluatePeakWindow(
  ms: number,
  calendar: ReadonlyMap<number, ValidatedHolidayYear> = DEFAULT_CALENDAR,
): PeakWindowStatus {
  const date = beijingDate(ms);
  const time = beijingTime(ms);
  const info = classifyDay(date, calendar);
  const morningStart = beijingAt(date, "09:00").getTime();
  const morningEnd = beijingAt(date, "12:00").getTime();
  const afternoonStart = beijingAt(date, "14:00").getTime();
  const afternoonEnd = beijingAt(date, "18:00").getTime();
  const inPeakHours = (ms >= morningStart && ms < morningEnd) || (ms >= afternoonStart && ms < afternoonEnd);
  const peak = info.peakEnforced && inPeakHours;
  if (peak) {
    return { date, time, ...info, peak: true, msUntilNextPeak: 0 };
  }
  if (info.peakEnforced && ms < morningStart) {
    return { date, time, ...info, peak: false, msUntilNextPeak: morningStart - ms };
  }
  if (info.peakEnforced && ms < afternoonStart) {
    return { date, time, ...info, peak: false, msUntilNextPeak: afternoonStart - ms };
  }
  let msUntilNextPeak: number | null = null;
  for (let offset = 1; offset <= 15; offset += 1) {
    const nextDate = addDays(date, offset);
    if (classifyDay(nextDate, calendar).peakEnforced) {
      msUntilNextPeak = beijingAt(nextDate, "09:00").getTime() - ms;
      break;
    }
  }
  return { date, time, ...info, peak: false, msUntilNextPeak };
}

/** Peak pricing window considering China statutory holidays, makeup workdays, and unknown-year conservative mode. */
export function isPeakBeijing(
  ms: number,
  calendar: ReadonlyMap<number, ValidatedHolidayYear> = DEFAULT_CALENDAR,
): boolean {
  return evaluatePeakWindow(ms, calendar).peak;
}

/** Off-peak dispatch gate: rejects both active peak windows and windows with insufficient safety margin. */
export function evaluateOffPeakGate(
  ms: number,
  safetyMarginMs: number = DEFAULT_PEAK_SAFETY_MARGIN_MS,
  calendar: ReadonlyMap<number, ValidatedHolidayYear> = DEFAULT_CALENDAR,
): { allowed: boolean; reason?: "peak_hours"; status: PeakWindowStatus } {
  const status = evaluatePeakWindow(ms, calendar);
  if (status.peak) {
    return { allowed: false, reason: "peak_hours", status };
  }
  if (status.msUntilNextPeak !== null && status.msUntilNextPeak <= safetyMarginMs) {
    return { allowed: false, reason: "peak_hours", status };
  }
  return { allowed: true, status };
}
