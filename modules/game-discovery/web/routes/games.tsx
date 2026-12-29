// 游戏库索引页：聚合喜加一/史低、热销榜、编辑推荐与发售日历中的全部游戏，支持类型/平台筛选、多维排序、分页与 URL 同步。
import { useEffect, useMemo, useRef, useState } from "react";
import { useLoaderData, useSearchParams, type LoaderFunctionArgs, type MetaArgs } from "react-router";
import type { SiteLang } from "@gamesnews/contracts/locale";
import type { GameHubRegionSummary, GameHubSummary, GamesIndexResponse } from "../../contracts.ts";
import { GENRE_RANKINGS } from "../../rankings.ts";
import {
  filterGames,
  isGameUpcoming,
  isUpcomingFreebie,
  nextFreebieTransitionMs,
  normalizeGameSearchText,
  paginateItems,
  regionSummaryFor,
  sortGamesForDisplay,
  type GameSortMode,
} from "../../games-sort.ts";
import { siteCopy } from "@gamesnews/site";
import { apiGet, cachedPage } from "@gamesnews/web/lib/api.server.ts";
import { metaLang, t, useDocumentTitle, useLang } from "@gamesnews/web/lib/i18n.tsx";
import { scrollBehavior } from "@gamesnews/web/lib/motion.ts";
import { pageReuse } from "@gamesnews/web/lib/page-reuse.ts";
import { fullDateTime } from "@gamesnews/web/lib/format.ts";
import { itemListLd, pageMeta, titled } from "@gamesnews/web/lib/seo.ts";
import { PhoneBar } from "@gamesnews/web/components/shell/PhoneBar.tsx";
import { IntentLink } from "@gamesnews/web/components/ui/IntentLink.tsx";
import { Select } from "@gamesnews/web/components/ui/Controls.tsx";
import { PillTabs } from "@gamesnews/web/components/ui/Tabs.tsx";
import { ContentImage } from "@gamesnews/web/components/ui/ContentImage.tsx";
import { EmptyState } from "@gamesnews/web/components/ui/Page.tsx";
import { IconCalendar, IconSearch } from "@gamesnews/web/components/icons.tsx";
import { GameCoverPlaceholder } from "../GameCoverPlaceholder.tsx";
import { Pagination } from "../Pagination.tsx";
import type { Screen } from "@gamesnews/web/components/shell/screens.ts";

export const handle: Screen = { home: "me", name: "游戏库", nameEn: "Games" };
export { pageHeaders as headers } from "@gamesnews/web/lib/api.server.ts";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

type GameFilter = "all" | "deals" | "rankings" | "picks" | "releases";
const VALID_FILTERS = new Set<GameFilter>(["all", "deals", "rankings", "picks", "releases"]);
const VALID_SORTS = new Set<GameSortMode>(["default", "discount", "price_asc", "rating", "upcoming"]);
const PLATFORMS = ["all", "PC", "PlayStation", "Switch", "Xbox"] as const;
const VALID_PLATFORMS = new Set<string>(PLATFORMS);
const PAGE_SIZE = 18;

export async function loader({ request }: LoaderFunctionArgs) {
  const data = await apiGet<GamesIndexResponse>("/api/site/games", { signal: request.signal });
  return cachedPage(300, data);
}

function pageTitle(lang: SiteLang): string {
  return lang === "en" ? "Game Hub: Prices, Rankings, Picks & News" : "游戏库：价格史低、热销榜单、评测与站内动态";
}

export function meta({ loaderData, matches, location }: MetaArgs & { loaderData?: Awaited<ReturnType<typeof loader>>["data"] }) {
  const lang = metaLang(matches, location);
  const copy = siteCopy(lang);
  const titles = sortGamesForDisplay(loaderData?.games ?? [], lang, loaderData?.asOfDay)
    .slice(0, 30)
    .map((g) => (lang === "en" ? g.titleEn : g.title));
  return pageMeta({
    lang,
    title: pageTitle(lang),
    description: lang === "en"
      ? `${copy.name} Game Hub unifies freebies, ITAD historical lows, Steam genre rankings, curated picks, TGA winners, and upcoming releases into one searchable catalog.`
      : `${copy.name} 游戏库打通喜加一、ITAD 史低、20 大类型热销榜、必玩推荐、TGA 年度游戏与发售日历，一站检索价格、榜单与站内报道。`,
    path: "/games",
    image: "/og/pages/games.png",
    jsonLd: itemListLd("/games", lang === "en" ? "Game Hub" : "游戏库", titles, lang),
  });
}

