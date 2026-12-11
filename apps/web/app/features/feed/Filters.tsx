// Feed filters: the channel and category choice (a row of tabs on desktop, a sheet behind the bar's filter
// button on phones), the phone bar of 精选 and 全部, and search.
import { useEffect, useRef, useState } from "react";
import { Form, Link, useNavigation, useSearchParams } from "react-router";
import type { SiteLang } from "@gamesnews/contracts/locale";
import { categoryLabel, type CategoryKey, type ChannelKey, type SectionKey } from "@gamesnews/contracts/taxonomy";
import { SECTIONS, sectionLabel, sectionRule } from "@gamesnews/industry/sections";
import { localizeTag } from "@gamesnews/industry/taxonomy";
import { SITE } from "@gamesnews/site";
import { IconClose, IconFilter, IconSearch } from "../../components/icons";
import { PillTabs } from "../../components/ui/Tabs";
import { ChoiceTick, Sheet, sheetChoice } from "../../components/ui/Sheet";
import { Wordmark } from "@gamesnews/site/brand/Logo.tsx";
import { LanguageSwitch } from "../../components/shell/LanguageSwitch";
import { BarButton, PhoneBar } from "../../components/shell/PhoneBar";
import { t, useLang } from "../../lib/i18n";
import { openSearch } from "../search/SearchOverlay";

/** Same page with some query parameters changed (paging state dropped). */
function hrefWith(base: string, params: URLSearchParams, patch: Record<string, string | null>) {
  const sp = new URLSearchParams(params);
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === "") sp.delete(k);
    else sp.set(k, v);
  }
  sp.delete("page");
  sp.delete("cursor");
  const s = sp.toString();
  return s ? `${base}?${s}` : base;
}

export const FIRST_PARTY_LABEL = "官方公告";

export function firstPartyLabel(lang: SiteLang): string {
  return lang === "en" ? "Official" : FIRST_PARTY_LABEL;
}

/**
 * The feed's one-level tabs: All, the six event sections, or Official (channel=firstParty).
 * Old category links still filter; the choice then shows as none.
 */
function filterOptions(base: string, params: URLSearchParams, noneLabel: string, lang: SiteLang) {
  const patchFor = (targetSection: string | null) => ({
    section: targetSection,
    category: null,
    channel: null as string | null,
  });
  return [
    { key: "all", label: noneLabel, to: hrefWith(base, params, patchFor(null)) },
    ...SECTIONS.map((s) => ({ key: s.key, label: sectionLabel(s, lang), to: hrefWith(base, params, patchFor(s.key)) })),
    { key: "firstParty", label: firstPartyLabel(lang), to: hrefWith(base, params, { ...patchFor(null), channel: "firstParty" }) },
  ];
}

function filterKey(section: SectionKey | null, channel: ChannelKey): string {
  return channel === "firstParty" ? "firstParty" : (section ?? "all");
}

/** Desktop: the one-level tabs beside the search field. */
export function SectionTabs({ base, section, channel = "all", layoutId, className = "" }: { base: string; section: SectionKey | null; channel?: ChannelKey; layoutId: string; className?: string }) {
  const lang = useLang();
  const [params] = useSearchParams();
  return <PillTabs wrap items={filterOptions(base, params, t(lang, "All", "全部"), lang).map(o => ({ ...o, prefetchOnPress: true }))} active={filterKey(section, channel)} layoutId={layoutId} label={t(lang, "Filter", "筛选")} className={className} />;
}

/**
 * The phone bar of Featured and All: the brand, the Featured | All switch, language toggle, and filter/search buttons.
 */
export function FeedBar({ base, section, channel }: { base: "/" | "/all"; section: SectionKey | null; channel: ChannelKey }) {
  const lang = useLang();
  const [params] = useSearchParams();
  const [sheet, setSheet] = useState(false);
  const scope = (to: string) => hrefWith(to, params, { q: null, tab: null, search: null });
  const filtered = filterKey(section, channel) !== "all";
  return (
    <>
      <PhoneBar
        leading={
          <Link to="/" aria-label={t(lang, `${SITE.name} Home`, `${SITE.name} 首页`)} className="flex h-11 items-center pl-2 pr-1 text-ink">
            <Wordmark size={16} />
          </Link>
        }
        center={
          <PillTabs
            size="sm"
            layoutId="feed-scope"
            label={t(lang, "Feed view", "看精选或全部")}
            active={base === "/" ? "featured" : "all"}
            items={[
              { key: "featured", label: t(lang, "Featured", "精选"), to: scope("/"), resetScroll: true, prefetchOnPress: true },
              { key: "all", label: t(lang, "All", "全部"), to: scope("/all"), resetScroll: true, prefetchOnPress: true },
            ]}
          />
        }
        actions={
          <>
            <LanguageSwitch compact className="mr-0.5 h-[28px] min-w-[30px] px-1.5" />
            <BarButton label={filtered ? t(lang, "Filter (active)", "筛选（已选）") : t(lang, "Filter", "筛选")} on={filtered} onClick={() => setSheet(true)}>
              <IconFilter size={21} />
              {filtered && <span aria-hidden="true" className="absolute right-[9px] top-[9px] size-[7px] rounded-full bg-accent ring-2 ring-bg" />}
            </BarButton>
            <SearchButton />
          </>
        }
      />
      <FilterSheet open={sheet} onClose={() => setSheet(false)} base={base} active={filterKey(section, channel)} />
    </>
  );
}

