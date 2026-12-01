// Feed filters: the channel and category choice (a row of tabs on desktop, a sheet behind the bar's filter
// button on phones), the phone bar of 精选 and 全部, and search.
import { useEffect, useRef, useState } from "react";
import { Form, Link, useNavigation, useSearchParams } from "react-router";
import { CATEGORY_LABELS, type CategoryKey, type ChannelKey, type PlatformKey, type SectionKey } from "@aihot/contracts/taxonomy";
import { hasPlatformInGroups, platformGroupsFor, platformLabelOf, platformViewMode } from "@aihot/industry/platforms";
import { SECTIONS, sectionRule } from "@aihot/industry/sections";
import { SITE } from "@aihot/site";
import { IconClose, IconFilter, IconSearch } from "../../components/icons";
import { PillTabs } from "../../components/ui/Tabs";
import { ChoiceTick, Sheet, sheetChoice } from "../../components/ui/Sheet";
import { Wordmark } from "@aihot/site/brand/Logo.tsx";
import { BarButton, PhoneBar } from "../../components/shell/PhoneBar";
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

/**
 * The feed's one-level tabs: 全部, the five event sections, or 官方公告 (channel=firstParty).
 * Old category links still filter; the choice then shows as none.
 */
function filterOptions(base: string, params: URLSearchParams, noneLabel: string) {
  const activePlatform = params.get("platform");
  const patchFor = (targetSection: string | null) => ({
    section: targetSection,
    category: null,
    channel: null as string | null,
    ...(activePlatform && !hasPlatformInGroups(activePlatform, platformGroupsFor(targetSection, null)) ? { platform: null } : {}),
  });
  return [
    { key: "all", label: noneLabel, to: hrefWith(base, params, patchFor(null)) },
    ...SECTIONS.map((s) => ({ key: s.key, label: s.label, to: hrefWith(base, params, patchFor(s.key)) })),
    { key: "firstParty", label: FIRST_PARTY_LABEL, to: hrefWith(base, params, { ...patchFor(null), channel: "firstParty" }) },
  ];
}

function filterKey(section: SectionKey | null, channel: ChannelKey): string {
  return channel === "firstParty" ? "firstParty" : (section ?? "all");
}

/** Two-level filter bar: game platforms, hardware devices, or 6 flat industry domains depending on the active section. */
export function PlatformLinks() {
  const [params] = useSearchParams();
  const active = params.get("platform");
  const section = params.get("section");
  const category = params.get("category");
  const mode = platformViewMode(section, category);
  const groups = platformGroupsFor(section, category);
  const barLabel = mode === "hardware" ? "按硬件：" : mode === "industry" ? "按领域：" : "按平台：";
  const clearLabel = mode === "hardware" ? "全部硬件" : mode === "industry" ? "全部领域" : "全部平台";
  const chip = "inline-flex min-h-8 items-center rounded-full px-2.5 text-[12.5px] font-medium transition-colors";
  return (
    <nav aria-label="按平台找全部动态" className="mb-4 rounded-card border border-line-soft bg-surface px-3 py-2.5 lg:px-4">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-[13px] font-semibold text-ink">{barLabel}</span>
        {groups.map((group) => {
          const childActive = group.platforms.some((p) => p.key === active);
          const on = active === group.key || childActive;
          return (
            <Link key={group.key} to={hrefWith("/all", params, { platform: group.key })} aria-current={active === group.key ? "page" : undefined}
              data-platform-group={group.key}
              className={`${chip} ${on ? "bg-accent-soft text-accent" : "bg-well text-ink-2 hover:text-accent"}`}>
              {group.label}
            </Link>
          );
        })}
        {active && (
          <Link to={hrefWith("/all", params, { platform: null })} className="inline-flex min-h-8 items-center rounded-full px-2.5 text-[12px] text-ink-3 hover:bg-well hover:text-ink">
            {clearLabel}
          </Link>
        )}
      </div>
      {groups.map((group) => {
        const children = group.platforms.filter((p) => p.key !== `${group.key}-other`);
        if (children.length === 0) return null;
        const open = active === group.key || children.some((p) => p.key === active);
        return (
          <div key={group.key} data-platform-children={group.key} hidden={!open}
            className={open ? "mt-2 flex flex-wrap items-center gap-1.5 border-t border-line-soft pt-2" : "hidden"}>
            <span className="mr-0.5 text-[12px] text-ink-4">{group.label} 细分：</span>
            {children.map((p) => (
              <Link key={p.key} to={hrefWith("/all", params, { platform: p.key })} aria-current={active === p.key ? "page" : undefined}
                className={`${chip} ${active === p.key ? "bg-accent-soft text-accent" : "text-ink-3 hover:bg-well hover:text-ink"}`}>
                {p.label}
              </Link>
            ))}
          </div>
        );
      })}
    </nav>
  );
}

/** Desktop: the one-level tabs beside the search field. */
export function SectionTabs({ base, section, channel = "all", layoutId, className = "" }: { base: string; section: SectionKey | null; channel?: ChannelKey; layoutId: string; className?: string }) {
  const [params] = useSearchParams();
  return <PillTabs wrap items={filterOptions(base, params, "全部").map(o => ({ ...o, prefetchOnPress: true }))} active={filterKey(section, channel)} layoutId={layoutId} label="筛选" className={className} />;
}

/**
 * The phone bar of 精选 and 全部: the brand, the 精选 | 全部 switch (a filter in use carries over), and
 * buttons for the filter sheet and search.
 */
