// 游戏详情聚合页（/games/:slug）：串联基础信息、价格/史低趋势、榜单与评测、站内报道以及相关游戏推荐。
import { useEffect, useState } from "react";
import { Link, useLoaderData, type LoaderFunctionArgs, type MetaArgs } from "react-router";
import { isChineseSource, type SiteLang } from "@gamesnews/contracts/locale";
import { beijingDate } from "@gamesnews/contracts/time";
import type { GameDetailResponse, GameHubDetail, GameHubPricePoint, GameHubRegionDetail, GameHubSummary } from "../../contracts.ts";
import { compatibleStoreUrl, isUpcomingFreebie, nextFreebieTransitionMs, resolveGenreSlug } from "../../games-sort.ts";
import { siteCopy } from "@gamesnews/site";
import { cachedPage, loadOr404 } from "@gamesnews/web/lib/api.server.ts";
import { metaLang, t, useDocumentTitle, useLang } from "@gamesnews/web/lib/i18n.tsx";
import { describePriceTrend, formatHubPrice } from "../game-display.ts";
import { gameNewsHref } from "../game-links.ts";
import { pageReuse } from "@gamesnews/web/lib/page-reuse.ts";
import { breadcrumbLd, pageMeta, siteUrl, titled } from "@gamesnews/web/lib/seo.ts";
import { PhoneBar } from "@gamesnews/web/components/shell/PhoneBar.tsx";
import { IntentLink } from "@gamesnews/web/components/ui/IntentLink.tsx";
import { ContentImage } from "@gamesnews/web/components/ui/ContentImage.tsx";
import { EmptyState } from "@gamesnews/web/components/ui/Page.tsx";
import { IconChart, IconChevronRight, IconExternal, IconGift, IconSearch } from "@gamesnews/web/components/icons.tsx";
import { GameCoverPlaceholder } from "../GameCoverPlaceholder.tsx";
import type { Screen } from "@gamesnews/web/components/shell/screens.ts";

export const handle: Screen = { home: "me", name: "游戏详情", nameEn: "Game Detail" };
export { pageHeaders as headers } from "@gamesnews/web/lib/api.server.ts";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

const HAN_RE = /\p{Script=Han}/u;

export async function loader({ params, request }: LoaderFunctionArgs) {
  const slug = params.slug ?? "";
  const data = await loadOr404<GameDetailResponse>(`/api/site/games/${encodeURIComponent(slug)}`, { signal: request.signal });
  return cachedPage(300, data);
}

function displayTitle(game: Pick<GameHubDetail, "title" | "titleEn">, lang: SiteLang): string {
  return lang === "en" ? (game.titleEn || game.title) : game.title;
}

function displayDescription(game: Pick<GameHubDetail, "shortDescription" | "shortDescriptionEn">, lang: SiteLang): string | null {
  if (lang === "en") return game.shortDescriptionEn || game.shortDescription || null;
  // On ZH strictly require Han characters — never leak English-only description into ZH detail page.
  return game.shortDescription && HAN_RE.test(game.shortDescription) ? game.shortDescription : null;
}

