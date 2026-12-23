// Shared setup for the invariant tests (node --test tests/). They write rows, so they refuse to run
// unless DATABASE_URL names a throwaway database ending in _test or _ci.
// Secrets are test values set here, never real credentials; paid providers are pointed at local stubs
// by the tests that need them, and the push valves stay off. npm test gives each database test file its own copy of
// the database (databases.ts).
import { createHash } from "node:crypto";
import dns from "node:dns";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import { beijingAt } from "@gamesnews/contracts/time";
import { EDITION_TIMES } from "@gamesnews/site";
import { DEFAULTS, PRESETS } from "@gamesnews/site/models";

const database = new URL(process.env.DATABASE_URL ?? "postgres://unset/unset").pathname.slice(1);
if (!/_(test|ci)$/.test(database)) {
  throw new Error(`Invariant tests write rows: point DATABASE_URL at a throwaway database named *_test or *_ci (got "${database}")`);
}
// Sanitize before config.ts or a model provider can cache the host's configuration. The preload
// also runs in Node subprocesses, which may inherit explicitly configured local stubs from a test.
if (process.env.GAMESNEWS_TEST_NETWORK_PRELOAD !== import.meta.url) {
  for (const key of Object.keys(process.env)) {
    if (/(?:^|_)proxy(?:_url)?$|^NODE_USE_ENV_PROXY$|^(?:LLM|EMBEDDING|FEISHU|DINGTALK|INDEXNOW|BAIDU|WEBHOOK_HUB|DB_BACKUP_STORE|SOCIALDATA|DAJIALA|JINA|ITAD)_|_(?:API_KEY|BASE_URL|MODEL)$|^(?:GITHUB_TOKEN|FREEZE_ARTICLES_BEFORE)$/i.test(key)) {
      delete process.env[key];
    }
  }
  for (const { apiKeyEnv, baseUrlEnv } of Object.values(PRESETS)) {
    delete process.env[apiKeyEnv];
    delete process.env[baseUrlEnv];
  }
  process.env.GAMESNEWS_TEST_NETWORK_PRELOAD = import.meta.url;
  process.env.NODE_OPTIONS = [process.env.NODE_OPTIONS, `--import=${import.meta.url}`].filter(Boolean).join(" ");
}

const loopback = new net.BlockList();
loopback.addSubnet("127.0.0.0", 8);
loopback.addAddress("::1", "ipv6");
const isLoopback = (host: string) => {
  switch (net.isIP(host)) {
    case 4: return loopback.check(host);
    case 6: return loopback.check(host, "ipv6");
    default: return /^localhost\.?$/i.test(host);
  }
};

const blocked = (host: string) => new Error(`Test network blocked a non-loopback request to ${host}`);
const lookup = dns.lookup;
dns.lookup = function (host: string, ...args: unknown[]) {
  // Avoid DNS for arbitrary names, including a lookup done before a guarded fetch opens a socket.
  if (!isLoopback(host)) {
    const callback = args.at(-1) as (error: Error) => void;
    queueMicrotask(() => callback(blocked(host)));
    return;
  }
  return Reflect.apply(lookup, dns, [host, ...args]);
} as typeof lookup;
const lookupPromise = dns.promises.lookup;
dns.promises.lookup = function (host: string, ...args: unknown[]) {
  if (!isLoopback(host)) return Promise.reject(blocked(host));
  return Reflect.apply(lookupPromise, dns.promises, [host, ...args]);
} as typeof lookupPromise;
syncBuiltinESMExports();

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
  // net and tls can pass the normalized [options, callback] tuple internally.
  const [first, second] = Array.isArray(args[0]) ? args[0] : args;
  if (first && typeof first === "object") {
    const options = first as net.TcpNetConnectOpts & net.IpcNetConnectOpts;
    const { host = "localhost", path, lookup: customLookup } = options;
    if (!path && (net.isIP(host) || !customLookup)) {
      if (!isLoopback(host)) throw blocked(host);
    } else if (!path && customLookup) {
      // Tests can substitute a local address to exercise the production DNS guard. Node
      // connects directly to the callback's answer, so check every address in that answer.
      const localLookup: NonNullable<net.TcpNetConnectOpts["lookup"]> = (name, opts, callback) => {
        customLookup(name, opts, (error, address, family) => {
          const addresses = Array.isArray(address) ? address.map((entry) => entry.address) : [address];
          const external = !error && addresses.find((value) => !net.isIP(value) || !isLoopback(value));
          callback(external ? blocked(external) : error, address, family);
        });
      };
      return Reflect.apply(connect, this, [{ ...options, lookup: localLookup }, second]);
    }
  } else if (typeof first === "number" || (typeof first === "string" && /^\d+$/.test(first))) {
    if (typeof second === "string" && !isLoopback(second)) throw blocked(second);
  }
  return Reflect.apply(connect, this, args);
};

