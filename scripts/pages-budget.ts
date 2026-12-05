// The published snapshot is measured the way the two target filesystems allocate it, not by the
// sum of its file sizes. ext4 and tmpfs both hand out 4 KiB blocks, and every directory costs at
// least one block of its own, so a snapshot that is "600 MiB of files" can still fail to fit.
// These helpers keep that accounting in one place so the exporter, the publisher and the tests
// cannot disagree about what "fits" means.

export const BLOCK = 4096;

/** Bytes ext4/tmpfs reserve for one file of `size` bytes: whole 4 KiB blocks. */
export function allocatedFileBytes(size: number): number {
  if (!Number.isSafeInteger(size) || size < 0) throw new Error(`Invalid file size: ${size}`);
  return Math.ceil(size / BLOCK) * BLOCK;
}

/** Directories a relative output path lives in, without the root itself ("a/b/c.html" -> "a", "a/b"). */
export function directoriesOf(file: string): string[] {
  const parts = file.split("/").slice(0, -1);
  const out: string[] = [];
  for (let i = 1; i <= parts.length; i++) out.push(parts.slice(0, i).join("/"));
  return out;
}

export interface Allocation {
  files: number;
  directories: number;
  /** Sum of the file sizes as written. */
  bytes: number;
  /** What ext4/tmpfs reserve for the same tree, at 4 KiB granularity plus one block per directory. */
  allocated: number;
}

export interface MeasuredFile {
  path: string;
  bytes: number;
}

/** The allocation of a whole tree. Paths are relative to the snapshot root. */
export function allocateTree(files: Iterable<MeasuredFile>): Allocation {
  const directories = new Set<string>();
  let count = 0;
  let bytes = 0;
  let allocated = 0;
  for (const file of files) {
    count += 1;
    bytes += file.bytes;
    allocated += allocatedFileBytes(file.bytes);
    for (const directory of directoriesOf(file.path)) directories.add(directory);
  }
  // The root directory itself is one block.
  return { files: count, directories: directories.size + 1, bytes, allocated: allocated + (directories.size + 1) * BLOCK };
}

/** Reserve logical output paths before admitting files which may be omitted. */
export class SnapshotFileReservations {
  private readonly pending = new Set<string>();
  private readonly written: ReadonlyMap<string, number>;
  private readonly limit: number;

  constructor(written: ReadonlyMap<string, number>, limit: number) {
    this.written = written;
    this.limit = limit;
  }

  reserve(paths: Iterable<string>): void {
    for (const file of paths) if (!this.written.has(file)) this.pending.add(file);
    const required = this.written.size + this.pending.size;
    if (required > this.limit) throw new Error(`Required Pages files exceed the publishing budget (${required}/${this.limit} files)`);
  }

  get available(): number {
    return this.limit - this.written.size - this.pending.size;
  }

  fits(file: string, reservation = file): boolean {
    return this.written.has(file) || this.pending.has(reservation) || this.available > 0;
  }

  writtenFile(reservation: string): void {
    this.pending.delete(reservation);
  }

  verifyComplete(): void {
    if (this.pending.size) throw new Error(`Pages required outputs were not written: ${[...this.pending].slice(0, 8).join(", ")}`);
  }
}

/** A budget for one filter dimension, applied to every page it exports. */
export interface DimensionBudget {
  /** Routes (HTML files) this dimension may publish, across both scopes and all page numbers. */
  routes: number;
  /** Bytes those routes and the data they share may occupy, measured as allocation. */
  bytes: number;
}

export interface BudgetLimits {
  /** Every file in the snapshot. */
  totalRoutes: number;
  totalBytes: number;
  /** Per-dimension ceilings; a dimension missing here is rejected rather than left unbounded. */
  dimensions: Record<DimensionKey, DimensionBudget>;
  /** Largest number of items whose detail page is server-rendered (L1). */
  liveItems: number;
  /** Compressed SSR staging in memory before HTML sanitization and rewriting. */
  stagedHtmlBytes: number;
  /** Largest number of archived items one L2 bucket set may describe. */
  archiveItems: number;
  /** Budget for `media/`, measured as allocation. */
  mediaBytes: number;
}

/** Every filter/collection family that can multiply the snapshot. New ones must be added here. */
export const DIMENSION_KEYS = ["categories", "sections", "platforms", "firstParty", "topics", "stories", "reports", "groups", "archive"] as const;
export type DimensionKey = (typeof DIMENSION_KEYS)[number];

/**
 * Allocation before retention and Git. Publication reserves another 60 MiB for old cached assets. `mediaBytes` is
 * the L3 rolling window. Per-dimension caps sum to less than the total on purpose: the missing
 * headroom is the shared shell, scripts, search data and the L1 detail pages.
 */
export const LIMITS: BudgetLimits = {
  totalRoutes: 10_498,
  totalBytes: 640 * 1024 * 1024,
  dimensions: {
    categories: { routes: 120, bytes: 36 * 1024 * 1024 },
    sections: { routes: 80, bytes: 24 * 1024 * 1024 },
    platforms: { routes: 120, bytes: 36 * 1024 * 1024 },
    firstParty: { routes: 40, bytes: 12 * 1024 * 1024 },
    topics: { routes: 600, bytes: 90 * 1024 * 1024 },
    stories: { routes: 600, bytes: 90 * 1024 * 1024 },
    reports: { routes: 400, bytes: 60 * 1024 * 1024 },
    groups: { routes: 4_000, bytes: 40 * 1024 * 1024 },
    archive: { routes: 1_200, bytes: 120 * 1024 * 1024 },
  },
  liveItems: 2_000,
  stagedHtmlBytes: 192 * 1024 * 1024,
  archiveItems: 200_000,
  mediaBytes: 160 * 1024 * 1024,
};
