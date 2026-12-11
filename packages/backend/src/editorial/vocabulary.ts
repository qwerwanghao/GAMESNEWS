// Tag normalization, tree-consistent taxonomy resolution, and company identity over
// the industry pack's vocabulary (industry/taxonomy.ts), which topics (industry/topics.json) are built on.
import {
  CATEGORIES,
  CATEGORY_SUBTYPES,
  CATEGORY_TAGS,
  DEFAULT_SUBTYPE_BY_CATEGORY,
  ENTITIES,
  ENTITY_TAGS,
  ITEM_TYPES,
  PLATFORM_TAGS,
  RELEASE,
  STRONG_SUBTYPE_OVERRIDES,
  SUBTYPE_TAGS,
  SUBTYPE_TO_CATEGORY,
  TAG_SYNONYMS,
  TOPIC_TAGS,
  type TaxonomyCategoryKey,
} from "@gamesnews/industry/taxonomy";

export {
  CATEGORY_SUBTYPES,
  CATEGORY_TAGS,
  DEFAULT_SUBTYPE_BY_CATEGORY,
  ENTITIES,
  ENTITY_TAGS,
  ITEM_TYPES,
  PLATFORM_TAGS,
  STRONG_SUBTYPE_OVERRIDES,
  SUBTYPE_TAGS,
  SUBTYPE_TO_CATEGORY,
  TOPIC_TAGS,
};

const CATEGORY_KEY_SET = new Set<string>(CATEGORIES.map((c) => c.key));
const SUBTYPE_SET = new Set<string>(SUBTYPE_TAGS);
const PLATFORM_SET = new Set<string>(PLATFORM_TAGS);
const TOPIC_SET = new Set<string>(TOPIC_TAGS);
const ENTITY_TAG_SET = new Set<string>(ENTITY_TAGS);

