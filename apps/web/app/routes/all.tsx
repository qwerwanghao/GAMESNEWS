import { useEffect } from "react";
import { Link, redirect, useLoaderData, useNavigation, useSearchParams } from "react-router";
import type { SiteLang } from "@gamesnews/contracts/locale";
import type { Route } from "./+types/all";
import type { PoolResponse } from "@gamesnews/contracts/site";
import { categoryLabel } from "@gamesnews/contracts/taxonomy";
import { seoTitles, siteCopy, subjectAfter } from "@gamesnews/site";
import { localizeTag } from "@gamesnews/industry/taxonomy";
import { beijingTime } from "@gamesnews/contracts/time";
import { cachedPage, loadOr404 } from "../lib/api.server";
import { itemTitle, metaLang, t, useDocumentTitle, useLang } from "../lib/i18n";
import { pageReuse } from "../lib/page-reuse";
import { filterParams, hasFeedFilters, itemListLd, listPath, pageMeta, readFilters, titled } from "../lib/seo";
import { ActiveFilters, CategoryTabs, FeedBar, firstPartyLabel, SearchField } from "../features/feed/Filters";
import { PillTabs } from "../components/ui/Tabs";
import { DayList, Pagination } from "../features/feed/DayList";
import { EmptyState } from "../components/ui/Page";
import { IconSearch } from "../components/icons";
import { PhoneBar } from "../components/shell/PhoneBar";
import { isPhone, type Screen } from "../components/shell/screens";
import { openSearch } from "../features/search/SearchOverlay";
import { addRecentSearch } from "../lib/local-state";

export const handle: Screen = { tab: "featured", name: "全部", nameEn: "All" };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

function allHeading(lang: SiteLang): string {
  return lang === "en" ? "All Gaming News" : subjectAfter("全部", "动态", "zh");
}

function allMetaTitle(q: string | null | undefined, filtered: boolean, page: number, lang: SiteLang): string {
  const base = q
    ? t(lang, `Search: ${q}`, `搜索：${q}`)
    : filtered
      ? allHeading(lang)
      : seoTitles(lang).all;
  return page > 1 ? `${base} · ${t(lang, `Page ${page}`, `第 ${page} 页`)}` : base;
}

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const q = url.searchParams.get("q")?.trim().slice(0, 200) || null;
  const tab = url.searchParams.get("tab") === "relevance" ? "relevance" : null;
  // Older deep-paging parameters (deep, anchorAt) still open a normal page.
  const page = Math.min(Math.max(Number.parseInt(url.searchParams.get("page") ?? "1", 10) || 1, 1), 50);
  const data = await loadOr404<PoolResponse>(
    listPath("/api/site/pool", { ...filterParams(readFilters(url.searchParams)), q, tab, page: page > 1 ? page : null }),
    // The busy page keeps the search, so it can be tried again as it was.
    { signal: request.signal, busyRedirect: `/all/search-busy${url.search}` },
  );
  // Past the last page of what there is: the last page, with the same search and filters.
  if (data.total > 0 && data.page > data.pageCount) throw redirect(pageHref(url.searchParams, data.pageCount));
  return cachedPage(60, { data });
}

export function meta({ loaderData, matches, location }: Route.MetaArgs) {
  const lang = metaLang(matches, location);
  const f = loaderData?.data.filters;
  const q = f?.q;
  const page = loaderData?.data.page ?? 1;
  const path = listPath("/all", { ...(f && filterParams(f)), q, tab: q && f?.tab === "relevance" ? "relevance" : null, page: page > 1 ? page : null });
  const filtered = !!q || hasFeedFilters(f);
  const title = allMetaTitle(q, filtered, page, lang);
  const noindex = filtered || page > 1;
  const copy = siteCopy(lang);
  return pageMeta({
    lang,
    title,
    description: t(
      lang,
      `All gaming news tracked by ${copy.name}, filterable by category, official source, and tag with bilingual keyword search.`,
      `${copy.name} 收录的${subjectAfter("全部", "相关动态", "zh")}，可按分类、官方来源与标签筛选，支持中英文搜索。`,
    ),
    path,
    noindex,
    jsonLd: noindex ? undefined : itemListLd(path, title, loaderData?.data.items.map((i) => itemTitle(i, lang)) ?? [], lang),
  });
}

function pageHref(params: URLSearchParams, page: number) {
  const sp = new URLSearchParams(params);
  sp.delete("deep");
  sp.delete("anchorAt");
  sp.delete("search");
  if (page <= 1) sp.delete("page");
  else sp.set("page", String(page));
  const s = sp.toString();
  return s ? `/all?${s}` : "/all";
}

