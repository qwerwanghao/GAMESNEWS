// Admin SEO overview never leaks tokens/verification codes, and manual triggers call the push
// handlers and write audit_log entries.
import "./setup.ts";
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { closeDb, sql } from "@gamesnews/backend/db";
import { config } from "@gamesnews/backend/config";
import { installModules, type SitemapEntry } from "@gamesnews/backend/modules";
import { seoOverview, triggerBaiduPush, triggerIndexNow } from "@gamesnews/backend/admin/seo";
import { submitBaiduPush } from "@gamesnews/backend/operations/baidu-push";

const originalFetch = globalThis.fetch;
const savedConfig = {
  baiduSiteVerification: config.baiduSiteVerification,
  bingSiteVerification: config.bingSiteVerification,
  googleSiteVerification: config.googleSiteVerification,
  cfWebAnalyticsToken: config.cfWebAnalyticsToken,
  indexNowSubmitEnabled: config.indexNowSubmitEnabled,
  indexNowKey: config.indexNowKey,
  baiduPushEnabled: config.baiduPushEnabled,
  baiduPushToken: config.baiduPushToken,
  baiduPushLocalePrefix: config.baiduPushLocalePrefix,
  baiduPushTrailingSlash: config.baiduPushTrailingSlash,
};

const FAKE_BAIDU_VERIFY = "codeva-secret-baidu-verify-999";
const FAKE_BING_VERIFY = "bing-secret-verify-888";
const FAKE_GOOGLE_VERIFY = "google-secret-verify-777";
const FAKE_CF_TOKEN = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
const FAKE_INDEXNOW_KEY = "0123456789abcdef0123456789abcdef";
const FAKE_BAIDU_TOKEN = "baidu-push-secret-token-xyz";

after(closeDb);
afterEach(async () => {
  globalThis.fetch = originalFetch;
  Object.assign(config, savedConfig);
  installModules([]);
  await sql`DELETE FROM settings WHERE key IN ('indexnow.watermark', 'baidu-push.state')`;
  await sql`DELETE FROM job_runs WHERE job IN ('seo.indexnow', 'seo.baidu-push')`;
  await sql`DELETE FROM audit_log WHERE subject IN ('seo:indexnow', 'seo:baidu-push')`;
});

test("seoOverview reports accurate state and sitemap counts without leaking any secret or verification value", async () => {
  config.baiduSiteVerification = FAKE_BAIDU_VERIFY;
  config.bingSiteVerification = FAKE_BING_VERIFY;
  config.googleSiteVerification = FAKE_GOOGLE_VERIFY;
  config.cfWebAnalyticsToken = FAKE_CF_TOKEN;
  config.indexNowSubmitEnabled = true;
  config.indexNowKey = FAKE_INDEXNOW_KEY;
  config.baiduPushEnabled = true;
  config.baiduPushToken = FAKE_BAIDU_TOKEN;
  config.baiduPushLocalePrefix = "/zh";
  config.baiduPushTrailingSlash = true;

  await sql`INSERT INTO settings (key, value, updated_by) VALUES
    ('indexnow.watermark', ${sql.json({ fingerprints: { "/": "h1", "/all": "h2" }, acceptedAt: "2026-10-09T02:00:00.000Z" })}, 'test'),
    ('baidu-push.state', ${sql.json({ known: ["/", "/all", "/topics"], day: "2026-10-09", remain: 7 })}, 'test')`;
  await sql`INSERT INTO job_runs (job, status, started_at, finished_at, detail) VALUES
    ('seo.indexnow', 'ok', '2026-10-09T02:50:00Z', '2026-10-09T02:50:02Z', ${sql.json({ owner: "worker-1", status: "sent", urls: 2 })}),
    ('seo.baidu-push', 'failed', '2026-10-09T02:55:00Z', '2026-10-09T02:55:01Z', ${sql.json({ owner: "worker-1" })})`;
  await sql`UPDATE job_runs SET error = 'Baidu push failed: 401 token is not valid' WHERE job = 'seo.baidu-push'`;

  installModules([
    { name: "extra", sitemap: { section: "custom", entries: async (): Promise<SitemapEntry[]> => [{ loc: "/custom/one" }, { loc: "/custom/two" }] } },
  ]);

  const overview = await seoOverview(new Date("2026-10-09T03:00:00Z"));
  assert.equal(overview.siteUrl, config.siteUrl);
  assert.equal(overview.verification.baidu, true);
  assert.equal(overview.verification.bing, true);
  assert.equal(overview.verification.google, true);
  assert.equal(overview.verification.sources.baidu, "site");
  assert.equal(overview.verification.sources.bing, "env");
  assert.equal(overview.verification.sources.google, "env");
  assert.equal(overview.analytics.cloudflareWebAnalytics, true);
  assert.equal(overview.indexNow.enabled, true);
  assert.equal(overview.indexNow.keyConfigured, true);
  assert.equal(overview.indexNow.trackedUrls, 2);
  assert.equal(overview.indexNow.acceptedAt, "2026-10-09T02:00:00.000Z");
  assert.equal(overview.indexNow.lastRun?.status, "ok");
  assert.match(overview.indexNow.lastRun?.detail ?? "", /"urls":2/);
  assert.doesNotMatch(overview.indexNow.lastRun?.detail ?? "", /worker-1/);
  assert.equal(overview.baiduPush.enabled, true);
  assert.equal(overview.baiduPush.tokenConfigured, true);
  assert.equal(overview.baiduPush.localePrefix, "/zh");
  assert.equal(overview.baiduPush.trailingSlash, true);
  assert.equal(overview.baiduPush.knownUrls, 3);
  assert.equal(overview.baiduPush.day, "2026-10-09");
  assert.equal(overview.baiduPush.remain, 7);
  assert.equal(overview.baiduPush.lastRun?.status, "failed");
  assert.match(overview.baiduPush.lastRun?.detail ?? "", /401 token is not valid/);

  const customSection = overview.sitemap.sections.find((s) => s.name === "custom");
  assert.equal(customSection?.count, 2);
  assert.equal(overview.sitemap.totalUrls, overview.sitemap.sections.reduce((sum, s) => sum + s.count, 0));

  const serialized = JSON.stringify(overview);
  for (const secret of [FAKE_BAIDU_VERIFY, FAKE_BING_VERIFY, FAKE_GOOGLE_VERIFY, FAKE_CF_TOKEN, FAKE_INDEXNOW_KEY, FAKE_BAIDU_TOKEN]) {
    assert.equal(serialized.includes(secret), false, `overview leaked secret ${secret}`);
  }
});

