// Mount the original interactive heat chart using the public story snapshot.
import { createRoot } from "react-dom/client";
import type { HeatPoint } from "@aihot/contracts/site";
import { HeatChart } from "../../apps/web/app/features/story/HeatChart";

const target = document.querySelector<HTMLElement>("[data-snapshot-story-heat]");
if (target) {
  try {
    const points = JSON.parse(target.dataset.snapshotStoryHeat ?? "[]") as HeatPoint[];
    if (Array.isArray(points)) createRoot(target).render(<HeatChart points={points} />);
  } catch { /* Leave the original static chart available. */ }
}
