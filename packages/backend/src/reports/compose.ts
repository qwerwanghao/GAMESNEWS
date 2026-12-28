// Daily, weekly and monthly reports. Windows are Beijing calendar based and written into the report;
// missed schedule points are caught up; regeneration creates a revision. What every issue carries is
// decided by rule: a daily from edition.ts without a model; a weekly or monthly is compiled from its
// dailies and a model only writes its overview and introductions, from the brief in the industry pack
// (industry/prompts/report-period*.md).
import { z } from "zod";
import { EDITION_TIMES, REPORTS, SITE } from "@gamesnews/site";
import { PLAIN_TERMS, RELEASE } from "@gamesnews/industry/taxonomy";
import { promptText, promptVersion } from "../editorial/prompts.ts";
import { modelFor } from "../editorial/models.ts";
import { pipelineEngine, usesHarnessPipeline } from "../editorial/engine.ts";
import { evaluatePeakWindow } from "../editorial/harness/calendar.ts";
import { checkHarnessH2Gate, isDeferrableH2Reason, type HarnessH2CallOptions } from "../editorial/harness/h2.ts";
import {
  generateHarnessPeriodOverview,
  getPendingHarnessReports,
  queuePendingHarnessReport,
  removePendingHarnessReport,
} from "./harness-report.ts";
import { ENTITIES, entityNames, isRelease } from "../editorial/vocabulary.ts";
import { addDays, beijingAt, beijingDate, beijingTime, isoWeekLabel, isoWeekRange, monthRange } from "@gamesnews/contracts/time";
import { sql } from "../db.ts";
import { listedCondition } from "../publication/scope.ts";
import { logError } from "../lib/log-error.ts";
import { simplifyReportContent, toSimplifiedZhNullable } from "../lib/zh-simplified.ts";
import { chatJson } from "../providers/llm.ts";
import { completeReceipt } from "../providers/receipts.ts";
import { enqueue, QUEUES, shutdownSignal } from "../jobs/queue.ts";
import { emit } from "../modules.ts";
import { arrangeDaily, candidates, dailyEdition, dailyPicks, dailyWindow, isHistoricalEmptyWindow, periodEntries, sectionEnOf, sectionOf, SECTION_ORDER, type Candidate, type EditionEntry } from "./edition.ts";

export const REPORT_VERSION = promptVersion("report-period", "report-period-sections", "report-period-no-sections");

/**
 * The masthead's figures, counted in events: sources over every report its entries cite; releases
 * (`modelsReleased`, its public name) are the entries of the pack's headline launch kind (RELEASE: its
 * category and its tag, so not a ranking or a test) that a maker announced itself, new that day. An
 * industry without such a kind has no release figure.
 */
export function dailyMetrics(main: EditionEntry[]) {
  return {
    totalEvents: main.length,
    sourcesCount: new Set(main.flatMap((e) => [e.entry.sourceId, ...(e.entry.related ?? []).map((r) => r.sourceId)])).size,
    ...(RELEASE ? { modelsReleased: main.filter((e) => isRelease(e.category, e.tags) && !e.previous && e.authority < 3).length } : {}),
    firstPartyEvents: main.filter((e) => e.entry.firstParty).length,
  };
}

type ReportKind = "daily" | "weekly" | "monthly";

/** How many events an issue already published carries; nothing when it does not exist yet. */
async function savedReport(kind: ReportKind, key: string) {
  const [row] = await sql<{ entries: number }[]>`
    SELECT coalesce(CASE WHEN kind = 'daily' THEN (content->'metrics'->>'totalEvents')::int ELSE jsonb_array_length(content->'storyOrder') END, 0) AS entries
    FROM reports WHERE kind = ${kind} AND key = ${key}`;
  return row;
}

/**
 * Without a reason (the scheduled run) only a missing issue is written: one already published stays as
 * it is. With a reason (an explicit regeneration) the issue is replaced and the edition it replaces is
 * kept as a revision. Says whether the issue was written.
 */
/**
 * 旧刊若缺失 leadItemId，重存时不能先改写标题/引文再写库，否则会破坏基于原始文本的
 * writtenLeadId / leadItemOf 引用匹配；新刊已冻结 leadItemId，可安全简化显示字段。
 */
export function prepareReportContentForSave(
  content: Record<string, unknown>,
  options: { simplify?: boolean } = {},
): Record<string, unknown> {
  const shouldSimplify = options.simplify ?? (typeof content.leadItemId === "string" && content.leadItemId.length > 0);
  return shouldSimplify ? simplifyReportContent(content) : content;
}

