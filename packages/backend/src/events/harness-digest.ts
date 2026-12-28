// Harness Module B: multi-report story digest synthesis (`harness_digest`).
// Single-report stories (reports.length <= 1) NEVER call this module and stay 100% deterministic.
// Reuses Harness v2 visual width, Tier-1 number verification, brand/organization identity guard,
// local wording repair, peak gating, shared Beijing daily budget, and single-path circuit breaker.
import { createHash } from "node:crypto";
import { beijingDate, beijingTime } from "@gamesnews/contracts/time";
import { sql } from "../db.ts";
import { toSimplifiedZh } from "../lib/zh-simplified.ts";
import {
  checkHarnessH2Gate,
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
import { completeReceipt } from "../providers/receipts.ts";
import type { ChatTool } from "../providers/llm.ts";
import { digestFactEvidence, digestInputsHash, digestReports, type DigestReport } from "../publication/story-evidence.ts";

export const HARNESS_PENDING_DIGEST_SETTING = "harness.h2.pending_digest";

const HAN = /\p{Script=Han}/u;
const HAN_ALL = /\p{Script=Han}/gu;
const LATIN = /[A-Za-z]/u;
const LATIN_ALL = /[A-Za-z]/gu;

export const HARNESS_DIGEST_TOOL: ChatTool = {
  type: "function",
  function: {
    name: "submit_story_digest",
    description: "提交多报道事件的中英文双语概览与最新进展。",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1, maxLength: 80, description: "中文事件标题（≤42 视觉宽）" },
        titleEn: { type: "string", minLength: 1, maxLength: 160, description: "英文事件标题" },
        digest: { type: "string", minLength: 1, maxLength: 900, description: "中文事件概览（20–450 视觉宽）" },
        digestEn: { type: "string", minLength: 1, maxLength: 1800, description: "英文事件概览（30–1800 字符）" },
        latest: { type: "string", minLength: 1, maxLength: 120, description: "中文最新进展（4–60 视觉宽）" },
        latestEn: { type: "string", minLength: 1, maxLength: 220, description: "英文最新进展（≤220 字符）" },
      },
      required: ["title", "titleEn", "digest", "digestEn", "latest", "latestEn"],
      additionalProperties: false,
    },
  },
};

export const HARNESS_DIGEST_SYSTEM = promptText("harness-digest");
export const HARNESS_DIGEST_PROMPT_VERSION = `${promptVersion("harness-digest")}+tool@${createHash("sha256").update(stableJson(HARNESS_DIGEST_TOOL)).digest("hex").slice(0, 10)}`;

export interface HarnessDigestOutput {
  title: string;
  titleEn: string;
  digest: string;
  digestEn: string;
  latest: string;
  latestEn: string;
}

export interface PendingHarnessDigestItem {
  storyId: number;
  inputsHash: string;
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

/** Pure deterministic validator for multi-report bilingual story digests. */
export function validateHarnessDigestArgs(
  args: Record<string, unknown>,
  storyTitle: string,
  reports: readonly Omit<DigestReport, "story_id">[],
): { ok: true; value: HarnessDigestOutput } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const required = ["title", "titleEn", "digest", "digestEn", "latest", "latestEn"] as const;
  const allowedKeys = new Set<string>(required);
  for (const key of Object.keys(args)) {
    if (!allowedKeys.has(key)) errors.push(`未知字段 ${key}`);
  }
  const str = (key: string): string => (typeof args[key] === "string" ? args[key]!.trim() : "");
  for (const key of required) {
    if (!str(key)) errors.push(`${key} 必须是非空字符串`);
  }
  if (errors.length > 0) return { ok: false, errors };

  const mended = mendWordingLocally({
    titleZh: str("title"),
    summaryZh: str("digest"),
    reasonZh: str("latest"),
  });
  const title = mended.titleZh;
  const digest = mended.summaryZh;
  const latest = mended.reasonZh ?? str("latest");
  const titleEn = str("titleEn");
  const digestEn = str("digestEn");
  const latestEn = str("latestEn");

  // Chinese non-empty & anti-English-stuffing checks.
  if (isEnglishStuffedChinese(title, 4)) errors.push("title 必须为自然中文，不能用英文充数");
  if (isEnglishStuffedChinese(digest, 12)) errors.push("digest 必须为自然中文，不能用英文充数");
  if (isEnglishStuffedChinese(latest, 4)) errors.push("latest 必须为自然中文，不能用英文充数");

