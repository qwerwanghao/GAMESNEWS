import { editionAt, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { beijingAt } from "@gamesnews/contracts/time";
import { closeDb, sql } from "@gamesnews/backend/db";
import { getBoss, stopBoss } from "@gamesnews/backend/jobs/queue";
import { checkAlerts, collectFindings } from "@gamesnews/backend/operations/alerts";

const T = tag();
const SOURCE = `daily-alerts-${T}`;
const at = (date: string, time = "10:00") => beijingAt(date, time).getTime();
const key = (date: string) => `report.daily:${date}`;
const daily = (keys: string[]) => keys.filter(k => k.startsWith("report.daily"));
let n = 0;
async function report(date: string) {
  await sql`INSERT INTO reports(kind,key,window_start,window_end,content,generated_at) VALUES('daily',${date},${new Date(at(date))},${new Date(at(date))},'{}',${new Date(at(date))})`;
}
/** An item inside `date`'s daily window, two hours before its cutoff. */
async function entry(date: string, score: number | null) {
  const id = `daily-alert-${date}-${T}-${++n}`;
  const publishedAt = editionAt("daily", date, -2 * 3600);
  await sql`INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at)
    VALUES (${id}, ${SOURCE}, ${id}, ${`https://example.com/${id}`}, ${id}, ${publishedAt}, ${publishedAt})`;
  await sql`INSERT INTO publications (article_id, title, source_id, channel, url, discovered_at, timeline_at, sort_at, eligible, selected, visible_after, visibility, score)
    VALUES (${id}, ${id}, ${SOURCE}, 'news', ${`https://example.com/${id}`}, ${publishedAt}, ${publishedAt}, ${publishedAt}, true, true, ${publishedAt}, 'public', ${score})`;
}
const judged = (date: string) => entry(date, 90);
before(async () => {
  await getBoss();
  // Disabled so collection and source alerts stay out of these tests.
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, enabled, next_fetch_at)
    VALUES (${SOURCE}, 'Daily alerts', 'rss', 'T1', 'editorial', false, '2100-01-01')`;
});
beforeEach(async () => {
  Object.assign(process.env, { COLLECT_ENABLED: "true", MODEL_CALLS_ENABLED: "true", FEISHU_INTERNAL_ENABLED: "false" });
  await sql`DELETE FROM reports`;
  await sql`DELETE FROM job_runs WHERE job='reports.compose'`;
  await sql`DELETE FROM settings WHERE key IN ('alerts.state','heartbeat.worker')`;
  await sql`DELETE FROM articles WHERE source_id = ${SOURCE}`;
});
after(async () => { await stopBoss(); await closeDb(); });

test("midnight preserves a missing edition; each date recovers only when its report exists", async () => {
  let result = await checkAlerts(at("2026-10-06", "23:30"));
  assert.deepEqual(daily(result.sent), [key("2026-10-06")]);
  result = await checkAlerts(at("2026-10-07", "00:10"));
  assert.deepEqual(daily(result.open), [key("2026-10-06")]);
  assert.deepEqual(daily(result.sent), []);
  result = await checkAlerts(at("2026-10-07"));
  assert.deepEqual(daily(result.open).sort(), [key("2026-10-06"), key("2026-10-07")]);
  await report("2026-10-07");
  result = await checkAlerts(at("2026-10-07", "10:10"));
  assert.deepEqual(daily(result.sent), [`${key("2026-10-07")}:recovered`]);
  assert.deepEqual(daily(result.open), [key("2026-10-06")]);
  await report("2026-10-06");
  assert.deepEqual(daily((await checkAlerts(at("2026-10-07", "10:20"))).sent), [`${key("2026-10-06")}:recovered`]);
  assert.deepEqual(daily((await checkAlerts(at("2026-10-07", "10:30"))).sent), []);
});

test("recent gap detection uses report activity and each edition's overdue time", async () => {
  await sql`INSERT INTO job_runs(job,started_at,status) VALUES('reports.compose',${new Date(at("2026-10-05"))},'failed')`;
  await report("2026-10-06");
  // Missing windows with judged reports are still reported beyond the empty-window grace.
  for (const d of [1, 2, 3, 4, 5]) await judged(`2026-10-0${d}`);
  const findings = await collectFindings(at("2026-10-07", "09:59"));
  assert.deepEqual(daily(findings.map(f => f.key)), [key("2026-10-05")]);
  await report("2026-09-01");
  assert.deepEqual(daily((await collectFindings(at("2026-10-07"))).map(f => f.key)),
    [1,2,3,4,5,7].map(d => key(`2026-10-0${d}`)));
});

test("open dates outlive disabled generation and restarts keep checking missing editions", async () => {
  await judged("2026-10-01");
  await checkAlerts(at("2026-10-01"));
  process.env.MODEL_CALLS_ENABLED = "false";
  let result = await checkAlerts(at("2026-10-07"));
  assert.deepEqual(daily(result.open), [key("2026-10-01")]);
  assert.deepEqual(daily(result.sent), []);
  process.env.MODEL_CALLS_ENABLED = "true";
  await sql`INSERT INTO settings(key,value) VALUES('heartbeat.worker',${sql.json({ startedAt: new Date(at("2026-10-07")).toISOString() })})`;
  result = await checkAlerts(at("2026-10-07"));
  assert.deepEqual(daily(result.open), [key("2026-10-01"), key("2026-10-07")]);
  assert.ok(result.sent.includes(key("2026-10-01")), "a restart keeps checking the unresolved edition");
  await sql`DELETE FROM settings WHERE key='heartbeat.worker'`;
  result = await checkAlerts(at("2026-10-07"));
  assert.deepEqual(result.sent, [], "rechecking after the restart does not duplicate the reminder");
  process.env.COLLECT_ENABLED = "false";
  await report("2026-10-01");
  assert.ok((await checkAlerts(at("2026-10-07", "10:10"))).sent.includes(`${key("2026-10-01")}:recovered`));
});

test("an edition still missing past the scan window is closed once instead of reminded forever", async () => {
  await checkAlerts(at("2026-10-01"));
  let result = await checkAlerts(at("2026-10-08"));
  assert.ok(result.sent.includes(`${key("2026-10-01")}:expired`));
  assert.ok(!result.open.includes(key("2026-10-01")));
  result = await checkAlerts(at("2026-10-08", "12:00"));
  assert.ok(!result.sent.some(k => k.startsWith(key("2026-10-01"))));
});

test("historical zero-judged windows stop missing alerts while recent ones stay open", async () => {
  const open = (date: string) => ({
    title: `${date} 的日报还没生成`,
    since: new Date(at(date, "10:30")).toISOString(),
    sentAt: new Date(at(date, "10:30")).toISOString(),
  });
  const openState = Object.fromEntries(["2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23"].map(date => [key(date), open(date)]));
  await sql`INSERT INTO settings(key,value) VALUES('alerts.state', ${sql.json(openState)})`;
  const result = await checkAlerts(at("2026-12-24", "20:00"));
  // 12-20..12-22 closed more than 48 hours ago with nothing judged: closed quietly, not reported missing again.
  for (const date of ["2026-12-20", "2026-12-21", "2026-12-22"]) {
    assert.ok(!result.open.includes(key(date)), `${date} historical empty window is closed`);
    assert.ok(!result.sent.some(k => k.startsWith(key(date))), `${date} is not reported again`);
  }
  // 12-23 closed only 36 hours ago, and today's window is recent too: both still alert and stay open.
  for (const date of ["2026-12-23", "2026-12-24"]) {
    assert.ok(result.open.includes(key(date)), `${date} recent window stays open`);
    assert.ok(result.sent.includes(key(date)), `${date} recent window is still reported`);
  }
  const findings = await collectFindings(at("2026-12-24", "20:00"));
  assert.deepEqual(daily(findings.map(f => f.key)).sort(), [key("2026-12-23"), key("2026-12-24")]);
  const next = await checkAlerts(at("2026-12-24", "20:10"));
  for (const date of ["2026-12-20", "2026-12-21", "2026-12-22"]) {
    assert.ok(!next.open.includes(key(date)), `${date} stays closed on later checks`);
    assert.ok(!next.sent.some(k => k.startsWith(key(date))), `${date} is not reported again on later checks`);
  }
});

test("a historical window with entries but zero judged reports is still reported missing", async () => {
  await entry("2026-10-01", null); // selected entry with no score: entries > 0, judged reports 0
  const state = {
    [key("2026-10-01")]: {
      title: "2026-10-01 的日报还没生成",
      since: new Date(at("2026-10-01", "10:30")).toISOString(),
      sentAt: new Date(at("2026-10-01", "10:30")).toISOString(),
    },
  };
  await sql`INSERT INTO settings(key,value) VALUES('alerts.state', ${sql.json(state)})`;
  const now = at("2026-10-07");
  const findings = await collectFindings(now);
  assert.ok(daily(findings.map(f => f.key)).includes(key("2026-10-01")), "entries > 0 is not an empty window");
  const result = await checkAlerts(now);
  assert.ok(result.open.includes(key("2026-10-01")), "existing alert stays open");
  assert.ok(result.sent.includes(key("2026-10-01")), "missing edition is reported again");
});
