# Privacy Notice

| Field | Value |
|---|---|
| Version | v1.0 |
| Effective Date | 2026-11-18 |
| Maintainer | GAMESNEWS Project Maintainers |
| Contact | On-site feedback page (dynamic site) or GitHub Issues (https://github.com/qwerwanghao/gamesnews-pages/issues) |

Summary:

> Using GAMESNEWS does not require registration or sign-in, and we do not set advertising or cross-site tracking cookies. We process only the minimum information necessary to keep the site running and handle feedback, and we never sell user data.

## 1. Local Browser Storage

GAMESNEWS has no user account system. Reading preferences and personal records are stored solely in your current browser, are never proactively uploaded to our servers, and are deleted when you clear browser storage:

- **Dynamic site**: `localStorage` stores your saved bookmarks, read-item history, theme and font preferences, language preference (`gamesnews-lang`), recent searches (up to 10 entries), last seen changelog version, and unsent feedback drafts. You can manually export or import a JSON backup on the Saved page. Scroll position and collapsed day states for back navigation are stored only in `sessionStorage` for the current tab and cleared when the tab closes.
- **Static snapshot edition (GitHub Pages)**: `localStorage` stores only saved bookmarks, read-item history, theme/font preferences, and language preference (`gamesnews-lang`), without JSON backup import or export.

## 2. Feedback Submissions

When you submit feedback on the dynamic site, the message content, optional email address, originating page URL, and optional screenshot you provide are stored so we can investigate and reply. To prevent spam and abuse, the server computes a short-lived, irreversible hash from network address and request traits for rate limiting and ban enforcement—never for profiling or cross-site tracking. The static snapshot edition (GitHub Pages) does not host an online feedback form; please contact us via [GitHub Issues](https://github.com/qwerwanghao/gamesnews-pages/issues).

## 3. Server & Static Hosting Logs

GAMESNEWS does not embed third-party analytics scripts or collect advertising identifiers.

- **Dynamic origin server**: Retains short-lived basic HTTP access logs (request path, status code, timestamp, and anonymized/transient client address) solely for security protection, troubleshooting, and rate limiting, rotated and purged automatically.
- **GitHub Pages static site**: The public static snapshot is hosted on GitHub Pages infrastructure, whose edge nodes and access logs are governed by GitHub's official privacy statement and retention policies.

## 4. Third-Party Content & External Links

GAMESNEWS displays public news summaries, Steam storefront ranking snapshots, and links to authoritative media reviews. Following links to storefronts, review articles, or publisher websites takes you off GAMESNEWS, where the destination site's privacy policy applies.

## 5. Contact & Your Rights

If you have questions about this notice or wish to access, correct, or delete feedback records you previously submitted, you may submit a request through the [Feedback](/feedback) page on the dynamic site or contact us anytime via [GitHub Issues](https://github.com/qwerwanghao/gamesnews-pages/issues). We will respond promptly after verification.
