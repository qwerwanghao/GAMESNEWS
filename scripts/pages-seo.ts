const CF_TOKEN_PATTERN = /^[0-9a-f]{32}$/i;

/** Validates CF_WEB_ANALYTICS_TOKEN strictly: null when unset/blank, throws on malformed values. */
export function parseCfWebAnalyticsToken(raw: string | undefined): string | null {
  const value = (raw ?? "").trim();
  if (value === "") return null;
  if (!CF_TOKEN_PATTERN.test(value)) {
    throw new Error("CF_WEB_ANALYTICS_TOKEN must be 32 hexadecimal characters");
  }
  return value;
}

/** Builds the cookie-free Cloudflare Web Analytics beacon script tag for public static pages. */
export function cfBeaconScript(token: string): string {
  return `<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='${JSON.stringify({ token })}'></script>`;
}

/**
 * Search-console HTML-tag verification expects self-closing meta tags (" />"); cheerio serializes
 * HTML5 void elements without the slash, so restore the verification tags back to that form.
 */
export function restoreVerificationMetaForm(html: string, names: ReadonlySet<string>): string {
  if (!names.size) return html;
  return html.replace(/<meta name="([^"]+)" content="([^"]*)">/g, (all, name: string, value: string) =>
    names.has(name) ? `<meta name="${name}" content="${value}" />` : all);
}
