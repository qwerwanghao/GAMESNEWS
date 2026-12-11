// Applies engine and module SQL by file name. New online DDL is bounded; concurrent indexes and
// constraint validation run separately so earlier DDL cannot hold a strong lock during a table scan.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type postgres from "postgres";
import { FIRST_ONLINE_MIGRATION, indexCatalogName, indexProbeStatement, migrationPlan, type MigrationPlan } from "./migration-safety.ts";

/**
 * The daily backup's pg_dump holds ACCESS SHARE on every table and one snapshot for minutes, so DDL hits
 * its lock timeout and a concurrent index build is left invalid. Wait for that dump,
 * up to `waitMs`; other lock holders still fail fast. pg_dump names its connection after itself.
 */
async function waitForBackupDump(session: postgres.ReservedSql, waitMs: number, before: string) {
  const deadline = Date.now() + waitMs;
  let reported = false;
  for (;;) {
    const [dump] = await session<{ pid: number }[]>`
      SELECT pid FROM pg_stat_activity WHERE application_name = 'pg_dump' AND datname = current_database() LIMIT 1`;
    if (!dump) return;
    if (Date.now() >= deadline) throw new Error(`migration ${before} waited ${Math.round(waitMs / 1000)}s for the backup's pg_dump (pid ${dump.pid}); release again once it finishes`);
    if (!reported) console.log(`waiting for the backup's pg_dump (pid ${dump.pid}) to finish before ${before}`);
    reported = true;
    await sleep(1000);
  }
}

async function readIndex(session: postgres.ReservedSql, indexName: string, table: string) {
  const [index] = await session<{ indisvalid: boolean; indisunique: boolean; same_table: boolean; definition: string; schema: string; table: string }[]>`
    SELECT i.indisvalid, i.indisunique, i.indrelid = to_regclass(${table}) AS same_table,
      pg_get_indexdef(i.indexrelid) AS definition, n.nspname AS schema, t.relname AS "table"
    FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_class t ON t.oid = i.indrelid JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE c.relname = ${indexName}
      AND c.relnamespace = (SELECT relnamespace FROM pg_class WHERE oid = to_regclass(${table}))`;
  return index;
}

function indexSignature(definition: string) {
  const identifier = '(?:"(?:[^"]|"")*"|[^\\s."]+)';
  const prefix = new RegExp(`^CREATE (?:UNIQUE )?INDEX ${identifier} ON ${identifier}(?:\\.${identifier})? (?=USING )`);
  return definition.replace(prefix, "");
}

async function verifyIndex(session: postgres.ReservedSql, text: string, plan: Extract<MigrationPlan, { kind: "index" }>) {
  const actual = await readIndex(session, indexCatalogName(plan.index), plan.table);
  if (!actual?.indisvalid) throw new Error(`index ${plan.index} is missing or invalid; inspect it and DROP INDEX CONCURRENTLY before retrying`);
  if (!actual.same_table) throw new Error(`index ${plan.index} belongs to a different table`);

  // Let PostgreSQL resolve defaults, casts and operator classes on an empty table, without a
  // second index build on real data. The transaction leaves no probe objects behind.
  const identifier = (value: string) => `"${value.replaceAll('"', '""')}"`;
  const table = identifier(actual.table);
  await session`BEGIN`;
  try {
    await session.unsafe(`CREATE TEMP TABLE ${table} (LIKE ${identifier(actual.schema)}.${table})`);
    await session.unsafe(indexProbeStatement(text, plan.index, actual.schema, actual.table));
    const expected = await readIndex(session, indexCatalogName(plan.index), `pg_temp.${table}`);
    if (!expected || actual.indisunique !== expected.indisunique || indexSignature(actual.definition) !== indexSignature(expected.definition)) {
      throw new Error(`index ${plan.index} has a different definition: found ${actual.definition}; expected ${expected?.definition}`);
    }
  } finally {
    await session`ROLLBACK`;
  }
}

