// Run after `npm run build -w @gamesnews/web`. Real production server/router, synthetic HTTP API only; the admin's
// shared fields and dialogs are also rendered on their own.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, expect, type Page } from "@playwright/test";
import * as cheerio from "cheerio";
import { createElement } from "react";
import { ADMIN, SITE } from "@gamesnews/site";
import { SIGN_IN_HOME, type AdminContentChain, type AdminContentRow, type Timestamp } from "@gamesnews/contracts/admin";
import { CATEGORY_KEYS } from "@gamesnews/contracts/taxonomy";
import { UNSAFE_decodeViaTurboStream, type DataRouter } from "react-router";
import { render } from "./render.ts";
import { fakeApi, startWebServer, visit, type WebServer } from "./web-server.ts";

let web: WebServer;
let origin: string;
let deadline: number;
/** Root metadata answers only after the selected deadline has passed: a slow sibling loader. */
let metaAfterDeadline = false;
const apiCookies: Array<string | undefined> = [];
const api = fakeApi(async (url, res, req) => {
  apiCookies.push(req.headers.cookie);
  if (url.pathname === "/api/site/meta") {
    // Past the deadline on the wall clock the server reads: timers run on another clock, and a CI VM
    // stepping its wall clock back mid-wait would otherwise answer before the deadline.
    while (metaAfterDeadline && Date.now() < deadline * 1000 + 50) await new Promise((resolve) => setTimeout(resolve, deadline * 1000 + 50 - Date.now()));
    return { changelogVersion: "2026-09-28T12:00" };
  }
  if (url.pathname === "/api/site/timeline") {
    const filters = { channel: "all", category: url.searchParams.get("category"), tag: null };
    res.setHeader("X-Accel-Expires", `@${deadline}`);
    res.setHeader("Cache-Control", "public, max-age=30, s-maxage=30");
    return { filters, cards: [], nextCursor: null, dayCounts: [], hot: null };
  }
  if (url.pathname === "/api/site/hot") return { entries: [] };
  if (url.pathname === "/api/site/echo-client") return { forwarded: req.headers["x-forwarded-for"], real: req.headers["x-real-ip"] };
  if (url.pathname === "/api/site/download") {
    res.setHeader("Content-Type", "text/markdown; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="article.md"');
    return res.end("# Article");
  }
  if (url.pathname === "/api/site/items/long-lived") return { id: "long-lived", title: "t" };
  if (url.pathname === "/api/site/contact") return { wechatQr: "/qr.png", feishuQr: "/qr.png" };
  if (url.pathname === "/api/site/stories/merged") {
    res.statusCode = 308;
    return { mergedInto: "surviving-story" };
  }
  if (url.pathname.startsWith("/api/admin/")) {
    res.statusCode = 401;
    return { code: "not_found" };
  }
});

before(async () => {
  deadline = Math.floor(Date.now() / 1000) + 20;
  web = await startWebServer(api);
  origin = web.origin;
});
after(() => web.stop());

test("public route subsets produce the same complete navigation data; filters still differ", async () => {
  const answers = await Promise.all(["", "?_routes=root", "?_routes=routes%2Fhome", "?_routes=unknown"].map(async (query) => {
    const res = await fetch(`${origin}/_.data${query}`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("Cache-Control")!, /^public,/);
    assert.equal(res.headers.get("X-Accel-Expires"), `@${deadline}`);
    assert.doesNotMatch(res.headers.get("Cache-Control")!, /stale/);
    const body = await res.text();
    assert.ok(body.includes("root") && body.includes("routes/home"));
    return body;
  }));
  assert.ok(answers.every((body) => body === answers[0]));
  const category = CATEGORY_KEYS.at(-1)!;
  const filtered = await fetch(`${origin}/_.data?category=${category}&_routes=root`);
  const body = await filtered.text();
  assert.ok(body.includes(category));
  assert.notEqual(body, answers[0]);
});

test("navigation streams are plain text for download managers, including errors", async () => {
  for (const [pathname, status] of [["/_.data?_routes=root", 200], ["/items/missing.data", 404]] as const) {
    const res = await fetch(origin + pathname);
    assert.equal(res.status, status, pathname);
    assert.equal(res.headers.get("Content-Type"), "text/plain; charset=utf-8", pathname);
    assert.equal(res.headers.get("Content-Disposition"), null, pathname);
    assert.ok((await res.text()).length > 0, pathname);
  }
  const download = await fetch(origin + "/api/site/download");
  assert.equal(download.headers.get("Content-Type"), "text/markdown; charset=utf-8");
  assert.equal(download.headers.get("Content-Disposition"), 'attachment; filename="article.md"');
  assert.equal(await download.text(), "# Article");
});

test("HTML and navigation share freshness; cookies do not personalize public results", async () => {
  const html = await fetch(`${origin}/`);
  assert.equal(html.status, 200);
  assert.equal(html.headers.get("X-Accel-Expires"), `@${deadline}`);
  assert.match(await html.text(), /精选/);
  // The api's deadline also fixes the result's own expiry, so reads seconds apart compare byte for byte.
  const plain = await fetch(`${origin}/_.data`);
  const signedIn = await fetch(`${origin}/_.data?_routes=root`, { headers: { cookie: "admin_session=private; reader=returning" } });
  assert.match(plain.headers.get("Cache-Control")!, /^public,/);
  assert.equal(plain.headers.get("X-Accel-Expires"), `@${deadline}`);
  assert.equal(signedIn.headers.get("Set-Cookie"), null);
  assert.equal(await signedIn.text(), await plain.text());
  assert.ok(apiCookies.every((cookie) => !cookie));
});

test("missing routes cannot be hidden by a root-only request; errors and redirects stay uncached", async () => {
  for (const pathname of ["/items/missing.data?_routes=root", "/does-not-exist.data?_routes=root", "/items/missing"]) {
    const res = await fetch(origin + pathname);
    assert.equal(res.status, 404, pathname);
    assert.equal(res.headers.get("Cache-Control"), "private, no-store");
    assert.equal(res.headers.get("X-Accel-Expires"), "0");
    await res.text();
  }
  for (const [pathname, target] of [["/story/merged.data?_routes=root", "/story/surviving-story"], ["/_.data?q=search&_routes=root", "/all?q=search"]]) {
    const res = await fetch(origin + pathname);
    assert.equal(res.status, 202);
    assert.equal(res.headers.get("Cache-Control"), "private, no-store");
    assert.match(await res.text(), new RegExp(target.replace("?", "\\?")));
  }
});

test("admin data and actions never become public cache entries", async () => {
  if (ADMIN) {
    const admin = await fetch(`${origin}/admin/sources.data?_routes=admin-layout`);
    assert.equal(admin.status, 202);
    assert.equal(admin.headers.get("Cache-Control"), "private, no-store");
    assert.equal(admin.headers.get("X-Accel-Expires"), "0");
    assert.match(await admin.text(), /api\/auth\/login/);
  } else {
    const none = await fetch(`${origin}/admin/sources`);
    assert.equal(none.status, 404, "a site without admin pages has none");
    await none.text();
  }
  const action = await fetch(`${origin}/hot.data`, { method: "POST" });
  assert.equal(action.status, 405);
  assert.equal(action.headers.get("Cache-Control"), "private, no-store");
  assert.equal(action.headers.get("X-Accel-Expires"), "0");
  await action.text();
});

test("browser freshness shares the selected deadline, including slow sibling loaders", async () => {
  const savedDeadline = deadline;
  try {
    deadline = Math.floor(Date.now() / 1000) + 20;
    for (const pathname of ["/", "/_.data?_routes=routes%2Fhome"]) {
      const res = await fetch(origin + pathname);
      const cc = res.headers.get("Cache-Control")!;
      const browser = Number(cc.match(/(?:^|,)\s*max-age=(\d+)/)![1]);
      const shared = Number(cc.match(/(?:^|,)\s*s-maxage=(\d+)/)![1]);
      assert.ok(browser > 0 && browser === shared);
      assert.ok(Date.parse(res.headers.get("Date")!) / 1000 + browser <= deadline);
      assert.equal(res.headers.get("X-Accel-Expires"), `@${deadline}`);
      assert.match(cc, /must-revalidate/);
      assert.doesNotMatch(cc, /stale/);
      await res.text();
    }
    // The selected loader initially grants a positive TTL (at least a whole second), but root metadata
    // finishes after it.
    deadline = Math.floor(Date.now() / 1000) + 2;
    metaAfterDeadline = true;
    await Promise.all(["/", "/_.data?_routes=routes%2Fhome"].map(async (pathname) => {
      const res = await fetch(origin + pathname);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("Cache-Control"), "no-cache");
      assert.equal(res.headers.get("X-Accel-Expires"), "0");
      await res.text();
    }));
  } finally {
    deadline = savedDeadline;
    metaAfterDeadline = false;
  }
});

