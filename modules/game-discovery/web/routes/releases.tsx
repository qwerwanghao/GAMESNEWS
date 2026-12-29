// 发售日历：聚合 Steam 热门即将发售、近期新游及人工维护的主机/多平台前瞻，支持时间段、平台、高关注筛选与分页 URL 同步。
import { useMemo, useRef } from "react";
import { useLoaderData, useSearchParams, type LoaderFunctionArgs, type MetaArgs } from "react-router";
import type { SiteLang } from "@gamesnews/contracts/locale";
import { MONTHS_EN } from "@gamesnews/contracts/time";
import type { ReleaseCalendarItem, ReleasesResponse } from "../../contracts.ts";
import { filterReleases, paginateItems } from "../../games-sort.ts";
import { siteCopy } from "@gamesnews/site";
import { apiGet, cachedPage } from "@gamesnews/web/lib/api.server.ts";
import { metaLang, t, useDocumentTitle, useLang } from "@gamesnews/web/lib/i18n.tsx";
import { scrollBehavior } from "@gamesnews/web/lib/motion.ts";
import { gameHubHref } from "../game-links.ts";
import { pageReuse } from "@gamesnews/web/lib/page-reuse.ts";
import { fullDateTime } from "@gamesnews/web/lib/format.ts";
import { itemListLd, pageMeta, titled } from "@gamesnews/web/lib/seo.ts";
import { PhoneBar } from "@gamesnews/web/components/shell/PhoneBar.tsx";
import { IntentLink } from "@gamesnews/web/components/ui/IntentLink.tsx";
import { PillTabs } from "@gamesnews/web/components/ui/Tabs.tsx";
import { ContentImage } from "@gamesnews/web/components/ui/ContentImage.tsx";
import { EmptyState } from "@gamesnews/web/components/ui/Page.tsx";
import { IconChevronRight, IconExternal, IconGrid } from "@gamesnews/web/components/icons.tsx";
import { GameCoverPlaceholder } from "../GameCoverPlaceholder.tsx";
import { Pagination } from "../Pagination.tsx";
import type { Screen } from "@gamesnews/web/components/shell/screens.ts";

export const handle: Screen = { home: "me", name: "发售日历", nameEn: "Releases" };
export { pageHeaders as headers } from "@gamesnews/web/lib/api.server.ts";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

type TimeBucket = "all" | "upcoming" | "recent";
type PlatformFilter = "all" | "PC" | "PlayStation" | "Switch" | "Xbox";

const VALID_BUCKETS = new Set<TimeBucket>(["all", "upcoming", "recent"]);
const PLATFORMS: PlatformFilter[] = ["all", "PC", "PlayStation", "Switch", "Xbox"];
const VALID_PLATFORMS = new Set<PlatformFilter>(PLATFORMS);
const PAGE_SIZE = 18;
const HAN_RE = /\p{Script=Han}/u;

export async function loader({ request }: LoaderFunctionArgs) {
  const data = await apiGet<ReleasesResponse>("/api/site/releases", { signal: request.signal });
  return cachedPage(300, data);
}

function pageTitle(lang: SiteLang): string {
  return lang === "en" ? "Release Calendar: Upcoming & Recent Games" : "游戏发售日历：即将发售与近期重点新游";
}

export function meta({ loaderData, matches, location }: MetaArgs & { loaderData?: Awaited<ReturnType<typeof loader>>["data"] }) {
  const lang = metaLang(matches, location);
  const copy = siteCopy(lang);
  const titles = (loaderData?.items ?? []).slice(0, 30).map((item) =>
    lang === "en" ? (item.titleEn ?? item.title) : (item.titleDisplayZh || item.title),
  );
  return pageMeta({
    lang,
    title: pageTitle(lang),
    description: lang === "en"
      ? `${copy.name} Release Calendar: upcoming Steam releases, recent launches, and major console-exclusive announcements tracked daily.`
      : `${copy.name} 发售日历：每日同步 Steam 热门即将发售与近期新游，并汇总主机独占与多平台官方前瞻。`,
    path: "/releases",
    image: "/og/pages/releases.png",
    jsonLd: itemListLd("/releases", lang === "en" ? "Release Calendar" : "发售日历", titles, lang),
  });
}

function groupKey(item: ReleaseCalendarItem): string {
  if (item.comingSoon && item.releaseDate) return item.releaseDate.slice(0, 7);
  if (item.comingSoon) return "tba";
  return "recent";
}

