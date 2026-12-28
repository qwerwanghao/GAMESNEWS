// Runtime configuration. Secrets are loaded per group (models, collectors, integrations, auth)
// from dotenv files, and only by the backend processes that need them.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { DEPLOYMENT, SITE } from "@gamesnews/site";

export const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");

const env = process.env;

function str(name: string, fallback?: string): string {
  const value = env[name];
  if (value !== undefined && value !== "") return value;
  if (fallback !== undefined) return fallback;
  throw new Error(`Missing required environment variable ${name}`);
}

function int(name: string, fallback: number): number {
  const value = env[name];
  if (value === undefined || value === "") return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) throw new Error(`Environment variable ${name} must be an integer`);
  return parsed;
}

/** On only when set to true, like every switch read straight from the environment. */
function bool(name: string, fallback: boolean): boolean {
  const value = env[name];
  if (value === undefined || value === "") return fallback;
  return value === "true";
}

function timestamp(name: string): Date | null {
  const value = env[name];
  if (value === undefined || value === "") return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new Error(`Environment variable ${name} must be an ISO 8601 timestamp`);
  return new Date(parsed);
}

function pathPrefix(raw: string | undefined): string {
  const cleaned = (raw ?? "").trim().replace(/^\/+|\/+$/g, "");
  return cleaned ? `/${cleaned}` : "";
}

const HEX_TOKEN_32 = /^[0-9a-f]{32}$/i;

function hexToken32(name: string): string | null {
  const value = env[name]?.trim() ?? "";
  if (value === "") return null;
  if (!HEX_TOKEN_32.test(value)) {
    throw new Error(`Environment variable ${name} must be 32 hexadecimal characters`);
  }
  return value;
}

const productionNode = env.NODE_ENV === "production";

/** GAMESNEWS_CREDENTIALS_DIR, else the site's own default (relative to the repository). */
const credentialsDir = env.GAMESNEWS_CREDENTIALS_DIR || DEPLOYMENT.credentialsDir;

export const config = {
  databaseUrl: str("DATABASE_URL", "postgres://127.0.0.1:5432/gamesnews"),
  backupDatabaseUrl: env.BACKUP_DATABASE_URL || null,
  apiPort: int("API_PORT", 3001),
  // Every generated absolute link uses this address, whatever Host a request arrives with.
  siteUrl: str("SITE_URL", SITE.defaultUrl).replace(/\/+$/, ""),
  egressProxyUrl: env.EGRESS_PROXY_URL || null,
  allowPrivateNetworkFetch: bool("ALLOW_PRIVATE_NETWORK_FETCH", false),
  /** Whole host names of self-hosted feed services on private addresses; only listing fetches use them. */
  privateFeedHosts: (env.PRIVATE_FEED_HOSTS || "").split(",").map((v) => v.trim().toLowerCase()).filter(Boolean),
  feishuContentPushEnabled: bool("FEISHU_CONTENT_PUSH_ENABLED", false),
  dingtalkContentPushEnabled: bool("DINGTALK_CONTENT_PUSH_ENABLED", false),
  indexNowSubmitEnabled: bool("INDEXNOW_SUBMIT_ENABLED", false),
  /** IndexNow key (32 hex characters); without one nothing is submitted and no key file is served. */
  indexNowKey: /^[0-9a-f]{32}$/.test(env.INDEXNOW_KEY ?? "") ? env.INDEXNOW_KEY! : null,
  baiduPushEnabled: bool("BAIDU_PUSH_ENABLED", false),
  /** The token in Baidu's push address (搜索资源平台 · 普通收录 · API提交) for SITE_URL; a secret. */
  baiduPushToken: env.BAIDU_PUSH_TOKEN || null,
  /** Optional locale path prefix for Baidu push (e.g. "/zh" for GitHub Pages Chinese canonical pages). */
  baiduPushLocalePrefix: pathPrefix(env.BAIDU_PUSH_LOCALE_PREFIX),
  /** Append trailing slashes to extensionless Baidu push URLs (avoids 301 redirects on GitHub Pages). */
  baiduPushTrailingSlash: bool("BAIDU_PUSH_TRAILING_SLASH", false),
  baiduSiteVerification: env.BAIDU_SITE_VERIFICATION?.trim() || null,
  bingSiteVerification: env.BING_SITE_VERIFICATION?.trim() || null,
  googleSiteVerification: env.GOOGLE_SITE_VERIFICATION?.trim() || null,
  /** Cloudflare Web Analytics site token (32 hex chars); injected into public reader HTML only. */
  cfWebAnalyticsToken: hexToken32("CF_WEB_ANALYTICS_TOKEN"),
  /** Optional directory of per-group dotenv files (models.env, collectors.env, …); normally everything is in .env. */
  credentialsDir: credentialsDir ? path.resolve(REPO_ROOT, credentialsDir) : null,
  dataDir: str("GAMESNEWS_DATA_DIR", path.join(REPO_ROOT, ".data")),
  // Name of this deployment in alerts ("production" sends them without a prefix).
  environmentName: str("GAMESNEWS_ENVIRONMENT", productionNode ? "production" : "development"),
  // External-action valve: off unless the environment turns it on, like COLLECT_ENABLED (read by the
  // worker).
  modelCallsEnabled: bool("MODEL_CALLS_ENABLED", false),
  /** Articles stored before this instant are frozen: source revisions are ignored and processing skips them. Unset = off. */
  get freezeArticlesBefore(): Date | null {
    return timestamp("FREEZE_ARTICLES_BEFORE");
  },
  articleAnalysisConcurrency: Math.max(1, int("ARTICLE_ANALYSIS_CONCURRENCY", 6)),
  devAdmin: env.DEV_AUTH_ROLE === "admin" ? { displayName: env.DEV_AUTH_DISPLAY_NAME || "Dev Admin" } : null,
  /** The admin password (at least 12 characters). Feishu sign-in below is optional. */
  adminPassword: env.ADMIN_PASSWORD || null,
  adminUnionIds: (env.ADMIN_FEISHU_UNION_IDS || "").split(",").map((v) => v.trim()).filter(Boolean),
  adminEmails: (env.ADMIN_EMAILS || "").split(",").map((v) => v.trim().toLowerCase()).filter(Boolean),
};

