// Story digest: rewritten incrementally as reports arrive; contradictions with earlier reporting are
// stated explicitly. Latest progress is bound to a current public report, not generated independently.
import { z } from "zod";
import { modelFor } from "../editorial/models.ts";
import { beijingDate, beijingTime } from "@gamesnews/contracts/time";
import { sql } from "../db.ts";
import { toSimplifiedZh } from "../lib/zh-simplified.ts";
import { chatJson } from "../providers/llm.ts";
import { completeReceipt } from "../providers/receipts.ts";
import { digestFactEvidence, digestInputsHash, digestReports, type DigestReport } from "../publication/story-evidence.ts";
import { promptText, promptVersion } from "../editorial/prompts.ts";
import { pipelineEngine } from "../editorial/engine.ts";
import { isDeferrableH2Reason } from "../editorial/harness/h2.ts";
import {
  composeHarnessMultiReportDigest,
  queuePendingHarnessDigest,
  removePendingHarnessDigest,
} from "./harness-digest.ts";

export const DIGEST_PROMPT_VERSION = promptVersion("story-digest");

export const DIGEST_SYSTEM = promptText("story-digest");

export const DigestSchema = z.object({
  title: z.string().max(120).catch(""),
  digest: z.string().min(10).max(2000),
  titleEn: z.string().max(180).optional().catch(""),
  digestEn: z.string().max(3000).optional().catch(""),
});

/** Sampling of every digest request. */
export const DIGEST_SAMPLING = { temperature: 0.3, maxTokens: 2400 };

/**
 * A story with one eligible public report needs no model synthesis: its current title and summary
 * already are the event overview. This deterministic copy avoids a paid call for most young stories
 * while multi-report stories keep the editorial synthesis prompt.
 */
export function singleReportDigest(storyTitle: string, report: DigestReport) {
  const title = (storyTitle.trim() || report.title.trim()).slice(0, 120);
  const summary = (report.summary ?? "").trim();
  const digest = (summary || report.title.trim()).slice(0, 2000);
  const titleEn = (report.title_en?.trim() || report.original_title?.trim() || "").trim().slice(0, 180);
  const summaryEn = (report.summary_en ?? "").trim();
  const digestEn = (summaryEn || titleEn || report.title.trim()).slice(0, 3000);
  return { title, digest, titleEn, digestEn };
}

/**
 * A multi-report story digest assembled from the public reports themselves (newest last, as
 * digestReports/byReportTime returns them): dated source lines, no model synthesis.
 */
export function multiReportDigest(storyTitle: string, reports: DigestReport[]) {
  if (reports.length === 1) return singleReportDigest(storyTitle, reports[0]!);
  const latest = reports[reports.length - 1]!;
  const title = (storyTitle.trim() || latest.title.trim()).slice(0, 120);
  const lines = reports.slice(-12).map((r) => {
    const text = (r.summary ?? "").trim() || r.title.trim();
    return `${beijingDate(r.at)}｜${r.source_name.trim()}：${text}`;
  });
  const digest = (lines.join("\n") || `${title}。`).slice(0, 2000);
  const titleEn = (latest.title_en?.trim() || latest.original_title?.trim() || "").trim().slice(0, 180);
  const enLines = reports.slice(-12).map((r) => {
    const text = (r.summary_en ?? "").trim() || (r.title_en ?? r.original_title ?? r.title).trim();
    return `${beijingDate(r.at)}｜${r.source_name.trim()}：${text}`;
  });
  const digestEn = (enLines.join("\n") || titleEn || title).slice(0, 3000);
  return { title, digest: digest.length >= 10 ? digest : `${digest}（事件进展）`.slice(0, 2000), titleEn, digestEn };
}

/** Oldest first; reports from the same moment keep the order digestReports returned them in. */
export const byReportTime = (a: { at: Date }, b: { at: Date }) => a.at.getTime() - b.at.getTime();

/**
 * The digest request's input, from one story's reports in byReportTime order. The evaluation
 * (scripts/eval-story-digests.ts) sends this, the system prompt and the sampling above as they are.
 */
