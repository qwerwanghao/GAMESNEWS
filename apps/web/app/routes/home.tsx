import { Link, redirect, useLoaderData } from "react-router";
import { categoryLabel } from "@gamesnews/contracts/taxonomy";
import { localizeTag } from "@gamesnews/industry/taxonomy";
import { SITE, siteCopy } from "@gamesnews/site";
import type { Route } from "./+types/home";
import type { TimelineResponse } from "@gamesnews/contracts/site";
import { cachedPage, loadOr404 } from "../lib/api.server";
import { itemTitle, metaLang, t, useDocumentTitle, useLang } from "../lib/i18n";
import { pageReuse } from "../lib/page-reuse";
import { filterParams, hasFeedFilters, itemListLd, listPath, pageMeta, readFilters, siteLd, titled } from "../lib/seo";
import { inNav } from "../components/shell/nav";
import type { Screen } from "../components/shell/screens";
import { Timeline } from "../features/feed/Timeline";
import { HotTopics } from "../features/feed/HotTopics";
import { ActiveFilters, CategoryTabs, FeedBar, firstPartyLabel, SearchField } from "../features/feed/Filters";

export const handle: Screen = { tab: "featured", name: "精选", nameEn: "Featured" };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const q = url.searchParams.get("q");
  // Search lives on /all; keep the parameters so old links still land on results.
  if (q && q.trim()) throw redirect(`/all${url.search}`);
  const filters = readFilters(url.searchParams);
  const upstream = new Headers();
  const data = await loadOr404<TimelineResponse>(listPath("/api/site/timeline", filterParams(filters)), { responseHeaders: upstream, signal: request.signal });
  const siteVerification: Record<string, string> = { ...SITE.siteVerification };
  const baiduVerification = process.env.BAIDU_SITE_VERIFICATION?.trim();
  if (baiduVerification && !Object.hasOwn(siteVerification, "baidu-site-verification")) {
    siteVerification["baidu-site-verification"] = baiduVerification;
  }
  const bingVerification = process.env.BING_SITE_VERIFICATION?.trim();
  if (bingVerification && !Object.hasOwn(siteVerification, "msvalidate.01")) {
    siteVerification["msvalidate.01"] = bingVerification;
  }
  const googleVerification = process.env.GOOGLE_SITE_VERIFICATION?.trim();
  if (googleVerification && !Object.hasOwn(siteVerification, "google-site-verification")) {
    siteVerification["google-site-verification"] = googleVerification;
  }
  // A minute at most, here and on /all: new selections must not wait longer at the edge or in a browser.
  return cachedPage(60, { data, filters, siteVerification }, upstream);
}

export function meta({ loaderData, matches, location }: Route.MetaArgs) {
  const lang = metaLang(matches, location);
  const path = listPath("/", loaderData ? filterParams(loaderData.filters) : {});
  const titles = loaderData?.data.cards.map((c) => itemTitle(c.item, lang)) ?? [];
  const tags = pageMeta({
    lang,
    path,
    noindex: hasFeedFilters(loaderData?.filters),
    jsonLd: path === "/" ? [...siteLd(lang), itemListLd("/", t(lang, "Featured", "精选"), titles, lang)] : undefined,
  });
  // Webmaster platforms look for their verification tag on the home page only.
  if (path !== "/") return tags;
  return [...tags, ...Object.entries(loaderData?.siteVerification ?? SITE.siteVerification).map(([name, content]) => ({ name, content }))];
}

export default function Home() {
  const lang = useLang();
  const { data, filters } = useLoaderData<typeof loader>();
  const catLabel = filters.category ? categoryLabel(filters.category, lang) : null;
  const tagLabel = filters.tag ? localizeTag(filters.tag, lang) : null;
  const officialLabel = filters.channel === "firstParty" ? firstPartyLabel(lang) : null;
  const headingParts = [tagLabel ? `#${tagLabel}` : null, catLabel, officialLabel].filter(Boolean);
  const title = headingParts.length ? headingParts.join(" · ") : t(lang, "Featured", "精选");
  useDocumentTitle(hasFeedFilters(filters) ? titled(title, lang) : siteCopy(lang).homeTitle);
  return (
    <div data-feed-page="" className="pb-6">
      <FeedBar base="/" category={filters.category} channel={filters.channel} />
      <ActiveFilters base="/" category={filters.category} channel={filters.channel} tag={filters.tag} />
      <div className="hidden lg:block">
        <h1 className="text-[24px] font-semibold leading-[1.3] text-ink">{title}</h1>
        <div className="mb-5 mt-4 flex items-center justify-between gap-4">
          <CategoryTabs base="/" category={filters.category} channel={filters.channel} layoutId="home-cat-desk" className="min-w-0" />
          <SearchField keep={filterParams(filters)} />
        </div>
        {filters.tag && (
          <p className="-mt-3 mb-4 text-[13px] text-ink-3">
            {t(lang, `Tag: #${tagLabel} · `, `当前标签：#${filters.tag} · `)}
            <Link to={listPath("/", { ...filterParams(filters), tag: null })} className="text-accent hover:underline">
              {t(lang, "Clear tag", "取消标签")}
            </Link>
          </p>
        )}
      </div>

      {data.hot && inNav("/hot") && <HotTopics entries={data.hot} />}

      <Timeline initial={data} filters={data.filters} />
    </div>
  );
}