/** Phones: the filter as a sheet of options, the one in use ticked; choosing one applies it. */
function FilterSheet({ open, onClose, base, active }: { open: boolean; onClose: () => void; base: string; active: string }) {
  const lang = useLang();
  const [params] = useSearchParams();
  return (
    <Sheet open={open} onClose={onClose} title={t(lang, "Filter", "筛选")}>
      <ul className="mx-4 divide-y divide-line-soft">
        {filterOptions(base, params, t(lang, "Any", "不限"), lang).map((o) => {
          const on = o.key === active;
          return (
            <li key={o.key}>
              <Link
                to={o.to}
                onClick={onClose}
                aria-current={on ? "true" : undefined}
                className={`-mx-2 rounded-tile px-2 ${sheetChoice(on)}`}
              >
                {o.label}
                {on && <ChoiceTick />}
              </Link>
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}

/** Phones: the section, category or tag in use as chips under the bar; each one clears itself when tapped. */
export function ActiveFilters({ base, category, channel, section, tag }: {
  base: string; category: CategoryKey | null; channel: ChannelKey; section: SectionKey | null; tag: string | null;
}) {
  const lang = useLang();
  const [params] = useSearchParams();
  const secRule = section ? sectionRule(section) : null;
  const secTitle = secRule ? (lang === "en" ? secRule.titleEn : secRule.title) : null;
  const label = channel === "firstParty" ? firstPartyLabel(lang) : secTitle ?? (category ? categoryLabel(category, lang) : null);
  const tagLabel = tag ? localizeTag(tag, lang) : null;
  if (!label && !tag) return null;
  const chip = "inline-flex min-h-11 max-w-full items-center gap-1 rounded-full bg-accent-soft pl-3 pr-2 text-[13px] font-medium text-accent transition-opacity active:opacity-60";
  return (
    <div className="flex flex-wrap gap-2 pb-3 pt-1 lg:hidden">
      {label && (
        <Link to={hrefWith(base, params, { category: null, section: null, channel: null })} aria-label={t(lang, `Clear filter: ${label}`, `取消筛选：${label}`)} className={chip}>
          {t(lang, label, `只看${label}`)}
          <IconClose size={14} strokeWidth={2} />
        </Link>
      )}
      {tag && (
        <Link to={hrefWith(base, params, { tag: null })} aria-label={t(lang, `Clear tag: ${tagLabel}`, `取消标签：${tagLabel}`)} className={chip}>
          <span className="truncate">#{tagLabel}</span>
          <IconClose size={14} strokeWidth={2} className="shrink-0" />
        </Link>
      )}
    </div>
  );
}

/** Phones: the magnifier in a bar; the search opens over the page with the keyboard up. */
function SearchButton() {
  const lang = useLang();
  return (
    <BarButton label={t(lang, "Search", "搜索")} onClick={(event) => openSearch("", event.currentTarget)}>
      <IconSearch size={21} />
    </BarButton>
  );
}

function useSlashFocus(ref: React.RefObject<HTMLInputElement | null>) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "/" && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || (e.target as HTMLElement)?.isContentEditable)) {
        e.preventDefault();
        ref.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ref]);
}

/** Desktop search field (GET /all?q=…): at the end of the filter row as the same grey track, at the height of md tabs, with a "/" hint. */
export function SearchField({ defaultValue = "", keep = {} }: { defaultValue?: string; keep?: Record<string, string | null> }) {
  const lang = useLang();
  const [value, setValue] = useState(defaultValue);
  const navigation = useNavigation();
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => setValue(defaultValue), [defaultValue]);
  useSlashFocus(inputRef);
  const searching = navigation.state === "loading" && navigation.location?.pathname === "/all" && !!new URLSearchParams(navigation.location.search).get("q");
  const hidden = Object.entries(keep).map(([k, v]) => (v ? <input key={k} type="hidden" name={k} value={v} /> : null));

  return (
    <Form method="get" action="/all" role="search" className="group relative w-full shrink-0 lg:w-60">
      {hidden}
      <label htmlFor="site-search" className="sr-only">
        {t(lang, "Search titles and summaries", "搜索标题和摘要")}
      </label>
      <IconSearch size={16} className={`pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 transition-colors ${searching ? "text-accent" : "text-ink-4 group-focus-within:text-ink-3"}`} />
      <input
        ref={inputRef}
        id="site-search"
        name="q"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={t(lang, "Search titles, summaries…", "搜索标题、摘要…")}
        maxLength={200}
        autoComplete="off"
        className="h-[42px] w-full rounded-full bg-well pl-10 pr-10 text-[16px] text-ink outline-none ring-1 ring-inset ring-line-soft transition-[background-color,box-shadow] placeholder:text-ink-4 hover:ring-line-strong focus:bg-surface focus:shadow-[0_0_0_3px_var(--accent-soft)] focus:ring-accent sm:text-[14px]"
      />
      {value ? (
        <button
          type="button"
          aria-label={t(lang, "Clear", "清空")}
          onClick={() => {
            setValue("");
            inputRef.current?.focus();
          }}
          className="absolute right-3 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-full text-ink-4 transition-colors hover:bg-bg-sunk hover:text-ink"
        >
          <IconClose size={13} />
        </button>
      ) : (
        <kbd className="mono pointer-events-none absolute right-4 top-1/2 hidden -translate-y-1/2 rounded-mark border border-line-strong bg-surface px-1.5 text-[10.5px] leading-4 text-ink-4 lg:block">/</kbd>
      )}
    </Form>
  );
}
