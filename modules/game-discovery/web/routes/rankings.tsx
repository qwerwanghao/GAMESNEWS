// 排行榜：覆盖 20 个完整游戏类型的 Steam 平台当前热销热度前十，芯片切换直看 Top 10。
import type { SiteLang } from "@gamesnews/contracts/locale";
import type { GenreRankingGame, GenreRankingGroup, GenreRankingView, RankingsResponse } from "../../contracts.ts";
import { translateSteamReviewLabel } from "../../rankings.ts";
import { siteCopy } from "@gamesnews/site";
import { data as routeData, Link, useLoaderData, type LoaderFunctionArgs, type MetaArgs } from "react-router";
import { apiGet, cachedPage } from "@gamesnews/web/lib/api.server.ts";
import { metaLang, t, useDocumentTitle, useLang } from "@gamesnews/web/lib/i18n.tsx";
import { gameNewsHref } from "../game-links.ts";
import { pageReuse } from "@gamesnews/web/lib/page-reuse.ts";
import { fullDateTime } from "@gamesnews/web/lib/format.ts";
import { pageMeta, titled } from "@gamesnews/web/lib/seo.ts";
import { PhoneBar } from "@gamesnews/web/components/shell/PhoneBar.tsx";
import { IntentLink } from "@gamesnews/web/components/ui/IntentLink.tsx";
import { ContentImage } from "@gamesnews/web/components/ui/ContentImage.tsx";
import { EmptyState } from "@gamesnews/web/components/ui/Page.tsx";
import { IconChevronRight, IconExternal, IconGamepad, IconSearch } from "@gamesnews/web/components/icons.tsx";
import type { Screen } from "@gamesnews/web/components/shell/screens.ts";

export const handle: Screen = { home: "me", name: "排行榜", nameEn: "Rankings" };
export { pageHeaders as headers } from "@gamesnews/web/lib/api.server.ts";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ params, request }: LoaderFunctionArgs) {
  const api = await apiGet<RankingsResponse>("/api/site/rankings", { signal: request.signal });
  const slug = params.slug;
  const active = slug ? api.genres.find((g) => g.slug === slug) : api.genres[0];
  if (!active) throw routeData({ message: "not_found" }, { status: 404 });
  return cachedPage(300, {
    fetchedAt: api.fetchedAt,
    fetchedAtEn: api.fetchedAtEn ?? null,
    groups: api.groups,
    genres: api.genres.map((g) => (g.slug === active.slug ? g : { ...g, items: [], itemsEn: [], itemsByLang: undefined })),
    activeSlug: active.slug,
    isDetail: Boolean(slug),
  });
}

function rankingPageTitle(active: GenreRankingView | undefined, isDetail: boolean, lang: SiteLang): string {
  if (!active || !isDetail) {
    return lang === "en" ? "Game Rankings: Steam Top 10 Across 20 Genres" : "游戏排行榜：20 大游戏类型热度前十";
  }
  const title = lang === "en" ? (active.titleEn ?? active.title) : active.title;
  return lang === "en" ? `${title} — Steam Top 10` : `${title}：Steam 热门前十游戏`;
}

export function meta({ loaderData, matches, location }: MetaArgs & { loaderData?: Awaited<ReturnType<typeof loader>>["data"] }) {
  const lang = metaLang(matches, location);
  const active = loaderData?.genres.find((g) => g.slug === loaderData.activeSlug) ?? loaderData?.genres[0];
  const isDetail = loaderData?.isDetail ?? false;
  const copy = siteCopy(lang);
  if (!active || !isDetail) {
    return pageMeta({
      lang,
      title: rankingPageTitle(active, false, lang),
      description: lang === "en"
        ? `${copy.name} Steam Genre Rankings: Top 10 best-selling games across 20 genres including Action, RPG, Shooter, Soulslike, Strategy, and Simulation.`
        : `${copy.name} Steam 全游戏类型热度排行榜：覆盖动作、RPG、射击、ARPG 与类魂、策略战棋、模拟经营等 20 个完整类型的当前热销前十。`,
      path: "/rankings",
      image: "/og/pages/rankings.png",
      jsonLd: {
        "@context": "https://schema.org",
        "@type": "CollectionPage",
        name: lang === "en" ? "Game Rankings" : "游戏排行榜",
        numberOfItems: loaderData?.genres.length ?? 20,
      },
    });
  }
  const activeTitle = lang === "en" ? (active.titleEn ?? active.title) : active.title;
  const activeDesc = lang === "en" ? (active.descriptionEn ?? active.description) : active.description;
  const items = lang === "en"
    ? (active.itemsByLang?.en?.length ? active.itemsByLang.en : active.itemsEn?.length ? active.itemsEn : active.items)
    : (active.itemsByLang?.zh ?? active.items);
  return pageMeta({
    lang,
    title: rankingPageTitle(active, true, lang),
    description: lang === "en"
      ? `${activeDesc} Daily synced Steam top sellers, user ratings, and pricing.`
      : `${activeDesc} 每日自动同步 Steam 国区当前热销排名、好评率与售价。`,
    path: `/rankings/${active.slug}`,
    image: "/og/pages/rankings.png",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: activeTitle,
      numberOfItems: items.length,
    },
  });
}