export function buildStoryDigestInput(story: { title: string; digest: string | null }, reports: Omit<DigestReport, "story_id">[], opts: { corrected: boolean; knownArticleIds?: string[] }) {
  const known = new Set(opts.knownArticleIds ?? []);
  const lines = reports.slice(-40).map((r) => `${opts.corrected || known.has(r.id) ? "" : "【新】"}报道 ${r.id}｜事实 ${r.fact_id}｜${beijingDate(r.at)} ${beijingTime(r.at)}｜${r.source_name}${r.first_party ? "（一手）" : ""}｜${r.title}｜${r.summary ?? ""}\n事实条件与来源证据：${JSON.stringify(digestFactEvidence(r))}`);
  return opts.corrected
    ? `事件当前标题：${story.title}\n\n报道内容或事实证据经过更正。请只依据下面这些报道的当前内容重写综述，不要沿用以前版本的说法。\n报道（按时间）：\n${lines.join("\n")}`
    : `事件当前标题：${story.title}\n${story.digest ? `上一版综述：${story.digest}\n` : ""}\n报道（按时间，标【新】的是上一版之后的新报道）：\n${lines.join("\n")}`;
}

/**
 * A story's digest from its current reports. `rewrite` (rewriteStoryDigest) writes it again from the reports
 * as they are now with the current prompt, as after a correction: a new wording otherwise reaches a story
 * only when its reports change.
 */
