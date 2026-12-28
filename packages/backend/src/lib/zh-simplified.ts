// 确定性繁体转大陆简体纯字形兜底（opencc-js t → cn）。
// 只转换面向读者的中文字段；绝不用于 originalTitle、原文页正文、fact.evidence、conditions[].quote 或英文字段。
import * as cheerio from "cheerio";
import type { AnyNode } from "domhandler";
import { Converter } from "opencc-js/t2cn";

const HAN_RE = /\p{Script=Han}/u;
const HTML_ENTITY_RE = /&#(?:x[0-9a-f]+|\d+);/i;
const SKIP_HTML_TAGS = new Set(["code", "pre", "script", "style", "textarea", "kbd", "samp", "var"]);
const BARE_URL_RE = /(https?:\/\/[^\s<>"'，。；：！？、（）【】《》「」『』“”‘’]+)/gi;
let converter: ((text: string) => string) | null = null;

function getConverter(): (text: string) => string {
  if (!converter) {
    const fn = Converter({ from: "t", to: "cn" });
    converter = fn;
    return fn;
  }
  return converter;
}

/** 仅在字符串包含汉字时执行纯字形繁转简（t → cn），避免改动纯英文与专名词汇。 */
export function toSimplifiedZh(text: string): string {
  if (!text || !HAN_RE.test(text)) return text;
  return getConverter()(text);
}

/** 可空字符串的繁转简兜底；null/undefined 原样返回 null。 */
export function toSimplifiedZhNullable(text: string | null | undefined): string | null {
  if (text === null || text === undefined) return null;
  return toSimplifiedZh(text);
}

function simplifyTextPreservingUrls(text: string): string {
  if (!text || !HAN_RE.test(text)) return text;
  return text
    .split(BARE_URL_RE)
    .map((part, idx) => (idx % 2 === 1 ? part : toSimplifiedZh(part)))
    .join("");
}

/** 使用 DOM 解析仅转换可读文本节点，跳过代码/样式/表单祖先、注释、属性与裸 URL。 */
export function toSimplifiedZhHtml(html: string): string {
  if (!html || (!HAN_RE.test(html) && !HTML_ENTITY_RE.test(html))) return html;
  const $ = cheerio.load(html, null, false);
  let changed = false;

  const walk = (nodes: AnyNode[]) => {
    for (const node of nodes) {
      if (node.type === "comment" || node.type === "script" || node.type === "style") continue;
      if (node.type === "tag") {
        if (SKIP_HTML_TAGS.has(node.name.toLowerCase())) continue;
        walk(node.children);
        continue;
      }
      if (node.type === "text") {
        const next = simplifyTextPreservingUrls(node.data);
        if (next !== node.data) {
          node.data = next;
          changed = true;
        }
      }
    }
  };

  walk($.root().contents().toArray());
  return changed ? $.html() : html;
}

function simplifyCitation<T>(item: T): T {
  if (!item || typeof item !== "object" || Array.isArray(item)) return item;
  const raw = item as Record<string, unknown>;
  const next: Record<string, unknown> = { ...raw };
  if (typeof raw.title === "string") next.title = toSimplifiedZh(raw.title);
  if (typeof raw.summary === "string") next.summary = toSimplifiedZh(raw.summary);
  if (Array.isArray(raw.related)) {
    next.related = raw.related.map((rel) => {
      if (!rel || typeof rel !== "object" || Array.isArray(rel)) return rel;
      const r = rel as Record<string, unknown>;
      return typeof r.title === "string" ? { ...r, title: toSimplifiedZh(r.title) } : rel;
    });
  }
  return next as T;
}

/** 定点转换日报/周报/月报 content 对象中的中文字段；保留 *En、itemId、sourceUrl 等非中文字段。 */
export function simplifyReportContent<T>(content: T): T {
  if (!content || typeof content !== "object" || Array.isArray(content)) return content;
  const raw = content as Record<string, unknown>;
  const next: Record<string, unknown> = { ...raw };

  if (typeof raw.title === "string") next.title = toSimplifiedZh(raw.title);
  if (typeof raw.headline === "string") next.headline = toSimplifiedZh(raw.headline);
  if (typeof raw.overview === "string") next.overview = toSimplifiedZh(raw.overview);

  if (raw.lead && typeof raw.lead === "object" && !Array.isArray(raw.lead)) {
    const lead = raw.lead as Record<string, unknown>;
    next.lead = {
      ...lead,
      ...(typeof lead.title === "string" ? { title: toSimplifiedZh(lead.title) } : {}),
      ...(typeof lead.leadParagraph === "string" ? { leadParagraph: toSimplifiedZh(lead.leadParagraph) } : {}),
    };
  }

  if (Array.isArray(raw.sections)) {
    next.sections = raw.sections.map((section) => {
      if (!section || typeof section !== "object" || Array.isArray(section)) return section;
      const s = section as Record<string, unknown>;
      return {
        ...s,
        ...(typeof s.label === "string" ? { label: toSimplifiedZh(s.label) } : {}),
        ...(typeof s.summary === "string" ? { summary: toSimplifiedZh(s.summary) } : {}),
        ...(Array.isArray(s.items) ? { items: s.items.map(simplifyCitation) } : {}),
      };
    });
  }

  if (Array.isArray(raw.themes)) {
    next.themes = raw.themes.map((theme) => {
      if (!theme || typeof theme !== "object" || Array.isArray(theme)) return theme;
      const t = theme as Record<string, unknown>;
      return {
        ...t,
        ...(typeof t.heading === "string" ? { heading: toSimplifiedZh(t.heading) } : {}),
        ...(typeof t.summary === "string" ? { summary: toSimplifiedZh(t.summary) } : {}),
        ...(Array.isArray(t.storyRefs) ? { storyRefs: t.storyRefs.map(simplifyCitation) } : {}),
      };
    });
  }

  if (Array.isArray(raw.flashes)) next.flashes = raw.flashes.map(simplifyCitation);
  if (Array.isArray(raw.picks)) next.picks = raw.picks.map(simplifyCitation);

  return next as T;
}
