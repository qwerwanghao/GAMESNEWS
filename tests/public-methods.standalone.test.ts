// Rejected public methods have one protocol response, even when their body cannot be parsed.
// Failure modes: body parsing masks 405, CORS is missing on the error, and TRACE falls into 404.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { after, test } from "node:test";
import type { InjectOptions } from "fastify";
import { config } from "@gamesnews/backend/config";
import { buildApp } from "../apps/api/src/app.ts";
import { clientIp } from "@gamesnews/backend/http/respond";

const app = await buildApp();
app.get("/test/headers", async (_req, reply) => reply
  .header("X-Content-Type-Options", "nosniff").header("Referrer-Policy", "no-referrer").send());
after(() => app.close());

test("public read-only endpoints reject methods before interpreting their bodies", async () => {
  for (const url of ["/api/v1", "/api/v1/items", "/openapi-v1.json"]) {
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "TRACE"] as const) {
      for (const contentType of ["application/json", "application/octet-stream"]) {
        // Fastify and the injector accept TRACE at runtime; light-my-request omits it from its type.
        const res = await app.inject({ method: method as InjectOptions["method"], url, headers: { "content-type": contentType }, payload: "{" });
        assert.equal(res.statusCode, 405, `${method} ${url} ${contentType}`);
        assert.equal(res.json().code, "method_not_allowed");
        assert.equal(res.headers["access-control-allow-origin"], "*");
        assert.equal(res.headers.allow, "GET, HEAD, OPTIONS");
        assert.equal(res.headers["cache-control"], "no-store");
      }
    }
  }
});

test("API responses have security defaults and preserve route-specific policies", async () => {
  for (const url of ["/api/auth/options", "/api/nonexistent"]) {
    const response = await app.inject(url);
    assert.equal(response.headers["x-content-type-options"], "nosniff");
    assert.equal(response.headers["referrer-policy"], "strict-origin-when-cross-origin");
  }
  assert.equal((await app.inject("/test/headers")).headers["referrer-policy"], "no-referrer");

  const logo = await app.inject("/logo.svg");
  assert.equal(logo.statusCode, 200);
  assert.equal(logo.headers["content-type"], "image/svg+xml");
  assert.equal(logo.headers["content-security-policy"], "default-src 'none'; sandbox");
  const unchanged = await app.inject({ url: "/logo.svg", headers: { "if-none-match": logo.headers.etag! } });
  assert.equal(unchanged.statusCode, 304);
  assert.equal(unchanged.headers["content-security-policy"], "default-src 'none'; sandbox");
});

test("malformed image proxy queries answer 400 with no caching", async () => {
  for (const query of ["u=%00", "u=example&u=%00", "u%00=example"]) {
    const response = await app.inject(`/api/img-proxy?${query}`);
    assert.equal(response.statusCode, 400);
    assert.equal(response.headers["cache-control"], "no-store");
  }
});

test("only a trusted proxy peer supplies the visitor address and protocol", async () => {
  const saved = process.env.TRUST_PROXY;
  try {
    for (const trust of ["false", "true"]) {
      process.env.TRUST_PROXY = trust;
      const api = await buildApp();
      api.get("/test/client", async (req) => ({ ip: clientIp(req), protocol: req.protocol }));
      try {
        const headers = { "x-real-ip": "198.51.100.2", "x-forwarded-for": "198.51.100.3, 198.51.100.4", "x-forwarded-proto": "https" };
        const direct = await api.inject({ url: "/test/client", remoteAddress: "203.0.113.1", headers });
        assert.deepEqual(direct.json(), { ip: "203.0.113.1", protocol: "http" });
        const local = await api.inject({ url: "/test/client", remoteAddress: "127.0.0.1", headers });
        assert.deepEqual(local.json(), trust === "true"
          ? { ip: "198.51.100.4", protocol: "https" }
          : { ip: "127.0.0.1", protocol: "http" });
      } finally {
        await api.close();
      }
    }
  } finally {
    if (saved === undefined) delete process.env.TRUST_PROXY; else process.env.TRUST_PROXY = saved;
  }
});

test("blocked password attempts neither consume global slots nor extend the window", async (t) => {
  const original = config.adminPassword;
  config.adminPassword = null;
  const start = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const attempt = async (address: number, forwarded = 1) => {
    const response = await app.inject({
      method: "POST", url: "/api/auth/password", remoteAddress: `203.0.113.${address}`,
      headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": `198.51.100.${forwarded}` },
      payload: "password=wrong",
    });
    assert.equal(response.statusCode, 303);
    return new URL(response.headers.location!, "http://localhost").searchParams.get("error");
  };
  try {
    for (let i = 0; i < 10; i++) assert.equal(await attempt(1), "unset");
    t.mock.timers.setTime(start + 14 * 60_000);
    for (let i = 0; i < 60; i++) assert.equal(await attempt(1, i + 1), "too-many");
    for (let i = 2; i <= 41; i++) assert.equal(await attempt(i), "unset");
    assert.equal(await attempt(42), "too-many");
    t.mock.timers.setTime(start + 15 * 60_000);
    assert.equal(await attempt(42), "unset");
    assert.equal(await attempt(1), "unset");
  } finally {
    config.adminPassword = original;
  }
});

test("either production indicator enforces the secret floor, configured login and no development bypass", () => {
  for (const [NODE_ENV, GAMESNEWS_ENVIRONMENT] of [["production", "staging"], ["development", "production"]]) {
    execFileSync(process.execPath, ["--input-type=module", "--eval", `
      import assert from "node:assert/strict";
      import { assertProductionSecrets } from "@gamesnews/backend/config";
      import { sessionPrincipal } from "@gamesnews/backend/admin/auth";
      const secrets = [["auth", "TEST_STARTUP_SECRET"]];
      assert.throws(() => assertProductionSecrets(secrets), /TEST_STARTUP_SECRET.*DEV_AUTH_ROLE/);
      assert.equal(await sessionPrincipal(undefined), null);
      delete process.env.DEV_AUTH_ROLE;
      process.env.TEST_STARTUP_SECRET = "a".repeat(23);
      assert.throws(() => assertProductionSecrets(secrets), /TEST_STARTUP_SECRET/);
      process.env.TEST_STARTUP_SECRET += "b";
      assert.doesNotThrow(() => assertProductionSecrets(secrets));
    `], { env: { ...process.env, NODE_ENV, GAMESNEWS_ENVIRONMENT, ALLOW_PRIVATE_NETWORK_FETCH: "false", DEV_AUTH_ROLE: "admin", TEST_STARTUP_SECRET: "" } });
    const env = { ...process.env, NODE_ENV, GAMESNEWS_ENVIRONMENT,
      SESSION_SECRET: "synthetic-session-secret-for-test",
      IMG_PROXY_SIGN_SECRET: "synthetic-image-secret-for-test",
      ALLOW_PRIVATE_NETWORK_FETCH: "false", ADMIN_PASSWORD: "", FEISHU_LOGIN_APP_ID: "", API_PORT: "0" };
    for (const name of Object.keys(env)) if (name.startsWith("DEV_AUTH_")) delete env[name as keyof typeof env];
    const api = spawnSync(process.execPath, ["apps/api/src/main.ts"], { env, encoding: "utf8", timeout: 30_000 });
    assert.equal(api.status, 1, `signal=${api.signal ?? "none"} err=${api.error?.message ?? ""} stderr=${api.stderr}`);
    assert.match(api.stderr, /set ADMIN_PASSWORD \(at least 12 characters\) or configure Feishu sign-in/);
  }
});
