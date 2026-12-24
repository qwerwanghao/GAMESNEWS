// Lead and tail fragments sent to the merged analysis call. Pure functions: the merged call sees
// the title, the lead (first paragraphs of the body, or the feed excerpt when there is no body) and,
// for longer bodies, a short tail that may carry dates or conditions stated at the end.
import { collapseWhitespace, stripTags } from "../lib/text.ts";

export const LEAD_MAX_CHARS = 500;
export const LEAD_MAX_PARAGRAPHS = 2;
export const TAIL_MIN_CHARS = 200;
export const TAIL_MAX_CHARS = 250;
/** A first paragraph at least this long already fills the lead; later paragraphs are not needed. */
const LEAD_FIRST_ENOUGH = 400;
/** Add a following paragraph only when at least this much room remains for a meaningful sentence. */
const LEAD_MIN_NEXT = 40;

export interface FragmentInput {
  bodyHtml?: string | null;
  bodyText?: string | null;
  excerpt?: string | null;
  bodyStatus?: string;
  xPost?: Record<string, any> | null;
}

export interface LeadResult {
  text: string;
  source: "body" | "excerpt" | "none";
}

const BLOCK_CLOSE = /<\/(?:p|div|h[1-6]|li|blockquote|figcaption|td|th|dt|dd|caption|section|article)\s*>|<br\s*\/?>/gi;

/** Paragraphs of an HTML body, cleaned of scripts, styles, tags and entities. */
export function htmlParagraphs(html: string): string[] {
  const withoutScripts = html.replace(/<(script|style|noscript)[^>]*>[\s\S]*?<\/\1>/gi, " ");
  const split = withoutScripts.replace(BLOCK_CLOSE, "\n\n").split(/\n\s*\n+/);
  return split.map((part) => collapseWhitespace(stripTags(part))).filter(Boolean);
}

/** The prefix of `text` up to `max` characters, preferring the last complete sentence. */
export function truncateAtSentence(text: string, max: number): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  const slice = chars.slice(0, max).join("");
  let last = -1;
  for (let i = slice.length - 1; i >= 0; i -= 1) {
    if (/[。！？!?]/u.test(slice[i]!) || (slice[i] === "." && (i + 1 === slice.length || /\s/.test(slice[i + 1]!)))) {
      last = i + 1;
      break;
    }
  }
  return last > 0 ? slice.slice(0, last).trimEnd() : slice.trimEnd();
}

/** The body paragraphs used for the lead, and whether they came from a single unbroken line. */
function bodyParagraphs(input: FragmentInput): { paragraphs: string[]; singleLine: boolean } {
  if (input.bodyStatus === "unconfirmed") return { paragraphs: [], singleLine: false };
  if (input.bodyHtml?.trim()) {
    const html = htmlParagraphs(input.bodyHtml);
    if (html.length) return { paragraphs: html, singleLine: false };
  }
  const body = cleanBody(input.bodyText);
  if (!body) return { paragraphs: [], singleLine: false };
  const byLine = body.split(/\n+/).map((p) => collapseWhitespace(p)).filter(Boolean);
  if (byLine.length > 1) return { paragraphs: byLine, singleLine: false };
  return { paragraphs: [collapseWhitespace(body.replace(/\n+/g, " "))], singleLine: true };
}

