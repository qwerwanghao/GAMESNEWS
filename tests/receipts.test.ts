// Paid requests: an answer already received is reused, every request actually sent counts against the
// budget (retries of one logical request included), a lost answer is bought again at most once, an
// answer cut off at the output limit says so, and the valve stops calls before they are sent.
import { gate, stub, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { contentChain } from "@gamesnews/backend/admin/content";
import { after, test } from "node:test";
import { z } from "zod";
import { config } from "@gamesnews/backend/config";
import { closeDb, sql } from "@gamesnews/backend/db";
import { chatJson } from "@gamesnews/backend/providers/llm";
import { rejectedImage, isContentFilter, assertAccepted, failureKind, ProviderRejectedError, BudgetExceededError, BudgetNotConfiguredError, logicalKeyFor, markStalePendingReceipts, ModelOutputError, paidRequest, providerStopKey, ReceiptUnknownError } from "@gamesnews/backend/providers/receipts";
import { autoReleaseUnknownReceipts } from "@gamesnews/backend/operations/recover";

const usage = { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 };
let answer: (hit: number) => string = () => '{"ok":true}';
const provider = await stub((hit) => ({ id: `stub-${hit}`, choices: [{ message: { content: answer(hit) } }], usage }));
process.env.DEEPSEEK_BASE_URL = `${provider.url}/v1`;
process.env.DEEPSEEK_API_KEY = "test-key";

const ask = (subject: string) =>
  chatJson({ model: "deepseek-flash", purpose: "invariant_test", subject, promptVersion: "t1", system: "s", user: `input ${subject}`, schema: z.object({ ok: z.boolean() }) });

after(async () => {
  await provider.close();
  await closeDb();
});

// HTTP 429 also carries account/plan refusals; the same "insufficient_quota" code means
// temporary TPM throttling at DashScope. A generic quota match gets both decisions wrong.
test("429 distinguishes documented spending refusals from request and token rate limits", () => {
  const cases: [string, unknown, "refused" | "outage"][] = [
    ["llm", { type: "GoUsageLimitError", message: "Go usage limit exceeded" }, "refused"],
    ["llm", { type: "error", error: { type: "GoUsageLimitError", message: "Go usage limit exceeded" } }, "refused"],
    ["llm", { error: { type: "FreeUsageLimitError", message: "Rate limit exceeded. Please try again later." } }, "refused"],
    ["zhipu", { error: { code: "1113", message: "account unavailable" } }, "refused"],
    ["zhipu", { error: { code: 1308, message: "usage window exhausted" } }, "refused"],
    ["zhipu", { error: { code: "1309", message: "subscription expired" } }, "refused"],
    ["zhipu", { error: { code: "1310", message: "weekly or monthly limit reached" } }, "refused"],
    ["dashscope", { code: "BudgetLimitExceeded", message: "budget reached" }, "refused"],
    ["dashscope", { error: { code: "PrepaidBillOverdue", message: "service expired" } }, "refused"],
    ["dashscope", { error: { code: "PostpaidBillOverdue", message: "service expired" } }, "refused"],
    ["dashscope", { code: "CommodityNotPurchased", message: "subscription missing" }, "refused"],
    ["dashscope", { code: "Throttling.AllocationQuota", message: "Free allocated quota exceeded." }, "refused"],
    ["llm", { error: { message: "x".repeat(900), code: "credit_balance_exhausted" } }, "refused"],
    ["llm", { error: { code: "organization_usage_limit_exceeded" } }, "refused"],
    ["llm", { error: { code: "organization_spend_limit_exceeded" } }, "refused"],
    ["llm", { error: { code: "project_spend_limit_exceeded" } }, "refused"],
    ["mimo", { error: { message: "Insufficient balance" } }, "refused"],
    ["zhipu", { error: { code: "1302", message: "请求频率过高" } }, "outage"],
    ["zhipu", { error: { code: "1305", message: "服务暂时不可用" } }, "outage"],
    ["dashscope", { error: { code: "insufficient_quota", message: "You exceeded your current quota, please check your plan and billing details." } }, "outage"],
    ["dashscope", { code: "Throttling.AllocationQuota", message: "Allocated quota exceeded, please increase your quota limit." }, "outage"],
    ["dashscope", { code: "Throttling.RateQuota", message: "Requests rate limit exceeded, please try again later." }, "outage"],
    ["dashscope", { code: "Throttling.ResourceExhausted", message: "Too many requests." }, "outage"],
    ["deepseek", { error: { message: "Rate limit reached" } }, "outage"],
    ["mimo", { error: { message: "quota exceeded" } }, "outage"],
    ["llm", { error: { code: "insufficient_quota", message: "quota exceeded" } }, "outage"],
    ["llm", { error: { code: "slow_down", message: "rate limit reached" } }, "outage"],
  ];
  for (const [service, response, expected] of cases) {
    assert.throws(() => assertAccepted(service, 429, JSON.stringify(response)), (error: unknown) => {
      assert.ok(error instanceof ProviderRejectedError);
      assert.equal(failureKind(error), expected, `${service}: ${JSON.stringify(response)}`);
      return true;
    });
  }
});

test("the migrations seed a budget for every paid service", async () => {
  const rows = await sql<{ service: string }[]>`SELECT service FROM budgets`;
  const services = new Set(rows.map((r) => r.service));
  for (const s of ["jina", "socialdata", "dajiala", "zhipu", "deepseek", "mimo", "dashscope"]) assert.ok(services.has(s), `no budget for ${s}`);
});

// A service whose row an operator removed (or never added) is not called without a limit: the request is
// refused before it leaves, and the article waiting on it keeps its place (failureKind "budget").
test("a paid service without a budget row is refused instead of sent unbudgeted", async () => {
  const service = `unbudgeted-${tag()}`;
  let sent = 0;
  await assert.rejects(
    paidRequest({ service, purpose: "invariant_test", identity: "first" }, async () => { sent += 1; return { response: { ok: true } }; }),
    (error: unknown) => {
      assert.ok(error instanceof BudgetNotConfiguredError);
      assert.equal(failureKind(error), "budget", "callers wait for the configuration instead of failing the work");
      return true;
    },
  );
  assert.equal(sent, 0, "nothing may reach a provider without a budget");
  const [attempts] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM receipt_attempts WHERE service = ${service}`;
  assert.equal(attempts!.count, 0, "a refused request reserves no attempt");
});

test("an answer already received is reused instead of bought again", async () => {
  answer = () => '{"ok":true}';
  const subject = `reuse-${tag()}`;
  const before = provider.hits();
  const first = await ask(subject);
  const second = await ask(subject);
  assert.equal(provider.hits() - before, 1);
  assert.equal(first.reused, false);
  assert.equal(second.reused, true);
  assert.equal(second.receiptId, first.receiptId);
});

test("stale recovery waiting on a response transaction preserves its committed answer and attempt", async () => {
  const request = { service: "invariant-recovery-race", purpose: "invariant_test", identity: { race: tag() } };
  await sql`INSERT INTO budgets (service, per_minute, per_hour, per_day) VALUES (${request.service}, 100, 1000, 10000)
    ON CONFLICT (service) DO NOTHING`;
  const asked = gate();
  const answer = gate();
  let sent = 0;
  const first = paidRequest(request, async () => {
    sent += 1;
    asked.open();
    await answer.promise;
    return { response: { saved: true } };
  });
  await asked.promise;
  const [row] = await sql<{ id: number }[]>`SELECT id FROM receipts WHERE logical_key = ${logicalKeyFor(request)}`;
  await sql`UPDATE receipts SET updated_at = now() - interval '11 minutes' WHERE id = ${row!.id}`;

  // Hold only the attempt row: paidRequest can write its received response, but cannot commit yet.
  const locked = gate();
  const release = gate();
  const blocker = sql.begin(async (tx) => {
    await tx`SELECT id FROM receipt_attempts WHERE receipt_id = ${row!.id} FOR UPDATE`;
    locked.open();
    await release.promise;
  });
  await locked.promise;
  const waitingOn = async (query: string) => {
    for (let i = 0; i < 500; i++) {
      const waiting = await sql`SELECT 1 FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE ${query}`;
      if (waiting.length) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`transaction never waited on ${query}`);
  };
  let sweep: Promise<number> | undefined;
  try {
    answer.open();
    await waitingOn("%UPDATE receipt_attempts SET%");
    sweep = markStalePendingReceipts();
    await waitingOn("%UPDATE receipts SET status =%");
  } finally {
    release.open();
    await blocker;
  }
  await first;
  assert.equal(await sweep, 0, "a completed response no longer counts as stale pending");
  const again = await paidRequest(request, async () => {
    sent += 1;
    return { response: { saved: false } };
  });
  assert.equal(sent, 1);
  assert.equal(again.reused, true);
  assert.deepEqual(again.response, { saved: true });
  const [attempt] = await sql<{ status: string }[]>`SELECT status FROM receipt_attempts WHERE receipt_id = ${row!.id}`;
  assert.equal(attempt!.status, "received");
});

test("a fully received non-object model response is unusable output, not an unknown paid outcome", async () => {
  const malformed = await stub(() => null);
  const original = process.env.DEEPSEEK_BASE_URL;
  const subject = `malformed-${tag()}`;
  process.env.DEEPSEEK_BASE_URL = `${malformed.url}/v1`;
  try {
    await assert.rejects(ask(subject), ModelOutputError);
    const [r] = await sql`SELECT status,response FROM receipts WHERE subject=${subject}`;
    assert.equal(r!.status, "failed");
    assert.equal(r!.response.unparsable, "null", "the received provider payload remains inspectable");
    assert.equal(malformed.hits(), 1);
  } finally {
    process.env.DEEPSEEK_BASE_URL = original;
    await malformed.close();
  }
});

test("an answer cut off at the output limit is a failed paid answer that says so", async () => {
  const cut = await stub(() => ({ id: "stub-cut", choices: [{ message: { content: "" }, finish_reason: "length" }], usage }));
  const original = process.env.DEEPSEEK_BASE_URL;
  const subject = `length-${tag()}`;
  process.env.DEEPSEEK_BASE_URL = `${cut.url}/v1`;
  try {
    await assert.rejects(
      chatJson({ model: "deepseek-flash-think", purpose: "invariant_test", subject, promptVersion: "t1", system: "s", user: `input ${subject}`, schema: z.object({ ok: z.boolean() }) }),
      (error: unknown) => error instanceof ModelOutputError && /finish_reason=length/.test(error.message));
    const [r] = await sql`SELECT status, error FROM receipts WHERE subject=${subject}`;
    assert.equal(r!.status, "failed");
    assert.match(r!.error, /finish_reason=length/);
  } finally {
    process.env.DEEPSEEK_BASE_URL = original;
    await cut.close();
  }
});

test("retries of unusable answers stop at the budget, and every request sent is counted", async () => {
  answer = () => "sorry, not json";
  const subject = `budget-${tag()}`;
  // Leave room for exactly two more requests in every window.
  const [c] = await sql<{ minute: number; hour: number; day: number }[]>`
    SELECT count(*) FILTER (WHERE started_at > now() - interval '1 minute')::int AS minute,
           count(*) FILTER (WHERE started_at > now() - interval '1 hour')::int AS hour,
           count(*)::int AS day
    FROM receipt_attempts WHERE service = 'deepseek' AND origin = 'live' AND started_at > now() - interval '1 day'`;
  await sql`UPDATE budgets SET per_minute = ${c!.minute + 2}, per_hour = ${c!.hour + 2}, per_day = ${c!.day + 2} WHERE service = 'deepseek'`;

  const before = provider.hits();
  const outcomes: string[] = [];
  for (let i = 0; i < 5; i++) {
    // What a job retry does: the same logical request again.
    await ask(subject).then(
      () => outcomes.push("ok"),
      (error: unknown) => outcomes.push(error instanceof ModelOutputError ? "unusable" : error instanceof BudgetExceededError ? "budget" : String(error)),
    );
  }
  assert.equal(provider.hits() - before, 2, "requests sent");
  assert.deepEqual(outcomes, ["unusable", "unusable", "budget", "budget", "budget"]);
  const attempts = await sql<{ status: string; tokens: number }[]>`
    SELECT a.status, (a.usage->>'total_tokens')::int AS tokens
    FROM receipt_attempts a JOIN receipts r ON r.id = a.receipt_id WHERE r.subject = ${subject} ORDER BY a.attempt`;
  assert.deepEqual(attempts.map((a) => a.tokens), [100, 100], "each attempt keeps its own usage");
});

// Failure mode: two workers can both see the last budget slot before either saves its attempt.
test("concurrent distinct requests cannot both spend the last service budget slot", async () => {
  const service = `invariant-concurrent-budget-${tag()}`;
  await sql`INSERT INTO budgets (service, per_minute, per_hour, per_day) VALUES (${service}, 1, 100, 100)`;
  const locked = gate();
  const release = gate();
  const blocker = sql.begin(async (tx) => {
    // Reads still run, but an attempt cannot commit until both workers reach a database lock.
    await tx`LOCK TABLE receipt_attempts IN SHARE MODE`;
    locked.open();
    await release.promise;
  });
  await locked.promise;
  let sent = 0;
  const send = async () => { sent += 1; return { response: { ok: true } }; };
  const outcomes: Promise<PromiseSettledResult<unknown>>[] = [];
  const request = (identity: string) => {
    outcomes.push(paidRequest({ service, purpose: "invariant_test", identity }, send).then(
      (value) => ({ status: "fulfilled" as const, value }),
      (reason: unknown) => ({ status: "rejected" as const, reason }),
    ));
  };
  const waitForBlocked = async (count: number) => {
    const deadline = Date.now() + 5_000;
    for (;;) {
      const rows = await sql`SELECT pid FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND state = 'active'`;
      if (rows.length === count) return;
      assert.ok(Date.now() < deadline, `expected ${count} requests at the database barrier, saw ${rows.length}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  try {
    request("first");
    await waitForBlocked(1);
    request("second");
    await waitForBlocked(2);
  } finally {
    release.open();
    await blocker;
  }
  const results = await Promise.all(outcomes);
  assert.equal(sent, 1, "only one request may reach the paid provider");
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.ok(results.some((r) => r.status === "rejected" && r.reason instanceof BudgetExceededError));
  const [attempts] = await sql<{ count: number }[]>`SELECT count(*) FROM receipt_attempts WHERE service = ${service}`;
  assert.equal(attempts!.count, 1, "the refused request must not reserve another paid attempt");
});

// Failure modes: checking only the shortest window loses sustained-spend limits; counting expired
// attempts never restores the allowance. Exercise each longer window without exhausting the others.
for (const window of [
  { name: "hour", insideMs: 2 * 60_000, expiredMs: 61 * 60_000, perHour: 1, perDay: 100 },
  { name: "day", insideMs: 2 * 3_600_000, expiredMs: 25 * 3_600_000, perHour: 100, perDay: 1 },
]) test(`the ${window.name} budget independently refuses a paid request until its attempt expires`, async () => {
  const service = `invariant-${window.name}-budget-${tag()}`;
  await sql`INSERT INTO budgets (service, per_minute, per_hour, per_day)
    VALUES (${service}, 100, ${window.perHour}, ${window.perDay})`;
  let sent = 0;
  const send = async () => { sent += 1; return { response: { ok: true } }; };
  const first = await paidRequest({ service, purpose: "invariant_test", identity: "first" }, send);
  await sql`UPDATE receipt_attempts SET started_at = ${new Date(Date.now() - window.insideMs)} WHERE receipt_id = ${first.receiptId}`;

  const next = { service, purpose: "invariant_test", identity: "next" };
  await assert.rejects(paidRequest(next, send), BudgetExceededError);
  assert.equal(sent, 1, "the exhausted window prevents sending, even when the other windows have room");

  await sql`UPDATE receipt_attempts SET started_at = ${new Date(Date.now() - window.expiredMs)} WHERE receipt_id = ${first.receiptId}`;
  const resumed = await paidRequest(next, send);
  assert.equal(resumed.reused, false);
  assert.equal(sent, 2, "an expired attempt no longer consumes the service allowance");
});

test("with the valve off nothing is sent", async () => {
  config.modelCallsEnabled = false;
  try {
    const before = provider.hits();
    await assert.rejects(ask(`valve-${tag()}`), /disabled/);
    assert.equal(provider.hits(), before);
  } finally {
    config.modelCallsEnabled = true;
  }
});

test("an unknown outcome is released automatically once, so a lost answer costs at most one repeat", async () => {
  // A service of its own (with a budget row): the budget tests above may have used up deepseek's.
  const req = { service: "invariant-unbudgeted", purpose: "invariant_test", subject: `lost-${tag()}`, identity: { lost: tag() } };
  await sql`INSERT INTO budgets (service, per_minute, per_hour, per_day) VALUES (${req.service}, 100, 1000, 10000)
    ON CONFLICT (service) DO NOTHING`;
  let sent = 0;
  const lost = () => {
    sent += 1;
    return Promise.reject(new Error("socket hang up after sending"));
  };
  const status = async () => (await sql<{ status: string }[]>`SELECT status FROM receipts WHERE subject = ${req.subject}`)[0]!.status;
  const age = () => sql`UPDATE receipts SET updated_at = now() - interval '31 minutes' WHERE subject = ${req.subject}`;

  await assert.rejects(paidRequest(req, lost));
  assert.equal(await status(), "unknown");
  await autoReleaseUnknownReceipts();
  assert.equal(await status(), "unknown", "not within half an hour");

  await age();
  await autoReleaseUnknownReceipts();
  assert.equal(await status(), "failed");
  await assert.rejects(paidRequest(req, lost));
  assert.equal(sent, 2, "one repeat after the release");

  await age();
  await autoReleaseUnknownReceipts();
  assert.equal(await status(), "unknown", "a second loss waits for the admin");
  await assert.rejects(paidRequest(req, lost), ReceiptUnknownError);
  assert.equal(sent, 2);
});

// The classification the alert layer already uses: a TPM/RPM throttle may pass; an account, spending or
// access refusal stops new calls, because the same request would be refused again in a minute.
test("a throttle is not a spent account: only an access or billing refusal stops calls", () => {
  const throttle = (body: string) => assert.throws(
    () => assertAccepted("dashscope", 429, body),
    (error: unknown) => error instanceof ProviderRejectedError && error.retryable && !error.accessRefused,
  );
  throttle('{"code":"Throttling.AllocationQuota","message":"Allocated quota exceeded"}');
  throttle('{"error":{"code":"insufficient_quota","message":"You exceeded your current quota, please check your plan and billing details."}}');
  const refused = (body: string) => assert.throws(
    () => assertAccepted("dashscope", 429, body),
    (error: unknown) => error instanceof ProviderRejectedError && error.accessRefused,
  );
  refused('{"code":"CommodityNotPurchased","message":"product not purchased"}');
  refused('{"type":"error","error":{"type":"GoUsageLimitError","message":"Go plan usage limit reached"}}');
  refused('{"error":{"message":"insufficient balance"}}');
});

test("an access refusal stops new calls until the cooldown, and a real answer releases the stop", async () => {
  const service = `invariant-stop-${tag()}`;
  // A paid service is only called under a budget row (a missing one is refused).
  await sql`INSERT INTO budgets (service, per_minute, per_hour, per_day) VALUES (${service}, 100, 1000, 10000)
    ON CONFLICT (service) DO NOTHING`;
  let sent = 0;
  const refuse = async () => {
    sent += 1;
    assertAccepted(service, 402, '{"error":{"message":"insufficient balance"}}');
    return { response: null };
  };
  try {
    await assert.rejects(paidRequest({ service, purpose: "invariant_test", identity: "first" }, refuse), ProviderRejectedError);
    assert.equal(sent, 1);
    const [stop] = await sql<{ value: { until: string } }[]>`SELECT value FROM settings WHERE key = ${providerStopKey(service)}`;
    assert.ok(stop, "the refusal records a stop");
    // The attempt keeps the provider's own words, so the refused-provider alert classifies it the same way.
    const [attempt] = await sql<{ error: string }[]>`SELECT error FROM receipt_attempts WHERE service = ${service} ORDER BY id DESC LIMIT 1`;
    assert.match(attempt!.error, /insufficient balance/);

    // The next logical request is stopped before it is sent.
    await assert.rejects(paidRequest({ service, purpose: "invariant_test", identity: "second" }, refuse), BudgetExceededError);
    assert.equal(sent, 1, "no request reaches the provider while the stop holds");

    // A stop, not a verdict: once the cooldown runs out a probe is allowed.
    await sql`UPDATE settings SET value = jsonb_build_object('until', ${new Date(Date.now() - 1000).toISOString()}::text) WHERE key = ${providerStopKey(service)}`;
    const ok = await paidRequest({ service, purpose: "invariant_test", identity: "third" }, async () => { sent += 1; return { response: { ok: true } }; });
    assert.ok(ok.receiptId);
    assert.equal(sent, 2, "calls resume after the cooldown");
    assert.equal((await sql`SELECT 1 FROM settings WHERE key = ${providerStopKey(service)}`).length, 0, "a received answer releases the stop");
  } finally {
    await sql`DELETE FROM receipts WHERE service = ${service}`;
    await sql`DELETE FROM budgets WHERE service = ${service}`;
    await sql`DELETE FROM settings WHERE key = ${providerStopKey(service)}`;
  }
});

test("a TPM throttle does not stop the service", async () => {
  const service = `invariant-throttle-${tag()}`;
  // A paid service is only called under a budget row (a missing one is refused).
  await sql`INSERT INTO budgets (service, per_minute, per_hour, per_day) VALUES (${service}, 100, 1000, 10000)
    ON CONFLICT (service) DO NOTHING`;
  let sent = 0;
  try {
    await assert.rejects(paidRequest({ service, purpose: "invariant_test", identity: "throttle" }, async () => {
      sent += 1;
      assertAccepted(service, 429, '{"code":"Throttling.AllocationQuota","message":"Allocated quota exceeded"}');
      return { response: null };
    }), ProviderRejectedError);
    assert.equal(sent, 1);
    assert.equal((await sql`SELECT 1 FROM settings WHERE key = ${providerStopKey(service)}`).length, 0, "a temporary throttle leaves the service callable");
  } finally {
    await sql`DELETE FROM receipts WHERE service = ${service}`;
    await sql`DELETE FROM budgets WHERE service = ${service}`;
  }
});
test("a resource-level 403 (a private account) stops nothing", async () => {
  const service = `invariant-private-${tag()}`;
  // A paid service is only called under a budget row (a missing one is refused).
  await sql`INSERT INTO budgets (service, per_minute, per_hour, per_day) VALUES (${service}, 100, 1000, 10000)
    ON CONFLICT (service) DO NOTHING`;
  try {
    await assert.rejects(paidRequest({ service, purpose: "invariant_test", identity: "private" }, async () => {
      assertAccepted(service, 403, '{"error":{"message":"Forbidden: user privacy settings"}}');
      return { response: null };
    }), ProviderRejectedError);
    assert.equal((await sql`SELECT 1 FROM settings WHERE key = ${providerStopKey(service)}`).length, 0, "one private resource does not stop the service");
  } finally {
    await sql`DELETE FROM receipts WHERE service = ${service}`;
    await sql`DELETE FROM budgets WHERE service = ${service}`;
  }
});

test("one model's spent quota stops that model, not the service's other models", async () => {
  // dashscope's free quota is per model: the refused-provider alert is per model too (operations/alerts.ts).
  const vision = `vision-${tag()}`;
  const text = `text-${tag()}`;
  try {
    await assert.rejects(paidRequest({ service: "dashscope", model: vision, purpose: "invariant_test", identity: "vision" }, async () => {
      assertAccepted("dashscope", 429, '{"code":"Throttling.AllocationQuota","message":"Free allocated quota exceeded."}');
      return { response: null };
    }), ProviderRejectedError);
    assert.equal((await sql`SELECT 1 FROM settings WHERE key = ${providerStopKey("dashscope", vision)}`).length, 1, "the refused model is stopped");
    let sent = 0;
    await paidRequest({ service: "dashscope", model: text, purpose: "invariant_test", identity: "text" }, async () => { sent += 1; return { response: { ok: true } }; });
    assert.equal(sent, 1, "another model of the same service is still called");
  } finally {
    await sql`DELETE FROM receipts WHERE service = 'dashscope' AND model IN (${vision}, ${text})`;
    await sql`DELETE FROM settings WHERE key = ${providerStopKey("dashscope", vision)}`;
  }
});

test("an answer to a call sent before the refusal does not release the stop", async () => {
  // Concurrent calls: one already in flight may have had the last of the quota and answer after another is refused.
  const service = `invariant-inflight-${tag()}`;
  // A paid service is only called under a budget row (a missing one is refused).
  await sql`INSERT INTO budgets (service, per_minute, per_hour, per_day) VALUES (${service}, 100, 1000, 10000)
    ON CONFLICT (service) DO NOTHING`;
  const held = gate();
  const sent = gate();
  try {
    const early = paidRequest({ service, purpose: "invariant_test", identity: "early" }, async () => { sent.open(); await held.promise; return { response: { ok: true } }; });
    await sent.promise;
    await assert.rejects(paidRequest({ service, purpose: "invariant_test", identity: "refused" }, async () => {
      assertAccepted(service, 402, '{"error":{"message":"insufficient balance"}}');
      return { response: null };
    }), ProviderRejectedError);
    held.open();
    await early;
    assert.equal((await sql`SELECT 1 FROM settings WHERE key = ${providerStopKey(service)}`).length, 1, "the stop holds");
    await assert.rejects(paidRequest({ service, purpose: "invariant_test", identity: "next" }, async () => ({ response: null })), BudgetExceededError);
  } finally {
    await sql`DELETE FROM receipts WHERE service = ${service}`;
    await sql`DELETE FROM budgets WHERE service = ${service}`;
    await sql`DELETE FROM settings WHERE key = ${providerStopKey(service)}`;
  }
});

test("only a confirmed content rejection blocks a revision", () => {
  const message = "系统检测到输入或生成内容可能包含不安全或敏感内容";
  for (const [status, code, detail, blocked] of [
    [400, 1301, message, true], [400, "13010", message, false], [400, "other", message + " contentFilter 1301", false],
    [400, "1301", "unknown error", false], [429, "1301", message, false], [503, "1301", message, false],
  ] as const) {
    assert.throws(() => assertAccepted("llm", status, JSON.stringify({ error: { code, message: detail } })),
      (error: unknown) => isContentFilter(error) === blocked);
  }
  assert.throws(() => assertAccepted("zhipu", 400, JSON.stringify({ contentFilter: [{ role: "user", level: 1 }], error: { message } })),
    (e: unknown) => isContentFilter(e) && !rejectedImage(e));
  for (const type of ["1301", "contentFilter"]) {
    assert.throws(() => assertAccepted("llm", 400, JSON.stringify({ error: { type, message } })),
      (e: unknown) => !isContentFilter(e) && !rejectedImage(e));
  }
  assert.throws(() => assertAccepted("llm", 400, JSON.stringify({ error: { code: "invalid_image_url" } })),
    (e: unknown) => !isContentFilter(e) && rejectedImage(e));
  assert.throws(() => assertAccepted("zhipu", 400, JSON.stringify({
    contentFilter: [{ role: "user", level: 1 }], error: { code: "invalid_image_url", message: "ambiguous" },
  })), (e: unknown) => !isContentFilter(e) && !rejectedImage(e));
  assert.equal(isContentFilter(new Error("contentFilter 1301")), false);
});

test("1301 reconciliation requires the reviewed set, a write freeze and complete same-batch evidence on replay", async () => {
  const db = new URL(process.env.DATABASE_URL!);
  assert.match(db.pathname, /_(test|ci)$/);
  const run = (digest?: string) => {
    const args = digest === undefined ? [] : ["-v", "apply=true", "-v", "digest=" + digest];
    return spawnSync("psql", ["-XAtq", "-w", ...args, "-f", "scripts/reconcile-1301.sql"], {
      encoding: "utf8", timeout: 6000,
      env: { PATH: process.env.PATH, PGHOST: db.hostname, PGPORT: db.port, PGDATABASE: db.pathname.slice(1),
        PGUSER: decodeURIComponent(db.username), PGPASSWORD: decodeURIComponent(db.password) },
    });
  };
  const rejected = (digest: string) => {
    const result = run(digest);
    assert.equal(result.status, 3, result.stderr);
    return result.stderr;
  };
  const preview = () => {
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^11\|23\|[a-f0-9]{64}\s*$/);
    return result.stdout.trim().split("|")[2]!;
  };
  const applied = (digest: string, expected: string) => {
    const result = run(digest);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), expected);
  };
  const wrong = "0".repeat(64);
  rejected(wrong);
  const refusal = 'llm HTTP 400: {"code":"1301","message":"系统检测到不安全或敏感内容"}';
  await sql`INSERT INTO sources(id,name,kind,tier) VALUES ('batch','batch','rss','T1')`;
  await sql`INSERT INTO articles(id,source_id,identity_key,url,title,discovered_at,timeline_at,processing_state,processing_error)
    SELECT 'a'||i,'batch','a'||i,'https://example.invalid','test',now(),now(),'failed',${refusal} FROM generate_series(1,14)i`;
  await sql`INSERT INTO receipts(logical_key,service,model,purpose,subject,status,error,updated_at)
    SELECT id,'llm','glm-5.3-flash','structure_article','article:'||id||'@'||CASE WHEN id='a12' THEN 2 ELSE 1 END,
      'failed',CASE WHEN id='a13' THEN replace(processing_error,'1301','13010') ELSE processing_error END,'2026-12-17 00:00+08'
    FROM articles WHERE source_id='batch'`;
  await sql`INSERT INTO receipts(logical_key,service,purpose,subject,status,updated_at)
    SELECT 'batch'||i,'llm','score_article','article:a1@1','received','2026-12-17 00:00+08' FROM generate_series(1,23)i`;
  await sql`INSERT INTO receipts(logical_key,service,purpose,subject,status) VALUES ('hold','llm','score_article','article:a14@1','unknown')`;
  const original = preview();
  rejected("");
  rejected("invalid");
  rejected(wrong);
  await sql`UPDATE receipts SET subject='article:a2@1' WHERE logical_key='batch1'`;
  rejected(original);
  const digest = preview();
  assert.notEqual(original, digest);
  await sql.begin(async tx => {
    await tx`LOCK TABLE publications IN ROW EXCLUSIVE MODE`;
    assert.match(rejected(digest), /lock timeout/i);
  });
  assert.equal((await sql`SELECT FROM audit_log WHERE reason='1301/20261218'`).length, 0);
  applied(digest, "11 articles 23 receipts");
  applied(digest, "0 articles 0 receipts");
  rejected(wrong);
  const chain = await contentChain("a1");
  assert.equal(chain?.article.processing_error, null);
  assert.equal(chain?.article.processing_state, "blocked");
  assert.equal(chain?.history[0]?.action, "article.block");
  assert.equal((await sql`SELECT FROM articles WHERE source_id='batch' AND processing_state='failed'`).length, 3);
  assert.equal((await sql`SELECT FROM audit_log WHERE reason='1301/20261218'`).length, 34);
  await sql`UPDATE articles SET processing_state='new' WHERE id='a1'`;
  rejected(digest);
  await sql`UPDATE articles SET processing_state='blocked' WHERE id='a1'`;
  await sql`UPDATE receipts SET status='received' WHERE logical_key='batch1'`;
  rejected(digest);
  await sql`UPDATE receipts SET status='completed' WHERE logical_key='batch1'`;
  await sql`DELETE FROM audit_log WHERE subject='content:a1'`;
  rejected(digest);
});

