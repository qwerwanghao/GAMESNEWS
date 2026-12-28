// Incremental S3-compatible external media uploader for GitHub Pages snapshots (zero npm dependencies).
// Reuses the pure node:crypto AWS Signature V4 pattern from packages/backend/src/operations/backup.ts.
// Supports Cloudflare R2, Tencent COS, Aliyun OSS, AWS S3, and MinIO.
import { createHash, createHmac } from "node:crypto";
import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { fetchPagesTransfer, retryPagesTransfer } from "./pages-retry.ts";

export interface PagesMediaStoreConfig {
  secretId: string;
  secretKey: string;
  bucket: string;
  region: string;
  endpoint: string;
  pathStyle: boolean;
  prefix: string;
}

export interface MediaManifestEntry {
  sha256: string;
  bytes: number;
  uploadedAt: string;
}

export interface MediaManifest {
  version: 1;
  bucket: string;
  prefix: string;
  uploaded: Record<string, MediaManifestEntry>;
}

export interface SyncPagesMediaOptions {
  dir: string;
  manifestPath?: string;
  dryRun?: boolean;
  endpointOverride?: string;
  env?: NodeJS.ProcessEnv;
  concurrency?: number;
  timeoutMs?: number;
}

export interface SyncPagesMediaSummary {
  dir: string;
  bucket: string;
  prefix: string;
  dryRun: boolean;
  totalFiles: number;
  skippedManifest: number;
  skippedRemote: number;
  uploaded: number;
  wouldUpload: number;
  uploadedBytes: number;
}

const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";

const CONTENT_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".gif": "image/gif",
};

const sha256Hex = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
const hmac = (key: Buffer | string, data: string) => createHmac("sha256", key).update(data).digest();
const encodeRfc3986 = (segment: string) =>
  encodeURIComponent(segment).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);

function normalizeEndpoint(raw: string, allowHttp: boolean): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) throw new Error("Media store endpoint must not be empty");
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const parsed = new URL(withScheme);
  if (parsed.protocol !== "https:" && !(allowHttp && parsed.protocol === "http:")) {
    throw new Error(`Media store endpoint must use ${allowHttp ? "http or https" : "https"}: ${trimmed}`);
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("Media store endpoint must not contain credentials, query, or fragment");
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${cleanPath === "/" ? "" : cleanPath}`;
}

export function normalizePrefix(raw: string | undefined): string {
  return (raw ?? "")
    .trim()
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .filter(Boolean)
    .join("/");
}

export function resolveMediaStoreConfig(
  env: NodeJS.ProcessEnv = process.env,
  endpointOverride?: string,
): PagesMediaStoreConfig {
  const secretId = env.PAGES_MEDIA_STORE_SECRET_ID?.trim() ?? "";
  const secretKey = env.PAGES_MEDIA_STORE_SECRET_KEY?.trim() ?? "";
  const bucket = env.PAGES_MEDIA_STORE_BUCKET?.trim() ?? "";
  const region = env.PAGES_MEDIA_STORE_REGION?.trim() ?? "";
  const missing = [
    !secretId ? "PAGES_MEDIA_STORE_SECRET_ID" : null,
    !secretKey ? "PAGES_MEDIA_STORE_SECRET_KEY" : null,
    !bucket ? "PAGES_MEDIA_STORE_BUCKET" : null,
    !region ? "PAGES_MEDIA_STORE_REGION" : null,
  ].filter((name): name is string => name !== null);
  if (missing.length > 0) {
    throw new Error(`Missing required media store environment variable(s): ${missing.join(", ")}`);
  }
  const pathStyle = env.PAGES_MEDIA_STORE_PATH_STYLE === "true";
  const prefix = normalizePrefix(env.PAGES_MEDIA_STORE_PREFIX);
  const rawDomain = env.PAGES_MEDIA_STORE_DOMAIN?.trim() ?? "";
  const endpoint = endpointOverride
    ? normalizeEndpoint(endpointOverride, true)
    : rawDomain
      ? normalizeEndpoint(rawDomain, true)
      : pathStyle
        ? `https://s3.${region}.amazonaws.com`
        : `https://${bucket}.s3.${region}.amazonaws.com`;
  return { secretId, secretKey, bucket, region, endpoint, pathStyle, prefix };
}