process.env.GAMESNEWS_CREDENTIALS_DIR = "/nonexistent-test-credentials";
process.env.SESSION_SECRET ??= "test-session-secret-0123456789";
process.env.IMG_PROXY_SIGN_SECRET ??= "test-img-secret-0123456789";
process.env.FEISHU_CONTENT_PUSH_ENABLED = "false";
process.env.FEISHU_INTERNAL_ENABLED = "false";
process.env.DINGTALK_CONTENT_PUSH_ENABLED = "false";
process.env.INDEXNOW_SUBMIT_ENABLED = "false";
process.env.BAIDU_PUSH_ENABLED = "false";
process.env.LOG_LEVEL ??= "error";
// Paid providers are local stubs in these tests: calls and collection may run (the valves default off).
process.env.MODEL_CALLS_ENABLED ??= "true";
process.env.COLLECT_ENABLED ??= "true";
// Existing model-pipeline invariant tests exercise the legacy engine; the new rules tests override
// this to verify the production default without any model calls beyond compact scoring.
process.env.GAMESNEWS_PIPELINE_ENGINE ??= "model";
// The tests were written against named model presets, one per step (each provider is pointed at a
// local stub by the test that needs it). A step the site leaves on the `default` model gets its
// preset here; tests/default-model.test.ts covers the default.
const STEP_MODELS: Record<string, [env: string, model: string]> = {
  prefilter: ["PREFILTER_MODEL", "qwen3.7-flash"], score: ["SCORE_MODEL", "glm-5.3-flash-selection"], understand: ["UNDERSTAND_MODEL", "glm-5.3-flash"],
  summarize: ["SUMMARIZE_MODEL", "deepseek-flash"], structure: ["STRUCTURE_MODEL", "qwen3.8-flash"], group: ["GROUP_MODEL", "deepseek-flash"],
  groupReview: ["GROUP_REVIEW_MODEL", "mimo-v2.6-flash"], digest: ["DIGEST_MODEL", "deepseek-flash"], report: ["REPORT_MODEL", "deepseek-flash"],
  translate: ["TRANSLATE_MODEL", "deepseek-flash"], wording: ["WORDING_MODEL", "deepseek-flash"], feedback: ["FEEDBACK_MODEL", "qwen3.7-flash"],
};
for (const [step, [env, model]] of Object.entries(STEP_MODELS)) if (!DEFAULTS[step]) process.env[env] ??= model;

/**
 * Sends the calls of the named model presets to a stub: sets each one's address and key variables, which
 * the site's presets name. By default the providers of the article analysis (DashScope, GLM, DeepSeek).
 */
export function pointModels(url: string, models = ["qwen3.7-flash", "glm-5.3-flash", "deepseek-flash"], env: NodeJS.ProcessEnv = process.env) {
  for (const name of models) {
    const preset = PRESETS[name];
    if (!preset) throw new Error(`the site has no model preset ${name}`);
    env[preset.baseUrlEnv] = `${url}/v1`;
    env[preset.apiKeyEnv] = "test-key";
  }
}

/**
 * A local HTTP stub standing in for a paid provider; `answer` builds every response from the request
 * (it may wait, to hold a request open while a test changes something).
 */
export async function stub(answer: (hit: number, req: { url: string; body: string }) => unknown) {
  let hits = 0;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", async () => {
      hits += 1;
      const out = await answer(hits, { url: req.url ?? "/", body: Buffer.concat(chunks).toString("utf8") });
      const reply = out instanceof Reply ? out : { status: 200, json: out };
      res.writeHead(reply.status, { "content-type": "application/json" });
      res.end(JSON.stringify(reply.json));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}`, hits: () => hits, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

/**
 * The embeddings provider as a stub of its own (DASHSCOPE_BASE_URL), so chat stubs count only their
 * calls. A text's vector marks the pairs of adjacent characters it contains, hashed into the model's
 * 1,024 dimensions: texts that share wording come out close, texts that share none do not.
 */
export async function embeddingsStub() {
  const vector = (text: string) => {
    const out = Array<number>(1024).fill(0);
    const chars = [...text.replace(/\s+/g, "")];
    for (let i = 0; i + 1 < chars.length; i++) out[createHash("sha256").update(chars[i]! + chars[i + 1]!).digest().readUInt16BE(0) % 1024] = 1;
    return out;
  };
  const server = await stub((_hit, req) => ({ data: (JSON.parse(req.body).input as string[]).map((text, index) => ({ index, embedding: vector(text) })) }));
  process.env.DASHSCOPE_BASE_URL = `${server.url}/v1`;
  process.env.DASHSCOPE_API_KEY = "test-key";
  return server;
}

/** A stub answer with its own status (e.g. a provider's 503); anything else is a 200 JSON body. */
export class Reply {
  readonly status: number;
  readonly json: unknown;
  constructor(status: number, json: unknown) {
    this.status = status;
    this.json = json;
  }
}

/** A promise with its resolve function, to hold a stub's answer until a test releases it. */
export function gate<T = void>() {
  let open!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (open = resolve));
  return { promise, open };
}

/** A short unique tag for the rows a test creates. */
export const tag = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

/** `seconds` after the site's edition time of a report kind on a Beijing date (EDITION_TIMES), so tests follow the site's schedule. */
export const editionAt = (kind: keyof typeof EDITION_TIMES, date: string, seconds = 0) => new Date(beijingAt(date, EDITION_TIMES[kind]).getTime() + seconds * 1000);
