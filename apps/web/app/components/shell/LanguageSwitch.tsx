import type { SiteLang } from "@gamesnews/contracts/locale";
import { t, useLang, useSetLang } from "../../lib/i18n";
import { reducedMotion } from "../../lib/motion";

const OPTIONS: Array<{ key: SiteLang; label: string; aria: string; textClass: string }> = [
  { key: "en", label: "EN", aria: "English", textClass: "text-[12px] font-semibold tracking-[0.02em]" },
  { key: "zh", label: "中文", aria: "中文", textClass: "text-[12px] font-medium" },
];

function switchWithTransition(setLang: (next: SiteLang) => void, next: SiteLang) {
  const apply = () => setLang(next);
  if (typeof document === "undefined") return apply();
  const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
  if (doc.startViewTransition && !reducedMotion()) {
    delete doc.documentElement.dataset.vt;
    doc.startViewTransition(apply);
  } else apply();
}

/**
 * Bilingual language switch (`EN` ↔ `中文`).
 * Default renders a full sliding pill matching `ThemeSwitch`; `compact` renders a crisp narrow toggle (`EN` / `中`).
 */
export function LanguageSwitch({ compact = false, className = "" }: { compact?: boolean; className?: string }) {
  const lang = useLang();
  const setLang = useSetLang();

  if (compact) {
    const next: SiteLang = lang === "en" ? "zh" : "en";
    const prompt = lang === "en" ? "Switch to 中文" : "Switch to English";
    return (
      <button
        type="button"
        data-lang-switch="compact"
        aria-label={prompt}
        title={prompt}
        onClick={() => switchWithTransition(setLang, next)}
        className={`relative inline-flex h-[30px] min-w-[34px] items-center justify-center rounded-full border border-line bg-bg-sunk/80 px-2 text-[11.5px] font-semibold tracking-[0.02em] text-ink-2 transition-colors duration-150 hover:bg-surface hover:text-ink touch:before:absolute touch:before:inset-[-7px_-5px] touch:before:content-[''] ${className}`}
      >
        {lang === "en" ? "EN" : "中"}
      </button>
    );
  }

  const index = lang === "zh" ? 1 : 0;
  return (
    <div
      role="radiogroup"
      data-lang-switch="pill"
      aria-label={t(lang, "Language", "语言")}
      className={`relative grid h-[34px] grid-cols-2 rounded-full border border-line bg-bg-sunk p-[3px] ${className}`}
    >
      <span
        aria-hidden="true"
        className="absolute inset-y-[3px] left-[3px] w-[calc((100%-6px)/2)] rounded-full border border-line bg-surface shadow-[var(--shadow-card)] transition-transform duration-200 ease-[var(--ease-out-quart)]"
        style={{ transform: `translateX(${index * 100}%)` }}
      />
      {OPTIONS.map((o) => {
        const active = lang === o.key;
        return (
          <button
            key={o.key}
            type="button"
            role="radio"
            data-lang-choice={o.key}
            aria-checked={active}
            aria-label={o.aria}
            onClick={() => {
              if (!active) switchWithTransition(setLang, o.key);
            }}
            className={`relative z-10 flex items-center justify-center rounded-full transition-colors duration-150 touch:before:absolute touch:before:inset-x-0 touch:before:top-1/2 touch:before:h-11 touch:before:-translate-y-1/2 touch:before:content-[''] ${o.textClass} ${
              active ? "text-ink" : "text-ink-4 hover:text-ink-2"
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