test("triggerIndexNow submits changes and records an audit_log entry without exposing the key", async () => {
  config.indexNowSubmitEnabled = true;
  config.indexNowKey = FAKE_INDEXNOW_KEY;
  installModules([
    { name: "seo-test", sitemap: { entries: async (): Promise<SitemapEntry[]> => [{ loc: "/seo-idx-page" }] } },
  ]);
  const calls: Array<{ url: string; body: string }> = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: String(init?.body ?? "") });
    return new Response("", { status: 200 });
  };

  const result = await triggerIndexNow("admin:tester");
  assert.equal(result.status, "sent");
  assert.equal(result.httpStatus, 200);
  assert.ok(result.urls >= 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "https://api.indexnow.org/indexnow");

  const [row] = await sql<{ actor: string; action: string; subject: string; reason: string; after: Record<string, unknown> }[]>`
    SELECT actor, action, subject, reason, after FROM audit_log WHERE subject = 'seo:indexnow' ORDER BY id DESC LIMIT 1`;
  assert.ok(row);
  assert.equal(row.actor, "admin:tester");
  assert.equal(row.action, "seo.indexnow");
  assert.equal(row.reason, "manual trigger");
  assert.equal(row.after.status, "sent");
  assert.equal(JSON.stringify(row.after).includes(FAKE_INDEXNOW_KEY), false);
});

test("triggerBaiduPush submits new URLs and records an audit_log entry without exposing the token", async () => {
  config.baiduPushEnabled = true;
  config.baiduPushToken = FAKE_BAIDU_TOKEN;
  let paths: string[] = [];
  installModules([
    { name: "seo-test", sitemap: { entries: async (): Promise<SitemapEntry[]> => paths.map((loc) => ({ loc })) } },
  ]);
  await submitBaiduPush(new Date("2026-10-09T02:00:00Z"));
  paths = ["/seo-baidu-new"];

  const submitted: string[] = [];
  globalThis.fetch = async (url, init) => {
    assert.match(String(url), /^http:\/\/data\.zz\.baidu\.com\/urls\?/);
    submitted.push(...String(init?.body ?? "").split("\n").filter(Boolean));
    return Response.json({ success: 1, remain: 9 });
  };

  const result = await triggerBaiduPush("admin:tester");
  assert.equal(result.status, "sent");
  assert.equal(result.urls, 1);
  assert.equal(result.more, false);
  assert.deepEqual(submitted, [`${config.siteUrl}/seo-baidu-new`]);

  const [row] = await sql<{ actor: string; action: string; subject: string; reason: string; after: Record<string, unknown> }[]>`
    SELECT actor, action, subject, reason, after FROM audit_log WHERE subject = 'seo:baidu-push' ORDER BY id DESC LIMIT 1`;
  assert.ok(row);
  assert.equal(row.actor, "admin:tester");
  assert.equal(row.action, "seo.baidu-push");
  assert.equal(row.reason, "manual trigger");
  assert.equal(row.after.status, "sent");
  assert.equal(JSON.stringify(row.after).includes(FAKE_BAIDU_TOKEN), false);
});