async function saveReport(
  kind: ReportKind,
  key: string,
  start: Date,
  end: Date,
  content: Record<string, unknown>,
  reason: string | undefined,
  model: string | null,
  receiptIds: number[],
  options: { simplify?: boolean } = {},
): Promise<{ written: boolean; revision: number | null }> {
  const simplifiedContent = prepareReportContentForSave(content, options);
  return sql.begin(async (tx) => {
    const insert = async () => {
      const [inserted] = await tx<{ revision: number }[]>`INSERT INTO reports (kind, key, window_start, window_end, content, generated_at, model, origin)
        VALUES (${kind}, ${key}, ${start}, ${end}, ${tx.json(simplifiedContent as never)}, now(), ${model}, 'model') ON CONFLICT (kind, key) DO NOTHING RETURNING revision`;
      return { written: !!inserted, revision: inserted?.revision ?? null };
    };
    let result: { written: boolean; revision: number | null };
    if (reason === undefined) result = await insert();
    else {
      const [existing] = await tx<{ id: number; revision: number; content: unknown; generated_at: Date }[]>`
        SELECT id, revision, content, generated_at FROM reports WHERE kind = ${kind} AND key = ${key} FOR UPDATE`;
      if (existing) {
        await tx`INSERT INTO report_revisions (report_id, revision, content, generated_at, reason)
                 VALUES (${existing.id}, ${existing.revision}, ${tx.json(existing.content as never)}, ${existing.generated_at}, ${reason}) ON CONFLICT DO NOTHING`;
        const [updated] = await tx<{ revision: number }[]>`UPDATE reports SET content = ${tx.json(simplifiedContent as never)}, window_start = ${start}, window_end = ${end}, generated_at = now(),
                   model = ${model}, revision = revision + 1, origin = 'model', updated_at = now() WHERE id = ${existing.id} RETURNING revision`;
        result = { written: true, revision: updated?.revision ?? existing.revision + 1 };
      } else result = await insert();
    }
    // A new issue changes the latest page, the archive, its neighbours' navigation and the report feeds.
    if (result.written) {
      await emit("reportsChanged", { reason: `${kind} ${key} published` }, tx);
      await enqueue(QUEUES.prepareMedia, { report: { kind, key } }, { singletonKey: `report-media:${kind}:${key}` }, tx);
    }
    for (const id of receiptIds) await completeReceipt(tx, id);
    return result;
  });
}

/** "10 月 4 日 08:00": one end of a quiet issue's window, as its lead paragraph names it. */
function windowPoint(at: Date): string {
  const day = beijingDate(at);
  return `${Number(day.slice(5, 7))} 月 ${Number(day.slice(8, 10))} 日 ${beijingTime(at)}`;
}

function windowPointEn(at: Date): string {
  return `${beijingDate(at)} ${beijingTime(at)}`;
}

/** The highlights a daily's front page lists after its lead (今日看点). */
const DAILY_HIGHLIGHTS = 3;

/**
 * Daily report for Beijing date D covers the 24 hours up to the site's edition time on D (EDITION_TIMES).
 * Its most important entry leads, in its own words, and the next three are today's highlights; a thin issue
 * (a weekend's often carries a single entry) fills the rest with the window's best reports it left out
 * (`picks`, dailyPicks), which are neither entries nor counted in its metrics. A window the editors judged
 * with nothing new in it still has its issue: no entries, no highlights, and a lead that says so (REPORTS.quiet).
 */
