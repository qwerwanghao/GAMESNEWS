// Harness Module C: weekly/monthly report bilingual overview & section intros (`harness_report`).
// Strictly off-peak: Monday 10:00 weekly and 1st 10:30 monthly often hit Beijing workday peak hours
// [09:00, 12:00); those issues publish immediately with the plain template overview and record a
// lightweight marker in `settings['harness.h2.pending_report']` for automatic off-peak backfill.
import { createHash } from "node:crypto";
import {
  isDeferrableH2Reason,
  readHarnessPendingQueue,
  removeHarnessPendingItem,
  runHarnessH2Session,
  upsertHarnessPendingItem,
  type HarnessH2CallOptions,
  type HarnessH2DeferReason,
} from "../editorial/harness/h2.ts";
import { matchBrandEntities, unsupportedEntitiesIn } from "../editorial/harness/identity.ts";
import { evaluateNumbers } from "../editorial/harness/numbers.ts";
import { visualWidth } from "../editorial/harness/validate.ts";
import { promptText, promptVersion } from "../editorial/prompts.ts";
import { mendWordingLocally } from "../editorial/wording.ts";
import { stableJson } from "../lib/ids.ts";
import type { ChatTool } from "../providers/llm.ts";

export const HARNESS_PENDING_REPORT_SETTING = "harness.h2.pending_report";
export const HARNESS_REPORT_INTRO_EVENTS = 3;
export const HARNESS_OVERVIEW_MAX_WIDTH = { weekly: 240, monthly: 340 } as const;
export const HARNESS_OVERVIEW_EN_MAX_CHARS = { weekly: 800, monthly: 1100 } as const;
export const HARNESS_INTRO_MAX_WIDTH = 90;
export const HARNESS_INTRO_EN_MAX_CHARS = 300;

const HAN = /\p{Script=Han}/u;
const HAN_ALL = /\p{Script=Han}/gu;
const LATIN = /[A-Za-z]/u;
const LATIN_ALL = /[A-Za-z]/gu;

export const HARNESS_REPORT_TOOL: ChatTool = {
  type: "function",
  function: {
    name: "submit_report_overview",
    description: "提交周报/月报的中英文双语卷首总述与指定栏目引言。",
    parameters: {
      type: "object",
      properties: {
        overview: { type: "string", minLength: 1, maxLength: 900, description: "中文卷首总述" },
        overviewEn: { type: "string", minLength: 1, maxLength: 1200, description: "英文卷首总述（不得包含汉字）" },
        sections: {
          type: "object",
          description: "仅包含 introducedSections 中的栏目中文引言",
          additionalProperties: { type: "string", maxLength: 260 },
        },
        sectionsEn: {
          type: "object",
          description: "仅包含 introducedSections 中的栏目英文引言（不得包含汉字）",
          additionalProperties: { type: "string", maxLength: 360 },
        },
      },
      required: ["overview", "overviewEn", "sections", "sectionsEn"],
      additionalProperties: false,
    },
  },
};

export const HARNESS_REPORT_SYSTEM = promptText("harness-report");
export const HARNESS_REPORT_PROMPT_VERSION = `${promptVersion("harness-report")}+tool@${createHash("sha256").update(stableJson(HARNESS_REPORT_TOOL)).digest("hex").slice(0, 10)}`;

export interface HarnessReportGroupInput {
  label: string;
  items: Array<{
    title: string;
    titleEn?: string | null;
    summary?: string | null;
    summaryEn?: string | null;
  }>;
}

export interface HarnessReportOverviewOutput {
  overview: string;
  overviewEn: string;
  sections: Record<string, string>;
  sectionsEn: Record<string, string>;
}

export interface PendingHarnessReportItem {
  kind: "weekly" | "monthly";
  key: string;
  reason: HarnessH2DeferReason;
  queuedAt: string;
}

const isEnglishStuffedChinese = (text: string, minHan: number): boolean => {
  const hanCount = (text.match(HAN_ALL) ?? []).length;
  const latinCount = (text.match(LATIN_ALL) ?? []).length;
  if (hanCount === 0) return true;
  const total = hanCount + latinCount;
  return total > 0 && latinCount / total > 0.65 && hanCount < minHan;
};

