import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { exportArchive } from "../scripts/pages-archive.ts";

const update = "2026-04-01T00:00:00.000Z";
const stamp = (month: string, count: number, revision = "a".repeat(32)) => ({ month, count, updatedAt: update, revision });
const report = (id: string, date: string, original: string | null = null) => ({
  id, title: id, source: "source", summary: "summary", timelineAt: date + "T00:00:00.000Z", original,
});
const march = "/api/site/archive?month=2026-03&limit=100";
const feb = "/api/site/archive?month=2026-02&limit=100";
const page = (items: unknown[], nextCursor = null as string | null) => ({ items, nextCursor });

function fixture(months: unknown, pages: Record<string, unknown> = {}, previous?: Map<string, Uint8Array>) {
  const emitted = new Map<string, Uint8Array>();
  const fetched: string[] = [];
  return {
    emitted, fetched,
    options: {
      json: async (path: string) => { fetched.push(path); return path.endsWith("/months") ? months : pages[path]; },
      emit: async (path: string, content: string | Uint8Array) => {
        emitted.set(path, typeof content === "string" ? Buffer.from(content) : content);
      },
      readPrevious: async (path: string) => {
        const file = previous?.get(path);
        if (!file) throw new Error("missing previous");
        return file;
      },
      liveByMonth: new Map([["2026-03", new Set(["live"])]]),
      safeOriginal: (url: string) => url.startsWith("https://") ? url : null,
      previous: Boolean(previous),
    },
  };
}

test("archive excludes live IDs, partitions by Beijing date, sanitizes sources, and obeys the global item ceiling", async () => {
  const state = fixture([stamp("2026-03", 3), stamp("2026-02", 2)], {
    [march]: page([report("live", "2026-03-30"), report("old", "2026-03-29", "javascript:alert(1)"), report("older", "2026-03-05")]),
    [feb]: page([report("earlier", "2026-02-17"), report("excluded-by-cap", "2026-02-15")]),
  });
  const result = await exportArchive({ ...state.options, maxItems: 3 });
  assert.deepEqual(result.months.map(({ month, count, complete }) => ({ month, count, complete })), [
    { month: "2026-03", count: 2, complete: true }, { month: "2026-02", count: 1, complete: false },
  ]);
  assert.equal(result.total, 3);
  const newest = result.months[0]!.segments[0]!;
  const { items } = JSON.parse(gunzipSync(state.emitted.get(newest.path)!).toString());
  assert.deepEqual(items.map(({ id, original }: { id: string; original: string }) => ({ id, original })), [{ id: "old", original: null }]);
  assert.equal(result.months[0]!.segments.length, 2);
});

test("archive follows the cursor and verifies complete unchanged compressed segments before reuse", async () => {
  const metadata = [stamp("2026-03", 2)];
  const first = fixture(metadata, {
    [march]: page([report("one", "2026-03-15")], "cursor"),
    [march + "&cursor=cursor"]: page([report("two", "2026-03-14")]),
  });
  const result = await exportArchive(first.options);
  const repeat = fixture(metadata, {}, first.emitted);
  assert.deepEqual(await exportArchive(repeat.options), result);
  assert.deepEqual(repeat.fetched, ["/api/site/archive/months"]);
  assert.deepEqual(repeat.emitted, first.emitted);
  first.emitted.set(result.months[0]!.segments[0]!.path, Buffer.from("broken"));
  await assert.rejects(exportArchive(fixture(metadata, {}, first.emitted).options), /Invalid previous archive segment/);
});

test("archive rebuilds with a corrupt previous index and aborts on a bad upstream index or unstable pagination", async () => {
  const metadata = [stamp("2026-03", 1)];
  const good = fixture(metadata, { [march]: page([report("one", "2026-03-15")]) }, new Map([["archive/index.json", Buffer.from("{broken")]]));
  assert.equal((await exportArchive(good.options)).total, 1);
  await assert.rejects(exportArchive(fixture({ bad: 1 }).options), /Invalid upstream archive month/);
  await assert.rejects(exportArchive(fixture(metadata, { [march]: page([]) }).options), /Archive changed/);
});
