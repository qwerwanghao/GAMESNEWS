// Build the snapshot components the Pages exporter ships (deploy/pages/*.bundle.*), or with --check
// rebuild them in a temporary directory and fail when a committed copy no longer matches its sources.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(new URL("..", import.meta.url));
// rolldown comes with the web app's build tool; resolve it where that is declared.
const require = createRequire(path.join(root, "apps/web/package.json"));
const pkgPath = require.resolve("rolldown/package.json");
const rolldown = path.join(path.dirname(pkgPath), (require(pkgPath) as { bin: { rolldown: string } }).bin.rolldown);
const { values } = parseArgs({ options: { check: { type: "boolean", default: false } } });

const tsconfig = ["--tsconfig", "apps/web/tsconfig.json"];
const browser = (entry: string, out: string) => [entry, ...tsconfig, "--platform", "browser", "--format", "iife", "--minify", "--transform.define", 'process.env.NODE_ENV:"production"', "--file", out];
const node = (entry: string, out: string) => [entry, ...tsconfig, "--platform", "node", "--format", "esm", "-e", "react", "-e", "react/jsx-runtime", "-e", "react-dom", "-e", "react-dom/server", "-e", "react-router", "--file", out];
const builds: Array<[entry: string, output: string, args: (entry: string, out: string) => string[]]> = [
  ["deploy/pages/river-entry.tsx", "deploy/pages/river.bundle.js", browser],
  ["deploy/pages/report-entry.tsx", "deploy/pages/report.bundle.js", browser],
  ["deploy/pages/story-entry.tsx", "deploy/pages/story.bundle.js", browser],
  ["deploy/pages/hot-renderer.tsx", "deploy/pages/hot-renderer.bundle.mjs", node],
  ["deploy/pages/timeline-renderer.tsx", "deploy/pages/timeline-renderer.bundle.mjs", node],
  ["deploy/pages/archive-renderer.tsx", "deploy/pages/archive-renderer.bundle.mjs", node],
];

const scratch = values.check ? mkdtempSync(path.join(tmpdir(), "gamehot-pages-bundles-")) : null;
try {
  const stale: string[] = [];
  for (const [entry, output, args] of builds) {
    const file = scratch ? path.join(scratch, path.basename(output)) : path.join(root, output);
    const built = spawnSync(process.execPath, [rolldown, ...args(entry, file)], { cwd: root, encoding: "utf8" });
    if (built.status !== 0) {
      process.stderr.write(built.stderr || built.stdout);
      process.exit(built.status ?? 1);
    }
    if (scratch && !readFileSync(file).equals(readFileSync(path.join(root, output)))) stale.push(output);
    else console.log(`${output}${scratch ? " is current" : ""}`);
  }
  if (stale.length) {
    console.error(`Stale after rebuilding from their sources: ${stale.join(", ")}\nRun: npm run build:pages`);
    process.exit(1);
  }
} finally {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
}
