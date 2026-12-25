// Article payload for the analysis harness: title + cleaned full text (bounded at 20,000 characters,
// keeping the first 19,000 and last 800 with an explicit omission marker), publication time (ISO and
// Beijing display, explicitly not the event date), source name/kind/first-party, author/url, original
// and quoted posts, and deterministic entity hints. No images/vision, no old analysis, no source score
// thresholds.
import { beijingDate, beijingTime } from "@gamesnews/contracts/time";
import { collapseWhitespace } from "../../lib/text.ts";
import { cleanArticleTextForLLM } from "../writing.ts";
import { htmlParagraphs } from "../lead.ts";
import type { AnalyzeInputArticle } from "../input.ts";
import { allowedEntityIds } from "./identity.ts";

export const HARNESS_BODY_LIMIT = 20_000;
export const HARNESS_BODY_HEAD = 19_000;
export const HARNESS_BODY_TAIL = 800;

const TRUNCATION_MARKER_RE = /\n?【正文中间约 \d+ 字未发送】\n?/g;

/** Removes our own truncation marker so its synthetic omitted-character count is not quoted or counted as source data. */
export function stripHarnessTruncationMarker(text: string): string {
  return text.replace(TRUNCATION_MARKER_RE, "\n").replace(/\n{3,}/g, "\n\n");
}

export interface HarnessQuotedPost {
  authorName?: string;
  handle?: string;
  text: string;
  url?: string;
}

export interface HarnessXPost {
  authorName?: string;
  handle?: string;
  text: string;
  quoted?: HarnessQuotedPost | null;
}

export interface HarnessArticlePayload {
  articleId: string;
  revision: number;
  title: string;
  publishedAt: string | null;
  publishedAtText: string | null;
  publishedAtNote: string;
  publicationTime: string | null;
  source: { name: string; kind: string; firstParty: boolean };
  author: string | null;
  url: string;
  bodyStatus: string;
  bodyText: string;
  bodyTruncated: boolean;
  excerpt: string | null;
  xPost: HarnessXPost | null;
  hints: { matchedEntityIds: string[]; charCount: number };
}

export interface TruncatedBody {
  text: string;
  truncated: boolean;
  omitted: number;
}

/** Full-text truncation rule: ≤20,000 chars unchanged; longer keeps head 19,000 + tail 800. */
export function truncateBodyForHarness(input: string): TruncatedBody {
  const chars = Array.from(input ?? "");
  if (chars.length <= HARNESS_BODY_LIMIT) return { text: chars.join(""), truncated: false, omitted: 0 };
  const head = chars.slice(0, HARNESS_BODY_HEAD).join("");
  const tail = chars.slice(-HARNESS_BODY_TAIL).join("");
  const omitted = chars.length - HARNESS_BODY_HEAD - HARNESS_BODY_TAIL;
  return {
    text: `${head}\n【正文中间约 ${omitted} 字未发送】\n${tail}`,
    truncated: true,
    omitted,
  };
}

function cleanedBody(a: AnalyzeInputArticle): string {
  if (a.xPost) return cleanArticleTextForLLM(String(a.xPost.text ?? ""));
  if (a.bodyStatus === "unconfirmed") return "";
  if (a.bodyText?.trim()) {
    const cleaned = cleanArticleTextForLLM(a.bodyText);
    // A single-line body with HTML paragraphs available: rebuild paragraph breaks for readability.
    if (!cleaned.includes("\n") && a.bodyHtml?.trim()) {
      const paragraphs = htmlParagraphs(a.bodyHtml);
      if (paragraphs.length > 1) return paragraphs.join("\n\n");
    }
    return cleaned;
  }
  return "";
}

function publishedFields(a: AnalyzeInputArticle): { publishedAt: string | null; publishedAtText: string | null } {
  if (!a.publishedAt) return { publishedAt: null, publishedAtText: null };
  const dateOnly = a.publicationTime ? /^\d{4}-\d{2}-\d{2}$/.test(a.publicationTime) : false;
  const text = dateOnly
    ? `${a.publicationTime}（原文仅有日期，时刻未知；北京时间）`
    : `${beijingDate(a.publishedAt)} ${beijingTime(a.publishedAt)}（北京时间）`;
  return {
    publishedAt: a.publishedAt.toISOString(),
    publishedAtText: text,
  };
}

