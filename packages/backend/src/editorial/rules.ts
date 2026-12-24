// Deterministic replacements for the model-heavy editorial steps:
// prefilter, structure, content understanding and title/summary writing. They use only the
// industry taxonomy, the source material and the existing copy guards, so they cost no tokens.
import { CATEGORIES, DEFAULT_SUBTYPE_BY_CATEGORY, ENTITIES } from "@gamesnews/industry/taxonomy";
import { beijingDate, beijingTime } from "@gamesnews/contracts/time";
import { resolveTaxonomy } from "./vocabulary.ts";
import {
  cleanArticleTextForLLM, compactAnswerFirstSummary, finalizeCopy, isShortTweetInput, looksZh, matchEntityIds,
  needsShortTweetTranslation, translateInputOf, type IdentityGuard, type TranslateInput,
} from "./writing.ts";
import { collapseWhitespace } from "../lib/text.ts";
import { originalPostCopy } from "../content/posts.ts";
import type { AnalyzeInputArticle } from "./input.ts";

export interface RulePrefilter {
  label: "PASS" | "BLOCK" | "UNKNOWN";
  reason: string;
}

const OFF_TOPIC = /(?:电影|电视剧|综艺|明星八卦|彩票|加密货币|股票推荐|天气预报|菜谱|旅游攻略)/u;
const GAME_HINT = /游戏|主机|掌机|手游|电竞|Steam|PlayStation|Xbox|Nintendo|Switch|显卡|GPU|CPU|VR|DLC|更新|发售|测试|试玩|补丁|赛事|工作室|任天堂|索尼|微软|Valve|Riot|Epic|Blizzard|Capcom|Square Enix|SEGA|Ubisoft|EA|NVIDIA|AMD|FromSoftware|Larian|KRAFTON|Genshin|原神|崩坏|绝区零|黑神话|indie|game|gaming|release|patch|update|demo|beta|console|hardware/iu;

/** Wide-recall deterministic prefilter: keep material with evidence unless clearly off-domain. */
export function rulePrefilter(a: AnalyzeInputArticle): RulePrefilter {
  const text = `${a.title}\n${a.xPost ? `${a.xPost.text ?? ""}\n${a.xPost.quoted?.text ?? ""}` : a.bodyText ?? a.excerpt ?? ""}`;
  if (!text.trim()) return { label: "UNKNOWN", reason: "无有效文本" };
  if (OFF_TOPIC.test(text) && !GAME_HINT.test(text)) return { label: "BLOCK", reason: "非游戏资讯" };
  return { label: "PASS", reason: "规则预筛保留" };
}

type CategoryKey = (typeof CATEGORIES)[number]["key"];