test("a shared cache may keep an item page longer than browsers", async () => {
  const res = await fetch(`${origin}/items/long-lived.data`);
  assert.equal(res.status, 200);
  const cc = res.headers.get("Cache-Control")!;
  assert.equal(Number(cc.match(/(?:^|,)\s*max-age=(\d+)/)![1]), 300);
  assert.ok(Number(cc.match(/(?:^|,)\s*s-maxage=(\d+)/)![1]) > 300);
  await res.text();
});

// A tab opened before a page lost its loader still asks for that page's result, and its router rejects
// a missing one before React's release recovery can run.
test("a page without a loader still answers navigation with an empty result", async () => {
  const res = await fetch(`${origin}/terms.data?_routes=routes%2Fterms`);
  assert.equal(res.status, 200);
  const { value } = await UNSAFE_decodeViaTurboStream(res.body!, globalThis);
  const result = value as Record<string, { data: unknown }>;
  assert.ok("routes/terms" in result, "an already open router must be able to unwrap its requested route");
  assert.equal(result["routes/terms"]!.data, null);
});

test("browser caching preserves noindex and private sign-in responses", async () => {
  const feedback = await fetch(origin + "/feedback");
  assert.equal(feedback.status, 200);
  assert.match(await feedback.text(), /name="robots" content="noindex/);
  assert.equal(feedback.headers.get("Cache-Control"), "public, max-age=300, s-maxage=300, must-revalidate");
  const login = await fetch(origin + "/admin/login");
  assert.equal(login.status, 200);
  assert.equal(login.headers.get("Cache-Control"), "private, no-store");
  assert.equal(login.headers.get("X-Robots-Tag"), "noindex, nofollow");
  await login.text();
});

test("a signed-in admin is sent past the sign-in page", async () => {
  const api = fakeApi((url, res, req) => {
    if (url.pathname === "/api/admin/me") {
      if (req.headers.cookie?.includes("gamesnews_admin=fixture")) return { name: "Fixture admin", csrf: "fixture", dev: false };
      res.statusCode = 401;
      return { code: "unauthorized" };
    }
    if (url.pathname === "/api/auth/options") return { password: true, feishu: false };
  });
  const signedIn = await startWebServer(api);
  try {
    const res = await fetch(`${signedIn.origin}/admin/login?return=%2Fadmin%2Fcontent`, { headers: { cookie: "gamesnews_admin=fixture" }, redirect: "manual" });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), "/admin/content");
    await res.text();
    for (const [target, location] of [["javascript:alert(1)", SIGN_IN_HOME], ["//evil.example/admin", SIGN_IN_HOME], ["/x/..//evil.example", SIGN_IN_HOME], ["https://evil.example/admin", "/admin"], ["/free-preview", "/free-preview"]]) {
      const away = await fetch(`${signedIn.origin}/admin/login?return=${encodeURIComponent(target!)}`, { headers: { cookie: "gamesnews_admin=fixture" }, redirect: "manual" });
      assert.equal(away.headers.get("location"), location, target);
      await away.text();
    }
    const anonymous = await fetch(`${signedIn.origin}/admin/login?return=%2Fadmin`, { redirect: "manual" });
    assert.equal(anonymous.status, 200, "without a session the page still offers the ways in");
    await anonymous.text();
  } finally {
    await signedIn.stop();
  }
});

