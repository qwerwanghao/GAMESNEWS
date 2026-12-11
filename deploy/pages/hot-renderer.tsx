// Render the original hotspot component when the small new site has fewer than three real entries.
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import type { SiteLang } from "@gamesnews/contracts/locale";
import type { HotStripEntry } from "@gamesnews/contracts/site";
import { HotTopics } from "../../apps/web/app/features/feed/HotTopics";
import { LanguageProvider } from "../../apps/web/app/lib/i18n";

export function renderHotStrip(entries: HotStripEntry[], lang: SiteLang = "en"): string {
  return renderToStaticMarkup(
    <LanguageProvider initialLang={lang}>
      <MemoryRouter><HotTopics entries={entries} /></MemoryRouter>
    </LanguageProvider>,
  );
}
