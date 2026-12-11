import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import {
  DEFAULT_LANG,
  isChineseText,
  normalizeLang,
  pickLocalized,
  type SiteLang,
} from "@gamesnews/contracts/locale";
import { getLangPreference, setLangPreference, useLangPreference } from "./local-state";

const LanguageContext = createContext<SiteLang>(DEFAULT_LANG);
const LanguageSetterContext = createContext<(next: SiteLang) => void>(() => {});

function applyDocumentLang(lang: SiteLang) {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.lang = lang;
  document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
}

export function LanguageProvider({ initialLang, children }: { initialLang: SiteLang; children: ReactNode }) {
  const [lang, setLangState] = useState<SiteLang>(initialLang);
  const storedLang = useLangPreference();
  const prevStoredRef = useRef<SiteLang | null>(storedLang);

  useEffect(() => {
    const queryParam = new URLSearchParams(window.location.search).get("lang");
    const explicitQuery = queryParam === "en" || queryParam === "zh" ? queryParam : null;
    const resolved = explicitQuery ?? getLangPreference() ?? initialLang;
    if (explicitQuery && getLangPreference() !== explicitQuery) {
      setLangPreference(explicitQuery);
    }
    prevStoredRef.current = getLangPreference();
    setLangState(resolved);
    applyDocumentLang(resolved);
  }, [initialLang]);

  useEffect(() => {
    if (storedLang && storedLang !== prevStoredRef.current) {
      prevStoredRef.current = storedLang;
      setLangState(storedLang);
      applyDocumentLang(storedLang);
    } else {
      prevStoredRef.current = storedLang;
    }
  }, [storedLang]);

  const setLang = useCallback((next: SiteLang) => {
    const normalized = normalizeLang(next);
    setLangPreference(normalized);
    setLangState(normalized);
    applyDocumentLang(normalized);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (url.searchParams.has("lang")) {
        url.searchParams.delete("lang");
        const clean = url.pathname + (url.searchParams.toString() ? `?${url.searchParams.toString()}` : "") + url.hash;
        window.history.replaceState(window.history.state, "", clean);
      }
    }
  }, []);

  return (
    <LanguageContext.Provider value={lang}>
      <LanguageSetterContext.Provider value={setLang}>{children}</LanguageSetterContext.Provider>
    </LanguageContext.Provider>
  );
}

export function useLang(): SiteLang {
  return useContext(LanguageContext);
}

export function useSetLang(): (next: SiteLang) => void {
  return useContext(LanguageSetterContext);
}

/** Keeps `document.title` in sync when a reader switches language interactively without reloading. */
export function useDocumentTitle(title: string) {
  useEffect(() => {
    if (typeof document !== "undefined" && title) document.title = title;
  }, [title]);
}

/** Resolves the SSR/meta language from `?lang=`, client preference, or the root loader's `initialLang`. */
export function metaLang(
  matches?: ReadonlyArray<{ id?: string; loaderData?: unknown; data?: unknown } | undefined>,
  location?: { search?: string },
): SiteLang {
  if (location?.search) {
    const q = new URLSearchParams(location.search).get("lang");
    if (q === "en" || q === "zh") return q;
  }
  if (typeof document !== "undefined") {
    const attr = document.documentElement.dataset.lang;
    if (attr === "en" || attr === "zh") return attr;
    const stored = getLangPreference();
    if (stored) return stored;
  }
  const rootMatch = matches?.find((m) => m?.id === "root") ?? matches?.[0];
  const data = (rootMatch?.loaderData ?? rootMatch?.data) as { initialLang?: SiteLang } | undefined;
  if (data?.initialLang === "en" || data?.initialLang === "zh") return data.initialLang;
  return DEFAULT_LANG;
}

export function t<T>(lang: SiteLang, en: T, zh: T): T {
  return lang === "zh" ? zh : en;
}

export function itemTitle(
  item: { title: string; titleEn?: string | null; originalTitle?: string | null },
  lang: SiteLang,
): string {
  const originalEn = item.originalTitle && !isChineseText(item.originalTitle) ? item.originalTitle : null;
  return pickLocalized(lang, item.titleEn ?? originalEn, item.title) ?? item.title;
}

export function itemSummary(
  item: { summary?: string | null; summaryEn?: string | null },
  lang: SiteLang,
): string | null {
  return pickLocalized(lang, item.summaryEn, item.summary);
}

export function itemReason(
  item: { reason?: string | null; reasonEn?: string | null },
  lang: SiteLang,
): string | null {
  return pickLocalized(lang, item.reasonEn, item.reason);
}

export function isCnSource(sourceLanguage?: "zh" | "en" | "other" | null): boolean {
  return sourceLanguage === "zh";
}