/** Pure validator for `submit_report_overview` output. */
export function validateHarnessReportArgs(
  args: Record<string, unknown>,
  params: {
    kind: "weekly" | "monthly";
    introducedSections: readonly string[];
    corpus: string;
    corpusEn: string;
    groundedZh: (text: string, corpus: string) => boolean;
    groundedEn: (text: string, corpus: string) => boolean;
  },
): { ok: true; value: HarnessReportOverviewOutput } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const allowedKeys = new Set(["overview", "overviewEn", "sections", "sectionsEn"]);
  for (const key of Object.keys(args)) {
    if (!allowedKeys.has(key)) errors.push(`未知字段 ${key}`);
  }
  const rawOverview = typeof args.overview === "string" ? args.overview.trim() : "";
  const rawOverviewEn = typeof args.overviewEn === "string" ? args.overviewEn.trim() : "";
  if (!rawOverview) errors.push("overview 必须是非空字符串");
  if (!rawOverviewEn) errors.push("overviewEn 必须是非空字符串");

  const rawSections = args.sections && typeof args.sections === "object" && !Array.isArray(args.sections)
    ? (args.sections as Record<string, unknown>)
    : null;
  const rawSectionsEn = args.sectionsEn && typeof args.sectionsEn === "object" && !Array.isArray(args.sectionsEn)
    ? (args.sectionsEn as Record<string, unknown>)
    : null;
  if (!rawSections) errors.push("sections 必须是对象");
  if (!rawSectionsEn) errors.push("sectionsEn 必须是对象");
  if (errors.length > 0) return { ok: false, errors };

  const mendedOverview = mendWordingLocally({
    titleZh: "周月报总述",
    summaryZh: rawOverview,
    reasonZh: null,
  });
  const overview = mendedOverview.summaryZh;
  const overviewEn = rawOverviewEn;

  if (isEnglishStuffedChinese(overview, 16)) errors.push("overview 必须为自然中文，不能用英文充数");
  if (!LATIN.test(overviewEn) || HAN.test(overviewEn)) errors.push("overviewEn 必须是纯英文，不得包含汉字");

  const maxOverviewWidth = HARNESS_OVERVIEW_MAX_WIDTH[params.kind];
  if (visualWidth(overview) > maxOverviewWidth) {
    errors.push(`overview 视觉宽度 ${visualWidth(overview)} 超过上限 ${maxOverviewWidth}`);
  }
  const maxOverviewEnChars = HARNESS_OVERVIEW_EN_MAX_CHARS[params.kind];
  if (overviewEn.length > maxOverviewEnChars) {
    errors.push(`overviewEn 长度 ${overviewEn.length} 超过上限 ${maxOverviewEnChars}`);
  }

  if (!params.groundedZh(overview, params.corpus)) {
    errors.push("overview 包含条目之外的公司、名称或数字");
  }
  if (!params.groundedEn(overviewEn, params.corpusEn)) {
    errors.push("overviewEn 包含条目之外的公司或数字");
  }

  const introducedSet = new Set(params.introducedSections);
  const sections: Record<string, string> = {};
  const sectionsEn: Record<string, string> = {};

  for (const key of Object.keys(rawSections!)) {
    if (!introducedSet.has(key)) errors.push(`sections 包含未要求撰写引言的栏目：${key}`);
  }
  for (const key of Object.keys(rawSectionsEn!)) {
    if (!introducedSet.has(key)) errors.push(`sectionsEn 包含未要求撰写引言的栏目：${key}`);
  }

  for (const label of params.introducedSections) {
    const valZh = typeof rawSections![label] === "string" ? rawSections![label]!.trim() : "";
    const valEn = typeof rawSectionsEn![label] === "string" ? rawSectionsEn![label]!.trim() : "";
    if (!valZh) {
      errors.push(`sections.${label} 必须是非空中文引言`);
    } else {
      const mended = mendWordingLocally({ titleZh: label, summaryZh: valZh, reasonZh: null }).summaryZh;
      if (isEnglishStuffedChinese(mended, 4)) errors.push(`sections.${label} 必须为自然中文`);
      if (visualWidth(mended) > HARNESS_INTRO_MAX_WIDTH) {
        errors.push(`sections.${label} 视觉宽度 ${visualWidth(mended)} 超过上限 ${HARNESS_INTRO_MAX_WIDTH}`);
      }
      if (!params.groundedZh(mended, params.corpus)) {
        errors.push(`sections.${label} 包含条目之外的公司、名称或数字`);
      }
      sections[label] = mended;
    }
    if (!valEn) {
      errors.push(`sectionsEn.${label} 必须是非空英文引言`);
    } else {
      if (!LATIN.test(valEn) || HAN.test(valEn)) errors.push(`sectionsEn.${label} 必须是纯英文，不得包含汉字`);
      if (valEn.length > HARNESS_INTRO_EN_MAX_CHARS) {
        errors.push(`sectionsEn.${label} 长度 ${valEn.length} 超过上限 ${HARNESS_INTRO_EN_MAX_CHARS}`);
      }
      if (!params.groundedEn(valEn, params.corpusEn)) {
        errors.push(`sectionsEn.${label} 包含条目之外的公司或数字`);
      }
      sectionsEn[label] = valEn;
    }
  }

  // Tier-1 number & brand identity guards reusing Harness v2 helpers.
  const fields: Array<{ field: string; text: string }> = [
    { field: "overview", text: overview },
    { field: "overviewEn", text: overviewEn },
    ...Object.entries(sections).map(([k, v]) => ({ field: `sections.${k}`, text: v })),
    ...Object.entries(sectionsEn).map(([k, v]) => ({ field: `sectionsEn.${k}`, text: v })),
  ];
  const numberCheck = evaluateNumbers(fields, [params.corpusEn, params.corpus]);
  for (const v of numberCheck.hard.slice(0, 6)) {
    errors.push(`${v.field} 出现未见于条目的数字“${v.token.raw}”${v.candidates.length ? `（参考：${v.candidates.join("、")}）` : ""}`);
  }
  const allowedEntities = matchBrandEntities([params.corpus, params.corpusEn]);
  for (const f of fields) {
    const unsupported = unsupportedEntitiesIn(f.text, allowedEntities);
    if (unsupported.length > 0) {
      errors.push(`${f.field} 出现未见于条目的品牌/机构：${unsupported.join("、")}`);
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { overview, overviewEn, sections, sectionsEn } };
}

