// Article body extraction: readable text from the article page, or "unconfirmed" — never a wrong body.
// Jina Reader is the budgeted fallback for pages that only render in a browser.
import { parseHTML } from "linkedom";
import { DEPLOYMENT } from "@gamesnews/site";
import { guardedFetch, languageHeaders } from "../lib/http-fetch.ts";
import { assertPageContent, contentDocument, UnavailablePageError } from "../lib/page-content.ts";
import { escapeXml, stripTags } from "../lib/text.ts";
import { isVideoPageUrl } from "../lib/video-url.ts";
import { jinaConfigured, jinaRead } from "../providers/jina.ts";
import { BudgetExceededError } from "../providers/receipts.ts";
import { articleUtcOffset, readPublicationDate, type PublicationDate } from "../sources/dates.ts";
import type { SourceRow } from "../sources/types.ts";
import { sanitizeBody, trimTrailingChrome } from "./sanitize.ts";
import { markdownBody } from "./markdown.ts";
import { articleCover, declaredCover, hasPicture, type Cover } from "./cover.ts";
import { dropHiddenWithin, prepareDocument, withoutScreenReaderLinkText, type Doc, type PreserveRule } from "./dom.ts";
import { parseArticle } from "./readability.ts";

export interface ExtractedBody {
  html: string;
  text: string;
  images: Array<{ kind: "image"; url: string; width: number | null; height: number | null }>;
  via: "readability" | "jina" | "text";
  /** The page's publication metadata; neither modification time nor dates mentioned in its prose. */
  publishedAt?: Date | null;
  publicationTime?: string | null;
  /**
   * The picture the page declares for sharing, for a body without a picture of its own (cover.ts), set above
   * the body where it is shown. A caller that fetched the page checks it against the site's own (articleCover).
   */
  cover?: Cover | null;
}

const MIN_BODY_CHARS = 200;

/**
 * What the browser renderer leaves out of a body it reads: its answer is the whole page, so a site that
 * refuses the direct fetch had its consent dialog, navigation and footer stored and translated as the
 * article. Only what a page itself marks as not being the article: narrowing to main or running
 * Readability over the rendered page lost real text on many sites.
 */
const PAGE_CHROME = "nav,footer,dialog,header:not(article header,main header),[role=banner],[role=navigation],[role=contentinfo],[role=dialog],[role=alertdialog],[aria-modal=true],#onetrust-consent-sdk";

/**
 * Paths that serve a sign-in form rather than the page that was asked for. A path segment, never a
 * substring: "/auth-for-agents" and "/authors/x" are ordinary pages.
 */
// Sign-in paths read from the final address, never the text. login|log-in|log_in|signin|sign-in|sign_in|
// register|signup|sign-up|sign_up cover the naming schemes sites use (Devise's /users/sign_in among them);
// wp-login.php is WordPress's login page; the extension alternatives read /login.php, /register.html —
// a segment only counts when it ends at a delimiter (a real page path or an extension), so a page that
// merely carries an auth word ("login.company", "sso-products") stays content.
const AUTH_PATH = /(?:^|\/)(?:login|log-in|log_in|signin|sign-in|sign_in|register|signup|sign-up|sign_up|authorize|oauth2?|sso|auth|wp-login(?:\.php)?)(?:\/|$|\.(?:php|aspx?|html?|jsp))/i;

