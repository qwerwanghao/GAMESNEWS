// The representative picture of an ordinary news card: the one image a list row, a search hit and a
// report citation show. It is presentation metadata next to the material (articles.card_image), kept
// apart from `articles.cover`, which stays what it is: the publisher's share picture set above a body
// that has no picture of its own (cover.ts). A card image is decided once, in the worker or an
// explicit backfill, from candidates the material already carries — the stored cover, the feed's
// media, the body's first content picture — and, when none is usable, the page's declared picture
// (og:image, twitter:image, structured data), under the collection
// valve. A candidate is a picture only once it has been fetched through the guarded route and
// decoded; a URL that answers 200 with HTML, a tracking pixel or a site logo is not one, and an
// article without a usable picture keeps NULL with the reason audited, never a random stand-in.
import { parseHTML } from "linkedom";
import sharp from "sharp";
import { sql, type Tx } from "../db.ts";
import { audit } from "../audit.ts";
import { emit } from "../modules.ts";
import { guardedFetch } from "../lib/http-fetch.ts";
import { isNonArticleImage } from "../lib/image-url.ts";
import { ImageBudgetExceeded } from "../media/images.ts";
import { recordUpstream, upstreamAllowed } from "../media/upstream.ts";
import { articleCover, declaredCover, type Cover } from "./cover.ts";
import { pageFetchable } from "./extract.ts";
import type { MediaItem } from "./materials.ts";
import type { ImageSource } from "../publication/images.ts";

export type CardImage = ImageSource;

/** Only the publisher CDN whose resize URL and original bytes have been verified. Keep all other query parameters. */
export function originalCardImageUrl(url: string): string | null {
  const u = URL.parse(url);
  if (!u || !["http:", "https:"].includes(u.protocol) || u.hostname !== "image.gcores.com" || !u.searchParams.get("x-oss-process")?.startsWith("image/resize,")) return null;
  u.searchParams.delete("x-oss-process");
  return u.toString();
}

/** Where a card image candidate came from, in the order they are tried. */
export type CardImageOrigin = "cover" | "media" | "body" | "page";

interface Candidate {
  from: CardImageOrigin;
  url: string;
  width: number | null;
  height: number | null;
  alt: string | null;
}

/** Smallest decoded size still worth a card: below this a "picture" is an icon, a spacer or a pixel. */
const MIN_DIMENSION = 100;

/** Names a decorative or non-content file carries in its address, whatever host serves it. */
const NON_CONTENT_PATH = /(?:^|[/_.-])(?:logo|logos|avatar|avatars|icon|icons|favicon|sprite|sprites|spacer|pixel|tracking|analytics|beacon|badge|emoji|placeholder)(?:[/_.-]|$)/i;

/** A candidate address as the public image proxy would judge it, minus its size query. */
const candidateKey = (url: string) => {
  const u = URL.parse(url);
  if (!u) return url;
  return /\.[a-z0-9]{2,5}$/i.test(u.pathname) ? u.origin + u.pathname : u.toString();
};

