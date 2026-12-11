// Public pool (/all) with numeric pages, and search in its two orderings.
import type { GroupInfo, PoolResponse, TimelineFilters } from "@gamesnews/contracts/site";
import { beijingDate, beijingMidnight } from "@gamesnews/contracts/time";
import { one, sql, withCustomPlans, type Db } from "../db.ts";
import { cachedByKey, sharedSearch } from "../lib/cache.ts";
import {
  categoryCondition, channelCondition, FULL_BODY_CONDITION, ITEM_COLUMNS, ITEM_FROM, seatHolders, sectionCondition, tagCondition, toFeedItemSummary,
  type ItemRow,
} from "./items.ts";
import { isIndependentSelectedSource } from "./rules.ts";
import { browsedCondition, evidenceCondition, foldableSelectionCondition, listedCondition, ownFactEvidenceCondition } from "./scope.ts";
import { TOPICS } from "./topics.ts";

export const POOL_PAGE_SIZE = 40;
export const POOL_MAX_PAGES = 50;

export class SearchBusyError extends Error {
  readonly retryAfter: number;
  constructor(retryAfter: number) {
    super("search capacity exhausted");
    this.retryAfter = retryAfter;
  }
}

// Search capacity guard: bounded concurrency with a short queue. Overflow answers 503 + Retry-After
// instead of letting machine traffic drag list browsing down.
const MAX_CONCURRENT_SEARCHES = 4;
const MAX_QUEUED_SEARCHES = 8;
let running = 0;
const waiters: Array<() => void> = [];

export async function withSearchCapacity<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT_SEARCHES) {
    if (waiters.length >= MAX_QUEUED_SEARCHES) throw new SearchBusyError(5);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = waiters.indexOf(go);
        if (i >= 0) waiters.splice(i, 1);
        reject(new SearchBusyError(5));
      }, 3000);
      const go = () => {
        clearTimeout(timer);
        resolve();
      };
      waiters.push(go);
    });
  }
  running += 1;
  try {
    return await withCustomPlans(fn);
  } finally {
    running -= 1;
    waiters.shift()?.();
  }
}

