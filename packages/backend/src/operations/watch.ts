// The worker watchdog, run from the api process (the worker cannot report its own death). It keeps its
// state in settings and sends its own alerts.
import { randomUUID } from "node:crypto";
import { sql } from "../db.ts";
import { logError } from "../lib/log-error.ts";
import { wakeAgent, flushAgentEvents } from "../notify/agent.ts";
import { formatAlert, formatRecovery, sendAlert, type Finding } from "../notify/feishu.ts";

// The process manager restarts a crashed worker within seconds and a deploy restarts it on purpose;
// half an hour without a heartbeat means those did not help.
const WORKER_STALE_MS = 30 * 60_000;
const CHECK_MS = 5 * 60_000;

const WORKER_DOWN: Finding = {
  key: "worker",
  level: "now",
  title: "后台处理服务停了，网站不会出现新内容",
  impact: "新内容的采集、处理、推送和日报全部暂停，网站停在旧内容上",
  heals: "系统自动重启没有成功",
  action: "把这条发给 AI 排查重启",
};

type WorkerStatus = { state: "up" | "down"; since: string };
type Watchdog = Partial<WorkerStatus> & { claim?: { token: string; expiresAt: number } };

/** Claim the transition before sending. An expired claim lets another API take over after a crash. */
async function claimTransition() {
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('watchdog.worker'))`;
    const [hb] = await tx<{ updated_at: Date }[]>`SELECT updated_at FROM settings WHERE key = 'heartbeat.worker'`;
    if (!hb) return null;
    const [row] = await tx<{ value: Watchdog }[]>`SELECT value FROM settings WHERE key = 'watchdog.worker' FOR UPDATE`;
    const prior = row?.value;
    const now = Date.now();
    if (prior?.claim && prior.claim.expiresAt > now) return { kind: "busy" as const };
    const stale = now - hb.updated_at.getTime() > WORKER_STALE_MS;
    const state = stale ? "down" : "up";
    if (prior?.state === state) return stale ? { kind: "down" as const, since: new Date(prior.since!) } : null;
    const next: WorkerStatus = { state, since: (stale ? hb.updated_at : new Date(now)).toISOString() };
    const token = randomUUID();
    const notify = stale || prior?.state === "down";
    const value = notify ? { ...prior, claim: { token, expiresAt: now + CHECK_MS } } : next;
    await tx`INSERT INTO settings (key, value, updated_by) VALUES ('watchdog.worker', ${tx.json(value)}, 'api')
              ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`;
    return notify ? { kind: "transition" as const, token, next, now, since: new Date(stale ? next.since : prior!.since!) } : null;
  });
}

export async function checkWorkerHeartbeat(): Promise<void> {
  const check = await claimTransition();
  if (check?.kind === "busy") return;
  if (check?.kind === "transition") {
    const { token, next, now, since } = check;
    try {
      let msg;
      if (next.state === "down") {
        const woken = await wakeAgent({ ...WORKER_DOWN, since }, now);
        const shown = woken
          ? { ...WORKER_DOWN, action: "已自动通知 AI 排查重启；如果半小时还没收到“已恢复”再问 AI" }
          : WORKER_DOWN;
        msg = formatAlert(shown, since, now);
      } else {
        msg = formatRecovery(WORKER_DOWN.title, since, now);
      }
      await sendAlert(msg.title, msg.lines);
    } catch (error) {
      // Keep the last delivered status so the next check tries the transition again.
      await sql`UPDATE settings SET value = value - 'claim' WHERE key = 'watchdog.worker' AND value->'claim'->>'token' = ${token}`;
      throw error;
    }
    await sql`UPDATE settings SET value = ${sql.json(next)}, updated_at = now()
              WHERE key = 'watchdog.worker' AND value->'claim'->>'token' = ${token}`;
  } else if (check?.kind === "down") {
    // The hub deduplicates uncertain sends by their persisted occurrence ID.
    await wakeAgent({ ...WORKER_DOWN, since: check.since });
  }
  await flushAgentEvents();
}

export function startWorkerWatchdog(): NodeJS.Timeout {
  const timer = setInterval(() => void checkWorkerHeartbeat().catch((error) => {
    console.error(JSON.stringify({ level: "error", msg: "worker watchdog failed", err: logError(error) }));
  }), CHECK_MS);
  timer.unref();
  return timer;
}
