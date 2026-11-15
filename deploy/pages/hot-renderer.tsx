// Render the original hotspot component when the small new site has fewer than three real entries.
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import type { HotStripEntry } from "@aihot/contracts/site";
import { HotTopics } from "../../apps/web/app/features/feed/HotTopics";

export function renderHotStrip(entries: HotStripEntry[]): string {
  return renderToStaticMarkup(<MemoryRouter><HotTopics entries={entries} /></MemoryRouter>);
}