function cleanBody(text: string | null | undefined): string {
  if (!text) return "";
  const withoutScripts = text.replace(/<(script|style|noscript)[^>]*>[\s\S]*?<\/\1>/gi, " ");
  const cleaned = /<[a-z][\s\S]*>/i.test(withoutScripts)
    ? withoutScripts.replace(BLOCK_CLOSE, "\n\n").split(/\n\s*\n+/).map((p) => collapseWhitespace(stripTags(p))).filter(Boolean).join("\n\n")
    : withoutScripts;
  return cleaned.replace(/[ \t]+/g, " ").replace(/[ \t]*\n[ \t]*/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** The body's own text for tail extraction (never the excerpt, never an unconfirmed fetch). */
export function bodyTextForTail(input: FragmentInput): string {
  if (input.bodyStatus === "unconfirmed") return "";
  if (input.bodyHtml?.trim()) {
    const blocks = htmlParagraphs(input.bodyHtml);
    if (blocks.length) return blocks.join("\n");
  }
  const body = cleanBody(input.bodyText);
  return body.split(/\n+/).map((p) => collapseWhitespace(p)).filter(Boolean).join("\n");
}

/**
 * The lead shown to the merged call. A short first paragraph continues into the next (up to two
 * paragraphs and 500 characters, cut at a sentence end). Without body text (or when the fetch was
 * unconfirmed) the feed excerpt is used instead.
 */
export function extractLead(input: FragmentInput): LeadResult {
  // An X post's own text is its body material; its quoted text is sent separately.
  const source: FragmentInput = input.xPost?.text
    ? { ...input, bodyText: String(input.xPost.text), bodyHtml: null, bodyStatus: "ok" }
    : input;
  const { paragraphs, singleLine } = bodyParagraphs(source);
  if (paragraphs.length) {
    // An unbroken body has no paragraph boundaries: accumulate its sentences up to the limit.
    if (singleLine) return { text: truncateAtSentence(paragraphs[0]!, LEAD_MAX_CHARS), source: "body" };
    const picked: string[] = [];
    let used = 0;
    for (let i = 0; i < paragraphs.length && picked.length < LEAD_MAX_PARAGRAPHS; i += 1) {
      const para = paragraphs[i]!;
      if (i > 0) {
        const firstLength = picked.reduce((n, p) => n + Array.from(p).length, 0);
        if (firstLength >= LEAD_FIRST_ENOUGH) break;
      }
      const separator = picked.length ? 2 : 0;
      const remaining = LEAD_MAX_CHARS - used - separator;
      if (remaining < (picked.length ? LEAD_MIN_NEXT : 1)) break;
      const piece = truncateAtSentence(para, remaining);
      if (!piece) continue;
      picked.push(piece);
      used += Array.from(piece).length + separator;
      if (used >= LEAD_MAX_CHARS) break;
    }
    if (picked.length) return { text: picked.join("\n\n"), source: "body" };
  }
  const excerpt = collapseWhitespace(input.excerpt ?? "");
  if (excerpt) return { text: truncateAtSentence(excerpt, LEAD_MAX_CHARS), source: "excerpt" };
  return { text: "", source: "none" };
}

/**
 * The tail fragment of a long body (200–250 characters from the end), or null when the body is too
 * short or the tail repeats the lead. Starts at a sentence boundary when one is nearby.
 */
export function extractTail(input: FragmentInput, lead: string): string | null {
  const body = bodyTextForTail(input);
  const bodyChars = Array.from(collapseWhitespace(body));
  if (bodyChars.length < TAIL_MIN_CHARS) return null;
  const leadText = collapseWhitespace(lead);
  // The body must extend clearly past the lead, otherwise the end is the same text.
  if (leadText && bodyChars.length < Array.from(leadText).length + 100) return null;
  const window = bodyChars.slice(-TAIL_MAX_CHARS).join("");
  // Prefer starting at a sentence that begins within the first 60 characters of the window.
  let tail = window;
  const head = window.slice(0, 60);
  // CJK terminators end a sentence without requiring whitespace; a Latin period needs a space or the end.
  const boundary = head.search(/[。！？!?]|\.(?:\s|$)/u);
  if (boundary >= 0 && boundary + 1 < window.length) {
    const rest = window.slice(boundary + 1).trim();
    if (Array.from(rest).length >= TAIL_MIN_CHARS) tail = rest;
  }
  const tailChars = Array.from(tail);
  if (tailChars.length < TAIL_MIN_CHARS) return null;
  const normalized = collapseWhitespace(tail);
  if (leadText && (leadText.includes(normalized) || normalized.includes(leadText))) return null;
  // A tail that overlaps the lead's end (e.g. a long paragraph repeated) is not a second fragment.
  if (leadText && leadText.includes(normalized.slice(0, Math.min(80, normalized.length)))) return null;
  return normalized;
}
