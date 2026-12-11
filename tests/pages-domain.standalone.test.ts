import assert from "node:assert/strict";
import { test } from "node:test";
import { isGitHubPagesDefaultHost, normalizeCustomDomain, resolvePagesCname } from "../scripts/pages-domain.ts";

test("isGitHubPagesDefaultHost identifies github.io and *.github.io case-insensitively", () => {
  assert.equal(isGitHubPagesDefaultHost("github.io"), true);
  assert.equal(isGitHubPagesDefaultHost("GITHUB.IO"), true);
  assert.equal(isGitHubPagesDefaultHost("qwerwanghao.github.io"), true);
  assert.equal(isGitHubPagesDefaultHost("Sub.GitHub.IO"), true);

  assert.equal(isGitHubPagesDefaultHost("gamesnews.top"), false);
  assert.equal(isGitHubPagesDefaultHost("notgithub.io"), false);
  assert.equal(isGitHubPagesDefaultHost("github.io.example.com"), false);
});

test("normalizeCustomDomain accepts valid apex and subdomains and lowercases them", () => {
  assert.equal(normalizeCustomDomain("gamesnews.top"), "gamesnews.top");
  assert.equal(normalizeCustomDomain("GAMESNEWS.TOP"), "gamesnews.top");
  assert.equal(normalizeCustomDomain("news.gamesnews.top"), "news.gamesnews.top");
  assert.equal(normalizeCustomDomain("a-1.sub-2.example.co.uk"), "a-1.sub-2.example.co.uk");
});

test("normalizeCustomDomain rejects whitespace, URLs, ports, IPs, localhost, github.io, and malformed labels", () => {
  const invalid = [
    "",
    " gamesnews.top",
    "gamesnews.top ",
    "games news.top",
    "gamesnews.top\n",
    "gamesnews.top\r\n",
    "gamesnews.top\t",
    "https://gamesnews.top",
    "http://gamesnews.top",
    "gamesnews.top/",
    "gamesnews.top:443",
    "user@gamesnews.top",
    "127.0.0.1",
    "8.8.8.8",
    "::1",
    "[::1]",
    "localhost",
    "gamesnews.localhost",
    "github.io",
    "qwerwanghao.github.io",
    "QWERWANGHAO.GITHUB.IO",
    "singlelabel",
    "-bad.top",
    "bad-.top",
    "a..b.top",
    "bad_label.top",
    `${"a".repeat(64)}.top`,
    `${"a.".repeat(126)}top`,
  ];
  for (const input of invalid) {
    assert.throws(() => normalizeCustomDomain(input), Error, `expected rejection for ${JSON.stringify(input)}`);
  }
});

test("resolvePagesCname handles auto-derivation, subpath/default omission, explicit CNAME validation, and mismatches", () => {
  // Auto-derivation at root custom domain
  assert.equal(resolvePagesCname(new URL("https://gamesnews.top/")), "gamesnews.top");
  assert.equal(resolvePagesCname(new URL("https://GAMESNEWS.TOP")), "gamesnews.top");
  assert.equal(resolvePagesCname(new URL("https://gamesnews.top/"), ""), "gamesnews.top");

  // Null for *.github.io, subpaths, IP, and localhost
  assert.equal(resolvePagesCname(new URL("https://qwerwanghao.github.io/")), null);
  assert.equal(resolvePagesCname(new URL("https://qwerwanghao.github.io/gamehot-pages/")), null);
  assert.equal(resolvePagesCname(new URL("https://qwerwanghao.github.io/gamehot-pages/"), ""), null);
  assert.equal(resolvePagesCname(new URL("https://gamesnews.top/sub/")), null);
  assert.equal(resolvePagesCname(new URL("https://example.invalid/gamehot/")), null);
  assert.equal(resolvePagesCname(new URL("https://127.0.0.1/")), null);
  assert.equal(resolvePagesCname(new URL("https://localhost/")), null);
  assert.equal(resolvePagesCname(new URL("https://sub.localhost/")), null);

  // Explicit CNAME at root matching host
  assert.equal(resolvePagesCname(new URL("https://gamesnews.top/"), "GAMESNEWS.TOP"), "gamesnews.top");
  assert.equal(resolvePagesCname(new URL("https://news.gamesnews.top"), "news.gamesnews.top"), "news.gamesnews.top");

  // Reject mismatches, non-root paths, and invalid explicit values
  assert.throws(() => resolvePagesCname(new URL("https://other.top/"), "gamesnews.top"), /must match/);
  assert.throws(() => resolvePagesCname(new URL("https://gamesnews.top/gamehot-pages/"), "gamesnews.top"), /non-root path/);
  assert.throws(() => resolvePagesCname(new URL("https://qwerwanghao.github.io/"), "qwerwanghao.github.io"), /github\.io/);
  assert.throws(() => resolvePagesCname(new URL("https://gamesnews.top/"), "https://gamesnews.top"), /bare hostname/);
  assert.throws(() => resolvePagesCname(new URL("https://gamesnews.top/"), "gamesnews.top/"), /bare hostname/);
  assert.throws(() => resolvePagesCname(new URL("https://gamesnews.top/"), "   "), /whitespace/);
});
