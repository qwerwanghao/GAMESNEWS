// Words the site keeps out of what readers read (industry/wording.ts): each use in a written title, summary or
// reason, named with what to write instead, for the one call that mends them (analyze.ts, mendWording).
import { READER_WORDING } from "@gamesnews/industry/wording";
import { ITEM_COPY } from "@gamesnews/site";

export interface ReaderCopy {
  titleZh: string;
  summaryZh: string;
  reasonZh: string | null;
}

const FIELDS: Array<[keyof ReaderCopy, string]> = [["titleZh", "标题"], ["summaryZh", "摘要"], ["reasonZh", ITEM_COPY.reasonLabel]];

/**
 * Every use of a word of the list in a copy, each as a line the model can act on: where, the words around it,
 * and the fix. Each use is its own line, so a copy that mends one of two has fewer.
 */
export function wordingProblems(copy: ReaderCopy): string[] {
  const problems: string[] = [];
  for (const [field, name] of FIELDS) {
    const text = copy[field];
    if (!text) continue;
    for (const [pattern, fix] of READER_WORDING) {
      for (const hit of text.matchAll(new RegExp(pattern.source, `${pattern.flags.replace("g", "")}g`))) {
        problems.push(`${name}用了“${hit[0]}”（“${text.slice(Math.max(0, hit.index - 8), hit.index + hit[0].length + 8)}”）：${fix}`);
      }
    }
  }
  return problems;
}

/**
 * Conservative local replacements for the wording list (hybrid engine; no model call). Each entry
 * keeps the factual verb where one is present and otherwise drops or softens the modifier; wording
 * rules without a mapping are left alone, so an unknown rule never rewrites text blindly.
 */
const LOCAL_REPLACEMENTS: Record<string, string | ((match: string, ...groups: string[]) => string)> = {
  "重磅(?:来袭|登场|公布|推出|发布|上线|更新|消息|官宣|亮相|爆料)?":
    (match) => {
      const suffix = match.slice("重磅".length);
      return ({ 来袭: "上线", 官宣: "宣布", 爆料: "传闻" } as Record<string, string>)[suffix] ?? suffix;
    },
  "史诗级(?:更新|巨制|大作|神作|作品|对决|战役|盛宴|联动|强化|灾难|翻车|场面|规模|篇章)": (match) => match.slice("史诗级".length),
  "神作预定|年度神作|堪称神作|誉为神作|一代神作|旷世神作": () => "",
  "(?:一战|直接|彻底|堪称|原地)封神": () => "表现出色",
  "炸裂|王炸|杀疯了|赢麻了|燃爆|嗨翻": (match) => ({
    炸裂: "表现突出", 王炸: "表现突出", 杀疯了: "热度很高", 赢麻了: "获得好评", 燃爆: "反响热烈", 嗨翻: "反响热烈",
  } as Record<string, string>)[match] ?? "",
  "颠覆性?|革命性|划时代|重新定义": (match) => ({
    颠覆性: "重大", 颠覆: "重大", 革命性: "重大", 划时代: "重要", 重新定义: "改变",
  } as Record<string, string>)[match] ?? "",
  "不容错过|必玩(?:之作|佳作)?|必买|必看|必读|必须看|手慢无": (match) => {
    if (match.startsWith("必玩")) return "值得尝试";
    return ({ 不容错过: "", 必买: "值得考虑", 必看: "值得一看", 必须看: "值得一看", 必读: "值得一读", 手慢无: "限时供应" } as Record<string, string>)[match] ?? "";
  },
  "白嫖|血赚": (match) => (match === "白嫖" ? "免费领取" : "很划算"),
  "震撼来袭|正式来袭|强势来袭|火热开启|盛大开启|倾情打造|匠心打造|诚意之作|良心之作": (match) => ({
    震撼来袭: "上线", 正式来袭: "上线", 强势来袭: "上线", 火热开启: "开启", 盛大开启: "开启",
    倾情打造: "打造", 匠心打造: "打造", 诚意之作: "作品", 良心之作: "作品",
  } as Record<string, string>)[match] ?? "",
  "视听盛宴|视觉盛宴|游戏盛宴|电竞盛宴|狂欢盛宴": (match) => (["视听盛宴", "视觉盛宴"].includes(match) ? "展示" : "活动"),
  "福利拉满|诚意拉满|期待值?拉满|氛围感?拉满|牌面拉满|诚意满满|干货满满": (match) => ({
    福利拉满: "福利丰富", 诚意拉满: "诚意十足", 诚意满满: "诚意十足", 期待值拉满: "值得期待", 期待拉满: "值得期待",
    氛围感拉满: "氛围浓厚", 氛围拉满: "氛围浓厚", 牌面拉满: "排场十足", 干货满满: "内容充实",
  } as Record<string, string>)[match] ?? "",
  "爷青回|喜大普奔|千呼万唤": (match) => ({ 爷青回: "回归", 喜大普奔: "好消息", 千呼万唤: "期待已久" } as Record<string, string>)[match] ?? "",
  "值得注意的是[，,]?|这意味着|总而言之[，,]?|综上所述[，,]?|让我们拭目以待|拭目以待": () => "",
};

const numbersIn = (copy: ReaderCopy) => (`${copy.titleZh} ${copy.summaryZh} ${copy.reasonZh ?? ""}`.match(/\d+(?:[.,]\d+)*/g) ?? []).sort().join(" ");

function tidyLocal(text: string): string {
  return text
    .replace(/[ \t]+/g, " ")
    .replace(/([，,、；;])\s*[，,、；;]+/g, "$1")
    .replace(/\s+([，。！？；：])/g, "$1")
    .replace(/^[，,、；;\s]+/, "")
    .replace(/[，,、；;\s]+$/, "")
    .replace(/[，,、；;]([。！？])/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function mendText(text: string): string {
  let out = text;
  for (const [pattern] of READER_WORDING) {
    const replacement = LOCAL_REPLACEMENTS[pattern.source];
    if (replacement === undefined) continue;
    const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
    const regex = new RegExp(pattern.source, flags);
    if (typeof replacement === "string") out = out.replace(regex, replacement);
    else out = out.replace(regex, replacement as (...args: string[]) => string);
  }
  return tidyLocal(out);
}

/**
 * Deterministic mend for reader copy: applies the fixed replacements above, then keeps the result
 * only when it leaves the same numbers and fewer wording problems (and neither title nor summary
 * becomes empty). Otherwise the original copy stands.
 */
export function mendWordingLocally(copy: ReaderCopy): ReaderCopy {
  const before = wordingProblems(copy).length;
  if (!before) return copy;
  const mended: ReaderCopy = {
    titleZh: mendText(copy.titleZh),
    summaryZh: mendText(copy.summaryZh),
    reasonZh: copy.reasonZh === null ? null : mendText(copy.reasonZh),
  };
  if (!mended.titleZh || !mended.summaryZh) return copy;
  if (numbersIn(mended) !== numbersIn(copy)) return copy;
  if (wordingProblems(mended).length >= before) return copy;
  return mended;
}
