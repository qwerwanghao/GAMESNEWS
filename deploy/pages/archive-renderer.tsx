// Render an opened archive group with the original report navigation component.
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import type { ReportKind, ReportNavigationEntry } from "@aihot/contracts/site";
import { ReportArchive } from "../../apps/web/app/features/report/ReportNav";

export function renderReportArchive(kind: ReportKind, index: ReportNavigationEntry[], current: string): string {
  return renderToStaticMarkup(<MemoryRouter><ReportArchive kind={kind} index={index} current={current} /></MemoryRouter>);
}
