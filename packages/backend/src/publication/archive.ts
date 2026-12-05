// Deep history for the static archive layer (L2). The pool stops at 50 pages; this read layer keeps
// the same public rules and walks older listed reports with a keyset cursor, so the exporter can
// rebuild one month's bucket without re-reading the rest of the archive.
import type { ArchiveItem, ArchiveMonth, ArchivePageResponse } from "@aihot/contracts/site";
import type { CategoryKey, ChannelKey } from "@aihot/contracts/taxonomy";
import { BEIJING_TIMEZONE, beijingMidnight } from "@aihot/contracts/time";
import { QueryError } from "../http/respond.ts";
import { one, sql } from "../db.ts";
import { browsedCondition } from "./scope.ts";

export const ARCHIVE_PAGE_SIZE = 100;
/** Never count beyond this many reports: the archive is a reading copy, not a database dump. */
export const ARCHIVE_MAX_ITEMS = 200_000;

interface ArchiveRow {
  id: string;
  title: string;
  summary: string | null;
  source_name: string;
  url: string;
  published_at: Date | null;
  timeline_at: Date;
  cursor_at: string;
  category: string | null;
  tags: string[];
  selected: boolean;
  channel: ChannelKey;
}

const COLUMNS = sql`
  p.article_id AS id, p.title, p.summary, s.name AS source_name, p.url,
  p.published_at, p.timeline_at, p.category, p.tags, p.selected, p.channel,
  to_char(p.timeline_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at`;

/** `YYYY-MM` in Beijing time, with the half-open instant range it covers. */
export function archiveMonthBounds(month: string): { start: Date; end: Date } {
  const match = month.match(/^(\d{4})-(\d{2})$/);
  if (!match) throw new QueryError("invalid archive month");
  const year = Number(match[1]);
  const index = Number(match[2]);
  if (year < 1000 || year > 9998 || index < 1 || index > 12) throw new QueryError("invalid archive month");
  const next = index === 12 ? `${year + 1}-01` : `${year}-${String(index + 1).padStart(2, "0")}`;
  return { start: beijingMidnight(`${month}-01`), end: beijingMidnight(`${next}-01`) };
}

/** A keyset cursor names the last row of the previous page: its instant and its public id. */
export function encodeArchiveCursor(row: { timeline_at: Date; id: string; cursor_at?: string }): string {
  return `${(row.cursor_at ?? row.timeline_at.toISOString())}|${row.id}`;
}

export function decodeArchiveCursor(raw: string | null | undefined): { at: Date; id: string } | null {
  if (!raw) return null;
  const separator = raw.indexOf("|");
  if (separator <= 0) throw new QueryError("invalid archive cursor");
  const timestamp = raw.slice(0, separator);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3,6}Z$/.test(timestamp)) throw new QueryError("invalid archive cursor");
  const at = new Date(timestamp);
  const id = raw.slice(separator + 1);
  if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 23) !== timestamp.slice(0, 23) || !/^[a-zA-Z0-9_-]{1,80}$/.test(id)) throw new QueryError("invalid archive cursor");
  return { at, id };
}

function toArchiveItem(row: ArchiveRow): ArchiveItem {
  return {
    id: row.id,
    title: row.title,
    summary: row.summary,
    source: row.source_name,
    category: (row.category as CategoryKey | null) ?? null,
    tags: row.tags,
    publishedAt: row.published_at?.toISOString() ?? null,
    timelineAt: row.timeline_at.toISOString(),
    selected: row.selected,
    channel: row.channel,
    original: row.url || null,
  };
}

export interface ArchiveQuery {
  cursor?: string | null;
  month?: string | null;
  limit?: number;
}

export async function loadArchivePage(query: ArchiveQuery = {}, now: Date = new Date()): Promise<ArchivePageResponse> {
  const limit = query.limit ?? ARCHIVE_PAGE_SIZE;
  if (!Number.isInteger(limit) || limit < 1 || limit > ARCHIVE_PAGE_SIZE) throw new QueryError("invalid archive limit");
  const cursor = decodeArchiveCursor(query.cursor);
  const month = query.month ? archiveMonthBounds(query.month) : null;
  const monthCondition = month ? sql`AND p.timeline_at >= ${month.start} AND p.timeline_at < ${month.end}` : sql``;
  const cursorCondition = cursor ? sql`AND (p.timeline_at, p.article_id) < (${query.cursor!.slice(0, query.cursor!.indexOf("|"))}::timestamptz, ${cursor.id})` : sql``;
  const rows = await sql<ArchiveRow[]>`
    SELECT ${COLUMNS}
    FROM publications p JOIN sources s ON s.id = p.source_id
    WHERE ${browsedCondition(now)} ${monthCondition} ${cursorCondition}
    ORDER BY p.timeline_at DESC, p.article_id DESC
    LIMIT ${limit + 1}`;
  const page = rows.slice(0, limit);
  const result: ArchivePageResponse = {
    items: page.map(toArchiveItem),
    nextCursor: rows.length > limit ? encodeArchiveCursor(page[page.length - 1]!) : null,
  };
  if (!cursor) {
    const { n } = one(await sql<{ n: number }[]>`
      SELECT count(*) AS n FROM (
        SELECT 1 FROM publications p WHERE ${browsedCondition(now)} ${monthCondition} LIMIT ${ARCHIVE_MAX_ITEMS}
      ) capped`);
    result.total = Number(n);
  }
  return result;
}

/** Every Beijing month that holds listed reports, newest first, with the count and newest update. */
export async function loadArchiveMonths(now: Date = new Date()): Promise<ArchiveMonth[]> {
  const rows = await sql<{ month: string; count: number; updated_at: Date; revision: string }[]>`
    WITH oldest AS (
      SELECT p.timeline_at
      FROM publications p
      WHERE ${browsedCondition(now)}
      ORDER BY p.timeline_at DESC, p.article_id DESC
      OFFSET ${ARCHIVE_MAX_ITEMS + 2_000 - 1} LIMIT 1
    ), eligible AS (
      SELECT to_char(p.timeline_at AT TIME ZONE ${BEIJING_TIMEZONE}, 'YYYY-MM') AS month,
        p.article_id, p.updated_at, p.timeline_at, s.name
      FROM publications p JOIN sources s ON s.id = p.source_id
      WHERE ${browsedCondition(now)}
        AND p.timeline_at >= coalesce(
          (SELECT date_trunc('month', timeline_at AT TIME ZONE ${BEIJING_TIMEZONE}) AT TIME ZONE ${BEIJING_TIMEZONE} FROM oldest),
          '-infinity'::timestamptz)
    )
    SELECT month, count(*) AS count, max(updated_at) AS updated_at,
      md5(string_agg(json_build_array(article_id, updated_at, timeline_at, name)::text, '' ORDER BY article_id COLLATE "C")) AS revision
    FROM eligible GROUP BY month ORDER BY month DESC`;
  return rows.map((row) => ({
    month: row.month,
    count: Number(row.count),
    updatedAt: row.updated_at.toISOString(),
    revision: row.revision,
  }));
}