test("a visitor cannot name its own address to the api without a trusted proxy in front", async () => {
  const res = await fetch(`${origin}/api/site/echo-client`, { headers: { "X-Forwarded-For": "6.6.6.6", "X-Real-IP": "6.6.6.6" } });
  assert.deepEqual(await res.json(), { forwarded: "127.0.0.1", real: "127.0.0.1" });
});

// The real listener must own its ephemeral port; reserving and releasing one before spawn races
// another CI process. Canonical URLs still have to identify the listener's actual address.
test("a web server assigned port zero serves its own canonical address", async () => {
  const ephemeral = await startWebServer(fakeApi(), { WEB_PORT: "0", SITE_URL: "http://127.0.0.1:0" });
  try {
    const response = await fetch(`${ephemeral.origin}/about`);
    assert.equal(response.status, 200);
    assert.ok((await response.text()).includes(`rel="canonical" href="${ephemeral.origin}/about"`));
  } finally { await ephemeral.stop(); }
});

// ---- The admin's own pages ------------------------------------------------------------------------

/** A signed-in admin whose api answers `page` first, then with what every admin page reads. */
function adminApi(page: NonNullable<Parameters<typeof fakeApi>[0]>) {
  return fakeApi((url, res, req) =>
    page(url, res, req) ??
    (url.pathname === "/api/admin/me" ? { name: "Fixture admin", csrf: "fixture", dev: false }
      : url.pathname === "/api/admin/nav-counts" ? {}
      : url.pathname === "/api/admin/sources" ? { page: 1, rows: [], totals: { total: 0, enabled: 0, failing: 0, degraded: 0 }, useLabels: {} }
      : undefined));
}