export function FeedBar({ base, section, channel }: { base: "/" | "/all"; section: SectionKey | null; channel: ChannelKey }) {
  const [params] = useSearchParams();
  const [sheet, setSheet] = useState(false);
  const scope = (to: string) => hrefWith(to, params, { q: null, tab: null, search: null });
  const filtered = filterKey(section, channel) !== "all";
  return (
    <>
      <PhoneBar
        leading={
          <Link to="/" aria-label={`${SITE.name} 首页`} className="flex h-11 items-center pl-2.5 pr-2 text-ink">
            <Wordmark size={17} />
          </Link>
        }
        center={
          <PillTabs
            size="sm"
            layoutId="feed-scope"
            label="看精选或全部"
            active={base === "/" ? "featured" : "all"}
            items={[
              { key: "featured", label: "精选", to: scope("/"), resetScroll: true, prefetchOnPress: true },
              { key: "all", label: "全部", to: scope("/all"), resetScroll: true, prefetchOnPress: true },
            ]}
          />
        }
        actions={
          <>
            <BarButton label={filtered ? "筛选（已选）" : "筛选"} on={filtered} onClick={() => setSheet(true)}>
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
  const [params] = useSearchParams();
  const platform = params.get("platform");
  const section = params.get("section");
  const category = params.get("category");
  const mode = platformViewMode(section, category);
  const groups = platformGroupsFor(section, category);
  const sheetHeading = mode === "hardware" ? "按硬件" : mode === "industry" ? "按领域" : "按平台";
  return (
    <Sheet open={open} onClose={onClose} title="筛选">
      <ul className="mx-4 divide-y divide-line-soft">
        {filterOptions(base, params, "不限").map((o) => {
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
      <p className="mb-2 mt-5 px-4 text-[12px] font-semibold text-ink-4">{sheetHeading}</p>
      <div className="flex flex-wrap gap-2 px-4 pb-2">
        {groups.flatMap((g) => (g.platforms.some((p) => p.key !== `${g.key}-other`) ? [g, ...g.platforms] : [g])).map((p) => (
          <Link key={p.key} to={hrefWith("/all", params, { platform: p.key })} onClick={onClose} aria-current={platform === p.key ? "page" : undefined}
            className={`inline-flex min-h-9 items-center rounded-full px-3 text-[13px] font-medium ${platform === p.key ? "bg-accent-soft text-accent" : "bg-well text-ink-2"}`}>
            {p.label}
          </Link>
        ))}
      </div>
    </Sheet>
  );
}

/** Phones: the section, platform, category or tag in use as chips under the bar; each one clears itself when tapped. */
export function ActiveFilters({ base, category, channel, section, platform, tag }: {
  base: string; category: CategoryKey | null; channel: ChannelKey; section: SectionKey | null; platform: PlatformKey | null; tag: string | null;
}) {
  const [params] = useSearchParams();
  const sectionLabel = section ? sectionRule(section).title : null;
  const label = channel === "firstParty" ? FIRST_PARTY_LABEL : sectionLabel ?? (category ? CATEGORY_LABELS[category] : null);
  const platformLabel = platform ? platformLabelOf(platform) ?? platform : null;
  const mode = platformViewMode(section, category);
  const platformPrefix = mode === "hardware" ? "硬件" : mode === "industry" ? "领域" : "平台";
  if (!label && !platformLabel && !tag) return null;
  const chip = "inline-flex min-h-11 max-w-full items-center gap-1 rounded-full bg-accent-soft pl-3 pr-2 text-[13px] font-medium text-accent transition-opacity active:opacity-60";
  return (
    <div className="flex flex-wrap gap-2 pb-3 pt-1 lg:hidden">
      {label && (
        <Link to={hrefWith(base, params, { category: null, section: null, channel: null })} aria-label={`取消筛选：${label}`} className={chip}>
          只看{label}
          <IconClose size={14} strokeWidth={2} />
        </Link>
      )}
      {platformLabel && (
        <Link to={hrefWith(base, params, { platform: null })} aria-label={`取消${platformPrefix}：${platformLabel}`} className={chip}>
          {platformPrefix}：{platformLabel}
          <IconClose size={14} strokeWidth={2} />
        </Link>
      )}
      {tag && (
        <Link to={hrefWith(base, params, { tag: null })} aria-label={`取消标签：${tag}`} className={chip}>
          <span className="truncate">#{tag}</span>
          <IconClose size={14} strokeWidth={2} className="shrink-0" />
        </Link>
      )}
    </div>
  );
}

/** Phones: the magnifier in a bar; the search opens over the page with the keyboard up. */
function SearchButton() {
  return (
    <BarButton label="搜索" onClick={(event) => openSearch("", event.currentTarget)}>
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
        搜索标题和摘要
      </label>
      <IconSearch size={16} className={`pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 transition-colors ${searching ? "text-accent" : "text-ink-4 group-focus-within:text-ink-3"}`} />
      <input
        ref={inputRef}
        id="site-search"
        name="q"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="搜索标题、摘要…"
        maxLength={200}
        autoComplete="off"
        className="h-[42px] w-full rounded-full bg-well pl-10 pr-10 text-[16px] text-ink outline-none ring-1 ring-inset ring-line-soft transition-[background-color,box-shadow] placeholder:text-ink-4 hover:ring-line-strong focus:bg-surface focus:shadow-[0_0_0_3px_var(--accent-soft)] focus:ring-accent sm:text-[14px]"
      />
      {value ? (
        <button
          type="button"
          aria-label="清空"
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
