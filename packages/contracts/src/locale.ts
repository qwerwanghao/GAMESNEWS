// Shared language contract and source-language helpers across backend, web, API, and static export.

export type SiteLang = "en" | "zh";

export const DEFAULT_LANG: SiteLang = "en";

/** Normalize any query/header/stored locale value to `"en"` or `"zh"`. */
export function normalizeLang(value: unknown, fallback: SiteLang = DEFAULT_LANG): SiteLang {
  if (typeof value !== "string") return fallback;
  const v = value.trim().toLowerCase().replaceAll("_", "-");
  if (!v) return fallback;
  if (v === "zh" || v.startsWith("zh-")) return "zh";
  if (v === "en" || v.startsWith("en-")) return "en";
  return fallback;
}

/** Pick localized copy with graceful fallback to the other language when unbackfilled. */
export function pickLocalized(lang: SiteLang, en: string | null | undefined, zh: string | null | undefined): string {
  const e = typeof en === "string" ? en.trim() : "";
  const z = typeof zh === "string" ? zh.trim() : "";
  return lang === "en" ? (e || z) : (z || e);
}

const CHINESE_SOURCE_HOSTS = [
  "gcores.com",
  "yystv.cn",
  "chuapp.com",
  "gamersky.com",
  "3dmgame.com",
  "ali213.net",
  "vgtime.com",
  "tgbus.com",
  "17173.com",
  "ign.com.cn",
  "blog.zh-hant.playstation.com",
  "blog.zh-hans.playstation.com",
  "taptap.cn",
  "bilibili.com",
  "mp.weixin.qq.com",
  "zhihu.com",
  "weibo.com",
  "indienova.com",
  "gouhuo.qq.com",
] as const;

const CHINESE_URL_LOCALE = /\/(?:zh-cn|zh-tw|zh-hant|zh-hans|zh_cn|zh_tw)(?:\/|$|\?)/i;

function isChineseHostOrPath(url: string | null | undefined): boolean {
  if (!url) return false;
  const parsed = URL.parse(url);
  if (!parsed) return false;
  const host = parsed.hostname.toLowerCase();
  if (CHINESE_SOURCE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return true;
  return CHINESE_URL_LOCALE.test(parsed.pathname);
}

/**
 * Whether an article/source originates in Chinese, so English UI can badge `(CN source)`.
 * Declared language wins when explicit; otherwise known Chinese domains/paths and Han script decide.
 */
export function isChineseSource(source: { language?: string | null; title?: string | null; url?: string | null }): boolean {
  const declared = source.language?.trim().toLowerCase().split(/[-_]/)[0];
  if (declared === "zh") return true;
  if (declared && !["und", "unknown", "other", "zxx"].includes(declared)) return false;
  if (isChineseHostOrPath(source.url)) return true;
  const title = source.title ?? "";
  return /\p{Script=Han}/u.test(title) && !/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(title);
}

/** Coarse source language tag for UI badging and feed selection. */
export function detectSourceLanguage(source: { language?: string | null; title?: string | null; url?: string | null }): "zh" | "en" | "other" {
  if (isChineseSource(source)) return "zh";
  const declared = source.language?.trim().toLowerCase().split(/[-_]/)[0];
  if (declared === "en") return "en";
  if (declared && !["und", "unknown", "other", "zxx"].includes(declared)) return "other";
  const title = source.title ?? "";
  if (/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(title)) return "other";
  return /[A-Za-z]/.test(title) ? "en" : "other";
}

/** Whether arbitrary text is predominantly Chinese (Han script, not Japanese/Korean). */
export function isChineseText(text: string | null | undefined): boolean {
  return !!text && /\p{Script=Han}/u.test(text) && !/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text);
}