const AT = "2026-10-04T08:00:00.000Z" as Timestamp;

/** One content item, published with `visibility` and grouped into story #`story`. */
function chain(id: string, visibility: "public" | "summary-only" | "withdrawn", story: number): AdminContentChain {
  const url = `https://example.org/${id}`;
  const title = `Fixture ${id}`;
  return {
    article: {
      id, source_id: "fixture-source", url, identity_key: `fixture-${id}`, title, author: null, language: "en", published_at: AT,
      published_at_claim: null, discovered_at: AT, timeline_at: AT, backfill: false, body_status: "ok", revision: 1, processing_state: "done",
      processing_error: null, grouped_at: AT, body_chars: 100, source_name: "Fixture", source_kind: "rss", tier: "T1", participation_mode: "content",
      site_fulltext: false, syndicate_fulltext: false,
    },
    discoveries: [], revisions: [], analyses: [],
    publication: {
      article_id: id, analysis_id: story, revision: 1, visibility, eligible: true, selected: true, seat: false, title, original_title: null, summary: null,
      reason: null, category: null, tags: [], score: 80, source_id: "fixture-source", channel: "news", first_party: true, url, published_at: AT,
      discovered_at: AT, timeline_at: AT, sort_at: null, backfill: false, selected_ready_at: null, visible_after: null, body_mode: "summary", syndicate: false,
      indexable: true, seo_indexed_at: null, seo_excluded_at: null, story_id: story, fact_id: story, updated_at: AT,
    },
    override: null, ledger: [],
    membership: [{ fact_id: story, role: "member", manual: false, fact_public_id: `fact-${story}`, fact_title: `Fact ${story}`, story_id: story, story_public_id: `story-${story}`, story_title: `Story ${story}` }],
    decisions: [], deliveries: [], history: [],
  };
}

/** What a link or the history buttons do: the open router moves to `to` without reloading the document. */
const clientSide = (page: Page, to: string) =>
  page.evaluate((to) => void (globalThis as { __reactRouterDataRouter?: DataRouter }).__reactRouterDataRouter?.navigate(to), to);

