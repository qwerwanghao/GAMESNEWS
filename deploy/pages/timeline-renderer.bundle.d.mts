import type { TimelineCard, TimelineFilters } from "@aihot/contracts/site";
export function renderTimelineSlot(card: TimelineCard, filters: TimelineFilters): string;
export function renderTimelineSection(day: string, today: string, count: number, first: boolean): string;