export async function composeDaily(date: string, reason?: string, now = new Date()): Promise<{ key: string; entries: number } | null> {
  const previous = await savedReport("daily", date);
  if (previous && reason === undefined) return { key: date, entries: previous.entries };
  const { start, end } = dailyWindow(date);
  const edition = await dailyEdition(date, start, end);
  // Nothing judged in the window is a failure upstream, not a quiet day: a recent window fails and is
  // caught up later. Once the window closed more than EMPTY_DAILY_GRACE_MS ago with no entries either,
  // judging did not run there (history): an automatic run skips it without publishing or backfilling,
  // while an explicit regeneration still reports the failure.
  if (edition.entries.length === 0 && edition.stats.judgedReports === 0) {
    if (reason === undefined && isHistoricalEmptyWindow(edition, end, now)) return null;
    throw new Error(`daily ${date}: nothing judged in its window`);
  }
  const issue = arrangeDaily(edition.entries);
  const [lead, ...rest] = issue.main;
  const highlights = rest.slice(0, DAILY_HIGHLIGHTS).map((e) => e.entry.itemId);
  const picks = lead ? await dailyPicks(date, start, end, [...issue.main, ...issue.flashes], DAILY_HIGHLIGHTS - highlights.length) : [];
  const content = {
    date,
    lead: lead
      ? {
        title: lead.entry.title,
        leadParagraph: lead.entry.summary,
        ...(lead.entry.titleEn ? { titleEn: lead.entry.titleEn } : {}),
        ...(lead.entry.summaryEn ? { leadParagraphEn: lead.entry.summaryEn } : {}),
      }
      : {
        title: REPORTS.quiet.title,
        leadParagraph: REPORTS.quiet.paragraph.replace("{start}", windowPoint(start)).replace("{end}", windowPoint(end)),
        titleEn: REPORTS.quiet.titleEn,
        leadParagraphEn: REPORTS.quiet.paragraphEn.replace("{start}", windowPointEn(start)).replace("{end}", windowPointEn(end)),
      },
    leadItemId: lead?.entry.itemId ?? null,
    highlights: [...highlights, ...picks.map((p) => p.itemId)],
    ...(picks.length ? { picks } : {}),
    sections: SECTION_ORDER
      .map((label) => ({ label, labelEn: sectionEnOf(label), items: issue.main.filter((e) => sectionOf(e.category) === label).map((e) => e.entry) }))
      .filter((s) => s.items.length > 0),
    flashes: issue.flashes.map((e) => e.entry),
    metrics: dailyMetrics(issue.main),
    windowStart: start.toISOString(),
    windowEnd: end.toISOString(),
    generator: { version: REPORT_VERSION, ...edition.stats, ...issue.stats },
  };
  await saveReport("daily", date, start, end, content, reason, null, []);
  return { key: date, entries: issue.main.length };
}

/** A weekly's or monthly's size: the events it carries, chosen and ordered by rule. */
const PERIOD_EVENTS = { weekly: 20, monthly: 30 } as const;
/** A section is introduced once it carries this many events; one or two are read faster than introduced. */
const INTRO_EVENTS = 3;
/** The longest overview and introduction an issue prints; the brief asks for less, writers overshoot. */
const OVERVIEW_CHARS = { weekly: 240, monthly: 340 } as const;
const OVERVIEW_EN_CHARS = { weekly: 800, monthly: 1100 } as const;
const INTRO_CHARS = 90;
const INTRO_EN_CHARS = 300;
/** The brief's values for each kind: its name, its span and how long its overview should be. */
const BRIEF = {
  weekly: { kindName: "周报", span: "一周", sentences: "三句话", chars: "160", charsEn: "110" },
  monthly: { kindName: "月报", span: "个月", sentences: "三到四句话", chars: "240", charsEn: "160" },
} as const;

export const PeriodSchema = z.object({
  overview: z.string().max(1500).catch(""),
  sections: z.record(z.string(), z.string().max(600)).catch({}),
  overviewEn: z.string().max(2500).optional().catch(""),
  sectionsEn: z.record(z.string(), z.string().max(900)).optional().catch({}),
});

/**
 * The writer's brief for a week or month: its events as chosen, ordered and grouped by rule. It writes
 * the overview and the introductions of the sections large enough for one, and decides nothing about
 * what the issue carries.
 */
export function periodPrompt(kind: "weekly" | "monthly", startDate: string, endDateInclusive: string, groups: Array<{ label: string; items: Candidate[] }>) {
  const list = groups.map((g) => [
    `【${g.label}】`,
    ...g.items.map((e) => `- ${e.title}${e.titleEn ? ` (${e.titleEn})` : ""}｜${e.summary.slice(0, 140)}${e.summaryEn ? ` (${e.summaryEn.slice(0, 180)})` : ""}`),
  ].join("\n")).join("\n");
  const introduced = groups.filter((g) => g.items.length >= INTRO_EVENTS).map((g) => g.label);
  return {
    system: promptText("report-period", {
      ...BRIEF[kind],
      sections: introduced.length ? promptText("report-period-sections", { columns: introduced.map((l) => `「${l}」`).join("") }) : promptText("report-period-no-sections"),
      sectionsExample: introduced.length ? `{"${introduced[0]}": "..."}` : "{}",
    }),
    user: `本期：${startDate} 至 ${endDateInclusive}\n${list}`,
  };
}