const toList = (v: unknown): string[] =>
  (Array.isArray(v) ? v : typeof v === "string" ? v.split(/[,，]/g) : [])
    .map((x) => String(x ?? "").trim().replace(/^#/, ""))
    .filter(Boolean);

const canonicalize = (raw: string): string => TAG_SYNONYMS[raw] ?? TAG_SYNONYMS[raw.toLowerCase()] ?? raw;

export interface ResolveTaxonomyInput {
  category?: string | null;
  subtype?: string | null;
  platforms?: unknown;
  topics?: unknown;
  subjects?: unknown;
  tags?: unknown;
  scope?: "single" | "composite" | "unknown" | null;
}

export interface ResolvedTaxonomy {
  category: TaxonomyCategoryKey | null;
  tags: string[];
  subjects: string[];
}

/**
 * Single authoritative resolver for category, subtype, cross-cutting tags, and entity subjects.
 * Guarantees 1:1 parent-child consistency between category and subtype, derives entity display
 * tags solely from subjects, drops unsupported/legacy noise ("其他", "游戏推荐"), and caps tags at 5
 * in priority order: subtype -> entityTags -> topics -> platforms.
 */
export function resolveTaxonomy(input: ResolveTaxonomyInput): ResolvedTaxonomy {
  const maxSubjects = input.scope === "composite" ? 1 : 2;
  const rawSubjects = toList(input.subjects)
    .map((s) => s.toLowerCase())
    .filter((s) => s in ENTITIES);
  const subjects = [...new Set(rawSubjects)].slice(0, maxSubjects);

  const fallbackList = toList(input.tags).map(canonicalize);

  const rawCategory =
    typeof input.category === "string" && CATEGORY_KEY_SET.has(input.category)
      ? (input.category as TaxonomyCategoryKey)
      : null;

  const rawSubtypeToken =
    typeof input.subtype === "string" && input.subtype.trim()
      ? canonicalize(input.subtype.trim().replace(/^#/, ""))
      : null;
  const candidateSubtype =
    rawSubtypeToken && SUBTYPE_SET.has(rawSubtypeToken)
      ? rawSubtypeToken
      : fallbackList.find((t) => SUBTYPE_SET.has(t)) ?? null;

  let category: TaxonomyCategoryKey | null = rawCategory;
  let subtype: string | null = null;

  if (category === null && candidateSubtype !== null) {
    category = SUBTYPE_TO_CATEGORY[candidateSubtype] ?? null;
    subtype = candidateSubtype;
  } else if (category !== null && candidateSubtype !== null) {
    const owner = SUBTYPE_TO_CATEGORY[candidateSubtype];
    if (owner === category) {
      subtype = candidateSubtype;
    } else if (STRONG_SUBTYPE_OVERRIDES.has(candidateSubtype) && owner) {
      category = owner;
      subtype = candidateSubtype;
    } else {
      subtype = DEFAULT_SUBTYPE_BY_CATEGORY[category];
    }
  } else if (category !== null) {
    subtype = DEFAULT_SUBTYPE_BY_CATEGORY[category];
  }

  if (category === null || subtype === null) {
    return { category: null, tags: [], subjects };
  }

  const entityTags: string[] = [];
  for (const s of subjects) {
    const display = ENTITIES[s]?.displayTag;
    if (display && !entityTags.includes(display)) entityTags.push(display);
  }

  const topicInputs = input.topics !== undefined ? toList(input.topics) : fallbackList;
  const topics: string[] = [];
  for (const raw of topicInputs) {
    const mapped = canonicalize(raw);
    let topic = mapped;
    if (mapped === "折扣促销" && category !== "deals") topic = "附带优惠";
    if (mapped === "硬件新品" && category !== "hardware") topic = "硬件外设";
    if (topic === "附带优惠" && category === "deals") continue;
    if (topic === "硬件外设" && category === "hardware") continue;
    if (TOPIC_SET.has(topic) && !topics.includes(topic)) topics.push(topic);
    if (topics.length >= 2) break;
  }

  const platformInputs = input.platforms !== undefined ? toList(input.platforms) : fallbackList;
  const platforms: string[] = [];
  for (const raw of platformInputs) {
    const p = canonicalize(raw);
    if (PLATFORM_SET.has(p) && !platforms.includes(p)) platforms.push(p);
    if (platforms.length >= 2) break;
  }

  const tags: string[] = [];
  for (const t of [subtype, ...entityTags, ...topics, ...platforms]) {
    if (!tags.includes(t)) tags.push(t);
    if (tags.length >= 5) break;
  }

  return { category, tags, subjects };
}

/**
 * Normalizes a flat list of tags against the current taxonomy vocabulary: maps synonyms,
 * keeps at most one subtype (preferring the given category if valid), drops unknown/noise tags,
 * orders by subtype -> entities -> topics -> platforms, and caps at 5. Never injects "其他".
 */
export function normalizeTags(v: unknown, category?: string | null): string[] {
  const list = toList(v).map(canonicalize);
  const validCategory =
    typeof category === "string" && CATEGORY_KEY_SET.has(category) ? (category as TaxonomyCategoryKey) : null;

  const subtypes = list.filter((t) => SUBTYPE_SET.has(t));
  let subtype: string | null = null;
  if (validCategory) {
    subtype =
      subtypes.find((t) => SUBTYPE_TO_CATEGORY[t] === validCategory) ??
      subtypes.find((t) => STRONG_SUBTYPE_OVERRIDES.has(t)) ??
      DEFAULT_SUBTYPE_BY_CATEGORY[validCategory];
  } else {
    subtype = subtypes[0] ?? null;
  }

  const effectiveCategory = subtype ? SUBTYPE_TO_CATEGORY[subtype] ?? validCategory : validCategory;
  const entities: string[] = [];
  const topics: string[] = [];
  const platforms: string[] = [];

  for (const t of list) {
    if (ENTITY_TAG_SET.has(t) && !entities.includes(t) && entities.length < 2) {
      entities.push(t);
    } else if (
      (TOPIC_SET.has(t) || (t === "折扣促销" && effectiveCategory !== "deals") || (t === "硬件新品" && effectiveCategory !== "hardware"))
      && topics.length < 2
    ) {
      let topic = t;
      if (t === "折扣促销" && effectiveCategory !== "deals") topic = "附带优惠";
      if (t === "硬件新品" && effectiveCategory !== "hardware") topic = "硬件外设";
      if (topic === "附带优惠" && effectiveCategory === "deals") continue;
      if (topic === "硬件外设" && effectiveCategory === "hardware") continue;
      if (!topics.includes(topic)) topics.push(topic);
    } else if (PLATFORM_SET.has(t) && !platforms.includes(t) && platforms.length < 2) {
      platforms.push(t);
    }
  }

  const out: string[] = [];
  for (const t of [...(subtype ? [subtype] : []), ...entities, ...topics, ...platforms]) {
    if (!out.includes(t)) out.push(t);
    if (out.length >= 5) break;
  }
  return out;
}

/** The category boundaries the structure step reads, one line per category. */
export const CATEGORY_GUIDE = CATEGORIES.map((c) => `- ${c.key}（${c.label}）：${c.guide}`).join("\n");

/** The allowed subtype choices grouped under each category. */
export const SUBTYPE_GUIDE = CATEGORIES.map((c) => `- ${c.key}（${c.label}）：${c.subtypes.join("、")}`).join("\n");

/** The industry's headline launch (RELEASE): narrower than its category, which also holds announcements and tests. */
export const isRelease = (category: string | null, tags: readonly string[]) =>
  RELEASE !== null && category === RELEASE.category && RELEASE.tags.some((t) => tags.includes(t));

/** Every name the vocabulary knows a company by. */
export const entityNames = (e: (typeof ENTITIES)[string]) => [e.name, ...e.aliases, ...(e.orgNames ?? []), ...(e.otherNames ?? [])];

const key = (value: string) => value.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, "");
/** Exact entity/alias only: mentions embedded in a sentence are not ownership. */
export function entityIdentity(value: string | null | undefined): string | null {
  if (!value?.trim()) return null;
  const normalized = key(value);
  const matches = Object.entries(ENTITIES).filter(([id, entity]) => [id, ...entityNames(entity)].some((alias) => key(alias) === normalized));
  return matches.length > 1 ? null : matches[0]?.[0] ?? null;
}
