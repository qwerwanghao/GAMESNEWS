// 游戏库索引页：聚合喜加一/史低、热销榜、编辑推荐与发售日历中的全部游戏，支持即时检索与状态筛选。
import { useEffect, useMemo, useState } from "react";
import { useLoaderData, type LoaderFunctionArgs, type MetaArgs } from "react-router";
import type { SiteLang } from "@gamesnews/contracts/locale";
import type { GameHubRegionSummary, GameHubSummary, GamesIndexResponse } from "../../contracts.ts";
import { isGameUpcoming, isUpcomingFreebie, nextFreebieTransitionMs, normalizeGameSearchText, regionSummaryFor, sortGamesForDisplay } from "../../games-sort.ts";
import { siteCopy } from "@gamesnews/site";
import { apiGet, cachedPage } from "@gamesnews/web/lib/api.server.ts";
import { metaLang, t, useDocumentTitle, useLang } from "@gamesnews/web/lib/i18n.tsx";
import { pageReuse } from "@gamesnews/web/lib/page-reuse.ts";
import { fullDateTime } from "@gamesnews/web/lib/format.ts";
import { itemListLd, pageMeta, titled } from "@gamesnews/web/lib/seo.ts";
import { PhoneBar } from "@gamesnews/web/components/shell/PhoneBar.tsx";
import { IntentLink } from "@gamesnews/web/components/ui/IntentLink.tsx";
import { PillTabs } from "@gamesnews/web/components/ui/Tabs.tsx";
import { ContentImage } from "@gamesnews/web/components/ui/ContentImage.tsx";
import { EmptyState } from "@gamesnews/web/components/ui/Page.tsx";
import { IconCalendar, IconSearch } from "@gamesnews/web/components/icons.tsx";
import { GameCoverPlaceholder } from "../GameCoverPlaceholder.tsx";
import type { Screen } from "@gamesnews/web/components/shell/screens.ts";

export const handle: Screen = { home: "me", name: "游戏库", nameEn: "Games" };
export { pageHeaders as headers } from "@gamesnews/web/lib/api.server.ts";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

type GameFilter = "all" | "deals" | "rankings" | "picks" | "releases";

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

function GameCard({ game, index, asOfDay, nowMs }: { game: GameHubSummary; index: number; asOfDay?: string; nowMs: number }) {
  const lang = useLang();
  const region = regionSummaryFor(game, lang);
  const upcoming = isGameUpcoming(game, asOfDay);
  const upcomingFreebie = region.hasFreebie && isUpcomingFreebie(region.freebieStartsAt, nowMs);
  const mainTitle = lang === "en" ? (game.titleEn || game.title) : game.title;
  const subTitle = lang === "zh" && game.titleEn && game.titleEn !== game.title ? game.titleEn : null;
  const genres = lang === "en" ? game.genresEn : game.genres;
  const metaLeft = genres.length ? genres.slice(0, 2).join(" · ") : (game.platforms.slice(0, 3).join(" / ") || (game.releaseDate ?? game.releaseWindow ?? ""));
  const hasPrice = region.finalPrice !== null && region.finalPrice !== undefined;
  const hasRight = hasPrice || Boolean(game.releaseDate || game.releaseWindow);
  const hasFooter = Boolean(metaLeft || hasRight);

  return (
    <li
      data-game-card=""
      data-game-flags={gameFlagsFor(game, region, asOfDay)}
      data-game-search={gameSearchText(game)}
      className="card overflow-hidden transition-colors hover:border-line-strong"
    >
      <IntentLink to={`/games/${encodeURIComponent(game.slug)}`} className="group flex h-full flex-col gap-2.5 p-3.5 sm:p-4">
        <div className="flex items-start gap-3">
          {game.image ? (
            <ContentImage
              image={game.image}
              alt={mainTitle}
              linked={false}
              priority={index === 0}
              eager={index > 0 && index < 4}
              maxWidth={480}
              className="w-24 shrink-0 sm:w-28"
              sizes="112px"
            />
          ) : (
            <GameCoverPlaceholder
              title={game.titleEn || mainTitle}
              label={game.platforms[0] ?? game.releaseWindow ?? null}
              className="w-24 sm:w-28"
            />
          )}
          <div className="min-w-0 flex-1">
            <h2 className="line-clamp-2 break-words text-[15px] font-semibold leading-snug text-ink group-hover:text-accent group-hover:underline">
              {mainTitle}
            </h2>
            {subTitle && <p className="mt-0.5 truncate text-[11.5px] text-ink-4">{subTitle}</p>}
            <div className="mt-1.5 flex flex-wrap gap-1 text-[11px]">
              {region.hasFreebie && (
                <span className="rounded-full bg-accent px-2 py-0.5 font-semibold text-accent-contrast">
                  {upcomingFreebie ? t(lang, "Upcoming Free", "即将免费") : t(lang, "Free", "免费")}
                </span>
              )}
              {region.hasSteamLow && (
                <span className="rounded-full bg-hot/10 px-2 py-0.5 font-semibold text-hot">
                  {t(lang, "Hist. Low", "史低")}
                </span>
              )}
              {game.inRankings && game.topRank !== null && game.topRank !== undefined && (
                <span className="num rounded-full border border-accent/25 bg-accent-soft px-2 py-0.5 font-medium text-accent">
                  Top #{game.topRank}
                </span>
              )}
              {game.inPicks && (
                <span className="rounded-full border border-line bg-bg-sunk px-2 py-0.5 font-medium text-ink-2">
                  {t(lang, "Pick", "推荐")}
                </span>
              )}
              {upcoming && (
                <span className="rounded-full border border-line bg-bg-sunk px-2 py-0.5 font-medium text-ink-3">
                  {t(lang, "Upcoming", "即将发售")}
                </span>
              )}
            </div>
          </div>
        </div>

        {hasFooter && (
          <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-2 text-[12px] text-ink-4">
            <span className="truncate">{metaLeft}</span>
            {hasPrice ? (
              <span className="flex shrink-0 items-baseline gap-1.5">
                {region.discountPercent ? (
                  <span className="num rounded-mark bg-accent px-1.5 py-0.5 text-[10.5px] font-bold leading-none text-accent-contrast">
                    -{region.discountPercent}%
                  </span>
                ) : null}
                <span className="num font-semibold text-ink">{formatPrice(region.finalPrice!, region.currency, lang)}</span>
              </span>
            ) : (game.releaseDate || game.releaseWindow) ? (
              <span className="num shrink-0">{game.releaseDate ?? game.releaseWindow}</span>
            ) : null}
          </div>
        )}
      </IntentLink>
    </li>
  );
}