/** `backupWaitMs`: how long to wait for a running backup dump before each migration (none by default). */
export async function runMigrations(sql: postgres.Sql, root: string, { backupWaitMs = 0 } = {}): Promise<number> {
  const sqlFiles = (dir: string) => existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".sql")).map((name) => ({ name, file: path.join(dir, name) })) : [];
  const modules = path.join(root, "modules");
  const migrations = [
    ...sqlFiles(path.join(root, "database/migrations")),
    ...(existsSync(modules) ? readdirSync(modules).flatMap((name) => sqlFiles(path.join(modules, name, "migrations"))) : []),
  ].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  for (const [i, migration] of migrations.entries()) {
    if (migrations[i + 1]?.name === migration.name) throw new Error(`two migrations are named ${migration.name}: ${migration.file} and ${migrations[i + 1].file}`);
  }
  // Validate the complete set before making any change; old files remain installable as history.
  const prepared = migrations.map((migration) => {
    const text = readFileSync(migration.file, "utf8");
    let plan: MigrationPlan = { kind: "transaction" };
    try { if (Number(migration.name.slice(0, 4)) >= FIRST_ONLINE_MIGRATION) plan = migrationPlan(text, { requireDropColumnApproval: true }); }
    catch (error) { throw new Error(`${migration.name}: ${(error as Error).message}`, { cause: error }); }
    return { ...migration, text, plan };
  });
  const session = await sql.reserve();
  let locked = false;
  try {
    // setup and db:migrate can be started at the same time (a release and an operator, or two releases):
    // queue the later one here, with no statement timeout, so both never read the ledger before the other
    // has written it. The wait is bounded by the holder's own migration timeouts.
    await session`SELECT set_config('statement_timeout', '0', false)`;
    await session`SELECT pg_advisory_lock(hashtext('gamesnews.migrations'))`;
    locked = true;
    await session`SET lock_timeout = '1s'`;
    await session`SET statement_timeout = '10s'`;
    await session`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
    const applied = new Set((await session<{ name: string }[]>`SELECT name FROM schema_migrations`).map((row) => row.name));
    let count = 0;
    for (const { name, text, plan } of prepared) {
      if (applied.has(name)) continue;
      await waitForBackupDump(session, backupWaitMs, name);
      const start = performance.now();
      try {
        await session`SELECT set_config('lock_timeout', ${plan.kind === "transaction" ? "1s" : "30s"}, false)`;
        await session`SELECT set_config('statement_timeout', ${plan.kind === "transaction" ? "10s" : "30min"}, false)`;
        if (plan.kind === "index") {
          // A concurrent build's internal transactions cannot be wrapped in our transaction. Its
          // retry must not trust IF NOT EXISTS: an interrupted build leaves an invalid index of that name.
          await session.unsafe(text);
          await verifyIndex(session, text, plan);
          await session`INSERT INTO schema_migrations (name) VALUES (${name})`;
        } else if (plan.kind === "indexDrop") {
          // Also outside a transaction. IF EXISTS makes the retry after interrupted bookkeeping a no-op,
          // and the check below refuses to record a drop that left the index in place.
          const indexName = indexCatalogName(plan.index);
          await session.unsafe(text);
          const remaining = await session<{ schema: string }[]>`
            SELECT n.nspname AS schema FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE c.relname = ${indexName} AND c.relkind = 'i'`;
          if (remaining.length) throw new Error(`index ${plan.index} is still present after DROP INDEX CONCURRENTLY (${remaining.map((row) => row.schema).join(", ")}); inspect it before retrying`);
          await session`INSERT INTO schema_migrations (name) VALUES (${name})`;
        } else {
          await session`BEGIN`;
          try {
            await session.unsafe(text);
            await session`INSERT INTO schema_migrations (name) VALUES (${name})`;
            await session`COMMIT`;
          } catch (error) {
            await session`ROLLBACK`;
            throw error;
          }
        }
      } catch (error) {
        throw new Error(`migration ${name} failed after ${Math.round(performance.now() - start)}ms: ${(error as Error).message}`, { cause: error });
      }
      console.log(`applied ${name} (${Math.round(performance.now() - start)}ms, ${plan.kind})`);
      count++;
    }
    console.log(count === 0 ? "database is up to date" : `${count} migration(s) applied`);
    return count;
  } finally {
    try {
      if (locked) await session`SELECT pg_advisory_unlock(hashtext('gamesnews.migrations'))`;
      await session`RESET lock_timeout`; await session`RESET statement_timeout`;
    }
    finally { session.release(); }
  }
}

if (import.meta.main) {
  const { REPO_ROOT } = await import("@gamesnews/backend/config");
  const { closeDb, sql } = await import("@gamesnews/backend/db");
  // As long as the worker waits for a whole backup on stop: the dump is the first part of it.
  const { STOP_TIMEOUT_MS } = await import("@gamesnews/backend/jobs/queue");
  try { await runMigrations(sql, REPO_ROOT, { backupWaitMs: STOP_TIMEOUT_MS }); }
  finally { await closeDb(); }
}