/** Whether the article was stored before FREEZE_ARTICLES_BEFORE (unset means frozen is off). */
export function isFrozenArticle(createdAt: Date | string | null | undefined): boolean {
  const cutoff = config.freezeArticlesBefore;
  if (!cutoff || createdAt === null || createdAt === undefined) return false;
  const at = createdAt instanceof Date ? createdAt.getTime() : Date.parse(createdAt);
  return Number.isFinite(at) && at < cutoff.getTime();
}

export function isProduction(): boolean {
  return productionNode || config.environmentName === "production";
}

export type CredentialGroup = "models" | "collectors" | "integrations" | "auth";

const groupCache = new Map<CredentialGroup, Record<string, string>>();

/** The file a group is kept in, under GAMESNEWS_CREDENTIALS_DIR: the site's name for it, else <group>.env. */
function groupFile(group: CredentialGroup): string {
  return DEPLOYMENT.credentialFiles[group] ?? `${group}.env`;
}

/**
 * Loads one credential group from an optional dotenv file (GAMESNEWS_CREDENTIALS_DIR/<group>.env). Values
 * in the environment always win; a normal deployment only uses environment variables (.env).
 */
export function credentials(group: CredentialGroup): Record<string, string> {
  const cached = groupCache.get(group);
  if (cached) return cached;
  const file = config.credentialsDir ? path.join(config.credentialsDir, groupFile(group)) : null;
  const parsed: Record<string, string> = file && existsSync(file) ? (parseEnv(readFileSync(file, "utf8")) as Record<string, string>) : {};
  const merged: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) merged[key] = env[key] ?? value;
  groupCache.set(group, merged);
  return merged;
}

export function credential(group: CredentialGroup, name: string): string | null {
  const value = env[name] ?? credentials(group)[name];
  return value && value.trim() !== "" ? value : null;
}

const PLACEHOLDER = /^(changeme|placeholder|dummy|test|xxx+|your[-_ ].*|<.*>)$/i;

/** Production refuses to start with missing or placeholder critical secrets, or dev-login bypasses. */
export function assertProductionSecrets(names: ReadonlyArray<readonly [CredentialGroup, string]>): void {
  if (!isProduction()) return;
  const problems: string[] = [];
  for (const [group, name] of names) {
    const value = credential(group, name);
    if (!value || PLACEHOLDER.test(value) || value.length < 24) problems.push(name);
  }
  for (const key of Object.keys(env)) if (key.startsWith("DEV_AUTH_")) problems.push(`${key} (dev login bypass)`);
  if (config.allowPrivateNetworkFetch) problems.push("ALLOW_PRIVATE_NETWORK_FETCH");
  if (problems.length > 0) throw new Error(`Refusing to start in production: ${problems.join(", ")}`);
}

export type HarnessBatchMode = "off" | "idle" | "twice";

export interface HarnessBatchConfig {
  mode: HarnessBatchMode;
  limit: number;
  budgetRaw: number;
  budgetCny: number;
  rescoreBand: number;
}