  // English non-empty & zero-Han checks.
  if (!LATIN.test(titleEn) || HAN.test(titleEn)) errors.push("titleEn 必须是纯英文，不得包含汉字");
  if (!LATIN.test(digestEn) || HAN.test(digestEn)) errors.push("digestEn 必须是纯英文，不得包含汉字");
  if (!LATIN.test(latestEn) || HAN.test(latestEn)) errors.push("latestEn 必须是纯英文，不得包含汉字");

  // Visual width / char limits.
  const titleWidth = visualWidth(title);
  if (titleWidth > 42) errors.push(`title 视觉宽度 ${titleWidth} 超过上限 42`);
  const digestWidth = visualWidth(digest);
  if (digestWidth < 20 || digestWidth > 450) errors.push(`digest 视觉宽度 ${digestWidth} 必须在 20–450 之间`);
  const latestWidth = visualWidth(latest);
  if (latestWidth < 4 || latestWidth > 60) errors.push(`latest 视觉宽度 ${latestWidth} 必须在 4–60 之间`);

  if (titleEn.length > 160) errors.push(`titleEn 长度 ${titleEn.length} 超过上限 160`);
  if (digestEn.length < 30 || digestEn.length > 1800) errors.push(`digestEn 长度 ${digestEn.length} 必须在 30–1800 之间`);
  if (latestEn.length > 220) errors.push(`latestEn 长度 ${latestEn.length} 超过上限 220`);

  // Source corpus for Tier-1 number & brand identity guards.
  const sourceTexts: string[] = [storyTitle];
  for (const r of reports) {
    sourceTexts.push(
      r.title,
      r.title_en ?? "",
      r.original_title ?? "",
      r.summary ?? "",
      r.summary_en ?? "",
      r.source_name,
      r.evidence ?? "",
      r.fact_subject ?? "",
      r.fact_action ?? "",
      r.fact_object ?? "",
      r.fact_conditions ?? "",
      beijingDate(r.at),
    );
  }

  const numberCheck = evaluateNumbers(
    [
      { field: "title", text: title },
      { field: "titleEn", text: titleEn },
      { field: "digest", text: digest },
      { field: "digestEn", text: digestEn },
      { field: "latest", text: latest },
      { field: "latestEn", text: latestEn },
    ],
    sourceTexts,
  );
  for (const v of numberCheck.hard.slice(0, 6)) {
    errors.push(`${v.field} 出现未见于来源的数字“${v.token.raw}”${v.candidates.length ? `（参考：${v.candidates.join("、")}）` : ""}`);
  }

