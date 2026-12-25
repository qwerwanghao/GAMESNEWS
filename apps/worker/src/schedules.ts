// Cron-style schedules (Asia/Shanghai), the engine's and then the site's modules'. Each run is recorded in
// job_runs; missed slots run once.
import type { PgBoss } from "pg-boss";
import { parseHarnessBatchConfig } from "@gamesnews/backend/config";
import { pipelineEngine } from "@gamesnews/backend/editorial/engine";
import {
  HARNESS_IDLE_CRON,
  HARNESS_QUEUE_EXPIRE_SECONDS,
  HARNESS_SCHEDULE_NAME,
  HARNESS_TWICE_CRON,
  runHarnessScheduled,
} from "@gamesnews/backend/editorial/harness/schedule";
import { enqueue, ensureQueue, forgetQueue, QUEUES, recordRun } from "@gamesnews/backend/jobs/queue";
import { serverModules, type Scheduled } from "@gamesnews/backend/modules";
import { sweepUnprocessed } from "@gamesnews/backend/jobs/content";
import { adaptIntervals, scheduleDueSources } from "@gamesnews/backend/sources/collect";
import { scheduleMpReconcile } from "@gamesnews/backend/sources/mp";
import { followXRenames } from "@gamesnews/backend/sources/x-renames";
import { dajialaConfigured } from "@gamesnews/backend/providers/dajiala";
import { refreshSourceIcons } from "@gamesnews/backend/sources/icons";
import { computeHotRanking, snapshotHeat } from "@gamesnews/backend/events/hot";
import { linkRelatedStories } from "@gamesnews/backend/events/consolidate";
import { composeDueReports } from "@gamesnews/backend/reports/compose";
import { dailyRetention } from "@gamesnews/backend/operations/retention";
import { submitIndexNow } from "@gamesnews/backend/operations/indexnow";
import { submitBaiduPush } from "@gamesnews/backend/operations/baidu-push";
import { checkAlerts, sendDigest } from "@gamesnews/backend/operations/alerts";
import { recoverStaleWork } from "@gamesnews/backend/operations/recover";
import { forwardPendingFeedback } from "@gamesnews/backend/operations/feedback";
import { backupConfigured, runBackup } from "@gamesnews/backend/operations/backup";
import { sourceHealthWeekly } from "@gamesnews/backend/operations/reports";

const collecting = process.env.COLLECT_ENABLED === "true";

