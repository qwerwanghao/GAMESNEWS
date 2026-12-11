// Restore the original newspaper date and issue-calendar drawings in static editions.
import { useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router";
import type { SiteLang } from "@gamesnews/contracts/locale";
import type { ReportKind, ReportNavigationEntry } from "@gamesnews/contracts/site";
import { Halftone } from "../../apps/web/app/features/report/Halftone";
import { IssueDots } from "../../apps/web/app/features/report/IssueDots";
import { LanguageProvider } from "../../apps/web/app/lib/i18n";
import { SITE_ROOT_SELECTOR } from "./site-root";

interface ReportData { kind: ReportKind; key: string; issueNumber: number; index: ReportNavigationEntry[] }

const currentLang = (): SiteLang => (document.documentElement.dataset.lang === "zh" ? "zh" : "en");

function Dots({ data, root }: { data: ReportData; root: URL }) {
  const location = useLocation();
  useEffect(() => {
    if (location.pathname !== "/") window.location.assign(new URL(`${location.pathname.slice(1)}/`, root));
  }, [location.pathname, root]);
  return <IssueDots kind={data.kind} reportKey={data.key} issueNumber={data.issueNumber} index={data.index} />;
}

let halftoneRoot: Root | null = null;
let dotsRoot: Root | null = null;
let cachedReport: Promise<ReportData> | null = null;

function mount() {
  halftoneRoot?.unmount();
  halftoneRoot = null;
  dotsRoot?.unmount();
  dotsRoot = null;
  const rootValue = document.querySelector<HTMLMetaElement>(SITE_ROOT_SELECTOR)?.content;
  const dataPath = document.body.dataset.snapshotReport;
  if (!rootValue || !dataPath) return;
  const root = new URL(rootValue);
  if (!cachedReport) {
    cachedReport = fetch(new URL(dataPath, root))
      .then((response) => { if (!response.ok) throw new Error("Report data unavailable"); return response.json() as Promise<ReportData>; });
  }
  void cachedReport
    .then((data) => {
      const lang = currentLang();
      const halftone = document.querySelector<HTMLElement>("[data-snapshot-halftone]");
      if (halftone && halftone.isConnected) {
        const figure = halftone.querySelector("span")?.textContent ?? "";
        halftoneRoot = createRoot(halftone);
        halftoneRoot.render(<Halftone seed={`${data.kind}-${data.key}-date`}>{figure}</Halftone>);
      }
      const dots = document.querySelector<HTMLElement>("[data-snapshot-dots]");
      if (dots && dots.isConnected) {
        dotsRoot = createRoot(dots);
        dotsRoot.render(<LanguageProvider initialLang={lang}><MemoryRouter><Dots data={data} root={root} /></MemoryRouter></LanguageProvider>);
      }
    })
    .catch(() => { /* The readable server-rendered date remains if data cannot be loaded. */ });
}

mount();
window.addEventListener("gamesnews:langchange", mount);
