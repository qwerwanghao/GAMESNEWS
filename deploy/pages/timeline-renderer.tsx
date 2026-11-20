// Render additional selected-feed rows and date headers with the original components.
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import type { TimelineCard, TimelineFilters } from "@aihot/contracts/site";
import { DayHeader, TimelineSlot } from "../../apps/web/app/features/feed/Timeline";
import { FeedItem } from "../../apps/web/app/features/feed/FeedItem";
import { ToggleChip } from "../../apps/web/app/components/ui/Controls";

export function renderTimelineSlot(card: TimelineCard, filters: TimelineFilters, imagePriority?: "high" | "eager"): string {
  return renderToStaticMarkup(<MemoryRouter><TimelineSlot dataKey={card.key} at={card.anchorAt}>
    <FeedItem item={card.item} group={card.group} filters={filters} at={card.anchorAt} imagePriority={imagePriority} />
  </TimelineSlot></MemoryRouter>);
}

export function renderTimelineSection(day: string, today: string, count: number, first: boolean): string {
  return renderToStaticMarkup(<section aria-label={day} className="lg:mb-1">
    <DayHeader day={day} today={today} count={count} collapsed={false} onToggle={() => {}} asideOnPhone={false}
      aside={first ? <ToggleChip on={false} onToggle={() => {}}>只看未读</ToggleChip> : undefined} />
    <div className="grid grid-cols-[minmax(0,1fr)]" style={{ "--anim-ms": "240ms" } as React.CSSProperties}>
      <div className="min-h-0 overflow-x-visible overflow-y-clip"><ol className="lg:pt-1" /></div>
    </div>
  </section>);
}
