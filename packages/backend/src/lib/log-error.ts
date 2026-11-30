// Error diagnostics without database row values, SQL parameters or arbitrary error properties.
// PostgreSQL may put values in its message as well as detail/where, including through a cause.
// Upstream services echo the request back in their errors: keys, tokens and query secrets are
// masked before a message is stored on a receipt, logged or shown to the owner.
/** Credentials an upstream error body can carry: headers, query or JSON fields and long opaque tokens. */
const SECRETS: Array<[RegExp, string]> = [
  // Authorization headers and bare bearer tokens.
  [/(\bBearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[redacted]"],
  // Query or form fields that name a credential.
  [/([?&;](?:api[_-]?key|apikey|access[_-]?token|token|key|secret|password|signature|sig|auth|itad-api-key)=)[^&\s"']+/gi, "$1[redacted]"],
  // JSON or header fields that name a credential: "api_key": "sk-...".
  [/("?(?:api[_-]?key|apikey|access[_-]?token|authorization|token|secret|password|itad-api-key)"?\s*[:=]\s*"?)(?!\[redacted\])[^"',;\s}]{8,}/gi, "$1[redacted]"],
  // Vendor keys with a known prefix (OpenAI-compatible providers, GitHub, Feishu, Slack, Anthropic).
  [/\b(?:sk|xox[abpr]|ghp|gho|ghs|cli_|pat_)[A-Za-z0-9_-]{16,}/g, "[redacted]"],
];

/** The same text with credentials masked. Kept in one place so a receipt, a log and a prompt agree. */
export function redactSecrets(text: string): string {
  let out = text;
  for (const [pattern, replacement] of SECRETS) out = out.replace(pattern, replacement);
  return out;
}

export interface LoggedError {
  [key: string]: unknown;
  type: string;
  message: string;
  code?: string;
  stack: string;
  cause?: LoggedError;
}

export function logError(error: unknown, depth = 0): LoggedError {
  if (!(error instanceof Error)) return { type: "UnknownError", message: "Non-Error exception", stack: "" };
  const code = (error as Error & { code?: unknown }).code;
  // The query client and the queue use different PostgreSQL drivers.
  const postgres = error.name === "PostgresError" || error.constructor.name === "DatabaseError";
  const prefix = `${error.name}: ${error.message}`;
  const stack = error.stack?.startsWith(prefix)
    ? error.stack.slice(prefix.length).split("\n").filter((line) => /^\s+at /.test(line)).join("\n")
    : undefined;
  return {
    type: error.name,
    message: postgres ? "PostgreSQL request failed" : redactSecrets(error.message),
    ...(typeof code === "string" && /^[A-Z0-9_]{2,64}$/.test(code) ? { code } : {}),
    stack: stack ?? "",
    ...(error.cause !== undefined && depth < 3 ? { cause: logError(error.cause, depth + 1) } : {}),
  };
}
