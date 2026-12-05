import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import type { ArchiveItem, ArchiveMonth } from "@aihot/contracts/site";
import { beijingDate } from "@aihot/contracts/time";
import { LIMITS } from "./pages-budget.ts";

const VERSION = 2;
const SEGMENT_ITEMS = 1_000;
const MONTH = /^\d{4}-(?:0[1-9]|1[0-2])$/;
const SHA = /^[a-f0-9]{64}$/;
const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");

export interface ArchiveSegment {
  path: string;
  sha256: string;
  count: number;
  bytes: number;
}

export interface ArchiveEntry extends ArchiveMonth {
  excluded: string;
  complete: boolean;
  segments: ArchiveSegment[];
}

export interface ArchiveOptions {
  json: (path: string) => Promise<unknown>;
  emit: (file: string, content: string | Uint8Array) => Promise<void>;
  readPrevious: (file: string) => Promise<Uint8Array>;
  liveByMonth: ReadonlyMap<string, ReadonlySet<string>>;
  safeOriginal: (url: string) => string | null;
  previous: boolean;
  maxItems?: number;
}

function isMonth(entry: unknown): entry is ArchiveMonth {
  if (!entry || typeof entry !== "object") return false;
  const value = entry as Partial<ArchiveMonth>;
  return typeof value.month === "string" && MONTH.test(value.month)
    && Number.isSafeInteger(value.count) && value.count! > 0
    && typeof value.updatedAt === "string" && Number.isFinite(Date.parse(value.updatedAt))
    && typeof value.revision === "string" && /^[a-f0-9]{32}$/.test(value.revision);
}

function validPrevious(value: unknown): value is ArchiveEntry {
  if (!isMonth(value)) return false;
  const entry = value as ArchiveEntry;
  if (typeof entry.complete !== "boolean" || !SHA.test(entry.excluded) || !Array.isArray(entry.segments) || entry.segments.length > LIMITS.dimensions.archive.routes) return false;
  const prefix = `archive/${entry.month}/`;
  let count = 0;
  const files = new Set<string>();
  for (const segment of entry.segments) {
    if (!segment || typeof segment.path !== "string" || !segment.path.startsWith(prefix)
      || !/^(?:01|09|17|25)-\d+\.json\.gz$/.test(segment.path.slice(prefix.length))
      || !SHA.test(segment.sha256) || !Number.isInteger(segment.count) || segment.count <= 0 || segment.count > SEGMENT_ITEMS
      || !Number.isInteger(segment.bytes) || segment.bytes <= 0 || segment.bytes > LIMITS.dimensions.archive.bytes
      || files.has(segment.path)) return false;
    files.add(segment.path);
    count += segment.count;
  }
  return count === entry.count;
}

function archiveRow(value: unknown, month: string, safeOriginal: ArchiveOptions["safeOriginal"]): ArchiveItem {
  if (!value || typeof value !== "object") throw new Error("Invalid archive row");
  const item = value as ArchiveItem;
  if (typeof item.id !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(item.id) || typeof item.title !== "string" || typeof item.source !== "string"
    || typeof item.timelineAt !== "string" || !Number.isFinite(Date.parse(item.timelineAt)) || beijingDate(item.timelineAt).slice(0, 7) !== month
    || (item.summary !== null && typeof item.summary !== "string")) throw new Error("Invalid archive row");
  return { ...item, original: typeof item.original === "string" ? safeOriginal(item.original) : null };
}

