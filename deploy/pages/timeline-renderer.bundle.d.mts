import type { SiteLang } from "@aihot/contracts/locale";
import type { TimelineCard, TimelineFilters } from "@aihot/contracts/site";
export declare function renderTimelineSlot(card: TimelineCard, filters: TimelineFilters, imagePriority?: "high" | "eager", lang?: SiteLang): string;
export declare function renderTimelineSection(day: string, today: string, count: number, first: boolean, lang?: SiteLang): string;