function bestLdImageUrl(image: GameHubDetail["image"], base: string): string | null {
  let bestUrl: string | null = null;
  let bestWidth = -1;
  if (image?.srcSet) {
    for (const part of image.srcSet.split(",")) {
      const match = /^(\S+)\s+(\d+)w$/.exec(part.trim());
      if (!match) continue;
      const width = Number(match[2]);
      if (Number.isFinite(width) && width <= 1200 && width > bestWidth) {
        bestWidth = width;
        bestUrl = match[1]!;
      }
    }
  }
  const raw = bestUrl || image?.url?.trim() || null;
  if (!raw) return null;
  if (/^https?:\/\//i.test(raw)) return raw;
  return `${base}${raw.startsWith("/") ? raw : `/${raw}`}`;
}

export function meta({ loaderData, matches, location }: MetaArgs & { loaderData?: Awaited<ReturnType<typeof loader>>["data"] }) {
  const lang = metaLang(matches, location);
  const game = loaderData?.game;
  if (!game) {
    return pageMeta({ lang, title: lang === "en" ? "Game Not Found" : "未找到游戏", path: "/games", noindex: true });
  }
  const title = displayTitle(game, lang);
  const sub = lang === "zh" && game.titleEn && game.titleEn !== game.title ? ` (${game.titleEn})` : "";
  const desc = displayDescription(game, lang)
    || (lang === "en"
      ? `${title}: price history, Steam genre rankings, critic reviews, release details, and related ${siteCopy(lang).name} coverage.`
      : `${title}${sub} 的价格史低、Steam 类型排名、权威媒体评测、发售信息与站内相关动态汇总。`);
  const base = siteUrl();
  const ldImage = bestLdImageUrl(game.image, base);
  const gameLd: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "VideoGame",
    name: title,
    ...(game.titleEn && game.titleEn !== title ? { alternateName: game.titleEn } : {}),
    url: `${base}/games/${game.slug}`,
    description: desc,
    ...(game.platforms.length ? { gamePlatform: game.platforms } : {}),
    ...(game.genresEn.length || game.genres.length ? { genre: lang === "en" ? game.genresEn : game.genres } : {}),
    ...(game.developers.length ? { author: game.developers.map((name) => ({ "@type": "Organization", name })) } : {}),
    ...(game.publishers.length ? { publisher: game.publishers.map((name) => ({ "@type": "Organization", name })) } : {}),
    ...(game.releaseDate ? { datePublished: game.releaseDate } : {}),
    ...(ldImage ? { image: ldImage } : {}),
  };
  return pageMeta({
    lang,
    title: `${title}${sub}`,
    description: desc,
    path: `/games/${game.slug}`,
    image: "/og/pages/games.png",
    jsonLd: [
      breadcrumbLd([
        { name: lang === "en" ? "Game Hub" : "游戏库", path: "/games" },
        { name: title, path: `/games/${game.slug}` },
      ]),
      gameLd,
    ],
  });
}

function formatPrice(cents: number, currency: string | null | undefined, lang: SiteLang): string {
  const code = currency || (lang === "en" ? "USD" : "CNY");
  return formatHubPrice(cents, code, lang);
}

function regionDetailFor(game: GameHubDetail, lang: SiteLang): GameHubRegionDetail {
  const region = game.regions?.[lang];
  if (region) return region;
  const expected = lang === "zh" ? "CNY" : "USD";
  const matchOffer = (currency: string | null | undefined) => Boolean(currency) && currency!.toUpperCase() === expected;
  const freebie = game.freebie && matchOffer(game.freebie.currency) ? game.freebie : null;
  const steamLow = game.steamLow && matchOffer(game.steamLow.currency) ? game.steamLow : null;
  const steamWatch = game.steamWatch && matchOffer(game.steamWatch.currency) ? game.steamWatch : null;
  const matchPrice = matchOffer(game.currency);
  return {
    hasFreebie: Boolean(freebie),
    hasSteamLow: Boolean(steamLow),
    discountPercent: matchPrice ? (game.discountPercent ?? null) : null,
    finalPrice: matchPrice ? (game.finalPrice ?? null) : null,
    normalPrice: matchPrice ? (game.normalPrice ?? null) : null,
    currency: matchPrice ? (game.currency ?? null) : null,
    isFree: game.isFree,
    storeUrl: compatibleStoreUrl(freebie?.url ?? steamLow?.url ?? steamWatch?.url ?? (matchPrice ? game.storeUrl : null), lang),
    freebie,
    steamLow,
    steamWatch,
    priceHistory: matchPrice ? game.priceHistory : [],
    priceHistoryCurrency: matchPrice ? (game.priceHistoryCurrency ?? null) : null,
  };
}

