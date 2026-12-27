// Free listing reads: one retry for transient transport/upstream failures within the original deadline.
import { setTimeout } from "node:timers/promises";
import { guardedFetch, type GuardedFetchOptions, type GuardedResponse } from "../lib/http-fetch.ts";
import { redactSecrets } from "../lib/log-error.ts";

const RETRY_DELAY_MS = 1000;
const TRANSIENT_CODES = new Set(["ECONNRESET", "EPIPE", "ETIMEDOUT", "EAI_AGAIN", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);

function transientTransport(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "TimeoutError" || TRANSIENT_CODES.has((error as NodeJS.ErrnoException).code ?? "")) return true;
  if (error instanceof AggregateError) return error.errors.length > 0 && error.errors.every(transientTransport);
  return transientTransport(error.cause);
}

function youtubeFeed(input: string): boolean {
  const url = new URL(input);
  return url.protocol === "https:" && ["youtube.com", "www.youtube.com"].includes(url.hostname)
    && url.pathname === "/feeds/videos.xml" && /^UC[\w-]{22}$/.test(url.searchParams.get("channel_id") ?? "");
}

function transientResponse(input: string, res: GuardedResponse): boolean {
  // A working YouTube channel feed can intermittently return 404. Other missing URLs stay errors.
  return [500, 502, 503, 504].includes(res.status) || res.status === 404 && youtubeFeed(input) && youtubeFeed(res.url);
}

/** Preserves sanitized error.cause details when fetch throws a bare "fetch failed". */
export function formatSourceError(error: unknown, maxLen = 1000): string {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof Error && error.message === "fetch failed" && error.cause) {
    const parts: string[] = [];
    let cur: unknown = error.cause;
    for (let depth = 0; depth < 3 && cur; depth += 1) {
      if (cur instanceof AggregateError && cur.errors.length > 0) {
        const inner = cur.errors.slice(0, 2).map((e) => {
          const code = (e as NodeJS.ErrnoException)?.code;
          const msg = e instanceof Error ? e.message : String(e);
          return [typeof code === "string" ? code : null, msg].filter(Boolean).join(" ");
        }).filter(Boolean).join("; ");
        if (inner) parts.push(`AggregateError(${inner})`);
        break;
      }
      if (cur instanceof Error) {
        const code = (cur as NodeJS.ErrnoException).code;
        const seg = [
          typeof code === "string" && code ? code : null,
          cur.name && cur.name !== "Error" ? cur.name : null,
          cur.message,
        ].filter(Boolean).join(": ");
        if (seg) parts.push(seg);
        cur = cur.cause;
      } else {
        parts.push(String(cur));
        break;
      }
    }
    if (parts.length > 0) {
      return redactSecrets(`${message} (${parts.join(" <- ")})`).slice(0, maxLen);
    }
  }
  return redactSecrets(message).slice(0, maxLen);
}

export async function fetchListing(input: string, opts: GuardedFetchOptions = {}): Promise<GuardedResponse> {
  const repeatable = (opts.method ?? "GET").toUpperCase() === "GET" && opts.body === undefined;
  const totalTimeoutMs = opts.timeoutMs ?? 20_000;
  const deadline = Date.now() + totalTimeoutMs;
  // Cap attempt 0 so a dead connect IP cannot consume the entire budget before the single retry.
  const firstAttemptCap = Math.min(totalTimeoutMs, Math.max(8_000, Math.floor(totalTimeoutMs * 0.55)));
  for (let attempt = 0; ; attempt++) {
    const canRetry = () => repeatable && attempt === 0 && deadline - Date.now() > RETRY_DELAY_MS;
    const remaining = Math.max(1, deadline - Date.now());
    const timeoutMs = repeatable && attempt === 0 ? Math.min(remaining, firstAttemptCap) : remaining;
    try {
      // Listing addresses come from the source configuration, so a listed private feed host may serve them.
      const res = await guardedFetch(input, { ...opts, privateFeedHost: true, timeoutMs });
      if (!canRetry() || !transientResponse(input, res)) return res;
    } catch (error) {
      if (!canRetry() || !transientTransport(error)) throw error;
    }
    await setTimeout(RETRY_DELAY_MS);
  }
}