test("echoes without an explicit error message cannot prove moderation", () => {
  for (const body of [{ error: { code: 1301 }, input: "不安全或敏感内容" }, { code: "1301", prompt: "不安全或敏感内容" }]) {
    assert.throws(() => assertAccepted("llm", 400, JSON.stringify(body)), (e: unknown) => !isContentFilter(e));
  }
});

test("different owners of identical scoring inputs do not inherit refusals, while successful answers remain reusable", async () => {
  const req = { service: "llm", model: "glm-5.3-flash", purpose: "score_article", identity: tag(), subject: "article:first@1" };
  let calls = 0;
  const reject = async () => {
    calls++;
    assertAccepted("llm", 400, JSON.stringify({ error: { code: 1301, message: "系统检测到不安全或敏感内容" } }));
    return { response: {} };
  };
  const success = async () => { calls++; return { response: { score: 50 } }; };
  await assert.rejects(paidRequest(req, reject), isContentFilter);
  await assert.rejects(paidRequest({ ...req, subject: "article:first@2" }, reject), isContentFilter);
  const other = { ...req, subject: "article:second@1" };
  const good = await paidRequest(other, success);
  assert.equal((await paidRequest(other, success)).receiptId, good.receiptId);
  await assert.rejects(paidRequest(req, success), isContentFilter);
  await paidRequest({ ...req, attemptTag: "review" }, success);
  assert.equal(calls, 4);
  const rows = await sql`SELECT subject,status FROM receipts WHERE model=${req.model} AND purpose='score_article' AND subject LIKE 'article:%@%' ORDER BY id`;
  assert.deepEqual(rows.map(r => [r.subject,r.status]), [[req.subject,"failed"],["article:first@2","failed"],[other.subject,"received"],[req.subject,"received"]]);
});