const CATEGORY_PATTERNS: Record<CategoryKey, Array<[RegExp, string, number?]>> = {
  releases: [
    [/抢先体验|early access/iu, "抢先体验", 2],
    [/试玩|测试|demo|beta|playtest/iu, "测试/试玩", 2],
    [/发售|上市|开售|release date|out now|launch(?:es|ed)?/iu, "游戏发售", 2],
    [/公布|宣布|官宣|定档|announce|reveal|pre-?order/iu, "新作公布", 1],
  ],
  updates: [
    [/dlc|资料片|扩展包|expansion/iu, "DLC/资料片", 2],
    [/停服|关服|合服|服务变更|shut ?down|server (?:sunset|closure)/iu, "服务变更", 2],
    [/更新|补丁|赛季|版本|patch|update|season|hotfix|new mode/iu, "版本更新", 1],
  ],
  deals: [
    [/限时免费|免费领取|喜加一|free to keep|free weekend|限免/iu, "限时免费", 2],
    [/订阅阵容|订阅|game pass|ps plus|switch online|subscription/iu, "订阅阵容", 2],
    [/折扣|促销|优惠|特卖|史低|sale|discount|deal|% off/iu, "折扣促销", 2],
  ],
  hardware: [
    [/驱动|固件|系统更新|driver|firmware|steam ?os|windows update/iu, "系统与驱动", 2],
    [/平台功能|商店功能|客户端|platform feature|store update/iu, "平台功能", 1],
    [/显卡|gpu|cpu|主机|掌机|头显|显示器|外设|硬件|rtx|radeon|dlss|fsr|steam deck|switch 2|playstation|xbox|nintendo switch|console|handheld|headset|hardware/iu, "硬件新品", 2],
  ],
  industry: [
    [/电竞|赛事|联赛|锦标赛|esports|tournament|championship/iu, "电竞赛事", 2],
    [/展会|发布会|tga|e3|科隆展|tgs|award|showcase/iu, "展会与奖项", 2],
    [/政策|监管|诉讼|法案|立法|policy|regulation|lawsuit|antitrust/iu, "政策监管", 2],
    [/引擎|开发工具|sdk|api|engine|dev tool/iu, "开发技术", 1],
    [/裁员|重组|并购|收购|财报|营收|销量|工作室|成立|关闭|融资|ipo|layoff|acquisition|merger|earnings|revenue|sales|studio/iu, "行业动态", 1],
  ],
  reviews: [
    [/评测|实测|帧率|性能测试|review|benchmark|fps/iu, "评测实测", 2],
    [/专访|访谈|采访|interview/iu, "专访", 2],
    [/攻略|指南|教程|guide|tutorial|walkthrough/iu, "实用攻略", 2],
    [/深度|分析|复盘|deep dive|analysis/iu, "深度分析", 1],
  ],
};

const RELEASE_ACTION = new Map<string, string>([
  ["抢先体验", "开启抢先体验"], ["测试/试玩", "开启测试"], ["游戏发售", "发售"], ["新作公布", "公布"],
]);

function pickCategory(title: string, body: string): { category: CategoryKey; subtype: string } {
  let best: { category: CategoryKey; subtype: string; score: number } | null = null;
  for (const category of CATEGORIES) {
    for (const [pattern, subtype, weight = 1] of CATEGORY_PATTERNS[category.key]) {
      const inTitle = pattern.test(title);
      const inBody = pattern.test(body);
      const score = ((inTitle ? 4 : 0) + (inBody ? 2 : 0)) * weight;
      if (score > 0 && (!best || score > best.score)) best = { category: category.key, subtype, score };
    }
  }
  if (!best) return { category: "industry", subtype: DEFAULT_SUBTYPE_BY_CATEGORY.industry };
  return { category: best.category, subtype: best.subtype };
}

function pickPlatforms(text: string): string[] {
  const out: string[] = [];
  const add = (tag: string) => { if (!out.includes(tag)) out.push(tag); };
  if (/\bPC\b|Steam|Windows|电脑/iu.test(text)) add("PC");
  if (/PlayStation|\bPS[45]\b|Xbox|Nintendo Switch|Switch 2|主机|console/iu.test(text)) add("主机");
  if (/Steam Deck|Switch Lite|掌机|handheld/iu.test(text)) add("掌机");
  if (/手游|手机游戏|移动端|\biOS\b|Android|\bmobile\b/iu.test(text)) add("手游");
  if (/\bVR\b|Quest|PSVR|头显|虚拟现实/iu.test(text)) add("VR");
  return out.slice(0, 2);
}

const TOPIC_PATTERNS: Array<[string, RegExp]> = [
  ["独立游戏", /独立游戏|\bindie\b/iu],
  ["RPG", /\bRPG\b|角色扮演|\bJRPG\b/iu],
  ["动作游戏", /动作游戏|\baction game\b|\bsoulslike\b/iu],
  ["策略游戏", /策略游戏|策略|\bstrategy\b|4X|\bSLG\b/iu],
  ["多人联机", /多人|联机|合作|\bco-?op\b|multiplayer|online play/iu],
  ["跨平台", /跨平台|cross-platform|crossplay|cross-save/iu],
  ["无障碍", /无障碍|accessibility/iu],
  ["附带优惠", /首发优惠|预购优惠|launch discount|launch deal/iu],
  ["硬件外设", /外设|手柄|键盘|鼠标|显示器|耳机|peripheral|controller|keyboard|mouse|monitor/iu],
];