/** Whether an address is a sign-in form's own path (a listing's "Log in" link is no post either). */
export function isSignInUrl(url: string): boolean {
  try {
    return AUTH_PATH.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/**
 * A redirect that ended on a sign-in form: the site sent us to authenticate instead of to the page.
 * Read from the final address of the fetch, never from the text, so an article that merely mentions
 * signing in is untouched — a real one (a news piece about password autofill) reads like a login
 * page to any text test.
 *
 * The real case: a source built arxiv.org URLs and HuggingFace answered with its login page. The
 * sign-in form passed the length test and became the body, its navigation differed between fetches so
 * every fetch looked like a new revision of the article (one reached 26 revisions), and the article
 * entered the pool under a title of "220".
 */
export function isSignInRedirect(asked: string, landed: string): boolean {
  try {
    // An address already on such a path was not sent anywhere: a registry page at ".../register" that
    // only gained a trailing slash is still the page that was asked for.
    return !AUTH_PATH.test(new URL(asked).pathname) && AUTH_PATH.test(new URL(landed).pathname);
  } catch {
    return false;
  }
}

/**
 * How a source's article pages are read: the zone of a time printed without one, the widgets to preserve,
 * the language asked for, and (only from a source that names one) the page's body container.
 * Extraction uses one set of rules for every page and boilerplate that leaks into bodies (subscribe
 * prompts, recommendation blocks) is fixed in those rules rather than per source. A page that does not
 * mark its article in markup Readability can tell from a long recommendation list may declare its body
 * container with bodySelector; its content becomes the body whole, and a missing or short container is
 * a body that cannot be confirmed — never a fallback to the shared parse.
 */
export interface PageRules {
  utcOffset?: string;
  preserve?: PreserveRule[];
  acceptLanguage?: string;
  /** A source's text alternate, such as a commit's .patch; the article keeps its original URL. */
  bodyUrlSuffix?: string;
  /** A CSS selector for the source's article body container (config.bodySelector). */
  bodySelector?: string;
}

export type { PreserveRule };

export const pageRules = (config: SourceRow["config"]): PageRules =>
  ({ utcOffset: articleUtcOffset(config), preserve: config.detail?.preserve, acceptLanguage: config.acceptLanguage, bodyUrlSuffix: config.detail?.bodyUrlSuffix, bodySelector: config.bodySelector });

/** Publication metadata a page names, in order of trust; a modification time is never one of them. */
const PUBLISHED_META = ['meta[property="article:published_time"]', 'meta[name="pubdate"]', 'meta[itemprop="datePublished"]', 'meta[name="parsely-pub-date"]'];

/** The datePublished of the page's structured data (JSON-LD, also inside @graph). */
function structuredPublished(document: Doc): string | null {
  const find = (v: unknown, depth = 0): string | null => {
    if (depth > 6 || v === null || typeof v !== "object") return null;
    if (Array.isArray(v)) {
      for (const x of v) {
        const got = find(x, depth + 1);
        if (got) return got;
      }
      return null;
    }
    const o = v as Record<string, unknown>;
    if (typeof o.datePublished === "string" && o.datePublished) return o.datePublished;
    return find(o["@graph"], depth + 1);
  };
  for (const el of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const got = find(JSON.parse(el.textContent ?? ""));
      if (got) return got;
    } catch {
      // a broken block names no date
    }
  }
  return null;
}

/**
 * The page's own publication time: its named publication metadata, never a modification time or a date
 * in its prose. The first one found counts; a date without a time gives way to a time the page names
 * for that same day. A time printed without a zone is read in utcOffset (the source's articleUtcOffset).
 */
export function pagePublicationDate(document: Doc, utcOffset?: string): PublicationDate {
  const values = [
    ...PUBLISHED_META.map((selector) => document.querySelector(selector)?.getAttribute("content")),
    structuredPublished(document),
    document.querySelector('time[itemprop~="datePublished"][datetime]')?.getAttribute("datetime"),
  ];
  let day: PublicationDate | null = null;
  for (const value of values) {
    const date = readPublicationDate(value, utcOffset);
    if (!date.publishedAt) continue;
    const timed = date.publicationTime!.includes("T");
    if (!day) {
      if (timed) return date;
      day = date;
    } else if (timed && date.publishedAt.getTime() >= day.publishedAt!.getTime() && date.publishedAt.getTime() - day.publishedAt!.getTime() < 86_400_000) return date;
  }
  return day ?? { publishedAt: null, publicationTime: null };
}

/** The page's article, read under its source's rules (pageRules); null for an error page or no article. */
export function readable(html: string, url: string, rules: PageRules = {}): ExtractedBody | null {
  if (isVideoPageUrl(url)) return null;
  try { return readableDocument(contentDocument(html), url, rules); }
  catch (error) {
    if (error instanceof UnavailablePageError) return null;
    throw error;
  }
}

/** readable() on a page already parsed and checked (contentDocument). Readability changes the document. */
export function readableDocument(document: Doc, url: string, rules: PageRules = {}): ExtractedBody | null {
  if (isVideoPageUrl(url)) return null;
  const date = pagePublicationDate(document, rules.utcOffset);
  const declared = declaredCover(document, url);
  try {
    const base = document.createElement("base");
    base.setAttribute("href", url);
    document.head?.appendChild(base);
  } catch {
    // no head
  }
  prepareDocument(document, rules.preserve ?? []);
  let content: string;
  let title: string;
  if (rules.bodySelector) {
    const container = document.querySelector(rules.bodySelector);
    if (!container) return null;
    dropHiddenWithin(container);
    content = container.innerHTML;
    title = document.querySelector("title")?.textContent ?? document.querySelector("h1")?.textContent ?? "";
  } else {
    const article = parseArticle(document, MIN_BODY_CHARS);
    if (!article?.content) return null;
    content = article.content;
    title = article.title ?? "";
  }
  const clean = trimTrailingChrome(sanitizeBody(withoutScreenReaderLinkText(content), url));
  const text = stripTags(clean);
  if (text.length < MIN_BODY_CHARS) return null;
  try { assertPageContent(title, text); }
  catch (error) {
    if (error instanceof UnavailablePageError) return null;
    throw error;
  }
  const images: ExtractedBody["images"] = [];
  for (const m of clean.matchAll(/<img\b[^>]*\bsrc="([^"]+)"[^>]*>/gi)) {
    const w = /\bwidth="(\d+)"/.exec(m[0]);
    const h = /\bheight="(\d+)"/.exec(m[0]);
    images.push({ kind: "image", url: m[1]!.replace(/&amp;/g, "&"), width: w ? Number(w[1]) : null, height: h ? Number(h[1]) : null });
    if (images.length >= 12) break;
  }
  return { html: clean, text, images, via: "readability", ...date, cover: hasPicture(clean) ? null : declared };
}

