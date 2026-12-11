import { isIP } from "node:net";

const CUSTOM_DOMAIN_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** Return true when hostname is github.io or any *.github.io subdomain. */
export function isGitHubPagesDefaultHost(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  return normalized === "github.io" || normalized.endsWith(".github.io");
}

/** Validate and lowercase a bare GitHub Pages custom hostname for CNAME. */
export function normalizeCustomDomain(raw: string): string {
  if (!raw) throw new Error("Custom domain cannot be empty");
  if (/[\s\r\n]/.test(raw)) throw new Error(`Invalid custom domain "${raw}": whitespace and newlines are not allowed`);
  if (raw.includes("://") || raw.includes("/") || raw.includes(":") || raw.includes("@")) {
    throw new Error(`Invalid custom domain "${raw}": pass a bare hostname without scheme, path, port, or userinfo`);
  }
  const normalized = raw.toLowerCase();
  if (normalized.length > 253) {
    throw new Error(`Invalid custom domain "${raw}": hostname exceeds 253 characters`);
  }
  if (!CUSTOM_DOMAIN_PATTERN.test(normalized)) {
    throw new Error(`Invalid custom domain "${raw}": must be a valid fully-qualified DNS hostname`);
  }
  if (isIP(normalized) !== 0) {
    throw new Error(`Invalid custom domain "${raw}": IP addresses are not allowed`);
  }
  if (normalized === "localhost" || normalized.endsWith(".localhost")) {
    throw new Error(`Invalid custom domain "${raw}": localhost domains are not allowed`);
  }
  if (isGitHubPagesDefaultHost(normalized)) {
    throw new Error(`Invalid custom domain "${raw}": github.io hosts do not use CNAME`);
  }
  return normalized;
}

/** Resolve the CNAME hostname for a Pages URL, or null when publishing to a default/subpath URL. */
export function resolvePagesCname(site: URL, explicitCname?: string): string | null {
  const pathname = site.pathname.replace(/\/?$/, "/");
  const host = site.hostname.toLowerCase();
  if (explicitCname !== undefined && explicitCname !== "") {
    const normalized = normalizeCustomDomain(explicitCname);
    if (pathname !== "/") {
      throw new Error(`Custom domain CNAME "${normalized}" cannot be used with non-root path "${pathname}"`);
    }
    if (host !== normalized) {
      throw new Error(`--cname / GAMESNEWS_PAGES_CNAME "${normalized}" must match URL host "${host}"`);
    }
    return normalized;
  }
  if (pathname !== "/") return null;
  try {
    return normalizeCustomDomain(host);
  } catch {
    return null;
  }
}