/** AWS Signature V4 headers for one S3 request. */
export function signV4(opts: {
  method: string;
  url: URL;
  region: string;
  accessKey: string;
  secretKey: string;
  payloadHash: string;
  headers?: Record<string, string>;
  now?: Date;
}): Record<string, string> {
  const amzDate = (opts.now ?? new Date()).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const day = amzDate.slice(0, 8);
  const service = "s3";
  const headers: Record<string, string> = {
    ...(opts.headers ?? {}),
    host: opts.url.host,
    "x-amz-content-sha256": opts.payloadHash,
    "x-amz-date": amzDate,
  };
  const names = Object.keys(headers).map((h) => h.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
  const canonicalQuery = [...opts.url.searchParams.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
    .join("&");
  const canonicalPath = opts.url.pathname.split("/").map((segment) => encodeRfc3986(decodeURIComponent(segment))).join("/");
  const canonical = [
    opts.method,
    canonicalPath,
    canonicalQuery,
    names.map((n) => `${n}:${lower[n]}\n`).join(""),
    names.join(";"),
    opts.payloadHash,
  ].join("\n");
  const scope = `${day}/${opts.region}/${service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonical)].join("\n");
  const kSigning = hmac(hmac(hmac(hmac(`AWS4${opts.secretKey}`, day), opts.region), service), "aws4_request");
  const signature = createHmac("sha256", kSigning).update(toSign).digest("hex");
  return {
    ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${opts.accessKey}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`,
  };
}

function objectUrl(cfg: PagesMediaStoreConfig, relPath: string): { url: URL; key: string } {
  const key = cfg.prefix ? `${cfg.prefix}/${relPath}` : relPath;
  const encodedKey = key.split("/").map(encodeRfc3986).join("/");
  const suffix = cfg.pathStyle ? `${encodeRfc3986(cfg.bucket)}/${encodedKey}` : encodedKey;
  return { url: new URL(`${cfg.endpoint}/${suffix}`), key };
}

async function readManifest(manifestPath: string, bucket: string, prefix: string): Promise<MediaManifest> {
  const empty: MediaManifest = { version: 1, bucket, prefix, uploaded: {} };
  try {
    const raw = JSON.parse(await readFile(manifestPath, "utf8")) as Partial<MediaManifest>;
    if (
      raw.version !== 1
      || raw.bucket !== bucket
      || raw.prefix !== prefix
      || !raw.uploaded
      || typeof raw.uploaded !== "object"
      || Array.isArray(raw.uploaded)
    ) {
      return empty;
    }
    return { version: 1, bucket, prefix, uploaded: { ...raw.uploaded } };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return empty;
    throw new Error(`Failed to read media sync manifest ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function writeManifest(manifestPath: string, manifest: MediaManifest): Promise<void> {
  await mkdir(path.dirname(manifestPath), { recursive: true });
  const tmp = `${manifestPath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  await rename(tmp, manifestPath);
}

async function listMediaFiles(rootDir: string): Promise<Array<{ relPath: string; fullPath: string; contentType: string }>> {
  const mediaDir = path.join(rootDir, "media");
  const info = await stat(mediaDir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!info) return [];
  if (!info.isDirectory()) throw new Error(`Expected media directory at ${mediaDir}`);
  const entries = await readdir(mediaDir, { withFileTypes: true });
  const files: Array<{ relPath: string; fullPath: string; contentType: string }> = [];
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    if (entry.isSymbolicLink()) throw new Error(`Refusing symlink in external media directory: media/${entry.name}`);
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    const contentType = CONTENT_TYPES[ext];
    if (!contentType) throw new Error(`Unsupported media file extension: media/${entry.name}`);
    files.push({
      relPath: `media/${entry.name}`,
      fullPath: path.join(mediaDir, entry.name),
      contentType,
    });
  }
  return files;
}

export async function syncPagesMedia(opts: SyncPagesMediaOptions): Promise<SyncPagesMediaSummary> {
  const cfg = resolveMediaStoreConfig(opts.env ?? process.env, opts.endpointOverride);
  const dryRun = opts.dryRun === true;
  const manifestPath = path.resolve(opts.manifestPath ?? path.join(homedir(), ".local/state/gamesnews/pages-media-manifest.json"));
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const concurrency = Math.max(1, Math.min(12, opts.concurrency ?? 6));
  const manifest = await readManifest(manifestPath, cfg.bucket, cfg.prefix);
  const files = await listMediaFiles(path.resolve(opts.dir));

  let skippedManifest = 0;
  let skippedRemote = 0;
  let uploaded = 0;
  let wouldUpload = 0;
  let uploadedBytes = 0;
  let manifestDirty = false;

  const processOne = async (file: { relPath: string; fullPath: string; contentType: string }) => {
    const bytes = await readFile(file.fullPath);
    const sha256 = sha256Hex(bytes);
    const known = manifest.uploaded[file.relPath];
    if (known && known.sha256 === sha256 && known.bytes === bytes.byteLength) {
      skippedManifest += 1;
      return;
    }
    const { url, key } = objectUrl(cfg, file.relPath);
    const headHeaders = signV4({
      method: "HEAD",
      url,
      region: cfg.region,
      accessKey: cfg.secretId,
      secretKey: cfg.secretKey,
      payloadHash: EMPTY_SHA256,
    });
    const headRes = await fetchPagesTransfer(url, { method: "HEAD", headers: headHeaders, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
    if (headRes.status === 200) {
      manifest.uploaded[file.relPath] = { sha256, bytes: bytes.byteLength, uploadedAt: new Date().toISOString() };
      manifestDirty = true;
      skippedRemote += 1;
      return;
    }
    if (headRes.status !== 404) {
      throw new Error(`HEAD ${key} failed: HTTP ${headRes.status}`);
    }
    if (dryRun) {
      wouldUpload += 1;
      uploadedBytes += bytes.byteLength;
      return;
    }
    const putHeaders = signV4({
      method: "PUT",
      url,
      region: cfg.region,
      accessKey: cfg.secretId,
      secretKey: cfg.secretKey,
      payloadHash: sha256,
      headers: {
        "content-type": file.contentType,
        "content-length": String(bytes.byteLength),
        "cache-control": IMMUTABLE_CACHE_CONTROL,
      },
    });
    const putRes = await fetchPagesTransfer(url, {
      method: "PUT",
      headers: putHeaders,
      body: bytes,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!putRes.ok) {
      const body = (await putRes.text().catch(() => "")).slice(0, 300);
      throw new Error(`PUT ${key} failed: HTTP ${putRes.status}${body ? ` ${body}` : ""}`);
    }
    manifest.uploaded[file.relPath] = { sha256, bytes: bytes.byteLength, uploadedAt: new Date().toISOString() };
    manifestDirty = true;
    uploaded += 1;
    uploadedBytes += bytes.byteLength;
  };

  let firstError: unknown = null;
  try {
    for (let i = 0; i < files.length; i += concurrency) {
      const batch = files.slice(i, i + concurrency);
      const settled = await Promise.allSettled(batch.map((file) => retryPagesTransfer(file.relPath, () => processOne(file))));
      const failed = settled.find((item): item is PromiseRejectedResult => item.status === "rejected");
      if (failed) {
        firstError = failed.reason;
        break;
      }
    }
  } finally {
    if (!dryRun && manifestDirty) {
      await writeManifest(manifestPath, manifest);
    }
  }
  if (firstError !== null) throw firstError;

  return {
    dir: path.resolve(opts.dir),
    bucket: cfg.bucket,
    prefix: cfg.prefix,
    dryRun,
    totalFiles: files.length,
    skippedManifest,
    skippedRemote,
    uploaded,
    wouldUpload,
    uploadedBytes,
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      dir: { type: "string" },
      manifest: { type: "string" },
      endpoint: { type: "string" },
      "dry-run": { type: "boolean", default: false },
    },
  });
  if (!values.dir) {
    throw new Error("Usage: node scripts/pages-media-sync.ts --dir <external-media-dir> [--manifest <path>] [--endpoint <url>] [--dry-run]");
  }
  const summary = await syncPagesMedia({
    dir: values.dir,
    manifestPath: values.manifest,
    endpointOverride: values.endpoint,
    dryRun: values["dry-run"] === true,
  });
  console.log(`Pages media sync ${JSON.stringify(summary)}`);
}

if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
