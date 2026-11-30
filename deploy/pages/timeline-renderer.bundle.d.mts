import type { TimelineCard, TimelineFilters } from "@aihot/contracts/site";
export declare function renderTimelineSlot(card: TimelineCard, filters: TimelineFilters, imagePriority?: "high" | "eager"): string;
export declare function renderTimelineSection(day: string, today: string, count: number, first: boolean): string;
