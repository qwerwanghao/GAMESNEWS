// A standalone test must fail if it accidentally starts querying a real database, including through
// an inherited environment. The test setup still enforces the test-only name and external-action valves.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isMainThread } from "node:worker_threads";

process.env.DATABASE_URL = "postgres://unreachable@127.0.0.1:1/standalone_test";
if (isMainThread) {
  const data = mkdtempSync(path.join(tmpdir(), "gamesnews-standalone-"));
  process.env.GAMESNEWS_DATA_DIR = data;
  process.on("exit", () => rmSync(data, { recursive: true, force: true }));
}
await import("./setup.ts");