function groupLabel(key: string, lang: SiteLang, continued: boolean): string {
  let base = key;
  if (key === "tba") base = t(lang, "Announced · Window / TBA", "已公布 · 时间待定");
  else if (key === "recent") base = t(lang, "Recently Released (Past 45 Days)", "近期发售（近 45 天）");
  else {
    const match = /^(\d{4})-(\d{2})$/.exec(key);
    if (match) {
      const year = match[1]!;
      const monthIdx = Number(match[2]) - 1;
      base = lang === "en" ? `${MONTHS_EN[monthIdx] ?? match[2]} ${year}` : `${year} 年 ${monthIdx + 1} 月`;
    }
  }
  return continued ? `${base}${t(lang, " (cont.)", "（续）")}` : base;
}

function parsePageParam(raw: string | null): number {
  const parsed = Number.parseInt(raw ?? "1", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

function ReleaseCard({ item, index }: { item: ReleaseCalendarItem; index: number }) {
  const lang = useLang();
  const mainTitle = lang === "en" ? (item.titleEn || item.title) : (item.titleDisplayZh || item.title);
  const subTitle = lang === "zh" && item.titleEn && item.titleEn !== mainTitle ? item.titleEn : null;
  // On ZH strictly require Han characters — never fall back to English-only summary text.
  const summary = lang === "en"
    ? (item.summaryEn || item.summary || null)
    : (item.summary && HAN_RE.test(item.summary) ? item.summary : null);
  const genres = lang === "en" ? (item.genresEn ?? []) : (item.genres ?? []);
  const dateLabel = item.releaseDate
    ? item.releaseDate
    : (item.releaseWindow || t(lang, "TBA", "待定"));
  const href = gameHubHref(item.slug, mainTitle);
  const isFocus = item.highSignal === true || item.source === "curated" || (item.relatedNewsCount ?? 0) > 0;

  return (
    <li
      data-release-card=""
      data-release-bucket={item.comingSoon ? "upcoming" : "recent"}
      data-release-platforms={item.platforms.map((p) => p.toLowerCase()).join(",")}
      data-release-featured={isFocus ? "1" : "0"}
      className="card flex h-full flex-col overflow-hidden transition-colors hover:border-line-strong"
    >
      <IntentLink to={href} className="group flex flex-1 flex-col">
        <div className="relative overflow-hidden">
          {item.image ? (
            <ContentImage
              image={item.image}
              alt={mainTitle}
              linked={false}
              priority={index === 0}
              eager={index > 0 && index < 4}
              maxWidth={1200}
              sizes="(min-width: 1024px) 380px, (min-width: 640px) 48vw, calc(100vw - 32px)"
              className="w-full rounded-none"
            />
          ) : (
            <GameCoverPlaceholder
              title={item.titleEn || mainTitle}
              label={dateLabel}
              className="w-full rounded-none border-0 border-b border-line-soft"
            />
          )}
          <div className="pointer-events-none absolute left-2.5 top-2.5 z-10 flex flex-wrap gap-1.5 text-[11px]">
            <span className={`num rounded-full px-2 py-0.5 font-semibold leading-tight ${
              item.comingSoon
                ? "bg-accent text-accent-contrast shadow-[var(--shadow-card)]"
                : "border border-line bg-surface/90 text-ink backdrop-blur-sm"
            }`}>
              {dateLabel}
            </span>
            <span className="rounded-full border border-line bg-surface/90 px-2 py-0.5 font-medium leading-tight text-ink-2 backdrop-blur-sm">
              {item.source === "steam" ? "Steam" : t(lang, "Curated", "官方前瞻")}
            </span>
          </div>
        </div>

        <div className="flex flex-1 flex-col gap-2 p-3.5 sm:p-4">
          <div className="min-w-0">
            <h3 className="line-clamp-2 break-words text-[15.5px] font-semibold leading-snug text-ink group-hover:text-accent group-hover:underline">
              {mainTitle}
            </h3>
            {subTitle && <p className="mt-0.5 truncate text-[12px] text-ink-4">{subTitle}</p>}
          </div>

          {(item.platforms.length > 0 || genres.length > 0 || Boolean(item.relatedNewsCount)) && (
            <div className="flex flex-wrap gap-1 text-[11px]">
              {item.platforms.map((platform) => (
                <span key={platform} className="rounded-mark border border-line-soft px-1.5 py-px text-ink-3">
                  {platform}
                </span>
              ))}
              {genres.slice(0, 2).map((genre) => (
                <span key={genre} className="rounded-mark border border-line-soft bg-bg-sunk/70 px-1.5 py-px text-ink-3">
                  {genre}
                </span>
              ))}
              {item.relatedNewsCount ? (
                <span className="num rounded-mark bg-accent-soft px-1.5 py-px font-medium text-accent">
                  {t(lang, `${item.relatedNewsCount} news`, `${item.relatedNewsCount} 篇报道`)}
                </span>
              ) : null}
            </div>
          )}

          {summary && (
            <p className="line-clamp-2 text-[13px] leading-relaxed text-ink-3">{summary}</p>
          )}
        </div>
      </IntentLink>

      <div className="mt-auto flex items-center justify-between gap-2 border-t border-line-soft px-3.5 py-2.5 text-[12px] sm:px-4">
        <span className="truncate text-ink-4">
          {item.developers?.length ? item.developers.join(" / ") : (item.publishers?.join(" / ") ?? "")}
        </span>
        <div className="flex shrink-0 items-center gap-3">
          {item.storeUrl && (
            <a
              href={item.storeUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-0.5 text-ink-3 hover:text-accent"
            >
              {t(lang, "Store", "商店")}
              <IconExternal size={11} />
            </a>
          )}
          <IntentLink to={href} className="inline-flex items-center gap-0.5 font-medium text-accent hover:underline">
            {t(lang, "Details", "详情")}
            <IconChevronRight size={12} />
          </IntentLink>
        </div>
      </div>
    </li>
  );
}

export default function ReleasesPage() {
  const lang = useLang();
  const data = useLoaderData<typeof loader>();
  const [searchParams, setSearchParams] = useSearchParams();
  const toolbarRef = useRef<HTMLDivElement>(null);
  useDocumentTitle(titled(pageTitle(lang), lang));

  const rawBucket = searchParams.get("bucket") ?? "all";
  const bucket: TimeBucket = VALID_BUCKETS.has(rawBucket as TimeBucket) ? (rawBucket as TimeBucket) : "all";
  const rawPlatform = searchParams.get("platform") ?? "all";
  const platform: PlatformFilter = VALID_PLATFORMS.has(rawPlatform as PlatformFilter) ? (rawPlatform as PlatformFilter) : "all";
  const focus = searchParams.get("focus") === "1";
  const rawPage = parsePageParam(searchParams.get("page"));

  const filtered = useMemo(
    () => filterReleases(data.items, { bucket, platform, focus }),
    [data.items, bucket, platform, focus],
  );

  const pageData = useMemo(() => paginateItems(filtered, rawPage, PAGE_SIZE), [filtered, rawPage]);

  const { groups, prevGroupKeys } = useMemo(() => {
    const prev = new Set<string>();
    for (let i = 0; i < pageData.startIndex; i++) {
      prev.add(groupKey(filtered[i]!));
    }
    const map = new Map<string, ReleaseCalendarItem[]>();
    for (const item of pageData.items) {
      const k = groupKey(item);
      const list = map.get(k);
      if (list) list.push(item);
      else map.set(k, [item]);
    }
    return { groups: [...map.entries()], prevGroupKeys: prev };
  }, [filtered, pageData.items, pageData.startIndex]);

  const upcomingCount = data.items.filter((i) => i.comingSoon).length;
  const recentCount = data.items.filter((i) => !i.comingSoon).length;

  const updateParams = (patch: Partial<{ bucket: TimeBucket; platform: PlatformFilter; focus: boolean; page: number }>, replace = true) => {
    const next = new URLSearchParams(searchParams);
    if ("bucket" in patch) {
      if (!patch.bucket || patch.bucket === "all") next.delete("bucket");
      else next.set("bucket", patch.bucket);
    }
    if ("platform" in patch) {
      if (!patch.platform || patch.platform === "all") next.delete("platform");
      else next.set("platform", patch.platform);
    }
    if ("focus" in patch) {
      if (!patch.focus) next.delete("focus");
      else next.set("focus", "1");
    }
    if ("page" in patch) {
      if (!patch.page || patch.page <= 1) next.delete("page");
      else next.set("page", String(patch.page));
    } else {
      next.delete("page");
    }
    setSearchParams(next, { replace, preventScrollReset: true });
  };

  const handlePageChange = (nextPage: number) => {
    updateParams({ page: nextPage }, false);
    toolbarRef.current?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
  };

  const summaryText = pageData.total > 0
    ? t(lang, `${pageData.total} titles · Page ${pageData.page}/${pageData.totalPages}`, `共 ${pageData.total} 款 · 第 ${pageData.page} / ${pageData.totalPages} 页`)
    : t(lang, "0 titles", "共 0 款");

  return (
    <div data-releases-calendar="" className="pb-12">
      <PhoneBar
        large
        back={{ to: "/more", label: t(lang, "More", "我的") }}
        title={t(lang, "Releases", "发售日历")}
        sub={t(lang, "Upcoming & recent launches", "即将发售与近期重点新游")}
      />

      <div className="hidden items-end justify-between gap-4 lg:flex">
        <div>
          <h1 className="text-[24px] font-semibold leading-[1.3] text-ink">{t(lang, "Release Calendar", "游戏发售日历")}</h1>
          <p className="mt-1 text-[13px] text-ink-3">
            {t(lang, "Daily Steam upcoming & recent releases combined with verified major console and multi-platform announcements. Unconfirmed dates stay marked TBA.", "每日同步 Steam 热门即将发售与近期新游，合并主机独占及多平台官方前瞻；未公布确切日期的作品保持待定，绝不虚构日期。")}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          {data.fetchedAt && (
            <span className="text-[12px] text-ink-4">
              {t(lang, `Steam synced ${fullDateTime(data.fetchedAt, lang)}`, `Steam 同步于 ${fullDateTime(data.fetchedAt, lang)}`)}
            </span>
          )}
          <IntentLink
            to="/games"
            className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 py-1.5 text-[12.5px] font-medium text-ink-2 transition-colors hover:border-line-strong hover:text-accent"
          >
            <IconGrid size={14} />
            {t(lang, "Game Hub", "游戏库")}
          </IntentLink>
        </div>
      </div>

      <div ref={toolbarRef} className="mt-3 scroll-mt-4 flex flex-col gap-3 lg:mt-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <div data-releases-buckets="">
            <PillTabs
              layoutId="releases-bucket"
              size="sm"
              label={t(lang, "Release window filter", "发售时间筛选")}
              active={bucket}
              onSelect={(key) => updateParams({ bucket: key as TimeBucket })}
              items={[
                { key: "all", label: t(lang, `All (${data.items.length})`, `全部 (${data.items.length})`) },
                { key: "upcoming", label: t(lang, `Upcoming (${upcomingCount})`, `即将发售 (${upcomingCount})`) },
                { key: "recent", label: t(lang, `Recent (${recentCount})`, `近期发售 (${recentCount})`) },
              ]}
            />
          </div>
          <nav data-releases-platforms="" aria-label={t(lang, "Platform filter", "平台筛选")} className="flex flex-wrap gap-1.5">
            {PLATFORMS.map((p) => {
              const active = platform === p;
              return (
                <button
                  key={p}
                  type="button"
                  data-release-platform={p}
                  onClick={() => updateParams({ platform: p })}
                  aria-pressed={active}
                  className={`inline-flex min-h-8 items-center rounded-full border px-3 py-1 text-[12.5px] font-medium transition-colors ${
                    active
                      ? "border-accent bg-accent font-semibold text-accent-contrast"
                      : "border-line bg-surface text-ink-2 hover:border-line-strong hover:text-ink"
                  }`}
                >
                  {p === "all" ? t(lang, "All Platforms", "全部平台") : p}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            data-release-focus=""
            aria-pressed={focus}
            onClick={() => updateParams({ focus: !focus })}
            className={`inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 py-1 text-[12.5px] font-medium transition-colors ${
              focus
                ? "border-accent bg-accent-soft font-semibold text-accent"
                : "border-line bg-surface text-ink-2 hover:border-line-strong hover:text-ink"
            }`}
          >
            {t(lang, "Featured only", "只看高关注")}
          </button>
          <span data-releases-summary="" className="num text-[12px] text-ink-4">
            {summaryText}
          </span>
        </div>
      </div>

      <div data-releases-empty="" hidden={groups.length > 0} className="card mt-5">
        <EmptyState title={t(lang, "No games match these filters", "当前筛选条件下没有游戏")}>
          {t(lang, "Try another platform, disable Featured only, or switch back to All releases.", "可尝试切换平台、取消“只看高关注”或回到“全部”视图。")}
        </EmptyState>
      </div>
      <div data-releases-groups="" hidden={groups.length === 0} className="mt-5 space-y-7">
        {groups.map(([key, items], groupIdx) => (
          <section key={key} data-release-group="" aria-labelledby={`release-group-${key}`}>
            <div className="mb-3 flex items-center gap-3">
              <h2 id={`release-group-${key}`} className="text-[17px] font-bold text-ink">
                {groupLabel(key, lang, prevGroupKeys.has(key))}
              </h2>
              <span className="h-px flex-1 bg-line-soft" aria-hidden="true" />
              <span data-release-group-count="" className="num text-[12px] font-medium text-ink-4">
                {t(lang, items.length === 1 ? "1 title" : `${items.length} titles`, `${items.length} 款`)}
              </span>
            </div>
            <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {items.map((item, idx) => (
                <ReleaseCard key={`${item.source}-${item.appid ?? item.slug}-${idx}`} item={item} index={groupIdx === 0 ? idx : 10} />
              ))}
            </ul>
          </section>
        ))}
      </div>

      <Pagination
        page={pageData.page}
        totalPages={pageData.totalPages}
        total={pageData.total}
        onPageChange={handlePageChange}
        dataAttr="data-releases-pagination"
      />
    </div>
  );
}