function formatPrice(cents: number, currency: string | null | undefined, lang: SiteLang): string {
  const code = currency || (lang === "en" ? "USD" : "CNY");
  try {
    return new Intl.NumberFormat(lang === "zh" ? "zh-CN" : "en-US", { style: "currency", currency: code, maximumFractionDigits: 2 }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${code}`;
  }
}

function formatReviewCount(count: number, lang: SiteLang): string {
  if (lang === "zh") {
    if (count >= 10_000) return `${(count / 10_000).toFixed(count >= 100_000 ? 0 : 1)} 万评`;
    return `${count.toLocaleString("zh-CN")} 评`;
  }
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M reviews`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(count >= 100_000 ? 0 : 1)}k reviews`;
  return `${count.toLocaleString("en-US")} reviews`;
}

function gameFlagsFor(game: GameHubSummary, region: GameHubRegionSummary, asOfDay?: string): string {
  const flags: string[] = [];
  if (region.hasFreebie || region.hasSteamLow) flags.push("deals");
  if (game.inRankings) flags.push("rankings");
  if (game.inPicks) flags.push("picks");
  if (isGameUpcoming(game, asOfDay)) flags.push("releases");
  return flags.join(",");
}

function gameSearchText(game: GameHubSummary): string {
  return normalizeGameSearchText(
    [game.title, game.titleEn, ...game.genres, ...game.genresEn, ...game.platforms].join(" "),
  );
}

function parsePageParam(raw: string | null): number {
  const parsed = Number.parseInt(raw ?? "1", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

function GameCard({ game, index, asOfDay, nowMs }: { game: GameHubSummary; index: number; asOfDay?: string; nowMs: number }) {
  const lang = useLang();
  const region = regionSummaryFor(game, lang);
  const upcoming = isGameUpcoming(game, asOfDay);
  const upcomingFreebie = region.hasFreebie && isUpcomingFreebie(region.freebieStartsAt, nowMs);
  const mainTitle = lang === "en" ? (game.titleEn || game.title) : game.title;
  const subTitle = lang === "zh" && game.titleEn && game.titleEn !== game.title ? game.titleEn : null;
  const genres = lang === "en" ? game.genresEn : game.genres;
  // Left footer slot strictly renders game genres only — never fall back to platforms.
  const genreLine = genres.slice(0, 2).join(" · ");
  const hasPrice = region.finalPrice !== null && region.finalPrice !== undefined;
  const isF2P = Boolean(region.isFree || game.isFree);
  const hasNormalStrike = hasPrice && region.normalPrice !== null && region.normalPrice !== undefined && region.normalPrice > region.finalPrice!;

  const coverBadges: Array<{ key: string; label: string; className: string }> = [];
  if (region.hasFreebie) {
    coverBadges.push({
      key: "free",
      label: upcomingFreebie ? t(lang, "Upcoming Free", "即将免费") : t(lang, "Free", "免费"),
      className: "bg-accent text-accent-contrast shadow-[var(--shadow-card)]",
    });
  }
  if (region.hasSteamLow) {
    coverBadges.push({
      key: "low",
      label: t(lang, "Hist. Low", "史低"),
      className: "bg-hot text-white shadow-[var(--shadow-card)]",
    });
  }
  if (coverBadges.length < 2 && game.inRankings && game.topRank !== null && game.topRank !== undefined) {
    coverBadges.push({
      key: "rank",
      label: `Top #${game.topRank}`,
      className: "num border border-accent/25 bg-surface/90 text-accent backdrop-blur-sm",
    });
  }
  if (coverBadges.length < 2 && upcoming) {
    coverBadges.push({
      key: "upcoming",
      label: t(lang, "Upcoming", "即将发售"),
      className: "border border-line bg-surface/90 text-ink backdrop-blur-sm",
    });
  }

  return (
    <li
      data-game-card=""
      data-game-slug={game.slug}
      data-game-flags={gameFlagsFor(game, region, asOfDay)}
      data-game-genres={(game.genreSlugs ?? []).join(",")}
      data-game-platforms={game.platforms.map((p) => p.toLowerCase()).join(",")}
      data-game-search={gameSearchText(game)}
      className="card flex h-full flex-col overflow-hidden transition-colors hover:border-line-strong"
    >
      <IntentLink to={`/games/${encodeURIComponent(game.slug)}`} className="group flex h-full flex-col">
        <div className="relative overflow-hidden">
          {game.image ? (
            <ContentImage
              image={game.image}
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
              title={game.titleEn || mainTitle}
              label={genres[0] ?? game.releaseWindow ?? null}
              className="w-full rounded-none border-0 border-b border-line-soft"
            />
          )}
          {coverBadges.length > 0 && (
            <div className="pointer-events-none absolute left-2.5 top-2.5 z-10 flex flex-wrap gap-1.5 text-[11px]">
              {coverBadges.slice(0, 2).map((badge) => (
                <span key={badge.key} className={`rounded-full px-2 py-0.5 font-semibold leading-tight ${badge.className}`}>
                  {badge.label}
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-1 flex-col gap-2 p-3.5 sm:p-4">
          <div className="min-w-0">
            <h2 className="line-clamp-2 break-words text-[15.5px] font-semibold leading-snug text-ink group-hover:text-accent group-hover:underline">
              {mainTitle}
            </h2>
            {subTitle && <p className="mt-0.5 truncate text-[12px] text-ink-4">{subTitle}</p>}
          </div>

          {(game.reviewPercent != null || game.inPicks) && (
            <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-ink-3">
              {game.reviewPercent != null && (
                <span className="num">
                  {lang === "en" ? `${game.reviewPercent}% positive` : `${game.reviewPercent}% 好评`}
                  {game.reviewCount != null ? ` · ${formatReviewCount(game.reviewCount, lang)}` : ""}
                </span>
              )}
              {game.inPicks && (
                <span className="rounded-full border border-line bg-bg-sunk px-2 py-0.5 text-[11px] font-medium text-ink-2">
                  {t(lang, "Pick", "推荐")}
                </span>
              )}
            </div>
          )}

          <div className="mt-auto flex items-center justify-between gap-2 border-t border-line-soft pt-2.5 text-[12px]">
            <span data-game-genres-slot="" className="min-w-0 truncate text-ink-4">{genreLine}</span>
            {region.hasFreebie ? (
              <span className="shrink-0 font-semibold text-accent">
                {upcomingFreebie ? t(lang, "Upcoming Free", "即将免费") : t(lang, "Free", "免费")}
              </span>
            ) : hasPrice ? (
              <span className="flex shrink-0 items-baseline gap-1.5">
                {region.discountPercent ? (
                  <span className="num rounded-mark bg-accent px-1.5 py-0.5 text-[10.5px] font-bold leading-none text-accent-contrast">
                    -{region.discountPercent}%
                  </span>
                ) : null}
                <span className="num font-semibold text-ink">{formatPrice(region.finalPrice!, region.currency, lang)}</span>
                {hasNormalStrike && (
                  <span className="num text-[11px] text-ink-4 line-through">{formatPrice(region.normalPrice!, region.currency, lang)}</span>
                )}
              </span>
            ) : isF2P ? (
              <span className="shrink-0 font-medium text-ink-2">{t(lang, "Free to Play", "免费开玩")}</span>
            ) : (game.releaseDate || game.releaseWindow) ? (
              <span className="num shrink-0 text-ink-4">{game.releaseDate ?? game.releaseWindow}</span>
            ) : null}
          </div>
        </div>
      </IntentLink>
    </li>
  );
}

export default function GamesPage() {
  const lang = useLang();
  const data = useLoaderData<typeof loader>();
  const [searchParams, setSearchParams] = useSearchParams();
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [nowMs, setNowMs] = useState(() => (data.asOfTime ? Date.parse(data.asOfTime) : NaN));
  useDocumentTitle(titled(pageTitle(lang), lang));

  const rawFilter = searchParams.get("filter") ?? "all";
  const filter: GameFilter = VALID_FILTERS.has(rawFilter as GameFilter) ? (rawFilter as GameFilter) : "all";
  const rawGenre = searchParams.get("genre") ?? "all";
  const genre = GENRE_RANKINGS.some((g) => g.slug === rawGenre) ? rawGenre : "all";
  const rawPlatform = searchParams.get("platform") ?? "all";
  const platform = VALID_PLATFORMS.has(rawPlatform) ? rawPlatform : "all";
  const rawSort = searchParams.get("sort") ?? "default";
  const sort: GameSortMode = VALID_SORTS.has(rawSort as GameSortMode) ? (rawSort as GameSortMode) : "default";
  const query = searchParams.get("q") ?? "";
  const rawPage = parsePageParam(searchParams.get("page"));

  useEffect(() => {
    setNowMs(Date.now());
  }, [data.asOfTime]);

  useEffect(() => {
    const next = nextFreebieTransitionMs(
      data.games.map((g) => regionSummaryFor(g, lang).freebieStartsAt),
      nowMs,
    );
    if (next === null) return;
    const delay = Math.max(0, next - Date.now());
    if (delay > 2_147_483_647) return;
    const timer = window.setTimeout(() => setNowMs(Math.max(Date.now(), next)), delay + 50);
    return () => window.clearTimeout(timer);
  }, [data.games, lang, nowMs]);

  const sortedGames = useMemo(
    () => sortGamesForDisplay(data.games, lang, data.asOfDay, sort),
    [data.games, lang, data.asOfDay, sort],
  );

  const counts = useMemo(() => {
    let deals = 0;
    let rankings = 0;
    let picks = 0;
    let releases = 0;
    for (const g of data.games) {
      const r = regionSummaryFor(g, lang);
      if (r.hasFreebie || r.hasSteamLow) deals++;
      if (g.inRankings) rankings++;
      if (g.inPicks) picks++;
      if (isGameUpcoming(g, data.asOfDay)) releases++;
    }
    return { all: data.games.length, deals, rankings, picks, releases };
  }, [data.games, lang, data.asOfDay]);

  const filtered = useMemo(
    () => filterGames(sortedGames, { filter, genre, platform, query, lang, asOfDay: data.asOfDay }),
    [sortedGames, filter, genre, platform, query, lang, data.asOfDay],
  );

  const pageData = useMemo(() => paginateItems(filtered, rawPage, PAGE_SIZE), [filtered, rawPage]);
  const hasActiveFilters = filter !== "all" || genre !== "all" || platform !== "all" || sort !== "default" || query.trim() !== "";

  const updateParams = (patch: Partial<{ filter: GameFilter; genre: string; platform: string; sort: GameSortMode; q: string; page: number }>, replace = true) => {
    const next = new URLSearchParams(searchParams);
    if ("filter" in patch) {
      if (!patch.filter || patch.filter === "all") next.delete("filter");
      else next.set("filter", patch.filter);
    }
    if ("genre" in patch) {
      if (!patch.genre || patch.genre === "all") next.delete("genre");
      else next.set("genre", patch.genre);
    }
    if ("platform" in patch) {
      if (!patch.platform || patch.platform === "all") next.delete("platform");
      else next.set("platform", patch.platform);
    }
    if ("sort" in patch) {
      if (!patch.sort || patch.sort === "default") next.delete("sort");
      else next.set("sort", patch.sort);
    }
    if ("q" in patch) {
      const val = (patch.q ?? "").trim();
      if (!val) next.delete("q");
      else next.set("q", patch.q!);
    }
    if ("page" in patch) {
      if (!patch.page || patch.page <= 1) next.delete("page");
      else next.set("page", String(patch.page));
    } else {
      next.delete("page");
    }
    setSearchParams(next, { replace, preventScrollReset: true });
  };

  const resetFilters = () => {
    const next = new URLSearchParams(searchParams);
    for (const key of ["filter", "genre", "platform", "sort", "q", "page"]) next.delete(key);
    setSearchParams(next, { replace: true, preventScrollReset: true });
  };

  const handlePageChange = (nextPage: number) => {
    updateParams({ page: nextPage }, false);
    toolbarRef.current?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
  };

  const summaryText = pageData.total > 0
    ? t(lang, `${pageData.total} titles · Page ${pageData.page}/${pageData.totalPages}`, `共 ${pageData.total} 款 · 第 ${pageData.page} / ${pageData.totalPages} 页`)
    : t(lang, "0 titles", "共 0 款");

  return (
    <div data-games-hub="" className="pb-12">
      <PhoneBar
        large
        back={{ to: "/more", label: t(lang, "More", "我的") }}
        title={t(lang, "Games", "游戏库")}
        sub={t(lang, `${data.total} unified game hubs`, `共聚合 ${data.total} 款游戏详情页`)}
      />

      <div className="hidden items-end justify-between gap-4 lg:flex">
        <div>
          <h1 className="text-[24px] font-semibold leading-[1.3] text-ink">{t(lang, "Game Hub", "游戏库")}</h1>
          <p className="mt-1 text-[13px] text-ink-3">
            {t(lang, "Unified profiles linking prices, ITAD historical lows, Steam genre rankings, curated picks, upcoming releases, and site news.", "一站聚合每款游戏的当前价格、ITAD 史低、类型热销排名、推荐评测、发售信息与站内报道。")}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          {data.updatedAt && (
            <span className="text-[12px] text-ink-4">
              {t(lang, `Updated ${fullDateTime(data.updatedAt, lang)}`, `更新于 ${fullDateTime(data.updatedAt, lang)}`)}
            </span>
          )}
          <IntentLink
            to="/releases"
            className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 py-1.5 text-[12.5px] font-medium text-ink-2 transition-colors hover:border-line-strong hover:text-accent"
          >
            <IconCalendar size={14} />
            {t(lang, "Release Calendar", "发售日历")}
          </IntentLink>
        </div>
      </div>

      <div ref={toolbarRef} className="mt-3 scroll-mt-4 space-y-2.5 lg:mt-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div data-games-filters="">
            <PillTabs
              layoutId="games-filter"
              size="sm"
              wrap
              label={t(lang, "Game hub filters", "游戏库筛选")}
              active={filter}
              onSelect={(key) => updateParams({ filter: key as GameFilter })}
              items={[
                { key: "all", label: t(lang, `All (${counts.all})`, `全部 (${counts.all})`) },
                { key: "deals", label: t(lang, `Free & Lows (${counts.deals})`, `喜加一·史低 (${counts.deals})`) },
                { key: "rankings", label: t(lang, `Top Ranked (${counts.rankings})`, `热销上榜 (${counts.rankings})`) },
                { key: "picks", label: t(lang, `Picks (${counts.picks})`, `编辑推荐 (${counts.picks})`) },
                { key: "releases", label: t(lang, `Upcoming (${counts.releases})`, `即将发售 (${counts.releases})`) },
              ]}
            />
          </div>
          <label className="relative block w-full lg:w-72">
            <IconSearch size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-4" />
            <input
              type="search"
              data-games-search=""
              value={query}
              onChange={(e) => updateParams({ q: e.target.value })}
              placeholder={t(lang, "Filter titles, genres, platforms…", "搜索游戏名、类型或平台…")}
              className="h-9 w-full rounded-full border border-line bg-surface pl-9 pr-3.5 text-[13px] text-ink placeholder:text-ink-4 focus:border-accent focus:outline-none"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Select
            data-games-genre=""
            aria-label={t(lang, "Genre filter", "游戏类型筛选")}
            value={genre}
            onChange={(e) => updateParams({ genre: e.target.value })}
          >
            <option value="all">{t(lang, "All Genres", "全部类型")}</option>
            {GENRE_RANKINGS.map((g) => (
              <option key={g.slug} value={g.slug}>{t(lang, g.labelEn, g.label)}</option>
            ))}
          </Select>

          <Select
            data-games-platform=""
            aria-label={t(lang, "Platform filter", "平台筛选")}
            value={platform}
            onChange={(e) => updateParams({ platform: e.target.value })}
          >
            <option value="all">{t(lang, "All Platforms", "全部平台")}</option>
            <option value="PC">PC</option>
            <option value="PlayStation">PlayStation</option>
            <option value="Switch">Switch</option>
            <option value="Xbox">Xbox</option>
          </Select>

          <Select
            data-games-sort=""
            aria-label={t(lang, "Sort order", "排序方式")}
            value={sort}
            onChange={(e) => updateParams({ sort: e.target.value as GameSortMode })}
          >
            <option value="default">{t(lang, "Recommended", "综合排序")}</option>
            <option value="discount">{t(lang, "Biggest Discount", "折扣最大")}</option>
            <option value="price_asc">{t(lang, "Price: Low to High", "价格最低")}</option>
            <option value="rating">{t(lang, "Highest Rated", "好评最高")}</option>
            <option value="upcoming">{t(lang, "Release Date", "即将发售")}</option>
          </Select>

          <div className="ml-auto flex flex-wrap items-center gap-2.5">
            <span data-games-summary="" className="num text-[12px] text-ink-4">
              {summaryText}
            </span>
            {hasActiveFilters && (
              <button
                type="button"
                data-games-reset=""
                onClick={resetFilters}
                className="inline-flex min-h-8 items-center rounded-full border border-line bg-surface px-3 text-[12px] font-medium text-ink-2 transition-colors hover:border-accent hover:text-accent"
              >
                {t(lang, "Reset", "重置")}
              </button>
            )}
          </div>
        </div>
      </div>

      <div data-games-empty="" hidden={pageData.total > 0} className="card mt-5">
        <EmptyState title={t(lang, "No matching games", "没有匹配的游戏")}>
          {t(lang, "Try a different keyword or reset the filters back to All.", "请尝试更换搜索词或点击“重置”恢复全部游戏。")}
        </EmptyState>
      </div>
      <ul
        data-games-list=""
        hidden={pageData.total === 0}
        className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
      >
        {pageData.items.map((game, index) => (
          <GameCard key={game.slug} game={game} index={index} asOfDay={data.asOfDay} nowMs={nowMs} />
        ))}
      </ul>

      <Pagination
        page={pageData.page}
        totalPages={pageData.totalPages}
        total={pageData.total}
        onPageChange={handlePageChange}
        dataAttr="data-games-pagination"
      />
    </div>
  );
}
