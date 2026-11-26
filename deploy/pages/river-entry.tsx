// Mount the original about-page illustration on the static snapshot. The surrounding
// server-rendered page stays in place, including its links and accessible description.
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { SignalRiver, type RiverSource } from "../../apps/web/app/features/about/SignalRiver";
import { SITE_ROOT_SELECTOR } from "./site-root";

interface LatestItem { id: string; title: string; source: string }
interface RiverData { sources: RiverSource[]; latest: LatestItem[] }

function River({ data, root, section }: { data: RiverData; root: URL; section: HTMLElement }) {
  const [focus, setFocus] = useState<number | null>(null);
  const shown = useRef(0);
  const position = useRef(0);

  useEffect(() => {
    const stages = Array.from(section.querySelectorAll<HTMLElement>("ol > li"));
    const cleanups = stages.map((stage, index) => {
      const enter = () => { setFocus(index); stage.classList.add("bg-accent-softer"); };
      const leave = () => { setFocus(null); stage.classList.remove("bg-accent-softer"); };
      stage.addEventListener("pointerenter", enter);
      stage.addEventListener("pointerleave", leave);
      stage.addEventListener("focus", enter);
      stage.addEventListener("blur", leave);
      return () => {
        stage.removeEventListener("pointerenter", enter);
        stage.removeEventListener("pointerleave", leave);
        stage.removeEventListener("focus", enter);
        stage.removeEventListener("blur", leave);
      };
    });
    return () => cleanups.forEach((cleanup) => cleanup());
  }, [section]);

  const onArrive = () => {
    if (data.latest.length < 2 || Date.now() - shown.current < 2800) return;
    shown.current = Date.now();
    position.current = (position.current + 1) % data.latest.length;
    const item = data.latest[position.current]!;
    for (const link of section.querySelectorAll<HTMLAnchorElement>("a[data-snapshot-latest]")) {
      const title = link.querySelector<HTMLElement>("span span:first-child");
      const source = link.querySelector<HTMLElement>("span span:last-child");
      if (title) title.textContent = item.title;
      if (source) source.textContent = item.source;
      link.href = new URL(`items/${encodeURIComponent(item.id)}/`, root).href;
    }
  };

  return <SignalRiver sources={data.sources} focus={focus} onArrive={onArrive} className="size-full" />;
}

const host = document.querySelector<HTMLElement>("[data-snapshot-river]");
const section = host?.closest<HTMLElement>('section[aria-labelledby="how"]');
const rootValue = document.querySelector<HTMLMetaElement>(SITE_ROOT_SELECTOR)?.content;
if (host && section && rootValue) {
  const root = new URL(rootValue);
  fetch(new URL("about-data.json", root))
    .then((response) => { if (!response.ok) throw new Error("About data unavailable"); return response.json() as Promise<RiverData>; })
    .catch((): RiverData => ({ sources: [], latest: [] }))
    .then((data) => createRoot(host).render(<River data={data} root={root} section={section} />));
}
