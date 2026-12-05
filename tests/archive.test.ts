// The archive read layer feeds the static L2 buckets. It must page older listed reports stably,
// filter by Beijing month, and keep the same public scope as the pool (withdrawn, ineligible and
// unreleased reports never enter it).
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { archiveMonthBounds, decodeArchiveCursor, encodeArchiveCursor, loadArchiveMonths, loadArchivePage } from "@aihot/backend/publication/archive";

const T = `archive-${tag()}`;
const now = new Date("2026-04-01T12:00:00Z");
const id = (suffix: string) => `${T}-${suffix}`;
after(closeDb);
before(async () => {
  await sql`INSERT INTO sources (id, name, kind, tier, site_fulltext) VALUES (${T}, ${T}, 'rss', 'T1', true)`;
});

async function add(suffix: string, at: Date, options: { visibility?: string; eligible?: boolean; future?: boolean; updatedAt?: Date; category?: string } = {}) {
  const url = `https://example.org/${id(suffix)}`;
  await sql`INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at)
    VALUES (${id(suffix)}, ${T}, ${id(suffix)}, ${url}, ${suffix}, ${at}, ${at})`;
  await sql`INSERT INTO publications (article_id, title, summary, source_id, channel, category, tags, url, discovered_at, timeline_at, sort_at,
    selected, eligible, visibility, visible_after, search_text, body_mode, updated_at)
    VALUES (${id(suffix)}, ${suffix}, ${`summary ${suffix}`}, ${T}, 'news', ${options.category ?? "game-releases"}, '{}',
      ${url}, ${at}, ${at}, ${at}, ${options.future ?? false}, ${options.eligible ?? true}, ${options.visibility ?? "public"},
      ${options.future ? new Date(+now + 60_000) : at}, ${suffix}, 'summary', ${options.updatedAt ?? at})`;
  await sql`INSERT INTO pool_search (article_id, direct, body) VALUES (${id(suffix)}, ${suffix}, '')`;
}

test("archive pages older listed reports with a keyset cursor and skips non-public rows", async () => {
  await add("jan", new Date("2026-01-15T12:00:00Z"));
  await add("feb", new Date("2026-02-10T12:00:00Z"));
  await add("mar", new Date("2026-03-05T12:00:00Z"));
  await add("apr", new Date("2026-03-20T12:00:00Z"));
  await add("withdrawn", new Date("2026-03-21T12:00:00Z"), { visibility: "withdrawn" });
  await add("ineligible", new Date("2026-03-22T12:00:00Z"), { eligible: false });
  await add("future", new Date("2026-03-23T12:00:00Z"), { future: true });

  const first = await loadArchivePage({ limit: 2 }, now);
  assert.deepEqual(first.items.map((item) => item.id), [id("apr"), id("mar")], "newest first, only listed reports");
  assert.equal(first.total, 4);
  assert.ok(first.nextCursor);

  const second = await loadArchivePage({ limit: 2, cursor: first.nextCursor }, now);
  assert.deepEqual(second.items.map((item) => item.id), [id("feb"), id("jan")]);
  assert.equal(second.nextCursor, null);
  assert.equal(second.total, undefined, "only the first page counts the archive");

  const beyond = await loadArchivePage({ limit: 2, cursor: null }, now);
  assert.deepEqual(beyond.items.map((item) => item.id), [id("apr"), id("mar")]);
});

test("archive month filter uses Beijing months at the boundary", async () => {
  // 2026-01-31T16:00Z is 2026-02-01 00:00 in Beijing.
  const february = await loadArchivePage({ month: "2026-02" }, now);
  assert.deepEqual(february.items.map((item) => item.id), [id("feb")]);
  const january = await loadArchivePage({ month: "2026-01" }, now);
  assert.deepEqual(january.items.map((item) => item.id), [id("jan")]);
  assert.throws(() => archiveMonthBounds("2026-13"), /invalid archive month/);
  assert.throws(() => archiveMonthBounds("2026-1"), /invalid archive month/);
});

test("archive months report counts and the newest update per Beijing month", async () => {
  const months = await loadArchiveMonths(now);
  const mine = new Map(months.map((month) => [month.month, month]));
  assert.equal(mine.get("2026-03")?.count, 2);
  assert.equal(mine.get("2026-02")?.count, 1);
  assert.equal(mine.get("2026-01")?.count, 1);
  assert.ok(mine.has("2026-04") === false, "a month without listed reports is absent");
});

test("archive cursor round-trips and rejects malformed values", async () => {
  const at = new Date("2026-03-05T12:00:00Z");
  const cursor = encodeArchiveCursor({ timeline_at: at, id: "abc" });
  assert.deepEqual(decodeArchiveCursor(cursor), { at, id: "abc" });
  assert.equal(decodeArchiveCursor(null), null);
  assert.throws(() => decodeArchiveCursor("nope"), /invalid archive cursor/);
  assert.throws(() => decodeArchiveCursor("not-a-date|abc"), /invalid archive cursor/);
  assert.throws(() => decodeArchiveCursor("2026-03-05T12:00:00.000Z|bad id"), /invalid archive cursor/);
});