export default function AllPage() {
  const lang = useLang();
  const { data } = useLoaderData<typeof loader>();
  const [params] = useSearchParams();
  const navigation = useNavigation();
  const f = data.filters;
  const busy = navigation.state === "loading" && navigation.location?.pathname === "/all";
  const keep = filterParams(f);
  const filtered = !!f.q || hasFeedFilters(f);
  useDocumentTitle(titled(allMetaTitle(f.q, filtered, data.page, lang), lang));
  const withoutTag = new URLSearchParams(params);
  withoutTag.delete("tag");
  withoutTag.delete("page");
  const searchTabHref = (tab: "time" | "relevance") => {
    const sp = new URLSearchParams(params);
    sp.delete("page");
    if (tab === "relevance") sp.set("tab", "relevance");
    else sp.delete("tab");
    return `/all?${sp}`;
  };
  const catLabel = f.category ? categoryLabel(f.category, lang) : null;
  const tagLabel = f.tag ? localizeTag(f.tag, lang) : null;
  const officialLabel = f.channel === "firstParty" ? firstPartyLabel(lang) : null;
  const filterTitle = [tagLabel ? `#${tagLabel}` : null, catLabel, officialLabel].filter(Boolean).join(" · ") || null;
  const title = f.q
    ? t(lang, `Search “${f.q}”`, `搜索“${f.q}”`)
    : filterTitle;
  const updated = beijingTime(data.freshness);
  // Searches are remembered in this browser for the phone search (listed in the privacy notice).
  useEffect(() => {
    if (f.q) addRecentSearch(f.q);
  }, [f.q]);
  // Older phone links (/all?search=1) opened the search field; they open the search now.
  useEffect(() => {
    if (params.get("search") === "1" && isPhone()) openSearch(f.q ?? "");
  }, []);

  return (
    <div data-feed-page="" className="pb-6">
      {f.q ? (
        <PhoneBar
          back={{ to: "/all", label: t(lang, "All", "全部") }}
          center={
            <button type="button" onClick={(event) => openSearch(f.q ?? "", event.currentTarget)} className="flex h-11 min-w-0 max-w-full items-center gap-2 rounded-full bg-well px-3.5 text-[15px] text-ink ring-1 ring-inset ring-line-soft">
              <IconSearch size={16} className="shrink-0 text-ink-4" />
              <span className="truncate">{f.q}</span>
            </button>
          }
        />
      ) : (
        <FeedBar base="/all" category={f.category} channel={f.channel} />
      )}
      <ActiveFilters base="/all" category={f.category} channel={f.channel} tag={f.tag} />

      <div className="hidden lg:block">
        <h1 className="text-[24px] font-semibold leading-[1.3] text-ink">{title ?? allHeading(lang)}</h1>
        <div className="mb-5 mt-4 flex items-center justify-between gap-4">
          <CategoryTabs base="/all" category={f.category} channel={f.channel} layoutId="all-cat-desk" className="min-w-0" />
          <SearchField defaultValue={f.q ?? ""} keep={keep} />
        </div>
        {f.tag && (
          <p className="-mt-3 mb-4 text-[13px] text-ink-3">
            {t(lang, `Tag: #${tagLabel} · `, `当前标签：#${f.tag} · `)}
            <Link to={`/all?${withoutTag}`} className="text-accent hover:underline">
              {t(lang, "Clear tag", "取消标签")}
            </Link>
          </p>
        )}
      </div>

      {f.q && (
        <div className="mb-3 mt-1 flex flex-wrap items-center justify-between gap-2 lg:mt-0">
          <PillTabs
            size="xs"
            layoutId="all-search-sort"
            label={t(lang, "Search sort", "搜索排序")}
            active={f.tab}
            items={(["time", "relevance"] as const).map((tabKey) => ({
              key: tabKey,
              label: tabKey === "time" ? t(lang, "Newest (title & summary)", "按时间（搜标题和摘要）") : t(lang, "Relevance (incl. full text)", "按相关度（含正文）"),
              to: searchTabHref(tabKey),
            }))}
          />
          <span className="text-[12px] text-ink-4">
            {t(lang, <><span className="num">{data.total >= 2000 ? "2000+" : data.total}</span> results · updated <span className="num">{updated}</span></>, <>找到 <span className="num">{data.total >= 2000 ? "2000+" : data.total}</span> 条 · 更新于 <span className="num">{updated}</span></>)}
          </span>
        </div>
      )}

      <div data-feed-list="" className={`transition-opacity duration-200 ${busy ? "opacity-50" : ""}`}>
        {data.items.length === 0 ? (
          <div className="mt-2 lg:card">
            <EmptyState
              title={t(lang, "No matching news found", "没有找到相关内容")}
              action={
                f.q && f.tab === "time" ? (
                  <Link to={searchTabHref("relevance")} className="text-[13px] font-medium text-accent hover:underline">
                    {t(lang, 'Try "Relevance" to search full text too', "试试“按相关度”，连正文一起搜")}
                  </Link>
                ) : undefined
              }
            >
              {f.q ? t(lang, "Try another keyword or clear active filters.", "换个说法，或者去掉筛选再试。") : t(lang, "No items match this filter right now.", "这个筛选下暂时没有内容。")}
            </EmptyState>
          </div>
        ) : (
          <DayList items={data.items} todayCount={f.q ? null : data.todayCount} filters={f} />
        )}
      </div>
      <Pagination page={data.page} pageCount={data.pageCount} href={(p) => pageHref(params, p)} />
      {data.page >= 50 && <p className="mt-4 text-center text-[12px] text-ink-4">{t(lang, "Up to 50 pages shown. Use search or Topics for older items.", "最多提供 50 页，更早的内容请使用搜索或主题页。")}</p>}
    </div>
  );
}