// Failure mode: a field's <label for> pointed at a <span>, which is no control: its input had no name and
// clicking the caption focused nothing. A reason dialog had no name at all.
test("an admin field names exactly its control, and a reason dialog is named by its title", async () => {
  const { Field, Input, ReasonDialog, Select, Textarea } = await import("../app/features/admin/ui.tsx");
  const $ = cheerio.load(render(function Fields() {
    return createElement(
      "div",
      null,
      createElement(Field, { label: "名称", children: createElement(Input, { defaultValue: "x" }) }),
      createElement(Field, { label: "类型", hint: "只作提示", children: createElement(Select, null, createElement("option", null, "RSS")) }),
      createElement(Field, { label: "配置", children: createElement(Textarea, { defaultValue: "已经填写的配置" }) }),
      createElement(Field, { label: "保留已有 ID", children: createElement(Input, { id: "kept" }) }),
      createElement(Field, { label: "多个控件", children: createElement(
        "div",
        null,
        createElement("label", { key: "a" }, createElement("input", { type: "checkbox" }), "甲"),
        createElement("label", { key: "b" }, createElement("input", { type: "checkbox" }), "乙"),
      ) }),
    );
  }));
  const tags = new Map<string, string>();
  for (const el of $("[id]").toArray()) tags.set($(el).attr("id")!, el.tagName);
  const captions = $("label[for]").toArray().map((el) => ({ for: $(el).attr("for")!, text: $(el).text() }));
  // Each caption leads to its one control, and names it alone: without the hint or the control's own value.
  assert.deepEqual(captions.map((c) => tags.get(c.for)), ["input", "select", "textarea", "input"]);
  assert.deepEqual(captions.map((c) => c.text), ["名称", "类型", "配置", "保留已有 ID"]);
  assert.equal(captions[3]!.for, "kept", "a control that already has an id keeps it");
  const description = $("select").attr("aria-describedby");
  assert.equal($(`[id="${description}"]`).text(), "只作提示");
  const group = $("fieldset");
  assert.equal(group.find("legend").text(), "多个控件");
  assert.deepEqual(group.find("label").toArray().map((el) => $(el).text()), ["甲", "乙"]);
  for (const requireReason of [true, false]) {
    const dialog = cheerio.load(render(ReasonDialog, { open: true, title: "公开范围", requireReason, onClose() {}, onSubmit() {} }));
    const named: string | undefined = dialog("[role=dialog]").attr("aria-labelledby");
    assert.ok(named, "the dialog says what names it");
    assert.equal(dialog(`h2[id="${named}"]`).text(), "公开范围", "and that is its title");
    assert.equal(dialog("textarea").length, requireReason ? 1 : 0);
  }
});

// Failure mode: an error under /admin came from the root boundary, which drops the admin's frame and offers
// the public site's ways out instead of the api's reason and a path back into the admin.
test("an admin page that fails is reported inside the admin, with the reason and a way back", { skip: !ADMIN }, async () => {
  let refusal: "missing" | "down" | "render" | "denied" = "missing";
  const admin = await startWebServer(adminApi((url, res) => {
    if (refusal === "denied" && url.pathname === "/api/admin/me") { res.statusCode = 403; return { detail: "not an admin" }; }
    if (url.pathname === "/api/admin/content/missing") {
      if (refusal === "render") return { article: { title: "Incomplete fixture" } };
      res.statusCode = refusal === "down" ? 500 : 404;
      return { detail: "database is locked" };
    }
  }));
  try {
    const open = async (path: string) => {
      const res = await fetch(`${admin.origin}${path}`);
      return { status: res.status, $: cheerio.load(await res.text()) };
    };
    const ways = ($: cheerio.CheerioAPI) => $("a").toArray().map((a) => [$(a).attr("href"), $(a).text().trim()] as const);
    // A page under the admin fails: the frame around it, and the admin it leads back to, stay.
    for (const [why, status, heading, title] of [
      ["missing", 404, "找不到这个页面", "页面不存在"],
      ["down", 503, "暂时无法加载", "暂时无法加载"],
      ["render", 500, "暂时无法加载", "暂时无法加载"],
    ] as const) {
      refusal = why;
      const page = await open("/admin/content/missing");
      assert.equal(page.status, status, why);
      assert.equal(page.$("h1").text(), heading, why);
      assert.equal(page.$("title").text(), `${title} · ${SITE.name} 后台`, why);
      assert.match(page.$("body").text(), /Fixture admin/, `${why}: the admin is still signed in to its frame`);
      assert.deepEqual(page.$("nav").toArray().map((n) => page.$(n).attr("aria-label")), ["后台导航", "后台快捷导航"], why);
      const out = ways(page.$);
      assert.ok(out.some(([href, text]) => href === "/admin" && text === "返回后台"), `${why}: ${out}`);
      assert.ok(out.some(([href, text]) => href === "/admin/content/missing" && text === "重新加载"), `${why}: ${out}`);
      assert.deepEqual(out.filter(([, text]) => ["回到精选", "浏览全部动态"].includes(text)), [], `${why}: the public site's ways out`);
      if (why === "down") assert.match(page.$("main").text(), /database is locked/, "the api's reason is shown");
    }
    // The api refuses the visitor altogether: nothing of the admin is drawn around the reason.
    refusal = "denied";
    const denied = await open("/admin/content/missing");
    assert.equal(denied.status, 403);
    assert.equal(denied.$("h1").text(), "没有权限");
    assert.equal(denied.$("nav").length, 0);
    assert.match(denied.$("body").text(), /not an admin/);
    assert.deepEqual(ways(denied.$), [["/admin/login", "重新登录"], ["/admin/content/missing", "重新加载"], ["/admin", "返回后台"]]);
    const login = await open("/admin/login");
    assert.equal(login.status, 200);
    assert.equal(login.$('form[action="/api/auth/password"]').length, 1);
    assert.equal(login.$("nav").length, 0);
    // Unknown admin paths use the root error boundary.
    const unknown = await open("/admin/not-a-page");
    assert.equal(unknown.status, 404);
    assert.deepEqual(ways(unknown.$), [["/admin", "返回后台"]]);
  } finally {
    await admin.stop();
  }
});

