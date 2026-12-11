// Every database test file runs on its own copy of the database, so the files run in parallel
// without sharing rows, paid-service budgets or an order (package.json). DATABASE_URL names the
// test server and a throwaway name ending in _test or _ci (setup.ts refuses anything else).
// Global setup creates a fresh template for this run and migrates it; as a preload in each
// file's process it copies the template and gives the file its own data and temporary folders.
// *.standalone.test.ts need no database copy; npm run test:standalone runs them without a database.
import "./setup.ts";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isMainThread } from "node:worker_threads";
import postgres from "postgres";

const template = new URL(process.env.DATABASE_URL!);
const name = decodeURIComponent(template.pathname.slice(1));
const suffix = name.slice(name.lastIndexOf("_") + 1);
const runId = process.env.GAMESNEWS_TEST_RUN_ID;
const prefix = (id: string) => `gamesnews_test_${id}_`;
const templateName = (id: string) => `${prefix(id)}template_${suffix}`;

function urlOf(database: string) {
  const url = new URL(template);
  url.pathname = `/${database}`;
  return url.toString();
}

async function onServer(fn: (db: postgres.Sql) => Promise<unknown>) {
  const db = postgres(urlOf("postgres"), { max: 1, onnotice: () => {} });
  try {
    await fn(db);
  } finally {
    await db.end();
  }
}

const dropCopies = (id: string) =>
  onServer(async (db) => {
    const pattern = `^${prefix(id)}(?:template|f[0-9]+)_${suffix}$`;
    for (const { datname } of await db<{ datname: string }[]>`SELECT datname FROM pg_database WHERE datname ~ ${pattern}`) {
      await db`DROP DATABASE IF EXISTS ${db(datname)} WITH (FORCE)`;
    }
  });

export async function globalSetup() {
  const id = randomBytes(12).toString("hex");
  process.env.GAMESNEWS_TEST_RUN_ID = id;
  const source = templateName(id);
  await onServer((db) => db`CREATE DATABASE ${db(source)}`);
  try {
    execFileSync(process.execPath, [fileURLToPath(new URL("../scripts/migrate.ts", import.meta.url))], {
      env: { ...process.env, DATABASE_URL: urlOf(source) }, stdio: ["ignore", "ignore", "inherit"],
    });
  } catch (error) {
    await dropCopies(id);
    throw error;
  }
}

// Each file's scratch folder is named after the runner, so a run removes only its own leftovers.
const scratchPrefix = (runner: number) => `gamesnews-test-${runner}-`;

export async function globalTeardown() {
  try {
    if (process.env.GAMESNEWS_TEST_RUN_ID) await dropCopies(process.env.GAMESNEWS_TEST_RUN_ID);
  } finally {
    for (const entry of readdirSync(tmpdir())) {
      if (entry.startsWith(scratchPrefix(process.pid))) rmSync(path.join(tmpdir(), entry), { recursive: true, force: true }); // a crashed file's
    }
  }
}

// Worker threads a file starts inherit the preload and its copy.
if (process.env.NODE_TEST_CONTEXT && isMainThread) {
  if (process.argv[1]?.endsWith(".standalone.test.ts")) {
    await import("./standalone.ts");
  } else {
    if (!runId || !/^[a-f0-9]{24}$/.test(runId)) throw new Error("Missing test run ID");
    const copy = `${prefix(runId)}f${process.pid}_${suffix}`;
    await onServer((db) => db`CREATE DATABASE ${db(copy)} TEMPLATE ${db(templateName(runId))}`);
    process.env.DATABASE_URL = urlOf(copy);
    const scratch = mkdtempSync(path.join(tmpdir(), scratchPrefix(process.ppid)));
    for (const dir of ["data", "tmp"]) mkdirSync(path.join(scratch, dir));
    process.env.GAMESNEWS_DATA_DIR = path.join(scratch, "data");
    process.env.TMPDIR = path.join(scratch, "tmp"); // os.tmpdir(): whatever the file creates goes with it
    process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
  }
}
