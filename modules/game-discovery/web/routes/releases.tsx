// 发售日历：聚合 Steam 热门即将发售、近期新游及人工维护的主机/多平台前瞻，支持按时间段与平台筛选。
import { useMemo, useState } from "react";
import { useLoaderData, type LoaderFunctionArgs, type MetaArgs } from "react-router";
import type { SiteLang } from "@gamesnews/contracts/locale";
import { MONTHS_EN } from "@gamesnews/contracts/time";
import type { ReleaseCalendarItem, ReleasesResponse } from "../../contracts.ts";
import { siteCopy } from "@gamesnews/site";
import { apiGet, cachedPage } from "@gamesnews/web/lib/api.server.ts";
import { metaLang, t, useDocumentTitle, useLang } from "@gamesnews/web/lib/i18n.tsx";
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
import type { Screen } from "@gamesnews/web/components/shell/screens.ts";

export const handle: Screen = { home: "me", name: "发售日历", nameEn: "Releases" };
export { pageHeaders as headers } from "@gamesnews/web/lib/api.server.ts";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

type TimeBucket = "all" | "upcoming" | "recent";
type PlatformFilter = "all" | "PC" | "PlayStation" | "Switch" | "Xbox";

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
  const titles = (loaderData?.items ?? []).slice(0, 30).map((item) => (lang === "en" ? (item.titleEn ?? item.title) : item.title));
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

function matchesPlatform(item: ReleaseCalendarItem, filter: PlatformFilter): boolean {
  if (filter === "all") return true;
  const target = filter.toLowerCase();
  return item.platforms.some((p) => {
    const lower = p.toLowerCase();
    if (target === "switch") return lower.includes("switch") || lower.includes("nintendo");
    if (target === "playstation") return lower.includes("playstation") || lower.startsWith("ps");
    return lower.includes(target);
  });
}

function groupKey(item: ReleaseCalendarItem): string {
  if (item.comingSoon && item.releaseDate) return item.releaseDate.slice(0, 7);
  if (item.comingSoon) return "tba";
  return "recent";
}

function groupLabel(key: string, lang: SiteLang): string {
  if (key === "tba") return t(lang, "Announced · Window / TBA", "已公布 · 时间待定");
  if (key === "recent") return t(lang, "Recently Released (Past 45 Days)", "近期发售（近 45 天）");
  const match = /^(\d{4})-(\d{2})$/.exec(key);
  if (!match) return key;
  const year = match[1]!;
  const monthIdx = Number(match[2]) - 1;
  if (lang === "en") return `${MONTHS_EN[monthIdx] ?? match[2]} ${year}`;
  return `${year} 年 ${monthIdx + 1} 月`;
}