export async function generateHarnessPeriodOverview(
  params: {
    kind: "weekly" | "monthly";
    key: string;
    startDate: string;
    endDateInclusive: string;
    groups: HarnessReportGroupInput[];
    corpus: string;
    corpusEn: string;
    groundedZh: (text: string, corpus: string) => boolean;
    groundedEn: (text: string, corpus: string) => boolean;
  } & HarnessH2CallOptions,
) {
  const introducedSections = params.groups
    .filter((g) => g.items.length >= HARNESS_REPORT_INTRO_EVENTS)
    .map((g) => g.label);
  const payload = {
    kind: params.kind,
    key: params.key,
    periodStart: params.startDate,
    periodEnd: params.endDateInclusive,
    overviewMaxWidth: HARNESS_OVERVIEW_MAX_WIDTH[params.kind],
    overviewEnMaxChars: HARNESS_OVERVIEW_EN_MAX_CHARS[params.kind],
    introMaxWidth: HARNESS_INTRO_MAX_WIDTH,
    introEnMaxChars: HARNESS_INTRO_EN_MAX_CHARS,
    introducedSections,
    sections: params.groups.map((g) => ({
      label: g.label,
      items: g.items.map((e) => ({
        title: e.title,
        ...(e.titleEn ? { titleEn: e.titleEn } : {}),
        summary: (e.summary ?? "").slice(0, 140),
        ...(e.summaryEn ? { summaryEn: e.summaryEn.slice(0, 180) } : {}),
      })),
    })),
  };
  return runHarnessH2Session<HarnessReportOverviewOutput>({
    env: params.env,
    now: params.now,
    signal: params.signal,
    model: params.model,
    callTurn: params.callTurn,
    purpose: "harness_report",
    subjectBase: `report:${params.kind}:${params.key}:h2overview`,
    promptVersion: HARNESS_REPORT_PROMPT_VERSION,
    system: HARNESS_REPORT_SYSTEM,
    user: JSON.stringify(payload),
    tool: HARNESS_REPORT_TOOL,
    validate: (args) =>
      validateHarnessReportArgs(args, {
        kind: params.kind,
        introducedSections,
        corpus: params.corpus,
        corpusEn: params.corpusEn,
        groundedZh: params.groundedZh,
        groundedEn: params.groundedEn,
      }),
    temperature: 0.2,
    maxTokens: 2000,
    maxRepairs: 2,
  });
}

export async function getPendingHarnessReports(): Promise<PendingHarnessReportItem[]> {
  return readHarnessPendingQueue<PendingHarnessReportItem>(HARNESS_PENDING_REPORT_SETTING);
}

export async function queuePendingHarnessReport(
  kind: "weekly" | "monthly",
  key: string,
  reason: HarnessH2DeferReason,
): Promise<void> {
  if (!isDeferrableH2Reason(reason)) return;
  await upsertHarnessPendingItem<PendingHarnessReportItem>(
    HARNESS_PENDING_REPORT_SETTING,
    { kind, key, reason, queuedAt: new Date().toISOString() },
    (item) => item.kind === kind && item.key === key,
    35 * 86_400_000,
  );
}

export async function removePendingHarnessReport(kind: "weekly" | "monthly", key: string): Promise<void> {
  await removeHarnessPendingItem<PendingHarnessReportItem>(
    HARNESS_PENDING_REPORT_SETTING,
    (item) => item.kind === kind && item.key === key,
  );
}