export async function exportArchive(options: ArchiveOptions): Promise<{ months: ArchiveEntry[]; total: number }> {
  const maxItems = options.maxItems ?? LIMITS.archiveItems;
  if (!Number.isSafeInteger(maxItems) || maxItems < 1 || maxItems > LIMITS.archiveItems) throw new Error("Invalid archive item ceiling");
  const raw = await options.json("/api/site/archive/months");
  if (!Array.isArray(raw) || !raw.every(isMonth)
    || raw.some((entry, index) => index > 0 && raw[index - 1]!.month <= entry.month)) {
    throw new Error("Invalid upstream archive month index");
  }
  const previous = new Map<string, ArchiveEntry>();
  if (options.previous) {
    try {
      const index = JSON.parse(new TextDecoder().decode(await options.readPrevious("archive/index.json")));
      if (index.version !== VERSION || !Array.isArray(index.months)) throw new Error("unsupported archive index");
      for (const entry of index.months) if (validPrevious(entry)) previous.set(entry.month, entry);
    } catch {
      console.warn("Previous archive index unavailable or invalid, rebuilding from the reader API.");
    }
  }
  const months: ArchiveEntry[] = [];
  let total = 0;
  const liveIds = new Set([...options.liveByMonth.values()].flatMap((ids) => [...ids]));
  for (const month of raw) {
    const room = maxItems - total;
    if (!room) break;
    const relevant = options.liveByMonth.get(month.month);
    // A fingerprint of the live membership catches same-count swaps at the moving window edge.
    const excluded = hash([...(relevant ?? [])].sort().join("\n"));
    const old = previous.get(month.month);
    if (old && old.revision === month.revision && old.excluded === excluded && old.complete && old.count <= room) {
      // Verify cached bytes before copying. A failed verification aborts the snapshot instead of
      // publishing a partially reused month. A missing or malformed index takes the rebuild path.
      for (const segment of old.segments) {
        const bytes = await options.readPrevious(segment.path);
        if (bytes.length !== segment.bytes || hash(bytes) !== segment.sha256) throw new Error(`Invalid previous archive segment ${segment.path}`);
        await options.emit(segment.path, bytes);
      }
      months.push(old);
      total += old.count;
      continue;
    }
    const segments: ArchiveSegment[] = [];
    let rows: ArchiveItem[] = [];
    let size = 0;
    let part = "";
    let number = 0;
    let count = 0;
    let seen = 0;
    let cursor: string | null = null;
    const seenIds = new Set<string>();
    const cursors = new Set<string>();
    async function flush() {
      if (!rows.length) return;
      const content = gzipSync(JSON.stringify({ items: rows }));
      const path = `archive/${month.month}/${part}-${number++}.json.gz`;
      await options.emit(path, content);
      segments.push({ path, sha256: hash(content), count: rows.length, bytes: content.length });
      rows = [];
      size = 0;
    }
    do {
      const query = new URLSearchParams({ month: month.month, limit: "100" });
      if (cursor) query.set("cursor", cursor);
      const page = await options.json(`/api/site/archive?${query}`) as { items?: unknown; nextCursor?: unknown };
      if (!page || !Array.isArray(page.items) || page.items.length > 100
        || (page.nextCursor !== null && (typeof page.nextCursor !== "string" || page.nextCursor.length > 128 || !page.items.length))) {
        throw new Error(`Invalid upstream archive page for ${month.month}`);
      }
      for (const value of page.items) {
        const item = archiveRow(value, month.month, options.safeOriginal);
        if (seenIds.has(item.id) || ++seen > month.count) throw new Error(`Archive changed while exporting ${month.month}`);
        seenIds.add(item.id);
        if (liveIds.has(item.id)) continue;
        const day = Number(beijingDate(item.timelineAt).slice(8, 10));
        const week = String(Math.floor((day - 1) / 8) * 8 + 1).padStart(2, "0");
        const itemBytes = Buffer.byteLength(JSON.stringify(item));
        if (itemBytes > 1_000_000) throw new Error(`Archive item ${item.id} exceeds its byte ceiling`);
        if (part !== week || rows.length >= SEGMENT_ITEMS || size + itemBytes > 4 * 1024 * 1024) await flush();
        if (part !== week) { part = week; number = 0; }
        rows.push(item);
        size += itemBytes;
        if (++count === room) break;
      }
      cursor = page.nextCursor as string | null;
      if (cursor && cursors.has(cursor)) throw new Error(`Repeated archive cursor for ${month.month}`);
      if (cursor) cursors.add(cursor);
    } while (cursor && count < room);
    if (count < room && seen !== month.count) throw new Error(`Archive changed while exporting ${month.month}`);
    await flush();
    if (count) months.push({ ...month, excluded, count, segments, complete: !cursor && seen === month.count });
    total += count;
  }
  await options.emit("archive/index.json", JSON.stringify({ version: VERSION, months, total }));
  return { months, total };
}
