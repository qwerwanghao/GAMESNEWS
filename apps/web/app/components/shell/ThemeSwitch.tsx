import { useEffect, useState, type ReactNode } from "react";
import { IconMonitor, IconMoon, IconSun } from "../icons";
import { t, useLang } from "../../lib/i18n";
import { applyTheme, resolvedTheme, setThemePreference, useThemePreference, type ThemePreference } from "../../lib/local-state";
import { reducedMotion } from "../../lib/motion";

type Choice = "dark" | "system" | "light";

const OPTIONS: Array<{ key: Choice; label: string; labelEn: string; icon: ReactNode }> = [
  { key: "dark", label: "深色", labelEn: "Dark", icon: <IconMoon size={14} /> },
  { key: "system", label: "跟随系统", labelEn: "Auto", icon: <IconMonitor size={14} /> },
  { key: "light", label: "浅色", labelEn: "Light", icon: <IconSun size={14} /> },
];

/** Three-way appearance switch (dark / follow the system / light) with a sliding thumb. */
export function ThemeSwitch({ className = "" }: { className?: string }) {
  const lang = useLang();
  const pref = useThemePreference();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const current: Choice = !mounted ? "system" : (pref ?? "system");
  const index = OPTIONS.findIndex((o) => o.key === current);

  const choose = (key: Choice) => {
    const nextPref: ThemePreference = key === "system" ? null : key;
    const apply = () => {
      setThemePreference(nextPref);
      applyTheme(resolvedTheme(nextPref), nextPref === null);
    };
    const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
    if (doc.startViewTransition && !reducedMotion()) {
      delete doc.documentElement.dataset.vt; // a cross-fade, not the last page change's slide (transitions.ts)
      doc.startViewTransition(apply);
    } else apply();
  };

  return (
    <div data-theme-switch="" role="radiogroup" aria-label={t(lang, "Appearance", "外观")} className={`relative grid h-[34px] grid-cols-3 rounded-full border border-line bg-bg-sunk p-[3px] ${className}`}>
      <span
        aria-hidden="true"
        className="absolute inset-y-[3px] left-[3px] w-[calc((100%-6px)/3)] rounded-full border border-line bg-surface shadow-[var(--shadow-card)] transition-transform duration-200 ease-[var(--ease-out-quart)]"
        style={{ transform: `translateX(${index * 100}%)` }}
      />
      {OPTIONS.map((o) => {
        const label = t(lang, o.labelEn, o.label);
        return (
          <button
            key={o.key}
            type="button"
            role="radio"
            data-theme-choice={o.key}
            aria-checked={current === o.key}
            title={label}
            onClick={() => choose(o.key)}
            className={`relative z-10 flex items-center justify-center rounded-full transition-colors duration-150 touch:before:absolute touch:before:inset-x-0 touch:before:top-1/2 touch:before:h-11 touch:before:-translate-y-1/2 touch:before:content-[''] ${current === o.key ? "text-ink" : "text-ink-4 hover:text-ink-2"}`}
          >
            {o.icon}
            <span className="sr-only">{label}</span>
          </button>
        );
      })}
    </div>
  );
}
