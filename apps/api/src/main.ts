import { assertProductionSecrets, config, isProduction } from "@gamesnews/backend/config";
import { closeDb } from "@gamesnews/backend/db";
import { stopBoss } from "@gamesnews/backend/jobs/queue";
import { logError } from "@gamesnews/backend/lib/log-error";
import { installModules } from "@gamesnews/backend/modules";
import { SERVER_MODULES } from "@gamesnews/site/modules/server";
import { DEPLOYMENT } from "@gamesnews/site";
import { feishuLoginConfigured } from "@gamesnews/backend/admin/auth";
import { startHeartbeat } from "@gamesnews/backend/operations/heartbeat";
import { startWorkerWatchdog } from "@gamesnews/backend/operations/watch";
import { buildApp } from "./app.ts";

installModules(SERVER_MODULES);
assertProductionSecrets([
  ["auth", "SESSION_SECRET"],
  ["auth", "IMG_PROXY_SIGN_SECRET"],
  ...DEPLOYMENT.requiredSecrets,
]);
// Somebody must be able to sign in to the admin.
if (isProduction() && !(config.adminPassword && config.adminPassword.length >= 12) && !feishuLoginConfigured()) {
  throw new Error("Refusing to start in production: set ADMIN_PASSWORD (at least 12 characters) or configure Feishu sign-in");
}

const app = await buildApp();
await app.listen({ port: config.apiPort, host: process.env.API_HOST || "127.0.0.1" });
const heartbeat = startHeartbeat(`api:${config.apiPort}`);
const watchdog = startWorkerWatchdog();
process.on("unhandledRejection", (error) => app.log.error({ err: error }, "unhandled rejection"));

let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  clearInterval(heartbeat);
  clearInterval(watchdog);
  const forceExit = setTimeout(() => {
    app.log.error("API shutdown timed out");
    process.exit(1);
  }, 9_000).unref();
  let exitCode = 0;
  for (const [step, close] of [["http", () => app.close()], ["queue", stopBoss], ["database", closeDb]] as const) {
    try {
      await close();
    } catch (error) {
      exitCode = 1;
      console.error(JSON.stringify({ level: "error", msg: "API shutdown failed", step, err: logError(error) }));
    }
  }
  clearTimeout(forceExit);
  process.exit(exitCode);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