/** Builds the JSON article payload shared with the model and with deterministic validation. */
export function buildHarnessPayload(a: AnalyzeInputArticle): HarnessArticlePayload {
  const rawBody = cleanedBody(a);
  const body = truncateBodyForHarness(rawBody);
  const rawExcerpt = a.excerpt?.trim() ? cleanArticleTextForLLM(a.excerpt) : "";
  const excerpt = rawExcerpt ? truncateBodyForHarness(rawExcerpt) : null;
  const quotedRaw = a.xPost?.quoted?.text ? String(a.xPost.quoted.text) : null;
  const quoted = quotedRaw !== null ? truncateBodyForHarness(cleanArticleTextForLLM(quotedRaw)) : null;
  const mainPost = a.xPost ? truncateBodyForHarness(cleanArticleTextForLLM(String(a.xPost.text ?? a.title))) : null;
  const xPost: HarnessXPost | null = a.xPost
    ? {
        authorName: a.xPost.authorName ? String(a.xPost.authorName) : undefined,
        handle: a.xPost.handle ? String(a.xPost.handle) : undefined,
        text: mainPost!.text,
        ...(quoted
          ? {
              quoted: {
                authorName: a.xPost.quoted?.authorName ? String(a.xPost.quoted.authorName) : undefined,
                handle: a.xPost.quoted?.handle ? String(a.xPost.quoted.handle) : undefined,
                text: quoted.text,
                ...(a.xPost.quoted?.url ? { url: String(a.xPost.quoted.url) } : {}),
              },
            }
          : {}),
      }
    : null;
  const published = publishedFields(a);
  // bodyText carries the cleaned full text, or the truncated excerpt when there is no body text.
  // The excerpt field is sent only for an unconfirmed body fetch (bodyText empty), also truncated.
  const excerptSent = a.bodyStatus === "unconfirmed" ? excerpt?.text ?? null : null;
  const bodyText = body.text || (a.bodyStatus !== "unconfirmed" && excerpt ? excerpt.text : "");
  const excerptTruncatedInBody = !body.text && a.bodyStatus !== "unconfirmed" && (excerpt?.truncated ?? false);
  const matchedEntityIds = allowedEntityIds({
    title: a.title,
    body: bodyText,
    excerpt: excerptSent,
    xPostText: mainPost?.text ?? null,
    quotedText: quoted?.text ?? null,
    sourceName: a.source.name,
    author: a.xPost?.authorName ? String(a.xPost.authorName) : a.author,
    sourceOwnerEntityId: a.source.ownerEntityId ?? null,
  });
  return {
    articleId: a.id,
    revision: a.revision,
    title: collapseWhitespace(a.title),
    publishedAt: published.publishedAt,
    publishedAtText: published.publishedAtText,
    publishedAtNote: "来源发布时间（北京时间；正文有显式/缺年日期、相对时间或随文生效的官方公告/发售/限免时，可据此推算 fact.occurredAt；纯未来预定日不算发生日，无明确时间点的纯评测/盘点留空 null）",
    publicationTime: a.publicationTime ?? null,
    source: { name: a.source.name, kind: a.source.kind, firstParty: a.source.firstParty },
    author: a.xPost?.authorName ? String(a.xPost.authorName) : a.author,
    url: a.url,
    bodyStatus: a.bodyStatus ?? (body.text ? "ok" : "none"),
    bodyText,
    bodyTruncated: body.truncated || excerptTruncatedInBody || (excerptSent !== null && (excerpt?.truncated ?? false)) || (quoted?.truncated ?? false) || (mainPost?.truncated ?? false),
    excerpt: excerptSent,
    xPost,
    hints: { matchedEntityIds, charCount: Array.from(bodyText || excerptSent || "").length },
  };
}

/** Text the model actually received (title, body/excerpt, original and quoted posts) for quote grounding. */
export function payloadMaterialText(payload: HarnessArticlePayload): string {
  const parts = [payload.title, payload.bodyText, payload.excerpt, payload.xPost?.text];
  if (payload.xPost?.quoted?.text) parts.push(payload.xPost.quoted.text);
  const seen = new Set<string>();
  return parts
    .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
    .map((part) => stripHarnessTruncationMarker(part))
    .filter((part) => part.trim().length > 0)
    .filter((part) => !seen.has(part) && (seen.add(part), true))
    .join("\n");
}

/** Input numbers may also come from the source publication time (never from old analysis or thresholds); the synthetic truncation marker is excluded. */
export function payloadNumberSourceText(payload: HarnessArticlePayload): string {
  return [
    payloadMaterialText(payload),
    payload.publishedAt ?? "",
    payload.publishedAtText ?? "",
    payload.publicationTime ?? "",
  ].filter(Boolean).join("\n");
}

export function payloadIdentityMaterial(payload: HarnessArticlePayload) {
  return {
    title: payload.title,
    body: payload.bodyText,
    excerpt: payload.excerpt,
    xPostText: payload.xPost?.text ?? null,
    quotedText: payload.xPost?.quoted?.text ?? null,
    sourceName: payload.source.name,
    author: payload.author,
  };
}

/** The tool result / payload for next_articles (the same shape for one or several articles). */
export function nextArticlesResult(payloads: HarnessArticlePayload[], remaining: number, activeArticleId: string | null) {
  return { ok: true, remaining, articles: payloads, ...(activeArticleId ? { activeArticleId } : {}) };
}