function usableImage(src: string | null | undefined, width?: string, height?: string): src is string {
  if (!src || !/^https?:\/\//i.test(src)) return false;
  if (isNonArticleImage(src, width, height)) return false;
  const u = URL.parse(src);
  if (!u) return false;
  if (NON_CONTENT_PATH.test(u.pathname)) return false;
  return true;
}

function usable(candidate: Candidate): boolean {
  return usableImage(candidate.url,
    candidate.width != null ? String(candidate.width) : undefined,
    candidate.height != null ? String(candidate.height) : undefined);
}

const attrNumber = (v: string | null): number | null => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

/**
 * The ordered candidates a material already carries: the stored cover first (it was judged the
 * article's own when it was stored), then the feed's media images, then the body's first content
 * pictures. Duplicates by address are dropped; non-content addresses (tracking pixels, video pages,
 * logos, avatars, declared 1×1) never become candidates. Pure: no fetching, no store.
 */
export function cardCandidates(input: { url: string; cover: Cover | null; media: MediaItem[]; bodyHtml: string | null }): Candidate[] {
  const out: Candidate[] = [];
  const seen = new Set<string>();
  const add = (candidate: Candidate) => {
    if (!usable(candidate)) return;
    const key = candidateKey(candidate.url);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(candidate);
  };
  if (input.cover) add({ from: "cover", url: input.cover.url, width: input.cover.width, height: input.cover.height, alt: input.cover.alt });
  for (const item of input.media ?? []) {
    if (item.kind !== "image") continue;
    add({ from: "media", url: item.url, width: item.width ?? null, height: item.height ?? null, alt: item.alt ?? null });
  }
  if (input.bodyHtml) {
    const { document } = parseHTML(input.bodyHtml);
    for (const img of document.querySelectorAll("img")) {
      const src = img.getAttribute("src");
      const width = img.getAttribute("width");
      const height = img.getAttribute("height");
      const resolved = src ? URL.parse(src, input.url)?.toString() : undefined;
      if (!usableImage(resolved, width ?? undefined, height ?? undefined)) continue;
      add({ from: "body", url: resolved, width: attrNumber(width), height: attrNumber(height), alt: img.getAttribute("alt") });
    }
  }
  return out;
}

/** The pictures a page declares for this article: its share picture, then its structured data. */
async function pageCandidates(articleUrl: string): Promise<Candidate[]> {
  if (process.env.COLLECT_ENABLED !== "true") return [];
  const budget = {
    check() {
      const allowed = upstreamAllowed();
      if (!allowed.ok) throw new ImageBudgetExceeded(allowed.reason);
    },
    record: recordUpstream,
  };
  budget.check();
  const res = await guardedFetch(articleUrl, { timeoutMs: 15_000, maxBytes: 1024 * 1024, truncate: true });
  budget.record(res.body.length);
  if (res.status !== 200 || !/html/i.test(res.headers.get("content-type") ?? "")) return [];
  const requested = new URL(articleUrl);
  const resolved = new URL(res.url);
  // A removed article can redirect to another story or the home page; the query can identify the story too.
  if (requested.hostname !== resolved.hostname || requested.pathname.replace(/\/+$/, "") !== resolved.pathname.replace(/\/+$/, "") || requested.search !== resolved.search) return [];
  const { document } = parseHTML(res.text());
  const out: Candidate[] = [];
  const declared = declaredCover(document, res.url);
  if (declared) out.push({ from: "page", ...declared });
  // Structured data names the article's picture where sharing meta does not (or names the site's).
  const imageOf = (node: unknown): unknown => (node && typeof node === "object" ? (node as { url?: unknown }).url ?? node : node);
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    let data: unknown;
    try { data = JSON.parse(script.textContent ?? ""); } catch { continue; }
    const walk = (node: unknown) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) { node.forEach(walk); return; }
      const object = node as Record<string, unknown>;
      const types = Array.isArray(object["@type"]) ? object["@type"] : [object["@type"]];
      const article = types.some(type => typeof type === "string" && /(?:article|posting|report)$/i.test(type));
      const image = article ? object.image : undefined;
      for (const value of Array.isArray(image) ? image : [image]) {
        const address = imageOf(value);
        if (typeof address === "string" && address.trim()) {
          const resolved = URL.parse(address.trim(), res.url)?.toString();
          if (resolved) out.push({ from: "page", url: resolved, width: null, height: null, alt: null });
        }
      }
      walk(object["@graph"]);
    };
    walk(data);
  }
  // The same generic-picture checks the stored cover passed (cover.ts): a page's share picture that
  // is the site's own, its section's or another article's is not this article's card.
  const own: Candidate[] = [];
  for (const candidate of out) {
    if (usable(candidate) && await articleCover({ url: candidate.url, width: candidate.width, height: candidate.height, alt: candidate.alt }, articleUrl, res.url, budget)) own.push(candidate);
  }
  return own;
}

/** The smallest and largest picture bytes accepted, as the image proxy accepts them. */
const IMAGE_READ = { timeoutMs: 20_000, maxBytes: 15 * 1024 * 1024 } as const;

/**
 * Whether an address really is a decodable picture, and its true size. The bytes are fetched once
 * through the guarded route (the same limits and egress rules as the proxy) and decoded with sharp:
 * an HTML error page, a broken file or a 1×1 pixel is not a card image. Returns null when it is not.
 */
