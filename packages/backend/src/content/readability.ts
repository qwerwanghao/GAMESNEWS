// Readability (@mozilla/readability) is a reader view: its public answer is the article, and the names
// and roles that decide what is *beside* an article live on its prototype. They are not a supported API,
// so they are read here, once, through a shape check: a version that renames or drops them says so in one
// place instead of quietly judging every box as if nothing were beside the article.
import { Readability } from "@mozilla/readability";

/** The prototype fields the extraction rules use (private in Readability 0.6). */
export interface ReadabilityProfile {
  unlikelyCandidates: RegExp;
  okMaybeItsACandidate: RegExp;
  positive: RegExp;
  negative: RegExp;
  unlikelyRoles: readonly string[];
}

const REGEX_NAMES = ["unlikelyCandidates", "okMaybeItsACandidate", "positive", "negative"] as const;

let cached: ReadabilityProfile | null = null;

/** The profile, checked against the installed Readability's actual shape. */
export function readabilityProfile(): ReadabilityProfile {
  if (cached) return cached;
  const proto = Readability.prototype as unknown as { REGEXPS?: Record<string, unknown>; UNLIKELY_ROLES?: unknown };
  const regs = proto.REGEXPS;
  if (!regs || typeof regs !== "object") throw new Error("Readability's REGEXPS are missing: content/extract.ts needs updating for the new version");
  for (const name of REGEX_NAMES) {
    if (!(regs[name] instanceof RegExp)) throw new Error(`Readability's REGEXPS.${name} is not a regular expression: content/extract.ts needs updating`);
  }
  const roles = proto.UNLIKELY_ROLES;
  if (!Array.isArray(roles) || !roles.every((role) => typeof role === "string")) {
    throw new Error("Readability's UNLIKELY_ROLES is missing or not a list of roles: content/extract.ts needs updating");
  }
  cached = {
    unlikelyCandidates: regs.unlikelyCandidates as RegExp,
    okMaybeItsACandidate: regs.okMaybeItsACandidate as RegExp,
    positive: regs.positive as RegExp,
    negative: regs.negative as RegExp,
    unlikelyRoles: roles as string[],
  };
  return cached;
}

/**
 * The article of a prepared document. linkedom's document is not a DOM Document, but Readability only
 * uses the DOM API it implements; the cast is the one place that border is crossed.
 */
export function parseArticle(document: unknown, charThreshold: number): { content: string; title: string | null } | null {
  const article = new Readability(document as ConstructorParameters<typeof Readability>[0], { charThreshold, keepClasses: false }).parse();
  if (!article?.content) return null;
  return { content: article.content, title: typeof article.title === "string" ? article.title : null };
}