// Failure mode: the admin's two <nav> landmarks were announced as plain "navigation"; a reason dialog had no
// name, let the focus leave it, and reopened on a choice that was never applied or belonged to another item.
test("admin navigation is announced, and reason dialogs hold the focus and open on the saved state", { skip: !ADMIN }, async () => {
  const admin = await startWebServer(adminApi((url) =>
    url.pathname === "/api/admin/content/a" ? chain("a", "summary-only", 1)
      : url.pathname === "/api/admin/content/b" ? chain("b", "public", 2)
      : undefined));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
    await visit(page, `${admin.origin}/admin/content/a`);
    await expect(page.getByRole("navigation", { name: "后台导航" })).toBeVisible();
    assert.equal(await page.getByRole("navigation", { name: "后台快捷导航" }).count(), 0, "a desktop shows one navigation");
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await visit(phone, `${admin.origin}/admin/content/a`);
    await expect(phone.getByRole("navigation", { name: "后台快捷导航" })).toBeVisible();
    assert.equal(await phone.getByRole("navigation", { name: "后台导航" }).count(), 0, "a phone shows the other one");
    await phone.close();

    const trigger = page.getByRole("button", { name: "公开范围" });
    const dialog = page.getByRole("dialog", { name: "公开范围" });
    const holds = () => dialog.evaluate((el) => el.contains(document.activeElement));
    await trigger.click();
    await expect(dialog).toBeVisible();
    await expect(page.locator("html")).toHaveCSS("overflow", "hidden");
    await expect(dialog.getByRole("radio", { name: /^仅摘要/ })).toBeChecked();
    const reason = dialog.getByRole("textbox");
    await expect(reason).toBeFocused();
    await page.keyboard.type("说明");
    await expect(reason).toHaveValue("说明");
    for (let i = 0; i < 7; i++) {
      await page.keyboard.press("Tab");
      assert.ok(await holds(), `Tab ${i + 1} leaves the dialog`);
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(page.locator("html")).not.toHaveCSS("overflow", "hidden");

    // A choice that was not applied does not come back with the dialog.
    await trigger.click();
    await dialog.getByText("下架", { exact: true }).click();
    await expect(dialog.getByRole("radio", { name: /^下架/ })).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await trigger.click();
    await expect(dialog.getByRole("radio", { name: /^仅摘要/ })).toBeChecked();
    await expect(reason).toHaveValue("");
    // Nor one made for another item that takes over the page while the dialog is open.
    await dialog.getByText("下架", { exact: true }).click();
    await clientSide(page, "/admin/content/b");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Fixture b");
    await expect(dialog.getByRole("radio", { name: /^公开/ })).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    // The same holds for a typed target, which must not be submitted for another event.
    const merge = page.getByRole("button", { name: "把这个事件并入…" });
    const merging = page.getByRole("dialog", { name: "合并事件" });
    await merge.click();
    const target = merging.getByLabel("并入的目标事件编号");
    await target.fill("99");
    await clientSide(page, "/admin/content/a");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Fixture a");
    await expect(merging).toContainText("把事件 #1（Story 1）并入另一个事件");
    await expect(target).toHaveValue("");
    await target.fill("99");
    await page.keyboard.press("Escape");
    await expect(merging).toBeHidden();
    await merge.click();
    await expect(target).toHaveValue("");

    // Every caption on the page, also inside a dialog, leads to the control it names.
    await page.keyboard.press("Escape");
    await expect(merging).toBeHidden();
    await page.getByRole("button", { name: "人工修正" }).click();
    const override = page.getByRole("dialog", { name: "人工修正" });
    await expect(override).toBeVisible();
    await override.getByText("标题", { exact: true }).click();
    await expect(override.getByRole("textbox", { name: "标题", exact: true })).toBeFocused();
    await expect(override.getByLabel("栏目", { exact: true })).toHaveValue("");
    // Without a text field the dialog itself takes the focus, instead of the page behind it.
    await page.keyboard.press("Escape");
    await expect(override).toBeHidden();
    await page.getByRole("button", { name: "重新评估" }).click();
    const confirm = page.getByRole("dialog", { name: "对当前修订重新评估" });
    await expect(confirm).toBeVisible();
    assert.equal(await confirm.getByRole("textbox").count(), 0);
    assert.ok(await confirm.evaluate((el) => el.contains(document.activeElement)), "the focus opens inside the dialog");
    await page.keyboard.press("Tab");
    assert.ok(await confirm.evaluate((el) => el.contains(document.activeElement)), "and stays there");
  } finally {
    await browser.close();
    await admin.stop();
  }
});