const COMPANY_NAMES = Object.values(ENTITIES).map((e) => entityNames(e).map((n) => n.toLowerCase()));
/** Words a writer may use that name nothing in particular: the pack's plain terms and the site's name. */
const PLAIN = new Set([...PLAIN_TERMS, SITE.name.toLowerCase()]);

/**
 * Whether written text names only what the listed items name: every capitalised or numbered Latin token
 * (Acme, Nova-2.5, X1), every figure of three or more digits or with a decimal point or percent (845,
 * 129.3, 40%) and every company of the vocabulary appears in the items' own words; a company may be named
 * in either language (谷歌 for Google).
 */
export function grounded(text: string, corpus: string): boolean {
  const known = corpus.toLowerCase();
  const companies = COMPANY_NAMES.filter((names) => names.some((n) => known.includes(n)));
  const named = (word: string) => PLAIN.has(word) || known.includes(word) || companies.some((names) => names.includes(word));
  const words = (text.match(/[A-Za-z][A-Za-z0-9.+-]*/g) ?? []).map((w) => w.replace(/[.+-]+$/, "")).filter((w) => /[A-Z0-9]/.test(w));
  const figures = (text.match(/\d+(?:\.\d+)?%?/g) ?? []).filter((f) => f.length >= 3 || /[.%]/.test(f));
  const lower = text.toLowerCase();
  const mentioned = COMPANY_NAMES.filter((names) => names.some((n) => /\p{Script=Han}/u.test(n) && lower.includes(n)));
  return words.every((w) => named(w.toLowerCase())) && figures.every((f) => known.includes(f)) && mentioned.every((names) => companies.includes(names));
}

/** The leading whole sentences of a text that fit in `max` characters; null when not even the first does. */
export function fitted(text: string, max: number): string | null {
  let out = "";
  for (const sentence of text.trim().match(/[^。！？]+(?:[。！？]+[」”’）]*|$)/g) ?? []) {
    if ([...out + sentence].length > max) break;
    out += sentence;
  }
  return out.trim() || null;
}