  const allowedEntities = matchBrandEntities(sourceTexts);
  for (const [field, text] of [
    ["title", title],
    ["titleEn", titleEn],
    ["digest", digest],
    ["digestEn", digestEn],
    ["latest", latest],
    ["latestEn", latestEn],
  ] as const) {
    const unsupported = unsupportedEntitiesIn(text, allowedEntities);
    if (unsupported.length > 0) {
      errors.push(`${field} 出现未见于来源的品牌/机构：${unsupported.join("、")}`);
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { title, titleEn, digest, digestEn, latest, latestEn } };
}

export async function composeHarnessMultiReportDigest(
  storyId: number,
  storyTitle: string,
  reports: Omit<DigestReport, "story_id">[],
  opts: HarnessH2CallOptions = {},
) {
  const payload = {
    storyTitle,
    reports: reports.slice(-20).map((r) => ({
      id: r.id,
      at: `${beijingDate(r.at)} ${beijingTime(r.at)}`,
      source: r.source_name,
      firstParty: r.first_party,
      title: r.title,
      ...(r.title_en ? { titleEn: r.title_en } : {}),
      summary: (r.summary ?? "").slice(0, 320),
      ...(r.summary_en ? { summaryEn: r.summary_en.slice(0, 420) } : {}),
      evidence: digestFactEvidence(r),
    })),
  };
  return runHarnessH2Session<HarnessDigestOutput>({
    ...opts,
    purpose: "harness_digest",
    subjectBase: `story:${storyId}@${reports.length}:h2digest`,
    promptVersion: HARNESS_DIGEST_PROMPT_VERSION,
    system: HARNESS_DIGEST_SYSTEM,
    user: JSON.stringify(payload),
    tool: HARNESS_DIGEST_TOOL,
    validate: (args) => validateHarnessDigestArgs(args, storyTitle, reports),
    temperature: 0.2,
    maxTokens: 2000,
    maxRepairs: 2,
  });
}

export async function queuePendingHarnessDigest(storyId: number, inputsHash: string, reason: HarnessH2DeferReason): Promise<void> {
  if (!isDeferrableH2Reason(reason)) return;
  await upsertHarnessPendingItem<PendingHarnessDigestItem>(
    HARNESS_PENDING_DIGEST_SETTING,
    { storyId, inputsHash, reason, queuedAt: new Date().toISOString() },
    (item) => item.storyId === storyId,
    7 * 86_400_000,
  );
}

export async function removePendingHarnessDigest(storyId: number): Promise<void> {
  await removeHarnessPendingItem<PendingHarnessDigestItem>(
    HARNESS_PENDING_DIGEST_SETTING,
    (item) => item.storyId === storyId,
  );
}

/**
 * Upgrades multi-report stories that fell back to template during peak hours / budget exhaustion
 * once an off-peak window opens.
 */
export async function processPendingHarnessDigests(
  opts: HarnessH2CallOptions & { limit?: number } = {},
): Promise<{ checked: number; updated: number; deferred: number }> {
  const pending = await readHarnessPendingQueue<PendingHarnessDigestItem>(HARNESS_PENDING_DIGEST_SETTING);
  if (pending.length === 0) return { checked: 0, updated: 0, deferred: 0 };
  const gate = await checkHarnessH2Gate(opts);
  if (!gate.ok) return { checked: 0, updated: 0, deferred: pending.length };

  const limit = Math.max(1, opts.limit ?? 8);
  let checked = 0;
  let updated = 0;
  let deferred = 0;

  for (const item of pending.slice(0, limit)) {
    checked += 1;
    const [story] = await sql<{ id: number; title: string; version: number; merged_into: number | null }[]>`
      SELECT id, title, version, merged_into FROM stories WHERE id = ${item.storyId}`;
    if (!story || story.merged_into !== null) {
      await removePendingHarnessDigest(item.storyId);
      continue;
    }
    const reports = await digestReports(sql, [item.storyId]);
    reports.sort((a, b) => a.at.getTime() - b.at.getTime());
    if (reports.length < 2) {
      await removePendingHarnessDigest(item.storyId);
      continue;
    }
    const currentHash = digestInputsHash(reports);
    const [last] = await sql<{ inputs_hash: string | null; receipt_id: number | null }[]>`
      SELECT inputs_hash, receipt_id FROM story_digests WHERE story_id = ${item.storyId} ORDER BY version DESC LIMIT 1`;
    if (last?.inputs_hash === currentHash && last.receipt_id !== null) {
      await removePendingHarnessDigest(item.storyId);
      continue;
    }

    const res = await composeHarnessMultiReportDigest(item.storyId, story.title, reports, opts);
    if (!res.ok) {
      if (isDeferrableH2Reason(res.reason)) {
        deferred += Math.max(1, pending.length - checked + 1);
        break;
      }
      await removePendingHarnessDigest(item.storyId);
      continue;
    }

    const ids = reports.map((r) => r.id).sort();
    const version = story.version + 1;
    const written = await sql.begin(async (tx) => {
      const [current] = await tx<{ version: number; merged_into: number | null }[]>`
        SELECT version, merged_into FROM stories WHERE id = ${item.storyId} FOR UPDATE`;
      if (!current || current.version !== story.version || current.merged_into !== null || digestInputsHash(await digestReports(tx, [item.storyId])) !== currentHash) {
        for (const id of res.receiptIds) await completeReceipt(tx, id);
        return false;
      }
      const zhDigest = toSimplifiedZh(res.value.digest);
      const zhLatest = toSimplifiedZh(res.value.latest);
      const zhTitle = toSimplifiedZh(res.value.title);
      await tx`
        INSERT INTO story_digests (story_id, version, digest, digest_en, latest, latest_en, receipt_id, article_ids, inputs_hash)
        VALUES (${item.storyId}, ${version}, ${zhDigest}, ${res.value.digestEn}, ${zhLatest}, ${res.value.latestEn}, ${res.receiptIds[0] ?? null}, ${ids}, ${currentHash})`;
      await tx`
        UPDATE stories SET digest = ${zhDigest}, digest_en = ${res.value.digestEn},
               latest = ${zhLatest}, latest_en = ${res.value.latestEn}, digest_updated_at = now(),
               title = CASE WHEN origin = 'manual' OR ${zhTitle} = '' THEN title ELSE ${zhTitle} END,
               title_en = CASE WHEN origin = 'manual' OR ${res.value.titleEn} = '' THEN title_en ELSE ${res.value.titleEn} END,
               version = ${version}, updated_at = now()
        WHERE id = ${item.storyId}`;
      for (const id of res.receiptIds) await completeReceipt(tx, id);
      return true;
    });
    if (written) updated += 1;
    await removePendingHarnessDigest(item.storyId);
  }

  return { checked, updated, deferred };
}
