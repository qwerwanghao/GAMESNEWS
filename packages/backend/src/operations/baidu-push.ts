// Baidu's push interface (搜索资源平台 · 普通收录 · API提交) takes newly published links only: resubmitting
// known ones spends the daily quota, and Baidu lowers the quota or withdraws the interface for it. So the
// first run records the discovery inventory as it is (those pages reach Baidu through the sitemap) and later
// runs submit URLs that joined it since, each once. A request over the remaining quota is refused and voids
// the rest of the day, so a request never asks for more than Baidu's previous reply said is left; the first
// request of a Beijing day carries one URL to learn that number.
import { beijingDate } from "@gamesnews/contracts/time";
import { config } from "../config.ts";
import { sql } from "../db.ts";
import { siteUrl } from "../publication/links.ts";
import { loadDiscoveryEntries } from "../publication/sitemap.ts";

const ENDPOINT = "http://data.zz.baidu.com/urls";
const MAX_URLS = 2000;
const KEY = "baidu-push.state";
/** `known`: inventory paths that are not new to Baidu; `remain`: what Baidu's last reply on `day` left, if known. */
type State = { known: string[]; day: string; remain: number | null };
type Entry = Awaited<ReturnType<typeof loadDiscoveryEntries>>[number];

// A new site's quota is a handful of URLs a day: a report issue or a story stands for a whole day's or a
// whole event's coverage, so they go before single articles; within each, newer first. Topics answer
// searches for months and come a few a week, so they go right after reports instead of waiting behind
// each day's news for good. Stories carry no date in the full inventory, which lists them newest first;
// the sort is stable and keeps that order.
const RANK: [RegExp, number][] = [
  [/^\/(daily|weekly|monthly)\//, 0],
  [/^\/topics\//, 1],
  [/^\/story\//, 2],
  [/^\/items\//, 3],
];
const rank = (loc: string) => RANK.find(([pattern]) => pattern.test(loc))?.[1] ?? 4;
const time = (e: Entry) => e.newsAt?.getTime() ?? e.lastmod?.getTime() ?? 0;

/**
 * Formats an inventory path for Baidu push according to static-host routing rules.
 * When `localePrefix` is configured (e.g. "/zh" on GitHub Pages), routes not exported under
 * that locale prefix (topic pagination, original article views, files with extensions) return null.
 */
export function baiduPushPath(
  loc: string,
  opts: { localePrefix?: string; trailingSlash?: boolean } = {},
): string | null {
  const normalized = loc.startsWith("/") ? loc : `/${loc}`;
  const hasFileExt = /\/[^/]+\.[a-z0-9]{1,8}$/i.test(normalized);
  const rawPrefix = (opts.localePrefix ?? "").trim().replace(/^\/+|\/+$/g, "");
  const localePrefix = rawPrefix ? `/${rawPrefix}` : "";
  let out = normalized;
  if (localePrefix) {
    if (hasFileExt || /^\/topics\/[^/]+\/page\/\d+\/?$/.test(out) || /^\/items\/[^/]+\/original\/?$/.test(out)) {
      return null;
    }
    if (out === "/") {
      out = localePrefix;
    } else if (out !== localePrefix && !out.startsWith(`${localePrefix}/`)) {
      out = `${localePrefix}${out}`;
    }
  }
  if (opts.trailingSlash && !hasFileExt && !out.endsWith("/")) {
    out += "/";
  }
  return out;
}

export async function submitBaiduPush(now = new Date()) {
  const [row] = await sql<{ value: State }[]>`SELECT value FROM settings WHERE key = ${KEY}`;
  const formatOpts = { localePrefix: config.baiduPushLocalePrefix, trailingSlash: config.baiduPushTrailingSlash };
  const entries = (await loadDiscoveryEntries(now)).flatMap((e) => {
    const pushPath = baiduPushPath(e.loc, formatOpts);
    return pushPath === null ? [] : [{ ...e, pushPath }];
  });
  if (!row) {
    await save({ known: entries.map((e) => e.pushPath), day: "", remain: null });
    return { status: "baseline" as const, urls: 0, more: false };
  }
  const known = new Set(row.value.known);
  const fresh = entries.filter((e) => !known.has(e.pushPath))
    .sort((a, b) => rank(a.loc) - rank(b.loc) || time(b) - time(a));
  if (!fresh.length) return { status: "empty" as const, urls: 0, more: false };
  const token = config.baiduPushToken;
  if (!config.baiduPushEnabled || !token) return { status: "disabled" as const, urls: 0, more: true };

  const today = beijingDate(now);
  let remain = row.value.day === today ? row.value.remain : null;
  // Paths that left the inventory are dropped, so the list stays as long as the inventory; one that comes
  // back later (a page withdrawn and restored) is new to Baidu again. Progress is saved after every reply,
  // so a failure further on cannot make a retry submit what Baidu already accepted.
  const current = new Set(entries.map((e) => e.pushPath));
  const kept = [...known].filter((loc) => current.has(loc));
  const accepted: string[] = [];
  const progress = () => save({ known: [...kept, ...accepted], day: today, remain });
  while (accepted.length < fresh.length && remain !== 0) {
    const batch = fresh.slice(accepted.length, accepted.length + (remain === null ? 1 : Math.min(remain, MAX_URLS)));
    // The address as the platform shows it: site is the verified origin, unencoded.
    const res = await fetch(`${ENDPOINT}?site=${config.siteUrl}&token=${encodeURIComponent(token)}`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: batch.map((e) => siteUrl(e.pushPath)).join("\n"),
      signal: AbortSignal.timeout(30_000),
    });
    const reply = await res.json().catch(() => null) as { remain?: number; message?: string } | null;
    if (res.ok && typeof reply?.remain === "number") {
      accepted.push(...batch.map((e) => e.pushPath));
      remain = reply.remain;
      await progress();
    } else if (res.status === 400 && reply?.message === "over quota") {
      remain = 0;
      await progress();
    } else {
      // A revoked token, a site that lost its verification or Baidu being down fails the run, and a day of
      // failures becomes a follow-up (operations/alerts.ts); nothing of this request is counted as sent.
      throw new Error(`Baidu push failed: ${res.status} ${reply?.message ?? ""}`);
    }
  }
  return { status: accepted.length ? "sent" as const : "quota" as const, urls: accepted.length, more: fresh.length > accepted.length, sample: accepted.slice(0, 3) };
}

async function save(state: State) {
  await sql`INSERT INTO settings (key, value, updated_by) VALUES (${KEY}, ${sql.json(state)}, 'worker')
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
}