test("MiniMax 422 new_sensitive is a final content refusal and is not sent again", async () => {
  const body = JSON.stringify({ code: "unprocessable_entity_error", message: "input new_sensitive (1026)" });
  assert.throws(() => assertAccepted("llm", 422, body), isContentFilter);
  assert.throws(() => assertAccepted("llm", 422, JSON.stringify({ code: "unprocessable_entity_error", message: "output new_sensitive (1027)" })), isContentFilter);
  assert.throws(() => assertAccepted("llm", 422, JSON.stringify({ code: "1027", message: "output new_sensitive (1027)" })), isContentFilter);
  assert.throws(() => assertAccepted("llm", 422, JSON.stringify({ code: 1027, message: "sensitive content blocked (1027)" })), isContentFilter);
  assert.throws(() => assertAccepted("llm", 422, JSON.stringify({ code: 1026, message: "input new_sensitive (1026)" })), isContentFilter);
  assert.throws(() => assertAccepted("llm", 422, JSON.stringify({ code: "unprocessable_entity_error", message: "input new_sensitive (999)" })), isContentFilter);
  assert.throws(() => assertAccepted("llm", 422, JSON.stringify({ code: "unprocessable_entity_error", message: "bad request" })), (e: unknown) => !isContentFilter(e));
  assert.throws(() => assertAccepted("zhipu", 422, body), (e: unknown) => !isContentFilter(e));
  const req = { service: "llm", model: "DeepSeek-Flash", purpose: "group_article", identity: tag(), subject: `article:422-${tag()}@1` };
  let calls = 0;
  const reject = async () => { calls += 1; assertAccepted("llm", 422, body); return { response: null }; };
  await assert.rejects(paidRequest(req, reject), isContentFilter);
  await assert.rejects(paidRequest(req, reject), isContentFilter);
  assert.equal(calls, 1, "a saved 422 moderation refusal is not sent again");
  const [row] = await sql`SELECT status, attempts FROM receipts WHERE service='llm' AND purpose='group_article' AND subject=${req.subject} ORDER BY id DESC LIMIT 1`;
  assert.deepEqual([row?.status, row?.attempts], ["failed", 1]);
});

