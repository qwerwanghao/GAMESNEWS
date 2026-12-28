// Admin SEO & analytics overview plus manual IndexNow / Baidu push triggers.
// Never exposes verification codes, analytics tokens, or push keys/tokens.
import type { AdminSeoJobRun, AdminSeoOverview, AdminSeoTriggerResult, BeforeJson } from "@gamesnews/contracts/admin";
import { SITE } from "@gamesnews/site";
import { audit } from "../audit.ts";
import { config } from "../config.ts";
import { sql } from "../db.ts";
import { submitBaiduPush } from "../operations/baidu-push.ts";
import { submitIndexNow } from "../operations/indexnow.ts";
import { loadDiscoveryEntries, MAX_SITEMAP_URLS, sectionOf } from "../publication/sitemap.ts";

interface IndexNowState {
  fingerprints?: Record<string, string>;
  acceptedAt?: string;
}

interface BaiduPushState {
  known?: string[];
  day?: string;
  remain?: number | null;
}

interface JobRunRow {
  job: string;
  status: string;
  started_at: Date;
  finished_at: Date | null;
  detail: Record<string, unknown> | null;
  error: string | null;
}

function verificationSource(metaName: string, envValue: string | null): "env" | "site" | null {
  if (Object.hasOwn(SITE.siteVerification, metaName) && SITE.siteVerification[metaName]?.trim()) return "site";
  if (envValue) return "env";
  return null;
}

function formatRunDetail(row: JobRunRow): string | null {
  if (row.error) return row.error.slice(0, 300);
  if (!row.detail || typeof row.detail !== "object" || Array.isArray(row.detail)) return null;
  const { owner: _owner, ...rest } = row.detail;
  if (!Object.keys(rest).length) return null;
  return JSON.stringify(rest).slice(0, 300);
}

function toJobRun(row: JobRunRow | undefined): BeforeJson<AdminSeoJobRun> | null {
  if (!row) return null;
  return {
    status: row.status,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    detail: formatRunDetail(row),
  };
}

export async function seoOverview(now = new Date()): Promise<BeforeJson<AdminSeoOverview>> {
  const [settingsRows, jobRows, entries] = await Promise.all([
    sql<{ key: string; value: unknown }[]>`
      SELECT key, value FROM settings WHERE key IN ('indexnow.watermark', 'baidu-push.state')`,
    sql<JobRunRow[]>`
      SELECT DISTINCT ON (job) job, status, started_at, finished_at, detail, error
      FROM job_runs
      WHERE job IN ('seo.indexnow', 'seo.baidu-push')
      ORDER BY job, started_at DESC, id DESC`,
    loadDiscoveryEntries(now, { urls: MAX_SITEMAP_URLS }),
  ]);

  const settings = new Map(settingsRows.map((row) => [row.key, row.value]));
  const indexNowState = settings.get("indexnow.watermark") as IndexNowState | undefined;
  const baiduState = settings.get("baidu-push.state") as BaiduPushState | undefined;
  const latestRun = new Map(jobRows.map((row) => [row.job, row]));

  const baiduSource = verificationSource("baidu-site-verification", config.baiduSiteVerification);
  const bingSource = verificationSource("msvalidate.01", config.bingSiteVerification);
  const googleSource = verificationSource("google-site-verification", config.googleSiteVerification);

  const sectionCounts = new Map<string, number>();
  for (const entry of entries) {
    const name = sectionOf(entry);
    sectionCounts.set(name, (sectionCounts.get(name) ?? 0) + 1);
  }
  const sections = [...sectionCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    siteUrl: config.siteUrl,
    verification: {
      baidu: baiduSource !== null,
      bing: bingSource !== null,
      google: googleSource !== null,
      sources: { baidu: baiduSource, bing: bingSource, google: googleSource },
    },
    analytics: {
      cloudflareWebAnalytics: config.cfWebAnalyticsToken !== null,
    },
    indexNow: {
      enabled: config.indexNowSubmitEnabled,
      keyConfigured: config.indexNowKey !== null,
      trackedUrls:
        indexNowState?.fingerprints && typeof indexNowState.fingerprints === "object" && !Array.isArray(indexNowState.fingerprints)
          ? Object.keys(indexNowState.fingerprints).length
          : 0,
      acceptedAt: typeof indexNowState?.acceptedAt === "string" && indexNowState.acceptedAt !== "" ? indexNowState.acceptedAt : null,
      lastRun: toJobRun(latestRun.get("seo.indexnow")),
    },
    baiduPush: {
      enabled: config.baiduPushEnabled,
      tokenConfigured: config.baiduPushToken !== null,
      localePrefix: config.baiduPushLocalePrefix,
      trailingSlash: config.baiduPushTrailingSlash,
      knownUrls: Array.isArray(baiduState?.known) ? baiduState.known.length : 0,
      day: typeof baiduState?.day === "string" && baiduState.day !== "" ? baiduState.day : null,
      remain: typeof baiduState?.remain === "number" ? baiduState.remain : null,
      lastRun: toJobRun(latestRun.get("seo.baidu-push")),
    },
    sitemap: {
      totalUrls: entries.length,
      sections,
    },
  };
}

export async function triggerIndexNow(actor: string): Promise<AdminSeoTriggerResult> {
  const result = await submitIndexNow();
  await audit(actor, "seo.indexnow", "seo:indexnow", "manual trigger", null, result);
  return result;
}

export async function triggerBaiduPush(actor: string): Promise<AdminSeoTriggerResult> {
  const result = await submitBaiduPush();
  await audit(actor, "seo.baidu-push", "seo:baidu-push", "manual trigger", null, result);
  return result;
}