function pickTopics(text: string): string[] {
  return TOPIC_PATTERNS.filter(([, pattern]) => pattern.test(text)).map(([tag]) => tag).slice(0, 2);
}

function pickSubjects(title: string, body: string): string[] {
  const titleIds = matchEntityIds([title]);
  const bodyIds = matchEntityIds([body]);
  return [...new Set([...titleIds, ...bodyIds])].filter((id) => id in ENTITIES).slice(0, 2);
}

function firstSentence(text: string): string {
  const clean = collapseWhitespace(text);
  if (!clean) return "";
  const match = clean.match(/^(.{1,600}?)(?:[。！？!?](?:\s|$)|$)/u);
  return (match?.[1] ?? clean.slice(0, 600)).slice(0, 600);
}

export interface RuleStructure {
  scope: "single" | "composite" | "unknown";
  category: CategoryKey;
  subtype: string;
  platforms: string[];
  topics: string[];
  tags: string[];
  subjects: string[];
  fact: {
    title: string;
    titleEn: string | null;
    subject: string | null;
    action: string | null;
    object: string | null;
    occurredAt: string | null;
    evidence: string | null;
    conditions: Array<{ text?: string; quote: string }>;
  } | null;
}

/** Deterministic structure: taxonomy keyword classification, entity aliases and a grounded title/evidence frame. */
export function ruleStructure(a: AnalyzeInputArticle): RuleStructure {
  const title = collapseWhitespace(a.title);
  const rawText = a.xPost
    ? [String(a.xPost.text ?? ""), String(a.xPost.quoted?.text ?? "")].filter(Boolean).join("\n")
    : (a.bodyText ?? a.excerpt ?? "");
  const body = collapseWhitespace(cleanArticleTextForLLM(rawText));
  const combined = `${title}\n${body}`;
  const { category, subtype } = pickCategory(title, body);
  const platforms = pickPlatforms(combined);
  const topics = pickTopics(combined);
  const subjects = pickSubjects(title, body);
  const hasMaterial = !!(a.xPost ? rawText.trim() : (a.bodyText ?? a.excerpt ?? "").trim());
  const composite = /(?:周报|月报|每周(?:汇总|盘点|发售表)|本周(?:汇总|盘点|发售表)|盘点|汇总|合集|一览|速递|roundup|weekly (?:roundup|recap))/iu.test(title);
  const scope: RuleStructure["scope"] = composite ? "composite" : hasMaterial ? "single" : "unknown";
  const taxonomy = resolveTaxonomy({ category, subtype, platforms, topics, subjects, scope });
  const evidence = scope === "single" ? firstSentence(a.xPost ? String(a.xPost.text ?? "") : (a.bodyText ?? a.excerpt ?? "")) : "";
  const fact = scope === "single" && hasMaterial
    ? {
      title: Array.from(title || evidence || "无标题").slice(0, 60).join(""),
      titleEn: title && !looksZh(title) ? Array.from(title).slice(0, 140).join("") : null,
      subject: subjects[0] ? ENTITIES[subjects[0]]?.name ?? subjects[0] : null,
      action: RELEASE_ACTION.get(subtype) ?? subtype,
      object: null,
      occurredAt: null,
      evidence: evidence || null,
      conditions: [],
    }
    : null;
  return {
    scope,
    category: taxonomy.category ?? category,
    subtype,
    platforms,
    topics,
    tags: taxonomy.tags,
    subjects: taxonomy.subjects,
    fact,
  };
}