export async function verifyCardImage(url: string): Promise<{ width: number; height: number } | null> {
  if (process.env.COLLECT_ENABLED !== "true") return null;
  const allowed = upstreamAllowed();
  if (!allowed.ok) throw new ImageBudgetExceeded(allowed.reason);
  let body: Buffer;
  let type: string;
  try {
    const res = await guardedFetch(url, { ...IMAGE_READ, headers: { accept: "image/avif,image/webp,image/*,*/*;q=0.8" } });
    recordUpstream(res.body.length);
    if (res.status !== 200) return null;
    body = res.body;
    type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  } catch {
    return null;
  }
  if (!type.startsWith("image/") && !["", "application/octet-stream", "binary/octet-stream"].includes(type)) return null;
  try {
    const meta = await sharp(body, { failOn: "warning" }).metadata();
    if (!meta.width || !meta.height) return null;
    if (!meta.mediaType?.startsWith("image/") && !type.startsWith("image/")) return null;
    if (meta.width < MIN_DIMENSION || meta.height < MIN_DIMENSION) return null;
    // Metadata reads only the header; truncated files can still declare valid dimensions.
    await sharp(body, { failOn: "warning" }).resize(1, 1).raw().toBuffer();
    return { width: meta.width, height: meta.height };
  } catch {
    return null;
  }
}

/** The collection valve: an external read for a picture happens only when collection is on. */
const collectEnabled = () => process.env.COLLECT_ENABLED === "true";

type ImageSize = { width: number; height: number };
const largerImage = (after: ImageSize, before: ImageSize) => after.width > before.width && after.width * after.height > before.width * before.height;

/** A declared article image, not a guessed filename. An unreadable page leaves a verified fallback intact. */
async function largerPageImage(articleUrl: string, sourceKind: string, before: ImageSize, exclude: string): Promise<{ url: string; size: ImageSize } | null> {
  if (!collectEnabled() || !pageFetchable(articleUrl, sourceKind)) return null;
  try {
    for (const candidate of await pageCandidates(articleUrl)) {
      const url = originalCardImageUrl(candidate.url) ?? candidate.url;
      if (url === exclude) continue;
      const size = await verifyCardImage(url);
      if (size && largerImage(size, before)) return { url, size };
    }
  } catch (error) {
    if (error instanceof ImageBudgetExceeded) throw error;
  }
  return null;
}

export type EnsureCardImageResult = {
  status: "present" | "set" | "would-set" | "missing";
  from?: CardImageOrigin;
  image?: CardImage;
  /** Why no image was taken, for `missing`: no candidate, none decoded, the valve, or no page to read. */
  reason?: "no-candidates" | "not-decodable" | "collect-disabled" | "no-page";
  checked?: number;
};

/** Records a missing card image once per reason, not on every preparation run. */
async function auditMissing(articleId: string, reason: string): Promise<void> {
  const subject = `content:${articleId}`;
  const seen = await sql`SELECT 1 FROM audit_log WHERE actor = 'media' AND action = 'article.card-image' AND subject = ${subject} AND reason = ${reason} AND after IS NULL`;
  if (seen.length) return;
  await audit("media", "article.card-image", subject, reason, null, null);
}

/**
 * Persists the article's representative card image: its first candidate that decodes, or NULL plus
 * an audited reason when none does. An article that already has one is left alone — the second run
 * makes no request. The write touches only `articles.card_image`; titles, bodies, times, revisions
 * and every processing state stay as they were, and the change is announced as a detail change so
 * public caches revalidate. `dryRun` verifies candidates and reports without writing anything.
 */