function ReleaseCard({ item, index }: { item: ReleaseCalendarItem; index: number }) {
  const lang = useLang();
  const mainTitle = lang === "en" ? (item.titleEn || item.title) : item.title;
  const subTitle = lang === "zh" && item.titleEn && item.titleEn !== item.title ? item.titleEn : null;
  const summary = lang === "en" ? (item.summaryEn || item.summary) : (item.summary || item.summaryEn);
  const dateLabel = item.releaseDate
    ? item.releaseDate
    : (item.releaseWindow || t(lang, "TBA", "待定"));
  const href = gameHubHref(item.slug, mainTitle);

  return (
    <li
      data-release-card=""
      data-release-bucket={item.comingSoon ? "upcoming" : "recent"}
      data-release-platforms={item.platforms.map((p) => p.toLowerCase()).join(",")}
      className="card flex flex-col gap-3 p-4 transition-colors hover:border-line-strong"
    >
      <IntentLink to={href} className="group flex min-w-0 gap-3.5">
        {item.image ? (
          <ContentImage
            image={item.image}
            alt={mainTitle}
            linked={false}
            priority={index === 0}
            eager={index > 0 && index < 4}
            maxWidth={480}
            className="w-24 shrink-0 self-start sm:w-32"
            sizes="(min-width: 640px) 128px, 96px"
          />
        ) : (
          <GameCoverPlaceholder
            title={item.titleEn || mainTitle}
            label={item.platforms[0] ?? dateLabel}
            className="w-24 self-start sm:w-32"
          />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
            <span className={`num rounded-full border px-2 py-0.5 font-semibold ${
              item.comingSoon
                ? "border-accent/25 bg-accent-soft text-accent"
                : "border-line bg-bg-sunk text-ink-2"
            }`}>
              {dateLabel}
            </span>
            <span className="rounded-mark border border-line-soft bg-bg-sunk/70 px-1.5 py-px text-ink-3">
              {item.source === "steam" ? "Steam" : t(lang, "Curated", "官方前瞻")}
            </span>
            {item.relatedNewsCount ? (
              <span className="num rounded-mark bg-accent-soft px-1.5 py-px font-medium text-accent">
                {t(lang, `${item.relatedNewsCount} news`, `${item.relatedNewsCount} 篇报道`)}
              </span>
            ) : null}
          </div>
          <h3 className="mt-1.5 break-words text-[15.5px] font-semibold leading-snug text-ink group-hover:text-accent group-hover:underline">
            {mainTitle}
          </h3>
          {subTitle && <p className="mt-0.5 truncate text-[12px] text-ink-4">{subTitle}</p>}
          {item.platforms.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {item.platforms.map((platform) => (
                <span key={platform} className="rounded-mark border border-line-soft px-1.5 py-px text-[11px] text-ink-3">
                  {platform}
                </span>
              ))}
            </div>
          )}
        </div>
      </IntentLink>
      {summary && (
        <p className="line-clamp-2 text-[13px] leading-relaxed text-ink-3">{summary}</p>
      )}
      <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-2.5 text-[12px]">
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

const PLATFORMS: PlatformFilter[] = ["all", "PC", "PlayStation", "Switch", "Xbox"];

export default function ReleasesPage() {
  const lang = useLang();
  const data = useLoaderData<typeof loader>();
  const [bucket, setBucket] = useState<TimeBucket>("all");
  const [platform, setPlatform] = useState<PlatformFilter>("all");
  useDocumentTitle(titled(pageTitle(lang), lang));

  const filtered = useMemo(() => {
    return data.items.filter((item) => {
      if (bucket === "upcoming" && !item.comingSoon) return false;
      if (bucket === "recent" && item.comingSoon) return false;
      return matchesPlatform(item, platform);
    });
  }, [data.items, bucket, platform]);

  const groups = useMemo(() => {
    const map = new Map<string, ReleaseCalendarItem[]>();
    for (const item of filtered) {
      const k = groupKey(item);
      const list = map.get(k);
      if (list) list.push(item);
      else map.set(k, [item]);
    }
    return [...map.entries()];
  }, [filtered]);

  const upcomingCount = data.items.filter((i) => i.comingSoon).length;
  const recentCount = data.items.filter((i) => !i.comingSoon).length;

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

      <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between lg:mt-4">
        <div data-releases-buckets="">
          <PillTabs
            layoutId="releases-bucket"
            size="sm"
            label={t(lang, "Release window filter", "发售时间筛选")}
            active={bucket}
            onSelect={(key) => setBucket(key as TimeBucket)}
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
                onClick={() => setPlatform(p)}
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

      <div data-releases-empty="" hidden={groups.length > 0} className="card mt-5">
        <EmptyState title={t(lang, "No games match these filters", "当前筛选条件下没有游戏")}>
          {t(lang, "Try another platform or switch back to All releases.", "可尝试切换平台筛选或回到“全部”视图。")}
        </EmptyState>
      </div>
      <div data-releases-groups="" hidden={groups.length === 0} className="mt-5 space-y-7">
        {groups.map(([key, items], groupIdx) => (
          <section key={key} data-release-group="" aria-labelledby={`release-group-${key}`}>
            <div className="mb-3 flex items-center gap-3">
              <h2 id={`release-group-${key}`} className="text-[17px] font-bold text-ink">
                {groupLabel(key, lang)}
              </h2>
              <span className="h-px flex-1 bg-line-soft" aria-hidden="true" />
              <span data-release-group-count="" className="num text-[12px] font-medium text-ink-4">
                {t(lang, items.length === 1 ? "1 title" : `${items.length} titles`, `${items.length} 款`)}
              </span>
            </div>
            <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:gap-4">
              {items.map((item, idx) => (
                <ReleaseCard key={`${item.source}-${item.appid ?? item.slug}-${idx}`} item={item} index={groupIdx === 0 ? idx : 10} />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
