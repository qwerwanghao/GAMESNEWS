// Mount the original about-page illustration on the static snapshot. The surrounding
// server-rendered page stays in place, including its links and accessible description.
import { useEffect, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { SiteLang } from "@gamesnews/contracts/locale";
import { SignalRiver, type RiverSource } from "../../apps/web/app/features/about/SignalRiver";
import { LanguageProvider } from "../../apps/web/app/lib/i18n";
import { SITE_ROOT_SELECTOR } from "./site-root";

interface LatestItem { id: string; title: string; titleEn?: string | null; source: string }
interface RiverData { sources: RiverSource[]; latest: LatestItem[] }

const currentLang = (): SiteLang => (document.documentElement.dataset.lang === "zh" ? "zh" : "en");

function River({ data, root, section, lang }: { data: RiverData; root: URL; section: HTMLElement; lang: SiteLang }) {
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
    const itemTitle = lang === "en" ? (item.titleEn || item.title) : item.title;
    for (const link of section.querySelectorAll<HTMLAnchorElement>("a[data-snapshot-latest]")) {
      const title = link.querySelector<HTMLElement>("span span:first-child");
      const source = link.querySelector<HTMLElement>("span span:last-child");
      if (title) title.textContent = itemTitle;
      if (source) source.textContent = item.source;
      link.href = new URL(`items/${encodeURIComponent(item.id)}/`, root).href;
    }
  };

  return (
    <LanguageProvider initialLang={lang}>
      <SignalRiver sources={data.sources} focus={focus} onArrive={onArrive} className="size-full" />
    </LanguageProvider>
  );
}

let mountedRoot: Root | null = null;
let cachedData: Promise<RiverData> | null = null;

function mount() {
  mountedRoot?.unmount();
  mountedRoot = null;
  const host = document.querySelector<HTMLElement>("[data-snapshot-river]");
  const section = host?.closest<HTMLElement>('section[aria-labelledby="how"]');
  const rootValue = document.querySelector<HTMLMetaElement>(SITE_ROOT_SELECTOR)?.content;
  if (!host || !section || !rootValue) return;
  const root = new URL(rootValue);
  if (!cachedData) {
    cachedData = fetch(new URL("about-data.json", root))
      .then((response) => { if (!response.ok) throw new Error("About data unavailable"); return response.json() as Promise<RiverData>; })
      .catch((): RiverData => ({ sources: [], latest: [] }));
  }
  const activeHost = host;
  const activeSection = section;
  void cachedData.then((data) => {
    if (!activeHost.isConnected) return;
    mountedRoot = createRoot(activeHost);
    mountedRoot.render(<River data={data} root={root} section={activeSection} lang={currentLang()} />);
  });
}

mount();
window.addEventListener("gamesnews:langchange", mount);
