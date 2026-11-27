// Worker process: queues and schedules for collection, processing, events, reports and ops, and the site's
// modules (site/modules/server.ts).
import { assertProductionSecrets } from "@aihot/backend/config";
import { closeDb } from "@aihot/backend/db";
import { logError } from "@aihot/backend/lib/log-error";
import { getBoss, shutdownSignal, stopBoss, workModuleQueues } from "@aihot/backend/jobs/queue";
import { installModules } from "@aihot/backend/modules";
import { SERVER_MODULES } from "@aihot/site/modules/server";
import { registerContentJobs } from "@aihot/backend/jobs/content";
import { registerSourceJobs } from "@aihot/backend/jobs/sources";
import { registerEventJobs } from "@aihot/backend/jobs/events";
import { registerNotifyJobs } from "@aihot/backend/jobs/notify";
import { registerPublicationJobs } from "@aihot/backend/jobs/publication";
import { registerSchedules } from "./schedules.ts";
import { ensureContentTargets } from "@aihot/backend/notify/deliver";
import { startHeartbeat } from "@aihot/backend/operations/heartbeat";
import { closeInterruptedRuns } from "@aihot/backend/jobs/runs";

installModules(SERVER_MODULES);
assertProductionSecrets([["auth", "IMG_PROXY_SIGN_SECRET"]]);

await ensureContentTargets();
await closeInterruptedRuns();
const boss = await getBoss({ supervise: true });
await registerContentJobs(boss);
if (process.env.COLLECT_ENABLED === "true") await registerSourceJobs(boss);
await registerEventJobs(boss);
await registerNotifyJobs(boss);
await registerPublicationJobs(boss);
await workModuleQueues(boss);
await registerSchedules(boss);
const moduleStartup = Promise.all(SERVER_MODULES.map(async (m) => {
  try {
    await m.workerStart?.();
  } catch (error) {
    console.error(JSON.stringify({ level: "warn", msg: "module worker startup failed", module: m.name, err: logError(error) }));
  }
}));
const heartbeat = startHeartbeat("worker");
console.log(JSON.stringify({ level: "info", msg: "worker started", pid: process.pid }));

let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  const started = performance.now();
  console.log(JSON.stringify({ level: "info", msg: "worker stopping" }));
  clearInterval(heartbeat);
  shutdownSignal.abort();
  await moduleStartup;
  let exitCode = 0;
  try {
    await stopBoss();
  } catch (error) {
    exitCode = 1;
    console.error(JSON.stringify({ level: "error", msg: "worker queue shutdown failed", err: logError(error) }));
  }
  const closing = performance.now();
  try {
    await closeDb();
  } catch (error) {
    exitCode = 1;
    console.error(JSON.stringify({ level: "error", msg: "worker database shutdown failed", err: logError(error) }));
  }
  console.log(JSON.stringify({ level: "info", msg: "worker stopped", elapsedMs: Math.round(performance.now() - started),
    databaseCloseMs: Math.round(performance.now() - closing) }));
  process.exit(exitCode);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