function PriceTrendChart({ points, currency, lang }: { points: GameHubPricePoint[]; currency: string | null | undefined; lang: SiteLang }) {
  const summary = describePriceTrend(points, currency, lang);
  if (summary.mode === "hidden") return null;

  if (summary.mode === "flat" || summary.mode === "two-point") {
    return (
      <div className="mt-4 border-t border-line-soft pt-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line-soft bg-bg-sunk/50 px-3 py-2 text-[12px] text-ink-3">
          <span className="num">{summary.label}</span>
          <span className="text-ink-4">{summary.message}</span>
        </div>
      </div>
    );
  }

  const { minP, maxP } = summary;
  const first = points[0]!;
  const last = points[points.length - 1]!;

  const width = 520;
  const height = 148;
  const padX = 28;
  const padY = 20;
  const span = Math.max(maxP - minP, 100);
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;

  const coords = points.map((p, idx) => {
    const x = padX + (idx / Math.max(points.length - 1, 1)) * innerW;
    const y = padY + (1 - (p.price - minP) / span) * innerH;
    return { ...p, x, y };
  });
  const polyline = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");

  return (
    <div className="mt-4 border-t border-line-soft pt-3.5">
      <div className="mb-2 flex items-baseline justify-between gap-2 text-[12px] text-ink-4">
        <span className="font-medium text-ink-3">{t(lang, "Recorded Price Trend", "已记录价格变化")}</span>
        <span className="num">
          {t(lang, "Range", "区间")} {formatPrice(minP, currency, lang)} – {formatPrice(maxP, currency, lang)}
        </span>
      </div>
      <div className="rounded-control border border-line-soft bg-bg-sunk/50 p-2">
        <svg viewBox={`0 0 ${width} ${height}`} className="h-32 w-full" role="img" aria-label={t(lang, "Recorded price trend chart", "已记录价格变化折线图")}>
          <line x1={padX} y1={padY} x2={width - padX} y2={padY} stroke="currentColor" strokeOpacity="0.1" strokeDasharray="4 4" />
          <line x1={padX} y1={height - padY} x2={width - padX} y2={height - padY} stroke="currentColor" strokeOpacity="0.1" />
          <polyline fill="none" stroke="var(--color-accent)" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" points={polyline} />
          {coords.map((c) => (
            <g key={`${c.at}-${c.price}`}>
              <circle cx={c.x} cy={c.y} r="4" fill="var(--color-accent)" />
              <title>{`${beijingDate(c.at)}: ${formatPrice(c.price, currency, lang)}${c.discountPercent > 0 ? ` (-${c.discountPercent}%)` : ""}`}</title>
            </g>
          ))}
        </svg>
        <div className="mt-1 flex items-center justify-between px-2 text-[11px] text-ink-4 num">
          <span>{beijingDate(first.at)} · {formatPrice(first.price, currency, lang)}</span>
          <span>{beijingDate(last.at)} · {formatPrice(last.price, currency, lang)}</span>
        </div>
      </div>
    </div>
  );
}

function RelatedCard({ game }: { game: GameHubSummary }) {
  const lang = useLang();
  const title = displayTitle(game, lang);
  const genreLine = (lang === "en" ? game.genresEn : game.genres).slice(0, 2).join(" · ");
  return (
    <li className="card overflow-hidden transition-colors hover:border-line-strong">
      <IntentLink to={`/games/${encodeURIComponent(game.slug)}`} className="group flex items-center gap-3 p-3">
        {game.image ? (
          <ContentImage image={game.image} alt={title} linked={false} maxWidth={480} className="w-24 shrink-0" sizes="96px" />
        ) : (
          <GameCoverPlaceholder title={game.titleEn || title} size="sm" className="w-24" />
        )}
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 text-[13.5px] font-semibold leading-snug text-ink group-hover:text-accent group-hover:underline">{title}</p>
          <p className="mt-0.5 truncate text-[11.5px] text-ink-4">{genreLine}</p>
        </div>
      </IntentLink>
    </li>
  );
}