test("autoReleaseUnknownReceipts excludes all HARNESS_TURN_PURPOSES across all pipeline engine modes", async () => {
  const prevEngine = process.env.GAMESNEWS_PIPELINE_ENGINE;
  try {
    for (const mode of ["rules", "model", "harness"] as const) {
      process.env.GAMESNEWS_PIPELINE_ENGINE = mode;
      const harnessKeys: string[] = [];
      for (const purpose of ["harness_turn", "harness_group", "harness_digest", "harness_report"] as const) {
        const key = `${purpose}-unknown-${mode}-${tag()}`;
        harnessKeys.push(key);
        await sql`INSERT INTO receipts (logical_key, service, purpose, subject, status, updated_at)
          VALUES (${key}, 'llm', ${purpose}, ${`h2:${key}`}, 'unknown', now() - interval '35 minutes')`;
      }
      const nonHarnessKey = `normal-unknown-${mode}-${tag()}`;
      await sql`INSERT INTO receipts (logical_key, service, purpose, subject, status, updated_at)
        VALUES (${nonHarnessKey}, 'llm', 'score_article', ${`article:${nonHarnessKey}@1`}, 'unknown', now() - interval '35 minutes')`;
      await autoReleaseUnknownReceipts();
      for (const key of harnessKeys) {
        const [hRow] = await sql<{ status: string }[]>`SELECT status FROM receipts WHERE logical_key = ${key}`;
        assert.equal(hRow?.status, "unknown", `${mode}: ${key} unknown receipt must stay unknown`);
      }
      const [nRow] = await sql<{ status: string }[]>`SELECT status FROM receipts WHERE logical_key = ${nonHarnessKey}`;
      assert.equal(nRow?.status, "failed", `${mode}: non-harness unknown receipt must still auto-release`);
    }
  } finally {
    if (prevEngine === undefined) delete process.env.GAMESNEWS_PIPELINE_ENGINE;
    else process.env.GAMESNEWS_PIPELINE_ENGINE = prevEngine;
  }
});