function formatPrice(cents: number, currency: "CNY" | "USD", lang: SiteLang): string {
  try {
    return new Intl.NumberFormat(lang === "zh" ? "zh-CN" : "en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(cents / 100);
  } catch {
    return `${currency === "USD" ? "$" : "¥"}${(cents / 100).toFixed(2)}`;
  }
}

function formatReviewCount(count: number, lang: SiteLang): string {
  if (lang === "en") {
    if (count >= 1000) return `${(count / 1000).toFixed(1).replace(/\.0$/, "")}k reviews`;
    return `${count.toLocaleString("en-US")} reviews`;
  }
  if (count >= 10_000) return `${(count / 10_000).toFixed(1).replace(/\.0$/, "")} 万条评测`;
  return `${count.toLocaleString("zh-CN")} 条评测`;
}

function reviewTone(percent: number | null): string {
  if (percent === null) return "border-line-soft bg-bg-sunk text-ink-3";
  if (percent >= 80) return "border-accent/25 bg-accent-soft text-accent";
  if (percent >= 70) return "border-line-strong bg-bg-sunk text-ink-2";
  return "border-line-soft bg-bg-sunk text-ink-3";
}

function PriceBlock({ game }: { game: GenreRankingGame }) {
  const lang = useLang();
  if (game.isFree) {
    return (
      <span className="inline-flex items-center rounded-full border border-accent/25 bg-accent-soft px-2.5 py-0.5 text-[12px] font-semibold text-accent">
        {t(lang, "Free to Play", "免费开玩")}
      </span>
    );
  }
  if (game.finalPrice === null) return null;
  return (
    <div className="flex flex-wrap items-baseline gap-1.5">
      {game.discountPercent > 0 && (
        <span className="num rounded-mark bg-accent px-1.5 py-0.5 text-[11px] font-bold leading-none text-accent-contrast">
          -{game.discountPercent}%
        </span>
      )}
      <span className="num text-[14px] font-bold text-ink">{formatPrice(game.finalPrice, game.currency, lang)}</span>
      {game.normalPrice !== null && game.normalPrice > game.finalPrice && (
        <span className="num text-[12px] text-ink-4 line-through">{formatPrice(game.normalPrice, game.currency, lang)}</span>
      )}
    </div>
  );
}

function GenreSelector({
  groups,
  genres,
  activeSlug,
}: {
  groups: GenreRankingGroup[];
  genres: GenreRankingView[];
  activeSlug: string;
}) {
  const lang = useLang();
  return (
    <>
      <div className="card min-w-0 overflow-hidden p-3 sm:hidden">
        <nav aria-label={t(lang, "Quick genre switcher", "游戏类型快捷切换")} className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {genres.map((genre) => {
            const selected = genre.slug === activeSlug;
            return (
              <IntentLink
                key={genre.slug}
                to={`/rankings/${genre.slug}`}
                preventScrollReset
                aria-current={selected ? "page" : undefined}
                className={`inline-flex min-h-8 shrink-0 items-center rounded-full border px-3 py-1 text-[12.5px] font-medium transition-colors ${
                  selected
                    ? "border-accent bg-accent font-semibold text-accent-contrast"
                    : "border-line bg-bg text-ink-2 hover:border-line-strong hover:text-ink"
                }`}
              >
                {t(lang, genre.labelEn ?? genre.label, genre.label)}
              </IntentLink>
            );
          })}
        </nav>
        <details className="mt-2 border-t border-line-soft pt-2">
          <summary className="cursor-pointer select-none text-[12px] font-medium text-ink-3 hover:text-accent">
            {t(lang, "Browse all 20 genres by group", "按 4 大分组展开全部 20 类")}
          </summary>
          <div className="mt-2.5 space-y-2.5">
            {groups.map((group) => {
              const list = genres.filter((g) => g.group === group.key);
              if (!list.length) return null;
              return (
                <div key={group.key} className="flex flex-col gap-1.5">
                  <span className="text-[11.5px] font-semibold text-ink-4">{t(lang, group.nameEn ?? group.name, group.name)}</span>
                  <div className="flex flex-wrap gap-1.5">
                    {list.map((genre) => {
                      const selected = genre.slug === activeSlug;
                      return (
                        <IntentLink
                          key={genre.slug}
                          to={`/rankings/${genre.slug}`}
                          preventScrollReset
                          aria-current={selected ? "page" : undefined}
                          className={`inline-flex min-h-8 items-center rounded-full border px-3 py-1 text-[12.5px] font-medium transition-colors ${
                            selected
                              ? "border-accent bg-accent font-semibold text-accent-contrast"
                              : "border-line bg-bg text-ink-2 hover:border-line-strong hover:text-ink"
                          }`}
                        >
                          {t(lang, genre.labelEn ?? genre.label, genre.label)}
                        </IntentLink>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </details>
      </div>
      <nav aria-label={t(lang, "Genre rankings", "游戏类型排行榜")} className="card hidden space-y-2.5 p-4 sm:block">
        {groups.map((group) => {
          const list = genres.filter((g) => g.group === group.key);
          if (!list.length) return null;
          return (
            <div key={group.key} className="flex flex-col gap-1.5 sm:flex-row sm:items-baseline sm:gap-3">
              <span className="shrink-0 text-[11.5px] font-semibold text-ink-4 sm:w-36">{t(lang, group.nameEn ?? group.name, group.name)}</span>
              <div className="flex flex-wrap gap-1.5">
                {list.map((genre) => {
                  const selected = genre.slug === activeSlug;
                  return (
                    <IntentLink
                      key={genre.slug}
                      to={`/rankings/${genre.slug}`}
                      preventScrollReset
                      aria-current={selected ? "page" : undefined}
                      className={`inline-flex min-h-8 items-center rounded-full border px-3 py-1 text-[12.5px] font-medium transition-colors ${
                        selected
                          ? "border-accent bg-accent font-semibold text-accent-contrast"
                          : "border-line bg-bg text-ink-2 hover:border-line-strong hover:text-ink"
                      }`}
                    >
                      {t(lang, genre.labelEn ?? genre.label, genre.label)}
                    </IntentLink>
                  );
                })}
              </div>
            </div>
          );
        })}
      </nav>
    </>
  );
}

export default function RankingsPage() {
  const lang = useLang();
  const { fetchedAt, fetchedAtEn, groups, genres, activeSlug, isDetail } = useLoaderData<typeof loader>();
  const active = genres.find((g) => g.slug === activeSlug) ?? genres[0]!;
  useDocumentTitle(titled(rankingPageTitle(active, isDetail, lang), lang));

  const zhItems = active.itemsByLang?.zh ?? active.items;
  const enItems = active.itemsByLang?.en ?? active.itemsEn ?? [];
  const usingZhFallback = lang === "en" && enItems.length === 0 && zhItems.length > 0;
  const items = lang === "en" ? (enItems.length > 0 ? enItems : zhItems) : zhItems;
  const updated = lang === "en" && !usingZhFallback
    ? (active.fetchedAtEn ?? fetchedAtEn ?? active.fetchedAt ?? fetchedAt)
    : (active.fetchedAt ?? fetchedAt);
  const storeSourceUrl = lang === "en" && !usingZhFallback ? (active.sourceUrlEn ?? active.sourceUrl) : active.sourceUrl;
  const activeTitle = t(lang, active.titleEn ?? active.title, active.title);
  const activeDesc = t(lang, active.descriptionEn ?? active.description, active.description);

  return (
    <div className="pb-10">
      <PhoneBar
        back={isDetail ? { to: "/rankings", label: t(lang, "Rankings", "排行榜") } : undefined}
        large={!isDetail}
        title={isDetail ? activeTitle : t(lang, "Rankings", "排行榜")}
        sub={!isDetail ? t(lang, "All 20 genres · Steam top 10 sellers", "全 20 个游戏类型 · Steam 当前热销前十") : undefined}
      />

      <div className="hidden lg:block">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <h1 className="text-[24px] font-semibold leading-[1.3] text-ink">{t(lang, "Rankings", "排行榜")}</h1>
            <p className="mt-1 text-[13px] text-ink-3">
              {t(lang, "Live Steam top 10 sellers across 20 genres, updated daily with US store pricing and user ratings.", "按 20 个完整游戏类型追踪 Steam 平台当前热销热度前十，每日自动更新国区价格与玩家口碑。")}
            </p>
          </div>
          <IntentLink
            to="/picks"
            className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 py-1.5 text-[12.5px] font-medium text-ink-2 transition-colors hover:border-line-strong hover:text-accent"
          >
            <IconGamepad size={15} />
            {t(lang, "Curated & TGA Game Picks", "场景与 TGA 游戏推荐")}
            <IconChevronRight size={13} />
          </IntentLink>
        </div>
      </div>

      <div className="mt-2 lg:mt-4">
        <IntentLink
          to="/picks"
          className="mb-3 flex items-center justify-between rounded-card border border-line bg-surface px-3.5 py-2.5 text-[12.5px] font-medium text-ink-2 lg:hidden"
        >
          <span className="flex items-center gap-2">
            <IconGamepad size={16} className="text-accent" />
            <span>{t(lang, "Looking for TGA GOTY, co-op & curated game picks?", "想看 TGA 年度、国产精品、双人合作等 10 套游戏推荐？")}</span>
          </span>
          <IconChevronRight size={14} className="shrink-0 text-ink-4" />
        </IntentLink>

        <GenreSelector groups={groups} genres={genres} activeSlug={active.slug} />

        <section aria-labelledby="active-genre-heading" className="mt-4">
          <div className="mb-3 flex flex-wrap items-end justify-between gap-2 px-0.5">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="active-genre-heading" className="text-[18px] font-bold leading-snug text-ink sm:text-[20px]">
                  {activeTitle}
                </h2>
                {usingZhFallback && (
                  <span className="rounded-full border border-line bg-bg-sunk px-2 py-0.5 text-[11px] font-medium text-ink-3">CNY ¥ · China Store</span>
                )}
              </div>
              <p className="mt-0.5 text-[13px] leading-relaxed text-ink-3">{activeDesc}</p>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-ink-4">
              <span>
                {usingZhFallback ? t(lang, "Steam China Top 10", "Steam 平台热销前十") : t(lang, "Steam Top 10", "Steam 平台热销前十")}
                {updated ? t(lang, ` · Updated ${fullDateTime(updated, lang)}`, ` · 更新于 ${fullDateTime(updated, lang)}`) : ""}
              </span>
              <a
                href={storeSourceUrl}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="inline-flex items-center gap-1 text-accent hover:underline"
              >
                {t(lang, "Steam genre page", "Steam 官方分类页")}
                <IconExternal size={12} />
              </a>
            </div>
          </div>

          {items.length === 0 ? (
            <div className="card">
              <EmptyState title={t(lang, "Syncing Steam genre rankings", "正在同步 Steam 类型热度数据")}>
                {t(lang, "This genre snapshot is not ready yet and will populate automatically on the next background run.", "该类型的热销前十快照尚未生成，稍后由后台定时任务自动补齐。")}
              </EmptyState>
            </div>
          ) : (
            <ol className="card divide-y divide-line-soft">
              {items.map((game, index) => (
                <li
                  key={game.appid}
                  className="grid grid-cols-[26px_minmax(0,1fr)] items-start gap-x-3 px-4 py-3.5 sm:grid-cols-[32px_minmax(0,1fr)] sm:px-5 sm:py-4"
                >
                  <span
                    className={`num pt-0.5 text-center text-[16px] font-black sm:text-[18px] ${
                      game.rank <= 3 ? "text-accent" : "text-ink-4"
                    }`}
                  >
                    {game.rank}
                  </span>
                  <div className="flex min-w-0 items-start gap-3 sm:gap-4">
                    <ContentImage
                      image={game.image}
                      alt={game.title}
                      priority={index === 0}
                      eager={index > 0 && index < 4}
                      maxWidth={480}
                      className="w-20 shrink-0 sm:w-36"
                      sizes="(min-width: 640px) 144px, 80px"
                    />
                    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                        <a
                          href={game.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="min-w-0 break-words text-[15px] font-semibold leading-snug text-ink hover:text-accent hover:underline sm:text-[16px]"
                        >
                          {game.title}
                        </a>
                        <PriceBlock game={game} />
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-ink-3">
                        {game.reviewLabel && (
                          <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11.5px] font-medium ${reviewTone(game.percentPositive)}`}>
                            {translateSteamReviewLabel(game.reviewLabel, lang)}
                            {game.percentPositive !== null ? ` · ${game.percentPositive}%` : ""}
                          </span>
                        )}
                        {game.reviewCount !== null && game.reviewCount > 0 && (
                          <span className="num text-ink-4">{formatReviewCount(game.reviewCount, lang)}</span>
                        )}
                        {game.releaseDate && (
                          <span className="num text-ink-4">{t(lang, `Released ${game.releaseDate}`, `发行于 ${game.releaseDate}`)}</span>
                        )}
                        <a
                          href={game.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-0.5 text-ink-4 hover:text-accent"
                        >
                          {t(lang, "Steam Store", "Steam 商店")}
                          <IconExternal size={11} />
                        </a>
                        <Link
                          to={gameNewsHref(game.title)}
                          className="inline-flex items-center gap-0.5 text-ink-4 hover:text-accent"
                        >
                          <IconSearch size={11} />
                          {t(lang, "Site news", "站内动态")}
                        </Link>
                      </div>
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>
    </div>
  );
}
