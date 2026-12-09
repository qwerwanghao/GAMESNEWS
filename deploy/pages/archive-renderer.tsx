// Render an opened archive group with the original report navigation component.
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import type { SiteLang } from "@aihot/contracts/locale";
import type { ReportKind, ReportNavigationEntry } from "@aihot/contracts/site";
import { ReportArchive } from "../../apps/web/app/features/report/ReportNav";
import { LanguageProvider } from "../../apps/web/app/lib/i18n";

export function renderReportArchive(kind: ReportKind, index: ReportNavigationEntry[], current: string, lang: SiteLang = "en"): string {
  return renderToStaticMarkup(
    <LanguageProvider initialLang={lang}>
      <MemoryRouter><ReportArchive kind={kind} index={index} current={current} /></MemoryRouter>
    </LanguageProvider>,
  );
}