export function fittedEn(text: string, max: number): string | null {
  let out = "";
  for (const sentence of text.trim().match(/[^.!?]+(?:[.!?]+["'”’)]*\s*|$)/g) ?? []) {
    if ((out + sentence).trim().length > max) break;
    out += sentence;
  }
  return out.trim() || null;
}

export function groundedEn(text: string, corpus: string): boolean {
  const known = corpus.toLowerCase();
  const companies = COMPANY_NAMES.filter((names) => names.some((n) => known.includes(n)));
  const figures = (text.match(/\d+(?:\.\d+)?%?/g) ?? []).filter((f) => f.length >= 3 || /[.%]/.test(f));
  const lower = text.toLowerCase();
  const mentioned = COMPANY_NAMES.filter((names) =>
    names.some((n) => /^[a-z0-9.\s-]+$/i.test(n) && n.length >= 3 && new RegExp(`(?<![a-z0-9])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9])`, "i").test(lower)),
  );
  return figures.every((f) => known.includes(f)) && mentioned.every((names) => companies.includes(names));
}

/**
 * A weekly or monthly, compiled from the dailies dated in the period. Its events, their order and their
 * sections are decided by rule: the first event leads and the next three are the highlights. A model
 * only writes the overview and the introductions of sections with three or more events; text naming
 * anything the events do not name is not used, and overlong text keeps the leading sentences that fit.
 * Without a usable overview the issue is saved with none (see periodOverview).
 * An automatic run skips a complete period of quiet dailies without publishing an empty issue.
 */
async function composePeriod(
  kind: "weekly" | "monthly",
  key: string,
  startDate: string,
  endDateInclusive: string,
  reason: string | undefined,
  opts: HarnessH2CallOptions = {},
) {
  const previous = await savedReport(kind, key);
  if (previous && reason === undefined) return { key, entries: previous.entries };
  // The dailies' windows run from the edition time the day before the first to that time on the last.
  const start = beijingAt(addDays(startDate, -1), EDITION_TIMES.daily);
  const end = beijingAt(endDateInclusive, EDITION_TIMES.daily);
  const { entries, issues, hasEntries } = await periodEntries(startDate, endDateInclusive);
  const top = entries.slice(0, PERIOD_EVENTS[kind]);
  if (!top.length) {
    if (reason === undefined && !hasEntries && issues > 0) {
      // Before the site's first daily there was nothing to publish; missing later dailies are still a failure.
      const [{ first }] = await sql<{ first: string | null }[]>`SELECT min(key) AS first FROM reports WHERE kind = 'daily'`;
      const firstDate = first && first > startDate ? first : startDate;
      const days = (Date.parse(endDateInclusive) - Date.parse(firstDate)) / 86400000 + 1;
      if (issues === days) return null;
    }
    throw new Error(`${kind} ${key}: no daily entries in the period`);
  }
  const selected = await candidates(start, end);
  const groups = SECTION_ORDER
    .map((label) => ({ label, items: top.filter((e) => sectionOf(e.category) === label) }))
    .filter((g) => g.items.length > 0);
  const corpus = [`${startDate} ${endDateInclusive}`, ...top.map((e) => `${e.title} ${e.summary}`)].join("\n");
  const corpusEn = [`${startDate} ${endDateInclusive}`, ...top.map((e) => `${e.title} ${e.summary} ${e.titleEn ?? ""} ${e.summaryEn ?? ""}`)].join("\n");
  const engine = pipelineEngine();
  let model: string | null = engine === "harness" ? null : await modelFor("report");
  let written: z.infer<typeof PeriodSchema> = { overview: "", sections: {}, overviewEn: "", sectionsEn: {} };
  let receiptIds: number[] = [];
  let overview: string | null = null;
  let overviewEn: string | null = null;
  let intro: (g: { label: string; items: Candidate[] }) => string | null;
  let introEn: (g: { label: string; items: Candidate[] }) => string | null;
  let deferredReason: Parameters<typeof queuePendingHarnessReport>[2] | null = null;

  if (engine === "harness") {
    const h2 = await generateHarnessPeriodOverview({
      kind,
      key,
      startDate,
      endDateInclusive,
      groups,
      corpus,
      corpusEn,
      groundedZh: grounded,
      groundedEn,
      now: opts.now,
      env: opts.env,
      signal: opts.signal,
      model: opts.model,
      callTurn: opts.callTurn,
    });
    receiptIds = h2.receiptIds;
    if (h2.ok) {
      model = h2.model;
      overview = h2.value.overview;
      overviewEn = h2.value.overviewEn;
      const sectionsZh = h2.value.sections;
      const sectionsEn = h2.value.sectionsEn;
      intro = (g) => (g.items.length >= INTRO_EVENTS ? (sectionsZh[g.label] ?? null) : null);
      introEn = (g) => (g.items.length >= INTRO_EVENTS ? (sectionsEn[g.label] ?? null) : null);
    } else {
      if (isDeferrableH2Reason(h2.reason)) deferredReason = h2.reason;
      intro = () => null;
      introEn = () => null;
    }
  } else {
    if (model !== null) {
      try {
        const res = await chatJson({
          model, purpose: `report_${kind}`, subject: `report:${kind}:${key}`, promptVersion: REPORT_VERSION,
          ...periodPrompt(kind, startDate, endDateInclusive, groups), schema: PeriodSchema, temperature: 0.3, maxTokens: 4000,
        });
        written = res.data;
        receiptIds = [res.receiptId];
      } catch (error) {
        if (shutdownSignal.signal.aborted) throw error;
        console.error(JSON.stringify({ level: "warn", msg: "period writer failed; the issue goes out with its plain overview", report: `${kind}:${key}`, err: logError(error) }));
      }
    }
    const usable = (text: string | undefined, max: number) => {
      const fit = fitted(text ?? "", max);
      return fit && grounded(fit, corpus) ? fit : null;
    };
    const usableEn = (text: string | undefined, max: number) => {
      const fit = fittedEn(text ?? "", max);
      return fit && groundedEn(fit, corpusEn) ? fit : null;
    };
    // Without a usable one the read layer says what the issue carries, naming only what is still public.
    overview = usable(written.overview, OVERVIEW_CHARS[kind]);
    overviewEn = usableEn(written.overviewEn, OVERVIEW_EN_CHARS[kind]);
    intro = (g: { label: string; items: Candidate[] }) => g.items.length >= INTRO_EVENTS ? usable(written.sections[g.label], INTRO_CHARS) : null;
    introEn = (g: { label: string; items: Candidate[] }) => g.items.length >= INTRO_EVENTS ? usableEn(written.sectionsEn?.[g.label], INTRO_EN_CHARS) : null;
  }
  const [lead] = top as [Candidate, ...Candidate[]];
  const content = {
    kind,
    title: kind === "weekly" ? `${SITE.name} 周报 · ${key}` : `${SITE.name} 月报 · ${key}`,
    titleEn: kind === "weekly" ? `${SITE.name} Weekly · ${key}` : `${SITE.name} Monthly · ${key}`,
    ...(kind === "weekly" ? { isoLabel: key } : { monthLabel: key }),
    periodStart: startDate,
    periodEnd: endDateInclusive,
    headline: lead.title,
    ...(lead.titleEn ? { headlineEn: lead.titleEn } : {}),
    leadItemId: lead.itemId,
    highlights: top.slice(1, 4).map((e) => e.itemId),
    overview,
    ...(overviewEn ? { overviewEn } : {}),
    themes: groups.map((g) => {
      const summaryEn = introEn(g);
      return {
        heading: g.label,
        headingEn: sectionEnOf(g.label),
        summary: intro(g),
        ...(summaryEn ? { summaryEn } : {}),
        storyRefs: g.items.map(({ category: _c, factKey: _f, ...e }) => e),
      };
    }),
    storyOrder: top.map((e) => e.itemId),
    metrics: { totalStories: top.length, selectedCount: selected.length, reportsCovered: issues },
    generator: { version: REPORT_VERSION, model, written: overview !== null },
  };
  const saved = await saveReport(kind, key, start, end, content, reason, model, receiptIds);
  if (engine === "harness") {
    if (deferredReason) {
      await queuePendingHarnessReport(kind, key, deferredReason);
      const peak = evaluatePeakWindow((opts.now ?? Date.now)());
      console.info(JSON.stringify({
        level: "info",
        msg: "harness period report published with template and queued for off-peak backfill",
        kind,
        key,
        dayKind: peak.dayKind,
        reason: deferredReason,
        revision: saved.revision,
      }));
    } else await removePendingHarnessReport(kind, key);
  }
  return { key, entries: top.length };
}

export async function composeWeekly(label: string, reason?: string, opts?: HarnessH2CallOptions) {
  const range = isoWeekRange(label);
  if (!range) throw new Error(`bad week label ${label}`);
  return composePeriod("weekly", label, range.start, range.end, reason, opts);
}

export async function composeMonthly(label: string, reason?: string, opts?: HarnessH2CallOptions) {
  const range = monthRange(label);
  if (!range) throw new Error(`bad month label ${label}`);
  return composePeriod("monthly", label, range.start, range.end, reason, opts);
}

/**
 * Off-peak catch-up for weekly/monthly reports published during workday peak hours with the
 * plain template overview. Only fills `overview`, `overviewEn`, and section intros on the
 * already-frozen entries, keeping an audit revision in `report_revisions`.
 */
export async function backfillPendingHarnessReports(
  opts: HarnessH2CallOptions = {},
): Promise<{ checked: number; backfilled: number; deferred: number }> {
  if (!usesHarnessPipeline()) return { checked: 0, backfilled: 0, deferred: 0 };
  const pending = await getPendingHarnessReports();
  if (pending.length === 0) return { checked: 0, backfilled: 0, deferred: 0 };
  const gate = await checkHarnessH2Gate(opts);
  if (!gate.ok) return { checked: 0, backfilled: 0, deferred: pending.length };

  let checked = 0;
  let backfilled = 0;
  let deferred = 0;

  for (const item of pending) {
    checked += 1;
    const [row] = await sql<{
      window_start: Date;
      window_end: Date;
      origin: string;
      content: {
        periodStart?: string;
        periodEnd?: string;
        overview?: string | null;
        themes?: Array<{
          heading: string;
          headingEn?: string;
          summary?: string | null;
          summaryEn?: string | null;
          storyRefs?: Array<{ title: string; titleEn?: string | null; summary?: string | null; summaryEn?: string | null }>;
        }>;
        generator?: Record<string, unknown>;
        [key: string]: unknown;
      };
    }[]>`SELECT window_start, window_end, origin, content FROM reports WHERE kind = ${item.kind} AND key = ${item.key}`;
    if (!row || row.origin === "manual" || (typeof row.content.overview === "string" && row.content.overview.trim().length > 0)) {
      await removePendingHarnessReport(item.kind, item.key);
      continue;
    }
    const themes = Array.isArray(row.content.themes) ? row.content.themes : [];
    if (themes.length === 0) {
      await removePendingHarnessReport(item.kind, item.key);
      continue;
    }
    const range = item.kind === "weekly" ? isoWeekRange(item.key) : monthRange(item.key);
    const startDate = row.content.periodStart ?? range?.start ?? beijingDate(row.window_start);
    const endDateInclusive = row.content.periodEnd ?? range?.end ?? beijingDate(row.window_end);
    const groups = themes.map((t) => ({
      label: t.heading,
      items: (t.storyRefs ?? []).map((e) => ({
        title: e.title,
        titleEn: e.titleEn ?? null,
        summary: e.summary ?? "",
        summaryEn: e.summaryEn ?? null,
      })),
    }));
    const allItems = groups.flatMap((g) => g.items);
    const corpus = [`${startDate} ${endDateInclusive}`, ...allItems.map((e) => `${e.title} ${e.summary}`)].join("\n");
    const corpusEn = [`${startDate} ${endDateInclusive}`, ...allItems.map((e) => `${e.title} ${e.summary} ${e.titleEn ?? ""} ${e.summaryEn ?? ""}`)].join("\n");
    const h2 = await generateHarnessPeriodOverview({
      kind: item.kind,
      key: item.key,
      startDate,
      endDateInclusive,
      groups,
      corpus,
      corpusEn,
      groundedZh: grounded,
      groundedEn,
      ...opts,
    });
    if (!h2.ok) {
      if (isDeferrableH2Reason(h2.reason)) {
        deferred += Math.max(1, pending.length - checked + 1);
        break;
      }
      await removePendingHarnessReport(item.kind, item.key);
      continue;
    }
    const updatedContent: Record<string, unknown> = {
      ...row.content,
      overview: toSimplifiedZhNullable(h2.value.overview),
      overviewEn: h2.value.overviewEn,
      themes: themes.map((t) => {
        const sZh = t.storyRefs && t.storyRefs.length >= INTRO_EVENTS ? toSimplifiedZhNullable(h2.value.sections[t.heading] ?? null) : null;
        const sEn = t.storyRefs && t.storyRefs.length >= INTRO_EVENTS ? (h2.value.sectionsEn[t.heading] ?? null) : null;
        return {
          ...t,
          summary: sZh,
          ...(sEn ? { summaryEn: sEn } : {}),
        };
      }),
      generator: {
        ...(row.content.generator ?? {}),
        version: REPORT_VERSION,
        model: h2.model,
        written: true,
      },
    };
    const saved = await saveReport(item.kind, item.key, row.window_start, row.window_end, updatedContent, "harness-offpeak-overview", h2.model, h2.receiptIds, { simplify: false });
    await removePendingHarnessReport(item.kind, item.key);
    backfilled += 1;
    const peak = evaluatePeakWindow((opts.now ?? Date.now)());
    console.info(JSON.stringify({
      level: "info",
      msg: "harness period report backfilled off-peak",
      kind: item.kind,
      key: item.key,
      dayKind: peak.dayKind,
      reason: "harness-offpeak-overview",
      revision: saved.revision,
    }));
  }

  return { checked, backfilled, deferred };
}

/** The newest daily due by `now`: today's from its edition time (Beijing), yesterday's before. */
export function dueDaily(now = new Date()): string {
  const today = beijingDate(now);
  return beijingTime(now) >= EDITION_TIMES.daily ? today : addDays(today, -1);
}

/** The newest weekly due by `now`: the last complete ISO week from its edition time on Monday, the one before until then. */
export function dueWeekly(now = new Date()): string {
  const today = beijingDate(now);
  const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
  const due = dow > 0 || beijingTime(now) >= EDITION_TIMES.weekly;
  return isoWeekLabel(addDays(today, -dow - (due ? 7 : 14)));
}

/** The newest monthly due by `now`: the last complete month from its edition time on the 1st, the one before until then. */
export function dueMonthly(now = new Date()): string {
  const [y, m, d] = beijingDate(now).split("-").map(Number) as [number, number, number];
  const due = d > 1 || beijingTime(now) >= EDITION_TIMES.monthly;
  const back = due ? 1 : 2;
  const month = (y * 12 + (m - 1) - back);
  return `${Math.floor(month / 12)}-${String((month % 12) + 1).padStart(2, "0")}`;
}

const nextWeek = (label: string) => isoWeekLabel(addDays(isoWeekRange(label)!.start, 7));
const nextMonth = (label: string) => {
  const [y, m] = label.split("-").map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
};

/**
 * The scheduled run (every half hour): every issue due by `now` that does not exist yet, oldest first.
 * The newest one appears at the first run after it falls due (above); a long stop or an older gap is
 * filled too, except a daily whose window closed with nothing judged long ago (composeDaily skips it).
 * A kind with no issue yet only gets its latest due one. An issue that fails does not hold up the
 * others; at most `limit` issues are written per run, the next run continues.
 */
export async function composeDueReports(now = new Date(), limit = 8): Promise<{ generated: string[]; failed: string[] }> {
  const generated: string[] = [];
  const failed: string[] = [];
  const h2Opts: HarnessH2CallOptions = { now: () => now.getTime() };
  const kinds: Array<{ kind: ReportKind; due: string; next: (k: string) => string; end: (k: string) => string; compose: (k: string) => Promise<unknown> }> = [
    { kind: "daily", due: dueDaily(now), next: (k) => addDays(k, 1), end: (k) => k, compose: (k) => composeDaily(k, undefined, now) },
    { kind: "weekly", due: dueWeekly(now), next: nextWeek, end: (k) => isoWeekRange(k)!.end, compose: (k) => composeWeekly(k, undefined, h2Opts) },
    { kind: "monthly", due: dueMonthly(now), next: nextMonth, end: (k) => monthRange(k)!.end, compose: (k) => composeMonthly(k, undefined, h2Opts) },
  ];
  // Weeklies and monthlies sum up dailies: a period that ended before the site's first daily has nothing to sum
  // up and is not due (a site started mid-month would otherwise fail that month's issue on every run).
  // Likewise on cold start before any daily exists, an earlier daily cutoff before the first judged report is skipped.
  const [{ first: firstDaily }] = await sql<{ first: string | null }[]>`SELECT min(key) AS first FROM reports WHERE kind = 'daily'`;
  const [{ earliest: earliestJudged }] = await sql<{ earliest: Date | null }[]>`
    SELECT min(p.timeline_at) AS earliest FROM publications p
    WHERE p.visibility = 'public' AND p.eligible AND p.score IS NOT NULL AND NOT p.backfill`;
  kinds: for (const k of kinds) {
    const have = new Set((await sql<{ key: string }[]>`SELECT key FROM reports WHERE kind = ${k.kind}`).map((r) => r.key));
    let first = [...have].sort()[0] ?? k.due;
    // Before the first issue there is no archive anchor. At rollover recover only
    // yesterday's failed daily, with evidence in its own window. Never prepend to an archive.
    if (k.kind === "daily" && !have.size) {
      const prior = addDays(k.due, -1);
      const end = beijingAt(prior, EDITION_TIMES.daily);
      const [retry] = await sql`SELECT 1 FROM job_runs
        WHERE job = 'reports.compose' AND status = 'failed' AND started_at >= ${end}
          AND started_at < ${beijingAt(k.due, EDITION_TIMES.daily)}
          AND error = ${"Error: reports: daily:" + prior + " failed"}
          AND EXISTS (SELECT FROM publications p WHERE ${listedCondition(end)} AND p.score IS NOT NULL
            AND NOT p.backfill AND p.timeline_at >= ${beijingAt(addDays(prior, -1), EDITION_TIMES.daily)} AND p.timeline_at < ${end})
        LIMIT 1`;
      if (retry) first = prior;
    }
    for (let key = first; key <= k.due; key = k.next(key)) {
      if (have.has(key)) continue;
      if (k.kind === "daily" && have.size === 0 && (!earliestJudged || earliestJudged >= beijingAt(key, EDITION_TIMES.daily))) continue;
      if (k.kind !== "daily" && (!firstDaily || k.end(key) < firstDaily)) continue;
      if (shutdownSignal.signal.aborted || generated.length >= limit) break kinds;
      try {
        if (await k.compose(key) !== null) generated.push(`${k.kind}:${key}`);
      } catch (error) {
        // An issue interrupted by the stop is not a failure: it is written after the restart.
        if (shutdownSignal.signal.aborted) break kinds;
        failed.push(`${k.kind}:${key}`);
        console.error(JSON.stringify({ level: "error", msg: "report failed", report: `${k.kind}:${key}`, err: logError(error) }));
      }
    }
  }
  if (usesHarnessPipeline() && !shutdownSignal.signal.aborted) {
    try {
      await backfillPendingHarnessReports(h2Opts);
    } catch (error) {
      console.error(JSON.stringify({ level: "warn", msg: "harness pending report backfill failed", err: logError(error) }));
    }
  }
  if (failed.length) throw new Error(`reports: ${failed.join(", ")} failed${generated.length ? `; ${generated.join(", ")} written` : ""}`);
  return { generated, failed };
}