export async function composeStoryDigest(
  storyId: number,
  opts: { rewrite?: boolean; now?: () => number; env?: NodeJS.ProcessEnv } = {},
): Promise<{ updated: boolean; version?: number }> {
  const [story] = await sql<{ id: number; title: string; digest: string | null; version: number; origin: string }[]>`
    SELECT id, title, digest, version, origin FROM stories WHERE id = ${storyId} AND merged_into IS NULL`;
  if (!story) return { updated: false };
  const reports = await digestReports(sql, [storyId]);
  if (reports.length === 0) {
    const cleared = await sql`UPDATE stories SET digest = NULL, digest_en = NULL, latest = NULL, latest_en = NULL, digest_updated_at = NULL, updated_at = now()
      WHERE id = ${storyId} AND version = ${story.version} AND merged_into IS NULL AND (digest IS NOT NULL OR latest IS NOT NULL OR digest_en IS NOT NULL OR latest_en IS NOT NULL)`;
    return { updated: cleared.count > 0 };
  }
  reports.sort(byReportTime);
  const ids = reports.map((r) => r.id).sort();
  // What this version is written from: the reports and what they currently say (corrections included).
  const inputsHash = digestInputsHash(reports);
  const [last] = await sql<{ article_ids: string[]; inputs_hash: string | null; digest: string; digest_en: string | null; receipt_id: number | null }[]>`
    SELECT article_ids, inputs_hash, digest, digest_en, receipt_id FROM story_digests WHERE story_id = ${storyId} ORDER BY version DESC LIMIT 1`;
  const sameReports = !!last && JSON.stringify([...last.article_ids].sort()) === JSON.stringify(ids);
  if (!opts.rewrite && story.digest !== null && sameReports && last!.inputs_hash === inputsHash) return { updated: false };
  // Same reports, different content: an editor corrected one. A report gone from the story (withdrawn,
  // or regrouped elsewhere) likewise. Rewrite from the reports as they are now, without the previous
  // digest, so a corrected or withdrawn fact does not survive as "earlier reports said".
  const dropped = !!last && last.article_ids.some((id) => !ids.includes(id));
  const corrected = opts.rewrite === true || sameReports || dropped;
  const user = buildStoryDigestInput(story, reports, { corrected, knownArticleIds: last?.article_ids });
  const latestReport = reports[reports.length - 1]!;
  const latest = latestReport.title;
  const latestEn = latestReport.title_en?.trim() || latestReport.original_title?.trim() || latestReport.title;
  // A withdrawal clears the public projection but retains its history. Restoring exactly the same
  // evidence reuses that digest through the normal version/input checks, without another model call.
  // - `rules`: deterministic template for every story (0 model calls).
  // - `harness`: single-report stories stay 100% deterministic (0 calls); multi-report stories (>= 2)
  //   run a bounded `harness_digest` tool session with v2 validation, falling back cleanly to the
  //   multiReportDigest template on peak/budget/circuit/validation failure (and queuing off-peak catch-up).
  // - `model`: deterministic single-report copy, model only for multi-report stories.
  const engine = pipelineEngine();
  let digestData: { title: string; digest: string; titleEn: string; digestEn: string };
  let digestLatest = latest;
  let digestLatestEn = latestEn;
  let receiptIds: number[] = [];
  let deferredReason: Parameters<typeof queuePendingHarnessDigest>[2] | null = null;

  if (!opts.rewrite && last?.inputs_hash === inputsHash) {
    digestData = { title: "", digest: last.digest, titleEn: "", digestEn: last.digest_en ?? "" };
    if (last.receipt_id !== null) receiptIds = [last.receipt_id];
  } else if (engine === "rules") {
    digestData = multiReportDigest(story.title, reports);
  } else if (engine === "harness") {
    if (reports.length <= 1) {
      digestData = singleReportDigest(story.title, reports[0]!);
    } else {
      const h2 = await composeHarnessMultiReportDigest(storyId, story.title, reports, { now: opts.now, env: opts.env });
      if (h2.ok) {
        digestData = { title: h2.value.title, digest: h2.value.digest, titleEn: h2.value.titleEn, digestEn: h2.value.digestEn };
        digestLatest = h2.value.latest;
        digestLatestEn = h2.value.latestEn;
        receiptIds = h2.receiptIds;
      } else {
        digestData = multiReportDigest(story.title, reports);
        if (isDeferrableH2Reason(h2.reason)) deferredReason = h2.reason;
      }
    }
  } else if (engine === "model" && reports.length === 1) {
    digestData = singleReportDigest(story.title, reports[0]!);
  } else {
    const res = await chatJson({
      model: await modelFor("digest"), purpose: "story_digest", subject: `story:${storyId}@${ids.length}`, promptVersion: DIGEST_PROMPT_VERSION,
      system: DIGEST_SYSTEM, user, schema: DigestSchema, ...DIGEST_SAMPLING,
    });
    digestData = { title: res.data.title, digest: res.data.digest, titleEn: res.data.titleEn ?? "", digestEn: res.data.digestEn ?? "" };
    receiptIds = [res.receiptId];
  }

  const primaryReceiptId = receiptIds[0] ?? null;
  const titleEn = digestData.titleEn?.trim() || "";
  const digestEn = digestData.digestEn?.trim() || null;
  const version = story.version + 1;
  const updated = await sql.begin(async (tx) => {
    const [current] = await tx<{ version: number; merged_into: number | null }[]>`
      SELECT version, merged_into FROM stories WHERE id = ${storyId} FOR UPDATE`;
    // Report corrections, withdrawals and membership changes do not necessarily bump the story
    // version. Compare the same input identity again after the model returns.
    if (!current || current.version !== story.version || current.merged_into !== null || digestInputsHash(await digestReports(tx, [storyId])) !== inputsHash) {
      // A paid response remains reusable even when an editor or another digest won the race.
      for (const id of receiptIds) await completeReceipt(tx, id);
      return false;
    }
    const zhDigest = toSimplifiedZh(digestData.digest);
    const zhTitle = toSimplifiedZh(digestData.title);
    const zhLatest = digestLatest ? toSimplifiedZh(digestLatest) : digestLatest;
    await tx`INSERT INTO story_digests (story_id, version, digest, digest_en, latest, latest_en, receipt_id, article_ids, inputs_hash)
             VALUES (${storyId}, ${version}, ${zhDigest}, ${digestEn}, ${zhLatest}, ${digestLatestEn}, ${primaryReceiptId}, ${ids}, ${inputsHash})`;
    await tx`UPDATE stories SET digest = ${zhDigest}, digest_en = ${digestEn}, latest = ${zhLatest}, latest_en = ${digestLatestEn}, digest_updated_at = now(),
               title = CASE WHEN origin = 'manual' OR ${zhTitle} = '' THEN title ELSE ${zhTitle} END,
               title_en = CASE WHEN origin = 'manual' OR ${titleEn} = '' THEN title_en ELSE ${titleEn} END,
               version = ${version}, updated_at = now()
             WHERE id = ${storyId}`;
    for (const id of receiptIds) await completeReceipt(tx, id);
    return true;
  });
  if (engine === "harness") {
    if (deferredReason) await queuePendingHarnessDigest(storyId, inputsHash, deferredReason);
    else await removePendingHarnessDigest(storyId);
  }
  return updated ? { updated: true, version } : { updated: false };
}