export default function GameDetailPage() {
  const lang = useLang();
  const data = useLoaderData<typeof loader>();
  const { game } = data;
  const region = regionDetailFor(game, lang);
  const title = displayTitle(game, lang);
  const subTitle = lang === "zh" && game.titleEn && game.titleEn !== game.title ? game.titleEn : null;
  const description = displayDescription(game, lang);
  const genres = lang === "en" ? game.genresEn : game.genres;
  const newsHref = gameNewsHref(game.searchQuery || title);
  useDocumentTitle(titled(title, lang));

  const freebieStartsAt = region.freebie?.startsAt ?? null;
  const freebieEndsAt = region.freebie?.endsAt ?? null;
  const [nowMs, setNowMs] = useState(() => (data.asOfTime ? Date.parse(data.asOfTime) : NaN));
  useEffect(() => {
    setNowMs(Date.now());
  }, [data.asOfTime]);
  useEffect(() => {
    const next = nextFreebieTransitionMs([freebieStartsAt, freebieEndsAt], nowMs);
    if (next === null) return;
    const delay = Math.max(0, next - Date.now());
    if (delay > 2_147_483_647) return;
    const timer = window.setTimeout(() => setNowMs(Math.max(Date.now(), next)), delay + 50);
    return () => window.clearTimeout(timer);
  }, [freebieStartsAt, freebieEndsAt, nowMs]);

  const isExpiredFreebie = Boolean(
    freebieEndsAt && Number.isFinite(Date.parse(freebieEndsAt)) && Date.parse(freebieEndsAt) <= nowMs,
  );
  const activeFreebie = region.freebie && !isExpiredFreebie ? region.freebie : null;
  const showFreebieBadge = region.hasFreebie && !isExpiredFreebie;
  const effectiveCurrency = region.steamLow?.currency ?? region.steamWatch?.currency ?? region.currency ?? region.priceHistoryCurrency ?? null;
  const isF2P = Boolean(region.isFree || game.isFree);
  const hasListingPrice = Boolean(isF2P || (region.finalPrice !== null && region.finalPrice !== undefined));
  // Legacy payloads without regions and without currency cannot be formatted safely unless F2P; hide otherwise.
  const hasPricePanel = (Boolean(game.regions) || game.currency != null || isF2P)
    && Boolean(activeFreebie || region.steamLow || region.steamWatch || hasListingPrice || (region.priceHistory.length >= 2 && effectiveCurrency));
  const hasRankOrPicks = game.rankings.length > 0 || game.picks.length > 0;
  const primaryStoreUrl = compatibleStoreUrl(
    region.storeUrl ?? activeFreebie?.url ?? region.steamLow?.url ?? region.steamWatch?.url ?? game.storeUrl,
    lang,
  );
  const upcomingFreebie = Boolean(activeFreebie && isUpcomingFreebie(freebieStartsAt, nowMs));
  const reviewBadge = game.reviewPercent != null
    ? lang === "en"
      ? game.reviewCount != null
        ? `${game.reviewPercent}% Positive · ${game.reviewCount.toLocaleString("en-US")} reviews`
        : `${game.reviewPercent}% Positive`
      : game.reviewCount != null
        ? `${game.reviewPercent}% 好评 · ${game.reviewCount.toLocaleString("zh-CN")} 条评测`
        : `${game.reviewPercent}% 好评`
    : null;

  return (
    <div className="pb-14">
      <PhoneBar back={{ to: "/games", label: t(lang, "Games", "游戏库") }} title={title} />

      <nav aria-label={t(lang, "Breadcrumb", "面包屑")} className="mb-3 hidden items-center gap-1.5 text-[12.5px] text-ink-4 lg:flex">
        <IntentLink to="/games" className="hover:text-accent">{t(lang, "Game Hub", "游戏库")}</IntentLink>
        <IconChevronRight size={12} />
        <span className="truncate text-ink-2">{title}</span>
      </nav>

      {/* 1. Hero & Basic Info */}
      <section className="card p-4 sm:p-6">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
          {game.image ? (
            <ContentImage
              image={game.image}
              alt={title}
              priority
              nativeRatio
              maxWidth={1200}
              className="w-full shrink-0 sm:w-64 lg:w-80"
              sizes="(min-width: 1024px) 320px, (min-width: 640px) 256px, calc(100vw - 64px)"
            />
          ) : (
            <GameCoverPlaceholder
              title={game.titleEn || title}
              label={genres[0] ?? game.releaseWindow ?? null}
              size="lg"
              className="w-full sm:w-64 lg:w-80"
            />
          )}

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
              {showFreebieBadge && (
                <span className="rounded-full bg-accent px-2.5 py-0.5 font-semibold text-accent-contrast">
                  {upcomingFreebie ? t(lang, "Upcoming Free", "即将免费") : t(lang, "Free to Keep", "限时免费")}
                </span>
              )}
              {region.hasSteamLow && (
                <span className="rounded-full bg-hot/10 px-2.5 py-0.5 font-semibold text-hot">
                  {t(lang, "Historical Low", "当前史低")}
                </span>
              )}
              {game.comingSoon && (
                <span className="rounded-full border border-accent/25 bg-accent-soft px-2.5 py-0.5 font-medium text-accent">
                  {t(lang, "Upcoming", "即将发售")}
                </span>
              )}
              {game.topRank !== null && game.topRank !== undefined && (
                <span className="num rounded-full border border-line bg-bg-sunk px-2.5 py-0.5 font-medium text-ink-2">
                  {t(lang, `Steam Top #${game.topRank}`, `热销第 ${game.topRank} 名`)}
                </span>
              )}
              {reviewBadge && (
                <span data-game-review-badge="" className="num rounded-full border border-line bg-bg-sunk px-2.5 py-0.5 font-medium text-ink-2">
                  {reviewBadge}
                </span>
              )}
            </div>

            <h1 data-page-title="" className="mt-2 break-words text-[24px] font-bold leading-[1.25] text-ink sm:text-[28px]">
              {title}
            </h1>
            {subTitle && <p className="mt-1 text-[14px] font-medium text-ink-4">{subTitle}</p>}

            {description && (
              <p className="mt-3 max-w-[56ch] text-[14px] leading-relaxed text-ink-2">{description}</p>
            )}

            <dl className="mt-4 grid grid-cols-1 gap-2.5 text-[12.5px] sm:grid-cols-2">
              {(game.releaseDate || game.releaseWindow) && (
                <div className="flex gap-2">
                  <dt className="shrink-0 text-ink-4">{t(lang, "Release", "发售日期")}</dt>
                  <dd className="num font-medium text-ink-2">{game.releaseDate ?? game.releaseWindow}</dd>
                </div>
              )}
              <div className="flex gap-2" data-game-platforms-row="">
                <dt className="shrink-0 text-ink-4">{t(lang, "Platforms", "平台")}</dt>
                <dd className={game.platforms.length > 0 ? "font-medium text-ink-2" : "text-ink-4"}>
                  {game.platforms.length > 0 ? game.platforms.join(" / ") : t(lang, "TBD", "待补充")}
                </dd>
              </div>
              <div className="flex items-start gap-2 sm:col-span-2" data-game-genres-row="">
                <dt className="shrink-0 pt-0.5 text-ink-4">{t(lang, "Genres", "游戏类型")}</dt>
                <dd className="flex min-w-0 flex-wrap items-center gap-1.5">
                  {genres.length > 0 ? (
                    genres.map((g, idx) => {
                      const slug = resolveGenreSlug(g, idx, game);
                      if (slug) {
                        return (
                          <IntentLink
                            key={`${slug}-${g}`}
                            to={`/games?genre=${encodeURIComponent(slug)}`}
                            className="inline-flex items-center rounded-mark border border-line-soft bg-bg-sunk/70 px-2 py-0.5 text-[11.5px] font-medium text-ink-2 transition-colors hover:border-accent hover:text-accent"
                          >
                            {g}
                          </IntentLink>
                        );
                      }
                      return (
                        <span key={g} className="inline-flex items-center rounded-mark border border-line-soft bg-bg-sunk/70 px-2 py-0.5 text-[11.5px] text-ink-3">
                          {g}
                        </span>
                      );
                    })
                  ) : (
                    <span className="text-ink-4">{t(lang, "TBD", "待补充")}</span>
                  )}
                </dd>
              </div>
              {game.developers.length > 0 && (
                <div className="flex gap-2">
                  <dt className="shrink-0 text-ink-4">{t(lang, "Developer", "开发商")}</dt>
                  <dd className="font-medium text-ink-2">{game.developers.join(", ")}</dd>
                </div>
              )}
              {game.publishers.length > 0 && (
                <div className="flex gap-2">
                  <dt className="shrink-0 text-ink-4">{t(lang, "Publisher", "发行商")}</dt>
                  <dd className="font-medium text-ink-2">{game.publishers.join(", ")}</dd>
                </div>
              )}
            </dl>

            <div className="mt-5 flex flex-wrap items-center gap-2.5">
              {primaryStoreUrl && (
                <a
                  href={primaryStoreUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-accent px-4 text-[13px] font-semibold text-white hover:opacity-90"
                >
                  {t(lang, "Open Store Page", "前往商店页面")}
                  <IconExternal size={13} />
                </a>
              )}
              <Link
                to={newsHref}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-line px-4 text-[13px] font-medium text-ink-2 hover:border-accent hover:text-accent"
              >
                <IconSearch size={13} />
                {t(lang, "Search Site News", "站内搜索相关资讯")}
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* 2. Price / Historical Low / Freebie Panel */}
      {hasPricePanel && (
        <section className="card mt-5 p-4 sm:p-5" aria-labelledby="price-panel-heading">
          <h2 id="price-panel-heading" className="text-[16px] font-bold text-ink">
            {t(lang, "Price, Deals & Historical Low", "价格、限免与史低记录")}
          </h2>

          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            {activeFreebie && (
              <div className="rounded-tile border border-accent/25 bg-accent-soft/40 p-3.5">
                <div className="flex items-center gap-1.5 text-[12px] font-semibold text-accent">
                  <IconGift size={14} />
                  <span>{activeFreebie.storeName} · {upcomingFreebie ? t(lang, "Upcoming Free", "即将免费") : t(lang, "Free Promotion", "限时免费")}</span>
                </div>
                <p className="mt-1.5 text-[14px] text-ink">
                  {activeFreebie.originalPrice !== null && (
                    <span className="num mr-2 text-ink-4 line-through">{formatPrice(activeFreebie.originalPrice, activeFreebie.currency, lang)}</span>
                  )}
                  <span className="font-bold text-accent">{upcomingFreebie ? t(lang, "Upcoming Free", "即将免费") : t(lang, "Free", "免费领取")}</span>
                </p>
                {upcomingFreebie && activeFreebie.startsAt ? (
                  <p className="mt-1 text-[12px] text-ink-3">
                    {t(lang, "Starts", "开始")} <span className="num">{beijingDate(activeFreebie.startsAt)}</span>
                    {activeFreebie.endsAt && (
                      <>
                        {" · "}
                        {t(lang, "Ends", "截止")} <span className="num">{beijingDate(activeFreebie.endsAt)}</span>
                      </>
                    )}
                  </p>
                ) : activeFreebie.endsAt ? (
                  <p className="mt-1 text-[12px] text-ink-3">
                    {t(lang, "Ends", "截止")} <span className="num">{beijingDate(activeFreebie.endsAt)}</span>
                  </p>
                ) : null}
                <a href={activeFreebie.url} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 text-[12.5px] font-medium text-accent hover:underline">
                  {upcomingFreebie ? t(lang, "View at store", "前往查看") : t(lang, "Claim at store", "前往领取")}
                  <IconExternal size={12} />
                </a>
              </div>
            )}

            {region.steamLow && (
              <div className="rounded-tile border border-line bg-bg-sunk/50 p-3.5">
                <p className="text-[12px] font-semibold text-hot">{t(lang, "ITAD Steam Historical Low", "ITAD 记录 Steam 史低")}</p>
                <div className="mt-1.5 flex flex-wrap items-baseline gap-2">
                  <span className="num rounded-mark bg-hot/10 px-1.5 py-0.5 text-[12px] font-bold text-hot">-{region.steamLow.discountPercent}%</span>
                  <span className="num text-[19px] font-bold text-ink">{formatPrice(region.steamLow.finalPrice, region.steamLow.currency, lang)}</span>
                  <span className="num text-[12.5px] text-ink-4 line-through">{formatPrice(region.steamLow.normalPrice, region.steamLow.currency, lang)}</span>
                </div>
                <p className="mt-1 text-[12px] text-ink-3">
                  {t(lang, "Recorded low", "记录史低")}: <span className="num font-medium">{formatPrice(region.steamLow.lowPrice, region.steamLow.currency, lang)}</span>
                  {" · "}
                  <time dateTime={region.steamLow.lowAt} className="num">{beijingDate(region.steamLow.lowAt)}</time>
                </p>
                <a href={region.steamLow.itadUrl} target="_blank" rel="noopener noreferrer nofollow" className="mt-2 inline-flex items-center gap-1 text-[12.5px] font-medium text-accent hover:underline">
                  {t(lang, "View on IsThereAnyDeal", "查看 ITAD 原始页")}
                  <IconExternal size={12} />
                </a>
              </div>
            )}

            {!region.steamLow && region.steamWatch && (
              <div className="rounded-tile border border-line bg-bg-sunk/50 p-3.5">
                <p className="text-[12px] font-semibold text-ink-3">{t(lang, "Steam Price Watch", "Steam 热门价格跟踪")}</p>
                <div className="mt-1.5 flex flex-wrap items-baseline gap-2">
                  {region.steamWatch.discountPercent > 0 && (
                    <span className="num rounded-mark bg-accent px-1.5 py-0.5 text-[11.5px] font-bold text-accent-contrast">-{region.steamWatch.discountPercent}%</span>
                  )}
                  <span className="num text-[19px] font-bold text-ink">{formatPrice(region.steamWatch.finalPrice, region.steamWatch.currency, lang)}</span>
                  {region.steamWatch.normalPrice > region.steamWatch.finalPrice && (
                    <span className="num text-[12.5px] text-ink-4 line-through">{formatPrice(region.steamWatch.normalPrice, region.steamWatch.currency, lang)}</span>
                  )}
                </div>
                <p className="mt-1 text-[12px] text-ink-3">
                  {t(lang, "Tracked low", "本站跟踪最低")}: <span className="num font-medium">{formatPrice(region.steamWatch.trackedLow, region.steamWatch.currency, lang)}</span>
                  {" · "}
                  <span className="num">{beijingDate(region.steamWatch.trackedLowAt)}</span>
                </p>
              </div>
            )}

            {!region.steamLow && !region.steamWatch && hasListingPrice && (
              <div className="rounded-tile border border-line bg-bg-sunk/50 p-3.5" data-game-listing-price="">
                <p className="text-[12px] font-semibold text-ink-3">
                  {region.priceSource === "ranking"
                    ? t(lang, "Steam Store Price", "Steam 当前售价")
                    : t(lang, "Current Store Price", "当前商店价格")}
                </p>
                {region.finalPrice !== null && region.finalPrice !== undefined && !(isF2P && region.finalPrice === 0) ? (
                  <div className="mt-1.5 flex flex-wrap items-baseline gap-2">
                    {region.discountPercent ? (
                      <span className="num rounded-mark bg-accent px-1.5 py-0.5 text-[11.5px] font-bold text-accent-contrast">
                        -{region.discountPercent}%
                      </span>
                    ) : null}
                    <span className="num text-[19px] font-bold text-ink">{formatPrice(region.finalPrice, effectiveCurrency, lang)}</span>
                    {region.normalPrice !== null && region.normalPrice !== undefined && region.normalPrice > region.finalPrice && (
                      <span className="num text-[12.5px] text-ink-4 line-through">{formatPrice(region.normalPrice, effectiveCurrency, lang)}</span>
                    )}
                  </div>
                ) : (
                  <p className="mt-1.5 text-[18px] font-bold text-ink">{t(lang, "Free to Play", "免费开玩")}</p>
                )}
                {primaryStoreUrl && (
                  <a href={primaryStoreUrl} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 text-[12.5px] font-medium text-accent hover:underline">
                    {t(lang, "Open store page", "前往商店查看")}
                    <IconExternal size={12} />
                  </a>
                )}
              </div>
            )}
          </div>

          <PriceTrendChart points={region.priceHistory} currency={effectiveCurrency} lang={lang} />
        </section>
      )}

      {/* 3. Genre Rankings & Picks / Reviews */}
      {hasRankOrPicks && (
        <section className="card mt-5 p-4 sm:p-5" aria-labelledby="honors-heading">
          <h2 id="honors-heading" className="text-[16px] font-bold text-ink">
            {t(lang, "Rankings, Awards & Critic Reviews", "榜单表现、荣誉与权威评测")}
          </h2>

          {game.rankings.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {game.rankings.map((badge) => (
                <IntentLink
                  key={badge.genreSlug}
                  to={`/rankings/${encodeURIComponent(badge.genreSlug)}`}
                  className="inline-flex items-center gap-1.5 rounded-full border border-accent/25 bg-accent-soft px-3 py-1 text-[12.5px] font-medium text-accent hover:border-accent"
                >
                  <IconChart size={13} />
                  <span>{t(lang, badge.genreLabelEn, badge.genreLabel)}</span>
                  <span className="num font-bold">#{badge.rank}</span>
                </IntentLink>
              ))}
            </div>
          )}

          {game.picks.length > 0 && (
            <div className="mt-4 space-y-3">
              {game.picks.map((pick, idx) => {
                const pickTitle = t(lang, pick.pickTitleEn, pick.pickTitle);
                const pickHref = pick.year ? `/picks/${encodeURIComponent(pick.pickSlug)}/${pick.year}` : `/picks/${encodeURIComponent(pick.pickSlug)}`;
                const note = t(lang, pick.noteEn ?? pick.note ?? "", pick.note ?? "");
                return (
                  <article key={`${pick.pickSlug}-${pick.year ?? pick.rank ?? idx}`} className="rounded-tile border border-line-soft bg-bg-sunk/40 p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <IntentLink to={pickHref} className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-accent hover:underline">
                        <span>{pickTitle}</span>
                        {pick.year ? <span className="num">· {pick.year}</span> : null}
                        {pick.rank ? <span className="num">· #{pick.rank}</span> : null}
                      </IntentLink>
                      {pick.isWinner !== undefined && (
                        <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                          pick.isWinner ? "bg-accent text-accent-contrast" : "border border-line bg-surface text-ink-3"
                        }`}>
                          {pick.isWinner ? t(lang, "Winner", "获奖") : t(lang, "Nominee", "提名")}
                        </span>
                      )}
                    </div>
                    {note && <p className="mt-2 text-[13px] leading-relaxed text-ink-2">{note}</p>}
                    {pick.review && (
                      <figure className="mt-2.5 border-l-2 border-accent/25 pl-3">
                        <figcaption className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-ink-4">
                          <span className="font-semibold text-accent">{t(lang, pick.review.sourceEn ?? pick.review.source, pick.review.source)}</span>
                          {lang === "en" && (pick.review.zhSource || isChineseSource({ url: pick.review.url, title: pick.review.title })) && (
                            <span className="rounded-mark border border-line bg-surface px-1 text-[10px]">(ZH)</span>
                          )}
                        </figcaption>
                        <p className="mt-1 text-[13px] leading-relaxed text-ink-2">{t(lang, pick.review.summaryEn ?? pick.review.summary, pick.review.summary)}</p>
                        <a href={pick.review.url} target="_blank" rel="noopener noreferrer" className="mt-1.5 inline-flex items-center gap-1 text-[12px] font-medium text-accent hover:underline">
                          {t(lang, "Read full review", "阅读评测原文")}
                          <IconExternal size={11} />
                        </a>
                      </figure>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* 4. Matched Site News (up to 12) */}
      <section className="card mt-5 p-4 sm:p-5" aria-labelledby="news-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="news-heading" className="text-[16px] font-bold text-ink">
            {t(lang, "Related Site News", "站内相关动态")}
          </h2>
          <Link to={newsHref} className="inline-flex items-center gap-1 text-[12.5px] font-medium text-accent hover:underline">
            {t(lang, "View all matches", "查看更多")}
            <IconChevronRight size={13} />
          </Link>
        </div>

        {game.news.length === 0 ? (
          <div className="mt-2">
            <EmptyState title={t(lang, "No matched articles yet", "暂无直接命中的站内报道")}>
              {t(lang, "Try broadening your search across the full feed.", "可前往全部动态搜索更宽泛的关键词。")}
            </EmptyState>
          </div>
        ) : (
          <ul className="mt-3 divide-y divide-line-soft">
            {game.news.map((item) => {
              const itemTitle = lang === "en" ? (item.titleEn || item.title) : item.title;
              const itemSummary = lang === "en" ? (item.summaryEn || item.summary) : item.summary;
              return (
                <li key={item.id} className="py-3 first:pt-1 last:pb-1">
                  <IntentLink to={`/items/${encodeURIComponent(item.id)}`} className="group block">
                    <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-ink-4">
                      {item.selected && (
                        <span className="rounded-mark bg-accent-soft px-1.5 py-px font-semibold text-accent">
                          {t(lang, "Featured", "精选")}
                        </span>
                      )}
                      <span>{item.sourceName}</span>
                      <span aria-hidden="true">·</span>
                      <time dateTime={item.timelineAt} className="num">{beijingDate(item.timelineAt)}</time>
                    </div>
                    <h3 className="mt-1 text-[15px] font-semibold leading-snug text-ink group-hover:text-accent group-hover:underline">
                      {itemTitle}
                    </h3>
                    {itemSummary && (
                      <p className="mt-1 line-clamp-2 text-[13px] leading-relaxed text-ink-3">{itemSummary}</p>
                    )}
                  </IntentLink>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* 5. Related Games (up to 6) */}
      {game.related.length > 0 && (
        <section className="mt-6" aria-labelledby="related-heading">
          <div className="mb-3 flex items-center justify-between gap-2 px-0.5">
            <h2 id="related-heading" className="text-[16px] font-bold text-ink">
              {t(lang, "Related Games", "相关游戏推荐")}
            </h2>
            <IntentLink to="/games" className="inline-flex items-center gap-1 text-[12.5px] font-medium text-ink-3 hover:text-accent">
              {t(lang, "Browse all", "浏览全部")}
              <IconChevronRight size={13} />
            </IntentLink>
          </div>
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {game.related.map((rel) => (
              <RelatedCard key={rel.slug} game={rel} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
