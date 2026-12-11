// Build the snapshot components the Pages exporter ships (deploy/pages/*.bundle.*), or with --check
// rebuild them in a temporary directory and fail when a committed copy no longer matches its sources.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

class BuildFailure extends Error {
  readonly code: number;
  constructor(message: string, code = 1) {
    super(message);
    this.code = code;
  }
}

const root = fileURLToPath(new URL("..", import.meta.url));
// rolldown comes with the web app's build tool; resolve it where that is declared.
const require = createRequire(path.join(root, "apps/web/package.json"));
const pkgPath = require.resolve("rolldown/package.json");
const rolldown = path.join(path.dirname(pkgPath), (require(pkgPath) as { bin: { rolldown: string } }).bin.rolldown);
const { isolatedDeclarationSync } = await import(pathToFileURL(require.resolve("rolldown/experimental")).href) as {
  isolatedDeclarationSync: (filename: string, sourceText: string) => { code: string; errors: Array<{ message?: string }> };
};
const { values } = parseArgs({ options: { check: { type: "boolean", default: false } } });

const tsconfig = ["--tsconfig", "apps/web/tsconfig.json"];
const browser = (entry: string, out: string) => [entry, ...tsconfig, "--platform", "browser", "--format", "iife", "--minify", "--transform.define", 'process.env.NODE_ENV:"production"', "--file", out];
const node = (entry: string, out: string) => [entry, ...tsconfig, "--platform", "node", "--format", "esm", "-e", "react", "-e", "react/jsx-runtime", "-e", "react-dom", "-e", "react-dom/server", "-e", "react-router", "--file", out];
type BuildTarget = { entry: string; output: string; args: (entry: string, out: string) => string[]; dts?: string };
const builds: BuildTarget[] = [
  { entry: "deploy/pages/river-entry.tsx", output: "deploy/pages/river.bundle.js", args: browser },
  { entry: "deploy/pages/report-entry.tsx", output: "deploy/pages/report.bundle.js", args: browser },
  { entry: "deploy/pages/story-entry.tsx", output: "deploy/pages/story.bundle.js", args: browser },
  { entry: "deploy/pages/hot-renderer.tsx", output: "deploy/pages/hot-renderer.bundle.mjs", args: node, dts: "deploy/pages/hot-renderer.bundle.d.mts" },
  { entry: "deploy/pages/timeline-renderer.tsx", output: "deploy/pages/timeline-renderer.bundle.mjs", args: node, dts: "deploy/pages/timeline-renderer.bundle.d.mts" },
  { entry: "deploy/pages/archive-renderer.tsx", output: "deploy/pages/archive-renderer.bundle.mjs", args: node, dts: "deploy/pages/archive-renderer.bundle.d.mts" },
];

function matchesCommitted(generatedPath: string, committedRelative: string): boolean {
  try {
    return readFileSync(generatedPath).equals(readFileSync(path.join(root, committedRelative)));
  } catch {
    return false;
  }
}

const scratch = values.check ? mkdtempSync(path.join(tmpdir(), "gamesnews-pages-bundles-")) : null;
try {
  const stale: string[] = [];
  for (const { entry, output, args, dts } of builds) {
    const file = scratch ? path.join(scratch, path.basename(output)) : path.join(root, output);
    const built = spawnSync(process.execPath, [rolldown, ...args(entry, file)], { cwd: root, encoding: "utf8" });
    if (built.status !== 0) {
      throw new BuildFailure((built.stderr || built.stdout || `Failed to build ${output}`).trim(), built.status ?? 1);
    }
    if (scratch && !matchesCommitted(file, output)) stale.push(output);
    else console.log(`${output}${scratch ? " is current" : ""}`);

    if (dts) {
      const source = readFileSync(path.join(root, entry), "utf8");
      const generated = isolatedDeclarationSync(entry, source);
      if (generated.errors.length) {
        const detail = generated.errors.map((err) => err.message || String(err)).join("\n");
        throw new BuildFailure(`Failed to emit declarations for ${entry}:\n${detail}`);
      }
      const dtsFile = scratch ? path.join(scratch, path.basename(dts)) : path.join(root, dts);
      writeFileSync(dtsFile, generated.code, "utf8");
      if (scratch && !matchesCommitted(dtsFile, dts)) stale.push(dts);
      else console.log(`${dts}${scratch ? " is current" : ""}`);
    }
  }
  if (stale.length) {
    throw new BuildFailure(`Stale after rebuilding from their sources: ${stale.join(", ")}\nRun: npm run build:pages`);
  }
} catch (error) {
  if (error instanceof BuildFailure) {
    if (error.message) console.error(error.message);
    process.exitCode = error.code;
  } else {
    throw error;
  }
} finally {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
}
