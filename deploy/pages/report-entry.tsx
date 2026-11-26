// Restore the original newspaper date and issue-calendar drawings in static editions.
import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router";
import type { ReportKind, ReportNavigationEntry } from "@aihot/contracts/site";
import { Halftone } from "../../apps/web/app/features/report/Halftone";
import { IssueDots } from "../../apps/web/app/features/report/IssueDots";
import { SITE_ROOT_SELECTOR } from "./site-root";

interface ReportData { kind: ReportKind; key: string; issueNumber: number; index: ReportNavigationEntry[] }

function Dots({ data, root }: { data: ReportData; root: URL }) {
  const location = useLocation();
  useEffect(() => {
    if (location.pathname !== "/") window.location.assign(new URL(`${location.pathname.slice(1)}/`, root));
  }, [location.pathname, root]);
  return <IssueDots kind={data.kind} reportKey={data.key} issueNumber={data.issueNumber} index={data.index} />;
}

const rootValue = document.querySelector<HTMLMetaElement>(SITE_ROOT_SELECTOR)?.content;
const dataPath = document.body.dataset.snapshotReport;
if (rootValue && dataPath) {
  const root = new URL(rootValue);
  fetch(new URL(dataPath, root))
    .then((response) => { if (!response.ok) throw new Error("Report data unavailable"); return response.json() as Promise<ReportData>; })
    .then((data) => {
      const halftone = document.querySelector<HTMLElement>("[data-snapshot-halftone]");
      if (halftone) {
        const figure = halftone.querySelector("span")?.textContent ?? "";
        createRoot(halftone).render(<Halftone seed={`${data.kind}-${data.key}-date`}>{figure}</Halftone>);
      }
      const dots = document.querySelector<HTMLElement>("[data-snapshot-dots]");
      if (dots) createRoot(dots).render(<MemoryRouter><Dots data={data} root={root} /></MemoryRouter>);
    })
    .catch(() => { /* The readable server-rendered date remains if data cannot be loaded. */ });
}