/** Search terms: whitespace separated, lower-cased, LIKE metacharacters escaped. */
export function searchTerms(q: string): string[] {
  return q
    .toLowerCase()
    // "多模态RAG" means 多模态 and rag: split where Han meets a Latin word. Digits alone stay attached,
    // so "10月" is still one term rather than 10 and 月.
    .replace(/(\p{Script=Han})(?=[a-z])/gu, "$1 ")
    .replace(/([a-z][a-z0-9]*)(?=\p{Script=Han})/gu, "$1 ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 6)
    .map((t) => t.replace(/[\\%_]/g, (m) => `\\${m}`));
}

/** Default search: subject, title or summary match (search_text), newest first. */
export function directMatchCondition(terms: string[]) {
  if (terms.length === 0) return sql``;
  return terms.reduce((acc, t) => sql`${acc} AND p.search_text LIKE ${"%" + t + "%"}`, sql``);
}

const normalizeAlias = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * The company a whole query names: a company topic's slug, full name,
 * each part of "OpenAI / ChatGPT" and its other names. Then the search also takes the articles about
 * that company (their subject tag), so "claude" finds Anthropic's news that never writes the word.
 * Only the whole query counts: "deepseek v4" stays a text search, not all of DeepSeek.
 */
function queryEntityTag(q: string): string | null {
  const want = normalizeAlias(q);
  if (!want) return null;
  const topic = TOPICS.find((t) => t.entityId && t.aliases.some((a) => normalizeAlias(a) === want));
  return topic ? `entity:${topic.entityId}` : null;
}

/**
 * The public APIs' q (v1 and MCP): every term matches the subject, title or summary, or the start of a
 * body whose full text may be shown, as the API documents it ("title / Chinese title / Chinese summary
 * / body"). Results stay in time order.
 */
/** A plain Latin or digit term must start a word in the body: "rag" is not inside "storage". */
function bodyMatch(t: string) {
  const like = sql`ps.body LIKE ${"%" + t + "%"}`;
  return /^[a-z0-9]+$/.test(t) ? sql`${like} AND ps.body ~ ${"(^|[^a-z0-9])" + t}` : like;
}

export function publicMatchCondition(terms: string[]) {
  if (terms.length === 0) return sql``;
  // Keep the body lookup correlated to the time-ordered candidates. Without OFFSET 0, PostgreSQL
  // may hash every matching body in pool_search before serving even the first 40 recent items.
  return terms.reduce(
    (acc, t) => sql`${acc} AND (p.search_text LIKE ${"%" + t + "%"} OR (${FULL_BODY_CONDITION} AND EXISTS (
      SELECT 1 FROM pool_search ps WHERE ps.article_id = p.article_id AND ${bodyMatch(t)} OFFSET 0)))`,
    sql``,
  );
}

/** Ordinary reports fold by fact in 全部动态; independent-source and factless rows keep their own slot. */
const foldKey = () => sql`CASE WHEN p.fact_id IS NOT NULL AND ${ownFactEvidenceCondition()} AND ${foldableSelectionCondition()} THEN 'f' || p.fact_id::text ELSE 'a' || p.article_id END`;

/** Columns needed to fold by fact once and pick one representative per fact. */
const keyedCols = () => sql`p.article_id, p.timeline_at, ${foldKey()} AS gk, (p.selected AND p.seat) AS is_seat, p.selected, (s.tier = 'T1') AS is_t1, (${FULL_BODY_CONDITION}) AS is_full, coalesce(p.score, -1) AS score_ord`;
const keyedRepOrder = () => sql`gk, is_seat DESC, selected DESC, is_t1 DESC, is_full DESC, score_ord DESC, timeline_at ASC, article_id ASC`;

/** The listed items under the filters, folded by fact, up to the pages the pool offers. */
async function listedCount(f: TimelineFilters, now: Date): Promise<number> {
  return Number(one(await sql<{ n: number }[]>`
    SELECT count(*) AS n FROM (
      SELECT DISTINCT ${foldKey()} AS gk FROM publications p WHERE ${browsedCondition(now)}
        ${channelCondition(f.channel)} ${categoryCondition(f.category)} ${tagCondition(f.tag)}
        ${sectionCondition(f.section)} LIMIT ${POOL_MAX_PAGES * POOL_PAGE_SIZE}
    ) t`).n);
}

/** Without a search the total only sets the page count: it is reused for 30 seconds per filter. */
const poolTotal = cachedByKey((f: TimelineFilters) => JSON.stringify([f.channel, f.category, f.tag, f.section]), (f) => listedCount(f, new Date()), { freshMs: 30_000, maxStaleMs: 30_000, maxKeys: 200 });

export interface PoolQuery extends TimelineFilters {
  q?: string | null;
  tab?: "time" | "relevance";
  page?: number;
  now?: Date;
}

// Identical searches share their read before taking search capacity.
const searchPool = sharedSearch(
  (q: PoolQuery) => JSON.stringify([q.channel, q.category, q.tag, q.section, q.q, q.tab, q.page]),
  queryPool, (q) => !!q.q?.trim(),
);

export function loadPool(query: PoolQuery): Promise<PoolResponse> {
  return searchPool(query, query.now);
}

async function poolGroups(rows: ItemRow[], query: TimelineFilters, now: Date): Promise<Map<string, GroupInfo>> {
  const factIds = [...new Set(rows.filter((r) => r.fact_id !== null).map((r) => Number(r.fact_id)))];
  if (!factIds.length) return new Map();
  const [factRows, siblingRows] = await Promise.all([
    sql<{ id: number; public_id: string }[]>`SELECT id, public_id FROM facts WHERE id IN ${sql(factIds)}`,
    sql<{ fact_id: number; article_id: string; source_id: string }[]>`
      SELECT DISTINCT f.id AS fact_id, p.article_id, p.source_id
      FROM facts f JOIN fact_articles fa ON fa.fact_id = f.id JOIN publications p ON p.article_id = fa.article_id
      WHERE f.id IN ${sql(factIds)} AND ${evidenceCondition()} AND ${listedCondition(now)}
        ${channelCondition(query.channel)} ${categoryCondition(query.category)} ${tagCondition(query.tag)} ${sectionCondition(query.section)}`,
  ]);
  const factInfo = new Map(factRows.map((f) => [Number(f.id), f.public_id]));
  const out = new Map<string, GroupInfo>();
  for (const r of rows) {
    if (r.fact_id === null) continue;
    const factId = Number(r.fact_id);
    const reports = siblingRows.filter((s) => Number(s.fact_id) === factId);
    const self = reports.find((s) => s.article_id === r.id);
    if (!self || (r.selected && isIndependentSelectedSource(self.source_id))) continue;
    const reportCount = new Set(reports.map((s) => s.article_id)).size;
    if (reportCount <= 1) continue;
    out.set(r.id, {
      factId: factInfo.get(factId) ?? String(factId),
      additionalSourceCount: new Set(reports.filter((s) => s.source_id !== self.source_id).map((s) => s.source_id)).size,
      reportCount,
    });
  }
  return out;
}

async function queryPool(query: PoolQuery, now: Date): Promise<PoolResponse> {
  const page = Math.min(Math.max(query.page ?? 1, 1), POOL_MAX_PAGES);
  const q = query.q?.trim() || null;
  const tab = q && query.tab === "relevance" ? "relevance" : "time";
  const terms = q ? searchTerms(q) : [];
  const entityTag = q ? queryEntityTag(q) : null;
  const filters = sql`${channelCondition(query.channel)} ${categoryCondition(query.category)} ${tagCondition(query.tag)} ${sectionCondition(query.section)}`;
  const offset = (page - 1) * POOL_PAGE_SIZE;
  const cap = POOL_MAX_PAGES * POOL_PAGE_SIZE;

  // Searches go through pool_search (eligible items only): trigram indexes for longer terms, a small
  // table to scan for one- and two-character ones.
  const matchOrSubject = (text: ReturnType<typeof directMatchCondition>) => (entityTag ? sql`AND (p.tags @> ${[entityTag]}::text[] OR (TRUE ${text}))` : text);
  const like = (col: ReturnType<typeof sql>, t: string) => sql`${col} LIKE ${"%" + t + "%"}`;
  const run = async (db: Db) => {
    if (!q) {
      // Fold by fact first, pick one representative per fact, then paginate newest first.
      const rows = await db<ItemRow[]>`
        WITH keyed AS (
          SELECT ${keyedCols()}
          FROM publications p JOIN sources s ON s.id = p.source_id
          WHERE ${browsedCondition(now)} ${filters}
        ), folded AS (
          SELECT DISTINCT ON (gk) article_id, timeline_at
          FROM keyed
          ORDER BY ${keyedRepOrder()}
        ), page AS (
          SELECT article_id FROM folded ORDER BY timeline_at DESC, article_id DESC LIMIT ${POOL_PAGE_SIZE} OFFSET ${offset}
        )
        SELECT ${ITEM_COLUMNS} ${ITEM_FROM} WHERE p.article_id IN (SELECT article_id FROM page)
        ORDER BY p.timeline_at DESC, p.article_id DESC`;
      // A fixed clock (tests, replays) never shares cached totals.
      return { rows, total: query.now ? await listedCount(query, now) : await poolTotal(query) };
    }
    if (tab === "relevance") {
      // Rank narrow rows first: no article bodies or translations enter the sort/count. The public
      // total stops at 2,000, even though ranking must consider every matching item.
      // For an unfiltered trigram search, match each indexed field separately. OR across fields
      // can make PostgreSQL scan every toasted body instead. Keep other searches inline so short
      // terms, additional terms and selective publication filters retain their existing plans.
      const splitFields = terms.length === 1 && /[\p{L}\p{N}]{3}/u.test(terms[0]!)
        && (!query.channel || query.channel === "all") && !query.category && !query.tag && !query.section;
      const searchFrom = sql`FROM pool_search ps JOIN publications p ON p.article_id = ps.article_id JOIN sources s ON s.id = p.source_id`;
      const bodyLike = (t: string) => sql`(${FULL_BODY_CONDITION} AND ${like(sql`ps.body`, t)})`;
      const partScore = terms.reduce(
        (acc, t) => sql`${acc} + (CASE WHEN ${like(sql`ps.direct`, t)} THEN 3 ELSE 0 END) + (CASE WHEN ${bodyLike(t)} THEN 1 ELSE 0 END)`,
        sql`0`,
      );
      const titleScore = terms.reduce(
        (acc, t) => sql`${acc} + (CASE WHEN ${like(sql`lower(p.title)`, t)} OR ${like(sql`lower(coalesce(p.title_en, ''))`, t)} THEN 6 ELSE 0 END)`,
        sql`0`,
      );
      const anyMatch = terms.reduce((acc, t) => sql`${acc} AND (${like(sql`ps.direct`, t)} OR ${bodyLike(t)})`, sql`TRUE`);
      const matches = splitFields ? sql`
        SELECT coalesce(d.article_id, b.article_id) AS article_id,
          (CASE WHEN d.article_id IS NOT NULL THEN 3 ELSE 0 END) + (CASE WHEN b.article_id IS NOT NULL THEN 1 ELSE 0 END) AS part
        FROM (SELECT article_id FROM pool_search WHERE direct LIKE ${"%" + terms[0]! + "%"}) d
        FULL JOIN (SELECT ps.article_id ${searchFrom} WHERE ${bodyLike(terms[0]!)}) b ON b.article_id = d.article_id`
        : sql`SELECT ps.article_id, (${partScore}) AS part ${searchFrom} WHERE ${anyMatch}`;
      type RankedRow = Omit<ItemRow, "id"> & { id: string | null; rel: number; total: number };
      // Equal relevance: a seated selected item first, then the higher quality score, then the newest.
      const tie = sql`(CASE WHEN p.selected AND p.seat THEN 1000 ELSE 0 END) + coalesce(p.score, 0)`;
      // A query naming a company also takes the articles about it, ranked first.
      const scored = entityTag ? sql`
          SELECT p.article_id, p.timeline_at, ${foldKey()} AS gk, max(matches.part) + (${titleScore}) + (CASE WHEN p.tags @> ${[entityTag]}::text[] THEN 10 ELSE 0 END) AS rel, ${tie} AS tie
          FROM (SELECT article_id, part FROM matches UNION ALL SELECT article_id, 0 FROM publications WHERE tags @> ${[entityTag]}::text[]) matches
          JOIN publications p ON p.article_id = matches.article_id
          WHERE ${listedCondition(now)} ${filters}
          GROUP BY p.article_id, p.timeline_at, p.title, p.title_en, p.tags, p.selected, p.seat, p.score, p.fact_id, p.analysis_id, p.source_id` : sql`
          SELECT p.article_id, p.timeline_at, ${foldKey()} AS gk, matches.part + (${titleScore}) AS rel, ${tie} AS tie
          FROM matches JOIN publications p ON p.article_id = matches.article_id JOIN sources s ON s.id = p.source_id
          WHERE ${listedCondition(now)} ${filters}`;
      const result = await db<RankedRow[]>`
        WITH matches AS ${splitFields ? sql`MATERIALIZED` : sql`NOT MATERIALIZED`} (${matches}), scored AS MATERIALIZED (${scored}
        ), folded AS MATERIALIZED (
          SELECT DISTINCT ON (gk) article_id, rel, tie, timeline_at FROM scored
          ORDER BY gk, rel DESC, tie DESC, timeline_at DESC, article_id DESC
        ), page AS MATERIALIZED (
          SELECT article_id, rel, tie FROM folded ORDER BY rel DESC, tie DESC, timeline_at DESC, article_id DESC
          LIMIT ${POOL_PAGE_SIZE} OFFSET ${offset}
        ), total AS (SELECT count(*) AS n FROM (SELECT 1 FROM folded LIMIT ${cap}) capped)
        SELECT hydrated.*, total.n AS total FROM total LEFT JOIN LATERAL (
          SELECT ${ITEM_COLUMNS}, page.rel, page.tie ${ITEM_FROM} JOIN page ON page.article_id = p.article_id
        ) hydrated ON true ORDER BY hydrated.rel DESC, hydrated.tie DESC, hydrated.timeline_at DESC, hydrated.id DESC`;
      const rows = result.filter((r): r is ItemRow & { rel: number; total: number } => r.id !== null);
      return { rows, total: Number(result[0]!.total) };
    }
    // Default search: newest first, folded by fact; the total from the pool's search rows.
    const rows = await db<ItemRow[]>`
      WITH keyed AS (
        SELECT ${keyedCols()}
        FROM publications p JOIN sources s ON s.id = p.source_id
        WHERE ${listedCondition(now)} ${filters} ${matchOrSubject(directMatchCondition(terms))}
      ), folded AS (
        SELECT DISTINCT ON (gk) article_id, timeline_at
        FROM keyed
        ORDER BY ${keyedRepOrder()}
      ), page AS (
        SELECT article_id FROM folded ORDER BY timeline_at DESC, article_id DESC LIMIT ${POOL_PAGE_SIZE} OFFSET ${offset}
      )
      SELECT ${ITEM_COLUMNS} ${ITEM_FROM} WHERE p.article_id IN (SELECT article_id FROM page)
      ORDER BY p.timeline_at DESC, p.article_id DESC`;
    const direct = terms.reduce((acc, t) => sql`${acc} AND ${like(sql`ps.direct`, t)}`, sql``);
    const { n } = one(await db<{ n: number }[]>`
      SELECT count(*) AS n FROM (
        SELECT DISTINCT ${foldKey()} AS gk FROM pool_search ps JOIN publications p ON p.article_id = ps.article_id
        WHERE ${listedCondition(now)} ${filters} ${matchOrSubject(direct)} LIMIT ${cap}
      ) t`);
    return { rows, total: Number(n) };
  };

  const { rows, total } = q ? await withSearchCapacity(run) : await run(sql);
  const today = beijingDate(now);
  const meta = one(await sql<{ today_count: number; updated_at: Date | null }[]>`
    SELECT (SELECT count(DISTINCT ${foldKey()}) FROM publications p
      WHERE ${browsedCondition(now)} AND p.timeline_at >= ${beijingMidnight(today)} ${filters}) AS today_count,
      (SELECT max(p.updated_at) FROM publications p WHERE p.eligible) AS updated_at`);

  const [holders, groups] = await Promise.all([seatHolders(rows, now), poolGroups(rows, query, now)]);
  return {
    filters: { channel: query.channel, category: query.category, tag: query.tag, section: query.section, q, tab },
    items: rows.map((r) => ({
      ...(holders.has(r.id) ? { ...toFeedItemSummary(r), reason: null, reasonEn: null, sameEvent: holders.get(r.id)! } : toFeedItemSummary(r)),
      ...(groups.has(r.id) ? { group: groups.get(r.id)! } : {}),
    })),
    page,
    pageCount: Math.min(POOL_MAX_PAGES, Math.max(1, Math.ceil(total / POOL_PAGE_SIZE))),
    total,
    todayCount: Number(meta.today_count),
    freshness: (meta.updated_at ?? now).toISOString(),
  };
}