export async function ensureCardImage(articleId: string, opts: { dryRun?: boolean } = {}): Promise<EnsureCardImageResult> {
  const [existing] = await sql<{ card_image: CardImage | null }[]>`SELECT card_image FROM articles WHERE id = ${articleId}`;
  if (!existing) return { status: "missing", reason: "no-candidates", checked: 0 };
  if (existing.card_image) return { status: "present", image: existing.card_image };

  const [row] = await sql<{ url: string; cover: Cover | null; media: MediaItem[]; body_html: string | null; source_kind: string }[]>`
    SELECT a.url, a.cover, a.media, a.body_html, s.kind AS source_kind
    FROM articles a JOIN sources s ON s.id = a.source_id WHERE a.id = ${articleId}`;
  if (!row) return { status: "missing", reason: "no-candidates", checked: 0 };

  const candidates = cardCandidates({ url: row.url, cover: row.cover, media: row.media, bodyHtml: row.body_html });
  if (!collectEnabled()) {
    // Verifying a candidate is also an external read: without the valve it stays unverified.
    return await missing(articleId, "collect-disabled", 0, opts.dryRun);
  }
  const seen = new Set(candidates.map(candidate => candidateKey(candidate.url)));
  let pageTried = false;
  for (let i = 0; ; i++) {
    if (i >= candidates.length) {
      if (pageTried || !pageFetchable(row.url, row.source_kind)) break;
      pageTried = true;
      for (const candidate of await pageCandidates(row.url)) {
        const key = candidateKey(candidate.url);
        if (!seen.has(key)) { seen.add(key); candidates.push(candidate); }
      }
      if (i >= candidates.length) break;
    }
    const candidate = candidates[i]!;
    const original = originalCardImageUrl(candidate.url);
    let url = original ?? candidate.url;
    let size = await verifyCardImage(url);
    if (!size && original) { url = candidate.url; size = await verifyCardImage(url); }
    if (!size) continue;
    if (size.width < 720 && !pageTried) {
      pageTried = true;
      try {
        const larger = await largerPageImage(row.url, row.source_kind, size, url);
        if (larger) { url = larger.url; size = larger.size; }
      } catch (error) {
        // The source image already decoded: budget exhaustion is not permission for another read,
        // nor a reason to discard that verified fallback.
        if (!(error instanceof ImageBudgetExceeded)) throw error;
      }
    }
    const image: CardImage = {
      url, width: size.width, height: size.height, alt: candidate.alt,
      sourceUrl: row.url, type: "article",
    };
    if (opts.dryRun) return { status: "would-set", from: candidate.from, image, checked: i + 1 };
    await sql.begin(async (tx) => {
      const written = await tx`UPDATE articles SET card_image = ${tx.json(image as never)} WHERE id = ${articleId} AND card_image IS NULL RETURNING id`;
      if (written.length) await emit("articleChanged", { id: articleId, kind: "detail", reason: "card image" }, tx);
    });
    return { status: "set", from: candidate.from, image, checked: i + 1 };
  }
  // Candidates the material carried but none decoded, or nothing anywhere: not the same defect.
  return await missing(articleId, candidates.length > 0 ? "not-decodable" : pageTried ? "no-candidates" : "no-page", candidates.length, opts.dryRun);
}

export interface UpgradeCardImageResult {
  status: "would-upgrade" | "upgraded" | "remaining" | "changed";
  reason?: string;
  before?: { width: number; height: number };
  after?: { width: number; height: number };
  image?: CardImage;
}

/** Explicit maintenance only: prove both sizes, replace presentation metadata with compare-and-swap. */
export async function upgradeCardImage(articleId: string, opts: { apply?: boolean } = {}): Promise<UpgradeCardImageResult> {
  const [row] = await sql<{ card_image: CardImage | null; url: string; source_kind: string }[]>`
    SELECT a.card_image, a.url, s.kind AS source_kind FROM articles a JOIN sources s ON s.id = a.source_id WHERE a.id = ${articleId}`;
  const old = row?.card_image;
  if (!old || !row) return { status: "remaining", reason: "no-image" };
  if (!collectEnabled()) return { status: "remaining", reason: "collect-disabled" };
  const before = await verifyCardImage(old.url);
  if (!before) return { status: "remaining", reason: "current-not-decodable" };
  if (before.width >= 720) return { status: "remaining", reason: "already-large", before };
  const original = originalCardImageUrl(old.url);
  const originalSize = original ? await verifyCardImage(original) : null;
  const larger = original && originalSize && largerImage(originalSize, before)
    ? { url: original, size: originalSize }
    : await largerPageImage(row.url, row.source_kind, before, old.url);
  if (!larger) return { status: "remaining", reason: "no-larger-image", before };
  const after = larger.size;
  const image: CardImage = { ...old, url: larger.url, ...after };
  if (!opts.apply) return { status: "would-upgrade", before, after, image };
  const written = await sql.begin(async tx => {
    const rows = await tx`UPDATE articles SET card_image = ${tx.json(image as never)}
      WHERE id = ${articleId} AND card_image = ${tx.json(old as never)} RETURNING id`;
    if (rows.length) await emit("articleChanged", { id: articleId, kind: "detail", reason: "card image upgrade" }, tx);
    return rows.length > 0;
  });
  return { status: written ? "upgraded" : "changed", before, after, image };
}

async function missing(articleId: string, reason: NonNullable<EnsureCardImageResult["reason"]>, checked: number, dryRun: boolean | undefined): Promise<EnsureCardImageResult> {
  if (!dryRun) await auditMissing(articleId, reason);
  return { status: "missing", reason, checked };
}