/**
 * Returns a same-origin immediate `<meta http-equiv="refresh">` redirect target (<= 5s delay),
 * excluding self-redirects, video players and sign-in paths; null otherwise.
 */
export function metaRefreshUrl(html: string, baseUrl: string): string | null {
  let current: URL;
  try {
    current = new URL(baseUrl);
  } catch {
    return null;
  }
  const { document } = parseHTML(html);
  for (const el of document.querySelectorAll("meta[http-equiv]")) {
    if ((el.getAttribute("http-equiv") ?? "").trim().toLowerCase() !== "refresh") continue;
    const content = el.getAttribute("content") ?? "";
    const match = /^\s*(\d+)\s*;\s*url\s*=\s*(?:'([^']+)'|"([^"]+)"|([^\s"']+))\s*$/i.exec(content);
    if (!match || Number(match[1]) > 5) continue;
    const rawTarget = (match[2] ?? match[3] ?? match[4] ?? "").trim();
    if (!rawTarget) continue;
    let next: URL;
    try {
      next = new URL(rawTarget, current);
    } catch {
      continue;
    }
    if (next.protocol !== "http:" && next.protocol !== "https:") continue;
    if (next.origin !== current.origin) continue;
    if (next.href === current.href) continue;
    if (isVideoPageUrl(next.href) || isSignInRedirect(baseUrl, next.href)) continue;
    return next.href;
  }
  return null;
}

export async function extractFromUrl(url: string, subject: string, rules: PageRules = {}, opts: { paidFallback?: boolean } = {}): Promise<ExtractedBody | null> {
  if (isVideoPageUrl(url)) return null;
  const target = new URL(url);
  if (rules.bodyUrlSuffix) target.pathname += rules.bodyUrlSuffix;
  let read: { body: ExtractedBody; pageUrl: string } | null = null;
  try {
    const res = await guardedFetch(target.href, { headers: languageHeaders(rules.acceptLanguage), timeoutMs: 20_000, maxBytes: 16 * 1024 * 1024 });
    if (isVideoPageUrl(res.url)) return null;
    if (isSignInRedirect(url, res.url)) return null;
    const type = res.headers.get("content-type") ?? "";
    if (res.status === 200 && /^(?:text\/plain|text\/markdown|text\/x-(?:diff|patch))\b/i.test(type)) {
      const text = res.text().trim();
      if (text.length < MIN_BODY_CHARS) return null;
      assertPageContent("", text);
      return { html: `<pre>${escapeXml(text)}</pre>`, text, images: [], via: "text" };
    }
    if (res.status === 200 && /html/.test(type)) {
      const bodyHtml = res.text();
      const got = readable(bodyHtml, res.url, rules);
      if (got) {
        read = { body: got, pageUrl: res.url };
      } else {
        const refresh = metaRefreshUrl(bodyHtml, res.url);
        if (refresh && !isSignInRedirect(url, refresh)) {
          const res2 = await guardedFetch(refresh, { headers: languageHeaders(rules.acceptLanguage), timeoutMs: 20_000, maxBytes: 16 * 1024 * 1024 });
          const type2 = res2.headers.get("content-type") ?? "";
          if (!isVideoPageUrl(res2.url) && !isSignInRedirect(url, res2.url) && res2.status === 200 && /html/.test(type2)) {
            const got2 = readable(res2.text(), res2.url, rules);
            if (got2) read = { body: got2, pageUrl: res2.url };
          }
        }
      }
    }
  } catch {
    // fall through to Jina
  }
  // Outside the page's read: a failure of the store while checking the cover is no unreadable page.
  if (read) return { ...read.body, cover: await articleCover(read.body.cover ?? null, url, read.pageUrl) };
  if (opts.paidFallback === false || !jinaConfigured()) return null;
  try {
    // The rendered text carries none of the page's metadata, so a body read this way has no cover.
    const extra = (DEPLOYMENT as { renderedArticleRemoveSelectors?: Record<string, string> }).renderedArticleRemoveSelectors?.[target.hostname];
    const page = await jinaRead(target.href, { purpose: "body_fallback", subject, removeSelector: extra ? `${PAGE_CHROME},${extra}` : PAGE_CHROME });
    const html = markdownBody(page.markdown, url);
    const text = stripTags(html);
    if (text.length < MIN_BODY_CHARS) return null;
    return { html, text, images: [], via: "jina" };
  } catch (error) {
    if (error instanceof BudgetExceededError || error instanceof UnavailablePageError) return null;
    throw error;
  }
}

/** Ordinary article pages; player pages have no article body, and social posts arrive separately. */
export function pageFetchable(url: string, sourceKind: string): boolean {
  if (sourceKind === "x_search" || sourceKind === "mp_account" || isVideoPageUrl(url)) return false;
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) && !/(^|\.)(x\.com|twitter\.com|mp\.weixin\.qq\.com)$/i.test(u.hostname);
  } catch {
    return false;
  }
}