export interface RuleWriting {
  kind: "understand" | "summarize" | "verbatim" | "none";
  model: null;
  titleZh: string;
  summaryZh: string;
  reasonZh: string | null;
  titleEn: string | null;
  summaryEn: string | null;
  reasonEn: string | null;
  itemType: string;
  authorRole: string;
  identityGuard?: IdentityGuard;
  receiptIds: number[];
  reused: boolean;
}

const ITEM_TYPE_BY_CATEGORY: Record<string, string> = {
  releases: "game_release",
  updates: "game_update",
  deals: "game_deal",
  hardware: "hardware_platform",
  industry: "industry_event",
  reviews: "review_analysis",
};

function boundedSummary(text: string, max = 190): string {
  if (!text) return "";
  const compact = compactAnswerFirstSummary(text, max);
  return Array.from(compact).slice(0, max).join("");
}

/** Whether the rule score call should also return Chinese title/summary for this material. */
export function ruleTranslationNeeded(a: AnalyzeInputArticle): boolean {
  const t = translateInputOf(a);
  // Existing X short-post display rules stay unchanged (Chinese verbatim, foreign original copy).
  if (isShortTweetInput(t)) return false;
  // Link-only/empty original posts keep their original post copy, not a model translation.
  if (originalPostCopy(a.xPost, a.url)) return false;
  if (t.text.trim().length < 20) return false;
  const isX = t.sourceKind === "x_search";
  const sourceText = isX ? collapseWhitespace(t.mainText || t.text || t.title) : collapseWhitespace(cleanArticleTextForLLM(t.text));
  const rawTitle = collapseWhitespace(t.title) || Array.from(sourceText).slice(0, 200).join("");
  return !!rawTitle && !looksZh(rawTitle);
}

const NUMERIC_TOKEN = /\d+(?:[.,]\d+)*/g;
const numericTokens = (text: string) => text.match(NUMERIC_TOKEN)?.map((n) => n.replace(/[.,]/g, "")) ?? [];

/** Every number in translated copy must come from the original title/lead/time (no newly invented facts). */
function groundedNumbers(output: string, input: TranslateInput): boolean {
  const publicationTime = input.publishedAt && Number.isFinite(input.publishedAt.getTime())
    ? `${beijingDate(input.publishedAt)} ${beijingTime(input.publishedAt)}`
    : "";
  const source = [input.title, input.mainText ?? "", input.text.slice(0, 1_200), input.quotedText ?? "", input.publicationTime ?? "", publicationTime, input.publishedAt?.toISOString() ?? ""].join("\n");
  const allowed = new Set(numericTokens(source));
  return numericTokens(output).every((n) => allowed.has(n));
}

export interface RuleTranslation {
  titleZh: string;
  summaryZh: string;
  identityGuard: IdentityGuard;
}

/**
 * Validate and apply the existing bounds + identity guard to a Chinese copy returned by the
 * score or backfill model. Returns null for missing/empty/non-Chinese/invalid output so callers
 * fall back to the current original-text behavior without another retry call.
 */
export function normalizeRuleTranslation(input: TranslateInput, raw: { titleZh?: unknown; summaryZh?: unknown }): RuleTranslation | null {
  if (typeof raw.titleZh !== "string" || typeof raw.summaryZh !== "string") return null;
  const titleRaw = collapseWhitespace(raw.titleZh);
  const summaryRaw = raw.summaryZh.trim().replace(/\s*\n+\s*/g, " ");
  if (!titleRaw || !summaryRaw || !looksZh(titleRaw) || !looksZh(summaryRaw)) return null;
  const short = isShortTweetInput(input);
  const titleZh = Array.from(titleRaw).slice(0, 200).join("");
  const summaryZh = short ? Array.from(summaryRaw).slice(0, 500).join("") : boundedSummary(summaryRaw);
  const copy = finalizeCopy(input, { titleZh, summaryZh });
  if (!copy.titleZh.trim() || !copy.summaryZh.trim() || !looksZh(copy.titleZh) || !looksZh(copy.summaryZh)) return null;
  if (!copy.identityGuard || copy.identityGuard.outcome !== "pass") return null;
  if (!groundedNumbers(`${copy.titleZh}\n${copy.summaryZh}`, input)) return null;
  return { titleZh: copy.titleZh, summaryZh: copy.summaryZh, identityGuard: copy.identityGuard };
}