export default function GamesPage() {
  const lang = useLang();
  const data = useLoaderData<typeof loader>();
  const [filter, setFilter] = useState<GameFilter>("all");
  const [query, setQuery] = useState("");
  const [nowMs, setNowMs] = useState(() => (data.asOfTime ? Date.parse(data.asOfTime) : NaN));
  useDocumentTitle(titled(pageTitle(lang), lang));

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
    () => sortGamesForDisplay(data.games, lang, data.asOfDay),
    [data.games, lang, data.asOfDay],
  );

  const counts = useMemo(() => {
    let deals = 0;
    let rankings = 0;
    let picks = 0;
    let releases = 0;
    for (const g of sortedGames) {
      const r = regionSummaryFor(g, lang);
      if (r.hasFreebie || r.hasSteamLow) deals++;
      if (g.inRankings) rankings++;
      if (g.inPicks) picks++;
      if (isGameUpcoming(g, data.asOfDay)) releases++;
    }
    return { all: sortedGames.length, deals, rankings, picks, releases };
  }, [sortedGames, lang, data.asOfDay]);

  const filtered = useMemo(() => {
    const q = normalizeGameSearchText(query.trim());
    const qWords = q ? q.split(/\s+/).filter(Boolean) : [];
    return sortedGames.filter((game) => {
      const r = regionSummaryFor(game, lang);
      if (filter === "deals" && !r.hasFreebie && !r.hasSteamLow) return false;
      if (filter === "rankings" && !game.inRankings) return false;
      if (filter === "picks" && !game.inPicks) return false;
      if (filter === "releases" && !isGameUpcoming(game, data.asOfDay)) return false;
      if (!qWords.length) return true;
      const haystack = gameSearchText(game);
      return qWords.every((w) => haystack.includes(w));
    });
  }, [sortedGames, filter, query, lang, data.asOfDay]);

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

      <div className="mt-3 flex flex-col gap-3 lg:mt-4 lg:flex-row lg:items-center lg:justify-between">
        <div data-games-filters="">
          <PillTabs
            layoutId="games-filter"
            size="sm"
            wrap
            label={t(lang, "Game hub filters", "游戏库筛选")}
            active={filter}
            onSelect={(key) => setFilter(key as GameFilter)}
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
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t(lang, "Filter titles, genres, platforms…", "搜索游戏名、类型或平台…")}
            className="h-9 w-full rounded-full border border-line bg-surface pl-9 pr-3.5 text-[13px] text-ink placeholder:text-ink-4 focus:border-accent focus:outline-none"
          />
        </label>
      </div>

      <div data-games-empty="" hidden={filtered.length > 0} className="card mt-5">
        <EmptyState title={t(lang, "No matching games", "没有匹配的游戏")}>
          {t(lang, "Try a different keyword or switch the filter tab back to All.", "请尝试更换搜索词或切换回“全部”筛选。")}
        </EmptyState>
      </div>
      <ul
        data-games-list=""
        hidden={filtered.length === 0}
        className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 lg:gap-4"
      >
        {filtered.map((game, index) => (
          <GameCard key={game.slug} game={game} index={index} asOfDay={data.asOfDay} nowMs={nowMs} />
        ))}
      </ul>
    </div>
  );
}