export type HarnessBatchConfigResult =
  | { ok: true; config: HarnessBatchConfig }
  | { ok: false; rawMode: string; errors: string[] };

const HARNESS_MODES = new Set<HarnessBatchMode>(["off", "idle", "twice"]);
const INT_PATTERN = /^\d+$/;
const DECIMAL_PATTERN = /^(?:\d+(?:\.\d+)?|\.\d+)$/;

/**
 * Strict parser for worker-only harness batch environment variables.
 * Never swallows "0" via `||` and never silently falls back to defaults on invalid non-empty values.
 */
export function parseHarnessBatchConfig(env: NodeJS.ProcessEnv = process.env): HarnessBatchConfigResult {
  const errors: string[] = [];
  const rawMode = env.HARNESS_BATCH_MODE !== undefined ? env.HARNESS_BATCH_MODE.trim() : "";
  let mode: HarnessBatchMode = "off";
  if (rawMode !== "") {
    if (HARNESS_MODES.has(rawMode as HarnessBatchMode)) mode = rawMode as HarnessBatchMode;
    else errors.push(`HARNESS_BATCH_MODE 必须是 off / idle / twice（当前 "${rawMode}"）`);
  }

  const rawLimit = env.HARNESS_BATCH_LIMIT !== undefined ? env.HARNESS_BATCH_LIMIT.trim() : "";
  let limit = 30;
  if (rawLimit !== "") {
    const parsed = INT_PATTERN.test(rawLimit) ? Number(rawLimit) : Number.NaN;
    if (Number.isSafeInteger(parsed) && parsed >= 1) limit = parsed;
    else errors.push(`HARNESS_BATCH_LIMIT 必须是正整数（当前 "${rawLimit}"）`);
  }

  const rawBudgetRaw = env.HARNESS_BUDGET_RAW !== undefined ? env.HARNESS_BUDGET_RAW.trim() : "";
  let budgetRaw = 3500000;
  if (rawBudgetRaw !== "") {
    const parsed = INT_PATTERN.test(rawBudgetRaw) ? Number(rawBudgetRaw) : Number.NaN;
    if (Number.isSafeInteger(parsed) && parsed >= 1) budgetRaw = parsed;
    else errors.push(`HARNESS_BUDGET_RAW 必须是正整数（当前 "${rawBudgetRaw}"）`);
  }

  const rawBudgetCny = env.HARNESS_BUDGET_CNY !== undefined ? env.HARNESS_BUDGET_CNY.trim() : "";
  let budgetCny = 5;
  if (rawBudgetCny !== "") {
    const parsed = DECIMAL_PATTERN.test(rawBudgetCny) ? Number(rawBudgetCny) : Number.NaN;
    if (Number.isFinite(parsed) && parsed > 0) budgetCny = parsed;
    else errors.push(`HARNESS_BUDGET_CNY 必须是正数（当前 "${rawBudgetCny}"）`);
  }

  const rawRescoreBand = env.HARNESS_RESCORE_BAND !== undefined ? env.HARNESS_RESCORE_BAND.trim() : "";
  let rescoreBand = 4;
  if (rawRescoreBand !== "") {
    const parsed = INT_PATTERN.test(rawRescoreBand) ? Number(rawRescoreBand) : Number.NaN;
    if (Number.isSafeInteger(parsed) && parsed >= 0) rescoreBand = parsed;
    else errors.push(`HARNESS_RESCORE_BAND 必须是非负整数（当前 "${rawRescoreBand}"）`);
  }

  if (errors.length > 0) return { ok: false, rawMode: rawMode || "off", errors };
  return { ok: true, config: { mode, limit, budgetRaw, budgetCny, rescoreBand } };
}

export const DEFAULT_HARNESS_GROUP_RECALL_MIN = 0.30;

/**
 * Parses HARNESS_GROUP_RECALL_MIN as a finite decimal in [0, 1], defaulting to 0.30 when unset/empty.
 * Throws a clear error on invalid non-empty values so misconfiguration never widens recall silently.
 */
export function parseHarnessGroupRecallMin(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.HARNESS_GROUP_RECALL_MIN !== undefined ? env.HARNESS_GROUP_RECALL_MIN.trim() : "";
  if (raw === "") return DEFAULT_HARNESS_GROUP_RECALL_MIN;
  const parsed = DECIMAL_PATTERN.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    throw new Error(`HARNESS_GROUP_RECALL_MIN 必须是 0 到 1 之间的有限小数（当前 "${raw}"）`);
  }
  return parsed;
}
