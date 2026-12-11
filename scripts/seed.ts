// Seeds a fresh site from the industry pack: the demo sources (industry/sources.json, only the ones not
// there yet, so admin edits are never undone). Topics need no seeding: they are read from industry/topics.json.
// Re-runnable:  node --env-file=.env scripts/seed.ts
import { readFileSync } from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "@gamesnews/backend/config";
import { closeDb, sql } from "@gamesnews/backend/db";
import { assertSupportedConfig } from "@gamesnews/backend/sources/config-keys";
import { SELECTION } from "@gamesnews/industry/selection";

interface SeedSource {
  id: string;
  name: string;
  kind: "rss" | "web_list" | "json_list" | "x_search" | "mp_account" | "external";
  config: Record<string, unknown>;
  tier?: string;
  selection_class?: string | null;
  owner_entity_id?: string | null;
  participation_mode?: string;
  interval_minutes?: number;
  tags?: string[];
  site_fulltext?: boolean;
  syndicate_fulltext?: boolean;
  enabled?: boolean;
}

function seedRows(sources: SeedSource[]) {
  if (!Array.isArray(sources)) throw new Error("industry/sources.json must contain a sources array");
  const ids = new Set<string>();
  const now = new Date();
  return sources.map((s, index) => {
    if (!s || typeof s.id !== "string" || !s.id.trim() || typeof s.name !== "string" || !s.name.trim()) {
      throw new Error(`Source ${index + 1} requires a non-empty id and name`);
    }
    if (ids.has(s.id)) throw new Error(`Duplicate source id "${s.id}"`);
    ids.add(s.id);
    if (!["rss", "web_list", "json_list", "x_search", "mp_account", "external"].includes(s.kind)) throw new Error(`Unsupported kind on source ${s.id}`);
    if (!s.config || typeof s.config !== "object" || Array.isArray(s.config)) throw new Error(`Expected a config object on source ${s.id}`);
    assertSupportedConfig(s.kind, s.config);
    if (s.selection_class != null && (typeof s.selection_class !== "string" || !Object.hasOwn(SELECTION.classes, s.selection_class))) {
      throw new Error(`Unsupported selection_class "${s.selection_class}" on source ${s.id}`);
    }
    const tier = s.tier ?? "T2";
    const participation = s.participation_mode ?? "editorial";
    const interval = s.interval_minutes ?? 60;
    const tags = s.tags ?? [];
    if (!["T1", "T1_5", "T2", "EXCLUDE_MP"].includes(tier)) throw new Error(`Unsupported tier on source ${s.id}`);
    if (!["editorial", "hot_signal", "isolated"].includes(participation)) throw new Error(`Unsupported participation_mode on source ${s.id}`);
    if (!Number.isInteger(interval) || interval < 1 || interval > 1440) throw new Error(`Invalid interval_minutes on source ${s.id}`);
    if (!Array.isArray(tags) || tags.some((tag) => typeof tag !== "string")) throw new Error(`Invalid tags on source ${s.id}`);
    if (s.owner_entity_id != null && typeof s.owner_entity_id !== "string") throw new Error(`Invalid owner_entity_id on source ${s.id}`);
    for (const name of ["site_fulltext", "syndicate_fulltext", "enabled"] as const) {
      if (s[name] !== undefined && typeof s[name] !== "boolean") throw new Error(`Invalid ${name} on source ${s.id}`);
    }
    return {
      id: s.id, name: s.name, kind: s.kind, config: sql.json(s.config as never), tier,
      selection_class: s.selection_class ?? null, first_party: tier === "T1", owner_entity_id: s.owner_entity_id ?? null,
      participation_mode: participation, interval_minutes: interval, tags, site_fulltext: s.site_fulltext ?? false,
      syndicate_fulltext: s.syndicate_fulltext ?? false, enabled: s.enabled ?? true, next_fetch_at: now,
    };
  });
}

try {
  const { sources } = JSON.parse(readFileSync(path.join(REPO_ROOT, "industry/sources.json"), "utf8")) as { sources: SeedSource[] };
  const rows = seedRows(sources);
  const added = rows.length === 0 ? 0 : await sql.begin(async (tx) => {
    const inserted = await tx`INSERT INTO sources ${tx(rows)} ON CONFLICT (id) DO NOTHING RETURNING id`;
    return inserted.length;
  });
  console.log(`sources: ${added} added, ${rows.length - added} already there`);
} finally {
  await closeDb();
}
