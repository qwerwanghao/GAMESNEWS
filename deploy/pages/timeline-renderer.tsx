// Render additional selected-feed rows and date headers with the original components.
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import type { SiteLang } from "@gamesnews/contracts/locale";
import type { TimelineCard, TimelineFilters } from "@gamesnews/contracts/site";
import { DayHeader, TimelineSlot } from "../../apps/web/app/features/feed/Timeline";
import { FeedItem } from "../../apps/web/app/features/feed/FeedItem";
import { ToggleChip } from "../../apps/web/app/components/ui/Controls";
import { LanguageProvider } from "../../apps/web/app/lib/i18n";

export function renderTimelineSlot(card: TimelineCard, filters: TimelineFilters, imagePriority?: "high" | "eager", lang: SiteLang = "en"): string {
  return renderToStaticMarkup(
    <LanguageProvider initialLang={lang}>
      <MemoryRouter><TimelineSlot dataKey={card.key} at={card.anchorAt}>
        <FeedItem item={card.item} group={card.group} filters={filters} showTags at={card.anchorAt} imagePriority={imagePriority} />
      </TimelineSlot></MemoryRouter>
    </LanguageProvider>,
  );
}

export function renderTimelineSection(day: string, today: string, count: number, first: boolean, lang: SiteLang = "en"): string {
  return renderToStaticMarkup(
    <LanguageProvider initialLang={lang}>
      <section aria-label={day} className="lg:mb-1">
        <DayHeader day={day} today={today} count={count} collapsed={false} onToggle={() => {}} asideOnPhone={false}
          aside={first ? <ToggleChip on={false} onToggle={() => {}}>{lang === "zh" ? "只看未读" : "Unread only"}</ToggleChip> : undefined} />
        <div className="grid grid-cols-[minmax(0,1fr)]" style={{ "--anim-ms": "240ms" } as React.CSSProperties}>
          <div className="min-h-0 overflow-x-visible overflow-y-clip"><ol className="lg:pt-1" /></div>
        </div>
      </section>
    </LanguageProvider>,
  );
}