const ENGINE_SCHEDULES: Scheduled[] = [
  { name: "content.sweep", cron: "*/5 * * * *", run: sweepUnprocessed },
  { name: "hot.rank", cron: "*/5 * * * *", run: async () => {
    const result = await computeHotRanking();
    if (collecting) await enqueue(QUEUES.prepareMedia, { surface: "hot" }, { singletonKey: "surface-media:hot" });
    return result;
  } },
  { name: "hot.snapshot", cron: "2 * * * *", run: () => snapshotHeat() },
  { name: "stories.links", cron: "12 * * * *", run: linkRelatedStories },
  // Every issue that is due and not written yet, each from its edition time (site/site.ts EDITION_TIMES)
  // at the next half hour; a missed or failed one at the next run.
  { name: "reports.compose", cron: "0,30 * * * *", missed: "once", run: () => composeDueReports() },
  // The deletions the privacy notice promises, once their retention periods are over.
  { name: "ops.retention", cron: "30 3 * * *", missed: "once", run: () => dailyRetention() },
  // IndexNow for added, changed and removed discovery URLs, hourly so a new story or report reaches Bing,
  // and the AI answers that search it, within the hour (off unless INDEXNOW_SUBMIT_ENABLED).
  { name: "seo.indexnow", cron: "50 * * * *", missed: "once", run: () => submitIndexNow() },
  // Baidu's push for URLs new since the last run, within its daily quota (off unless BAIDU_PUSH_ENABLED).
  { name: "seo.baidu-push", cron: "55 * * * *", missed: "once", run: () => submitBaiduPush() },
  // Work a stopped process left half way becomes visible, and unknown paid requests get their one
  // automatic release; ops.alerts runs in parallel and sees the result by its next run at the latest.
  { name: "ops.recover", cron: "*/10 * * * *", run: () => recoverStaleWork() },
  { name: "ops.alerts", cron: "*/10 * * * *", run: () => checkAlerts() },
  // One message with other follow-ups and their actual impact (nothing when there are none).
  { name: "ops.digest", cron: "0 9 * * *", missed: "once", run: () => sendDigest() },
  // New feedback and due retries for the internal Feishu chat (requires FEISHU_INTERNAL_ENABLED).
  { name: "feedback.forward", cron: "* * * * *", run: forwardPendingFeedback },
  ...(backupConfigured() ? [{ name: "ops.backup", cron: "10 4 * * *", missed: "once" as const, run: () => runBackup() }] : []),
  { name: "reports.source-health", cron: "0 9 * * 1", missed: "once", run: () => sourceHealthWeekly() },
  ...(collecting
    ? [
        { name: "sources.schedule", cron: "* * * * *", run: () => scheduleDueSources() },
        { name: "sources.adapt-intervals", cron: "20 4 * * *", missed: "once" as const, run: adaptIntervals },
        // X accounts quiet for a day: a renamed one is followed to its new handle (SocialData, paid per lookup).
        { name: "sources.x-renames", cron: "50 4 * * *", missed: "once" as const, run: () => followXRenames() },
        // Icons are read from the sources' own sites, so they stop with collection.
        { name: "sources.icons", cron: "40 4 * * *", missed: "once" as const, run: () => refreshSourceIcons() },
      ]
    : []),
  // WeChat official accounts through Dajiala (paid), each once per its interval; only with its key.
  ...(collecting && dajialaConfigured() ? [{ name: "sources.mp-reconcile", cron: "*/15 * * * *", run: () => scheduleMpReconcile() }] : []),
];

function harnessSchedule(): Scheduled[] {
  if (pipelineEngine() !== "harness" || process.env.MODEL_CALLS_ENABLED !== "true") return [];
  const parsed = parseHarnessBatchConfig();
  if (!parsed.ok) {
    console.error(JSON.stringify({
      level: "error",
      msg: "harness batch config invalid; content.harness schedule not registered",
      errors: parsed.errors,
    }));
    return [];
  }
  if (parsed.config.mode === "off") return [];
  return [{
    name: HARNESS_SCHEDULE_NAME,
    cron: parsed.config.mode === "twice" ? HARNESS_TWICE_CRON : HARNESS_IDLE_CRON,
    missed: "skip",
    queue: { policy: "singleton", retryLimit: 0, expireInSeconds: HARNESS_QUEUE_EXPIRE_SECONDS },
    run: () => runHarnessScheduled(),
  }];
}

export async function registerSchedules(boss: PgBoss) {
  const schedules = [...ENGINE_SCHEDULES, ...harnessSchedule(), ...serverModules().flatMap((m) => m.schedules ?? [])].filter((s) => s.when?.() ?? true);
  for (const s of schedules) {
    const queue = `cron.${s.name}`;
    await ensureQueue(queue, { policy: "singleton", retryLimit: 1, expireInSeconds: 3600, ...(s.queue ?? {}) });
    await boss.schedule(queue, s.cron, {}, { tz: "Asia/Shanghai", missed: s.missed ?? "skip" });
    // Schedules fire at minute boundaries; a 15 s pickup keeps them on time with a third of the polling.
    await boss.work(queue, { pollingIntervalSeconds: 15 }, async () => recordRun(s.name, s.run));
  }
  // Retired or disabled timers must leave no queued work behind, including queues an earlier release
  // already unscheduled. pg-boss deletes the queue's jobs and schedules; job_runs retains its audit.
  const current = new Set(schedules.map((s) => `cron.${s.name}`));
  for (const old of await boss.getQueues()) {
    if (old.name.startsWith("cron.") && !current.has(old.name)) {
      await boss.deleteQueue(old.name);
      forgetQueue(old.name);
    }
  }
}
