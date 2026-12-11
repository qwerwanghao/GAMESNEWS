// Mount the original interactive heat chart using the public story snapshot.
import { createRoot, type Root } from "react-dom/client";
import type { SiteLang } from "@gamesnews/contracts/locale";
import type { HeatPoint } from "@gamesnews/contracts/site";
import { HeatChart } from "../../apps/web/app/features/story/HeatChart";
import { LanguageProvider } from "../../apps/web/app/lib/i18n";

const currentLang = (): SiteLang => (document.documentElement.dataset.lang === "zh" ? "zh" : "en");
let chartRoot: Root | null = null;

function mount() {
  chartRoot?.unmount();
  chartRoot = null;
  const target = document.querySelector<HTMLElement>("[data-snapshot-story-heat]");
  if (!target) return;
  try {
    const points = JSON.parse(target.dataset.snapshotStoryHeat ?? "[]") as HeatPoint[];
    if (Array.isArray(points)) {
      chartRoot = createRoot(target);
      chartRoot.render(<LanguageProvider initialLang={currentLang()}><HeatChart points={points} /></LanguageProvider>);
    }
  } catch { /* Leave the original static chart available. */ }
}

mount();
window.addEventListener("gamesnews:langchange", mount);