/**
 * Deterministic reader copy for every source: the original title and the lead of the available
 * text, with the existing identity guard and answer-first summary bounds. In the rule pipeline,
 * the foreign score call may carry a validated Chinese title/summary; otherwise foreign-language
 * items keep their original title/text and Chinese items use the source words.
 */
export function ruleWriting(a: AnalyzeInputArticle, opts: { near: boolean; category?: string | null; subtype?: string | null; translation?: { titleZh?: unknown; summaryZh?: unknown } | null }): RuleWriting {
  const t = translateInputOf(a);
  const isX = t.sourceKind === "x_search";
  const short = isShortTweetInput(t);
  const main = collapseWhitespace(t.mainText || t.title);
  const plain = { model: null, reasonZh: null, reasonEn: null, receiptIds: [] as number[], reused: true };
  if (short && !needsShortTweetTranslation(main)) {
    return { ...plain, kind: "verbatim", titleZh: main, summaryZh: main, titleEn: null, summaryEn: null, itemType: "industry_event", authorRole: "observer" };
  }
  const sourceText = isX ? collapseWhitespace(t.mainText || t.text || t.title) : collapseWhitespace(cleanArticleTextForLLM(t.text));
  if (!short && t.text.trim().length < 20) {
    return { ...plain, kind: "none", titleZh: looksZh(t.title) ? t.title : "", summaryZh: "", titleEn: null, summaryEn: null, itemType: "industry_event", authorRole: "observer" };
  }
  const rawTitle = collapseWhitespace(t.title) || Array.from(sourceText).slice(0, 200).join("");
  const originalTitleZh = Array.from(rawTitle).slice(0, 200).join("");
  const rawSummary = Array.from(sourceText || rawTitle).slice(0, 600).join("");
  const originalSummaryZh = short ? Array.from(rawSummary).slice(0, 500).join("") : boundedSummary(rawSummary);
  const titleEnRaw = !looksZh(originalTitleZh) ? originalTitleZh : "";
  const summaryEnRaw = !looksZh(originalSummaryZh) ? originalSummaryZh.slice(0, 420) : "";
  let copy = finalizeCopy(t, {
    titleZh: originalTitleZh,
    summaryZh: originalSummaryZh,
    ...(titleEnRaw ? { titleEn: titleEnRaw } : {}),
    ...(summaryEnRaw ? { summaryEn: summaryEnRaw } : {}),
  });
  const translated = !short && opts.translation ? normalizeRuleTranslation(t, opts.translation) : null;
  if (translated) {
    const withTranslation = finalizeCopy(t, {
      titleZh: translated.titleZh,
      summaryZh: translated.summaryZh,
      ...(titleEnRaw ? { titleEn: titleEnRaw } : {}),
      ...(summaryEnRaw ? { summaryEn: summaryEnRaw } : {}),
    });
    if (withTranslation.titleZh && withTranslation.summaryZh && withTranslation.identityGuard?.outcome === "pass" && looksZh(withTranslation.titleZh) && looksZh(withTranslation.summaryZh)) {
      copy = withTranslation;
    }
  }
  const itemType = opts.subtype === "实用攻略" ? "guide_tutorial" : ITEM_TYPE_BY_CATEGORY[opts.category ?? ""] ?? "industry_event";
  return {
    ...plain,
    kind: opts.near ? "understand" : "summarize",
    titleZh: copy.titleZh,
    summaryZh: copy.summaryZh,
    titleEn: copy.titleEn?.trim() || null,
    summaryEn: copy.summaryEn?.trim() || null,
    itemType,
    authorRole: a.source.firstParty ? "principal" : "observer",
    identityGuard: copy.identityGuard,
  };
}
