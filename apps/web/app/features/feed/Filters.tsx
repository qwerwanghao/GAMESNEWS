// Feed filters: 6 content category tabs paired with an independent Official-only toggle
// (a pill row + toggle on desktop, a sheet behind the bar's filter button on phones), the phone bar
// of 精选 and 全部, and search.
import { useEffect, useRef, useState } from "react";
import { Form, Link, useNavigation, useSearchParams } from "react-router";
import type { SiteLang } from "@gamesnews/contracts/locale";
import { categoryLabel, type CategoryKey, type ChannelKey } from "@gamesnews/contracts/taxonomy";
import { CATEGORIES, localizeTag } from "@gamesnews/industry/taxonomy";
import { SITE } from "@gamesnews/site";
import { IconCheck, IconClose, IconFilter, IconSearch } from "../../components/icons";
import { IntentLink } from "../../components/ui/IntentLink";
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

export function officialToggleLabel(lang: SiteLang): string {
  return lang === "en" ? "Official only" : "只看官方";
}

/**
 * The feed's 6 mutually exclusive content categories, keeping any active channel (e.g. firstParty), tag, or search.
 */
function categoryOptions(base: string, params: URLSearchParams, noneLabel: string, lang: SiteLang) {
  return [
    { key: "all", label: noneLabel, to: hrefWith(base, params, { category: null }) },
    ...CATEGORIES.map((c) => ({ key: c.key, label: categoryLabel(c.key, lang), to: hrefWith(base, params, { category: c.key }) })),
  ];
}

/** Desktop: the 6 content category tabs paired with an independent Official-only toggle. */
export function CategoryTabs({
  base, category, channel = "all", layoutId, className = "",
}: {
  base: string; category: CategoryKey | null; channel?: ChannelKey; layoutId: string; className?: string;
}) {
  const lang = useLang();
  const [params] = useSearchParams();
  const isOfficial = channel === "firstParty";
  const officialTo = hrefWith(base, params, { channel: isOfficial ? null : "firstParty" });
  return (
    <div className={`flex flex-wrap items-center gap-2 ${className}`}>
      <PillTabs
        wrap
        items={categoryOptions(base, params, t(lang, "All", "全部"), lang).map((o) => ({ ...o, prefetchOnPress: true }))}
        active={category ?? "all"}
        layoutId={layoutId}
        label={t(lang, "Filter", "筛选")}
        className="min-w-0"
      />
      <IntentLink
        to={officialTo}
        preventScrollReset
        data-official-toggle=""
        aria-current={isOfficial ? "true" : undefined}
        className={`inline-flex h-11 shrink-0 select-none items-center gap-1.5 whitespace-nowrap rounded-full border pl-2.5 pr-3.5 text-[13px] font-medium transition-colors duration-150 active:scale-[0.98] lg:h-[42px] ${
          isOfficial
            ? "border-accent/35 bg-accent-soft text-accent"
            : "border-line-soft bg-well text-ink-2 hover:border-line-strong hover:text-ink"
        }`}
      >
        <span
          aria-hidden="true"
          className={`inline-flex size-4 items-center justify-center rounded-full border transition-colors duration-150 ${
            isOfficial ? "border-accent bg-accent text-accent-contrast" : "border-line-strong bg-surface"
          }`}
        >
          {isOfficial && <IconCheck size={11} strokeWidth={3} />}
        </span>
        {officialToggleLabel(lang)}
      </IntentLink>
    </div>
  );
}

/**
 * The phone bar of Featured and All: the brand, the Featured | All switch, language toggle, and filter/search buttons.
 */
export function FeedBar({ base, category, channel }: { base: "/" | "/all"; category: CategoryKey | null; channel: ChannelKey }) {
  const lang = useLang();
  const [params] = useSearchParams();
  const [sheet, setSheet] = useState(false);
  const scope = (to: string) => hrefWith(to, params, { q: null, tab: null, search: null });
  const filtered = Boolean(category) || channel === "firstParty";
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
      <FilterSheet open={sheet} onClose={() => setSheet(false)} base={base} category={category} channel={channel} />
    </>
  );
}

/** Phones: Official-only toggle at the top of the sheet, followed by the 6 content categories. */
function FilterSheet({
  open, onClose, base, category, channel,
}: {
  open: boolean; onClose: () => void; base: string; category: CategoryKey | null; channel: ChannelKey;
}) {
  const lang = useLang();
  const [params] = useSearchParams();
  const isOfficial = channel === "firstParty";
  const officialTo = hrefWith(base, params, { channel: isOfficial ? null : "firstParty" });
  return (
    <Sheet open={open} onClose={onClose} title={t(lang, "Filter", "筛选")}>
      <div className="mx-4">
        <Link
          to={officialTo}
          onClick={onClose}
          data-official-toggle=""
          aria-current={isOfficial ? "true" : undefined}
          className={`-mx-2 mb-2 flex h-12 items-center justify-between rounded-tile px-2 text-[16px] transition-colors active:bg-bg-sunk ${isOfficial ? "font-semibold text-accent" : "text-ink"}`}
        >
          <span>{officialToggleLabel(lang)}</span>
          <span
            aria-hidden="true"
            className={`inline-flex size-5 items-center justify-center rounded-full border transition-colors ${
              isOfficial ? "border-accent bg-accent text-accent-contrast" : "border-line-strong"
            }`}
          >
            {isOfficial && <IconCheck size={12} strokeWidth={3} />}
          </span>
        </Link>
        <ul className="divide-y divide-line-soft border-t border-line-soft">
          {categoryOptions(base, params, t(lang, "Any", "不限"), lang).map((o) => {
            const on = o.key === (category ?? "all");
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
      </div>
    </Sheet>
  );
}

/** Phones: active category, Official-only, and tag filters as dismissible chips under the bar. */
export function ActiveFilters({ base, category, channel, tag }: {
  base: string; category: CategoryKey | null; channel: ChannelKey; tag: string | null;
}) {
  const lang = useLang();
  const [params] = useSearchParams();
  const catLabel = category ? categoryLabel(category, lang) : null;
  const official = channel === "firstParty";
  const tagLabel = tag ? localizeTag(tag, lang) : null;
  if (!catLabel && !official && !tagLabel) return null;
  const chip = "inline-flex min-h-11 max-w-full items-center gap-1 rounded-full bg-accent-soft pl-3 pr-2 text-[13px] font-medium text-accent transition-opacity active:opacity-60";
  return (
    <div className="flex flex-wrap gap-2 pb-3 pt-1 lg:hidden">
      {catLabel && (
        <Link to={hrefWith(base, params, { category: null })} aria-label={t(lang, `Clear filter: ${catLabel}`, `取消筛选：${catLabel}`)} className={chip}>
          {t(lang, catLabel, `只看${catLabel}`)}
          <IconClose size={14} strokeWidth={2} />
        </Link>
      )}
      {official && (
        <Link to={hrefWith(base, params, { channel: null })} aria-label={t(lang, `Clear filter: ${officialToggleLabel(lang)}`, `取消筛选：${officialToggleLabel(lang)}`)} className={chip}>
          {officialToggleLabel(lang)}
          <IconClose size={14} strokeWidth={2} />
        </Link>
      )}
      {tagLabel && (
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