// Failure mode: a table row that opens on click could not be reached by keyboard, and an item that failed to
// load threw the admin out of its frame.
test("admin table rows open from the keyboard, and an item that fails to load stays in the admin", { skip: !ADMIN }, async () => {
  const row = (id: string): AdminContentRow => ({ id, title: `Row ${id}`, url: `https://example.org/${id}`, source: "Fixture", discovered_at: AT, processing_state: "done", visibility: "public", selected: false, score: 1 });
  const list = "/admin/content?q=fix";
  const admin = await startWebServer(adminApi((url) =>
    url.pathname === "/api/admin/content" ? { rows: [row("a"), row("missing")] }
      : url.pathname === "/api/admin/content/a" ? chain("a", "public", 1)
      : undefined));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await visit(page, `${admin.origin}${list}`);
    const rows = page.locator("tbody tr");
    await expect(rows).toHaveCount(2);
    // Enter and Space on a focused row open it, like a click.
    for (const key of ["Enter", "Space"]) {
      await rows.nth(0).focus();
      await page.keyboard.press(key);
      await expect(page).toHaveURL(`${admin.origin}/admin/content/a`);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Fixture a");
      await page.goBack();
      await expect(page).toHaveURL(`${admin.origin}${list}`);
      await expect(rows).toHaveCount(2);
    }
    // The link inside a row keeps its own keys: Space on it does nothing, Enter follows it.
    await rows.nth(1).getByRole("link").focus();
    await page.keyboard.press("Space");
    assert.equal(page.url(), `${admin.origin}${list}`);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(`${admin.origin}/admin/content/missing`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("找不到这个页面");
    await expect(page.getByRole("navigation", { name: "后台导航" })).toBeVisible();
    assert.equal(await page.getByRole("link", { name: "回到精选" }).count(), 0);
    await page.goBack();
    await expect(rows).toHaveCount(2);
    // The same for the row itself.
    await rows.nth(1).focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(`${admin.origin}/admin/content/missing`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("找不到这个页面");
    await page.getByRole("link", { name: "返回后台" }).click();
    await expect(page).toHaveURL(`${admin.origin}/admin/sources`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("信源");
  } finally {
    await browser.close();
    await admin.stop();
  }
});
