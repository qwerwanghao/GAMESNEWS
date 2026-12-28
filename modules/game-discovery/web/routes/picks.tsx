// 游戏推荐：直接展示当前推荐专题，顶部通过统一的胶囊切换不同专题，历年 TGA 按年份各自成页查看。
import { data as routeData, Link, useLoaderData, type LoaderFunctionArgs, type MetaArgs } from "react-router";
import { isChineseSource, type SiteLang } from "@gamesnews/contracts/locale";
import type { PickCollectionView, PickItemView, PickResponse, PickReviewView, PicksResponse, PickYearView } from "../../contracts.ts";
import { SITE } from "@gamesnews/site";
import { apiGet, cachedPage, loadOr404 } from "@gamesnews/web/lib/api.server.ts";
import { metaLang, t, useDocumentTitle, useLang } from "@gamesnews/web/lib/i18n.tsx";
import { gameHubHref, gameNewsHref } from "../game-links.ts";
import { pageReuse } from "@gamesnews/web/lib/page-reuse.ts";
import { pageMeta, titled } from "@gamesnews/web/lib/seo.ts";
import { PhoneBar } from "@gamesnews/web/components/shell/PhoneBar.tsx";
import { IntentLink } from "@gamesnews/web/components/ui/IntentLink.tsx";
import { PillTabs } from "@gamesnews/web/components/ui/Tabs.tsx";
import { ContentImage } from "@gamesnews/web/components/ui/ContentImage.tsx";
import { IconChart, IconChevronLeft, IconChevronRight, IconExternal, IconSearch } from "@gamesnews/web/components/icons.tsx";
import type { Screen } from "@gamesnews/web/components/shell/screens.ts";

export const handle: Screen = { home: "me", name: "游戏推荐", nameEn: "Game Picks" };
export { pageHeaders as headers } from "@gamesnews/web/lib/api.server.ts";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

function toTabSummary(pick: PickCollectionView): PickCollectionView {
  return {
    slug: pick.slug,
    kind: pick.kind,
    label: pick.label,
    labelEn: pick.labelEn,
    title: pick.title,
    titleEn: pick.titleEn,
    description: pick.description,
    descriptionEn: pick.descriptionEn,
    updatedAt: pick.updatedAt,
  };
}

function selectPickYear(pick: PickCollectionView, rawYear?: string) {
  if (rawYear !== undefined && !/^\d{4}$/.test(rawYear)) {
    throw routeData({ message: "not_found" }, { status: 404 });
  }
  const sortedYears = pick.years ? [...pick.years].sort((a, b) => b.year - a.year) : [];
  if (rawYear !== undefined) {
    if (sortedYears.length === 0) throw routeData({ message: "not_found" }, { status: 404 });
    const matched = sortedYears.find((y) => y.year === Number(rawYear));
    if (!matched) throw routeData({ message: "not_found" }, { status: 404 });
    const totalCount = sortedYears.reduce((sum, y) => sum + 1 + y.nominees.length, 0);
    return {
      pick: { ...pick, years: [matched] },
      years: sortedYears.map((y) => y.year),
      activeYear: matched.year,
      totalCount,
    };
  }
  if (sortedYears.length > 0) {
    const latest = sortedYears[0]!;
    const totalCount = sortedYears.reduce((sum, y) => sum + 1 + y.nominees.length, 0);
    return {
      pick: { ...pick, years: [latest] },
      years: sortedYears.map((y) => y.year),
      activeYear: latest.year,
      totalCount,
    };
  }
  return {
    pick,
    years: [] as number[],
    activeYear: null as number | null,
    totalCount: pick.items?.length ?? 0,
  };
}

export async function loader({ params, request }: LoaderFunctionArgs) {
  if (params.year !== undefined && !/^\d{4}$/.test(params.year)) {
    throw routeData({ message: "not_found" }, { status: 404 });
  }
  if (!params.slug) {
    const listing = await apiGet<PicksResponse>("/api/site/picks", { signal: request.signal });
    const active = listing.picks[0];
    if (!active) throw routeData({ message: "not_found" }, { status: 404 });
    const selected = selectPickYear(active);
    return cachedPage(300, { ...selected, tabs: listing.picks.map(toTabSummary), isDetail: false, isYearDetail: false });
  }
  const [detail, listing] = await Promise.all([
    loadOr404<PickResponse>(`/api/site/picks/${encodeURIComponent(params.slug)}`, { signal: request.signal }),
    apiGet<PicksResponse>("/api/site/picks", { signal: request.signal }).catch(() => null),
  ]);
  const selected = selectPickYear(detail.pick, params.year);
  const tabs: PickCollectionView[] = Array.isArray(listing?.picks) && listing.picks.length > 0 ? listing.picks.map(toTabSummary) : [toTabSummary(detail.pick)];
  return cachedPage(300, { ...selected, tabs, isDetail: true, isYearDetail: Boolean(params.year) });
}

function picksPageTitle(
  pick: PickCollectionView,
  isDetail: boolean,
  isYearDetail: boolean,
  activeYear: number | null,
  lang: SiteLang,
): string {
  const title = lang === "en" ? (pick.titleEn ?? pick.title) : pick.title;
  if (!isDetail) {
    return lang === "en"
      ? "Game Picks: Curated Must-Play Lists & Critic Reviews"
      : "游戏推荐：必玩清单与权威深度评测简述";
  }
  if (isYearDetail) {
    const yearEntry = pick.years?.find((y) => y.year === activeYear) ?? pick.years?.[0];
    if (yearEntry) {
      const winner = gameName(yearEntry.winnerZh, yearEntry.winner, lang).main;
      return pick.kind === "tga"
        ? (lang === "en" ? `${yearEntry.year} TGA Game of the Year: ${winner}` : `${yearEntry.year} 年 TGA 年度游戏：${winner}`)
        : (lang === "en" ? `${yearEntry.year} · ${title}` : `${yearEntry.year} 年 · ${title}`);
    }
  }
  return lang === "en" ? `${title} — Game Picks & Reviews` : `${title}：游戏推荐与深度评测简述`;
}

export function meta({ loaderData, matches, location }: MetaArgs & { loaderData?: Awaited<ReturnType<typeof loader>>["data"] }) {
  const lang = metaLang(matches, location);
  if (!loaderData?.pick || !loaderData.isDetail) {
    return pageMeta({
      lang,
      title: lang === "en" ? "Game Picks: Curated Must-Play Lists & Critic Reviews" : "游戏推荐：必玩清单与权威深度评测简述",
      description: lang === "en"
        ? `${SITE.name} Game Picks: 10 curated must-play lists covering TGA GOTY winners, AAA starters, story masterpieces, Chinese buy-to-play gems, 100+ hour sinks, Steam Deck, low-spec PCs, couples co-op, party games, and Switch picks for kids—each with a concise critic review summary.`
        : `${SITE.name} 游戏推荐专题：覆盖历年 TGA 年度游戏、3A 入门、单人剧情、国产精品、耐刷杀时间、掌机与 Steam Deck、低配爽玩、情侣双人、多人派对与儿童 Switch 等 10 套必玩清单，每款均附权威媒体深度评测核心简述与原文链接。`,
      path: "/picks",
      image: "/og/pages/picks.png",
      jsonLd: {
        "@context": "https://schema.org",
        "@type": "CollectionPage",
        name: lang === "en" ? "Game Picks" : "游戏推荐",
        numberOfItems: loaderData?.tabs?.length ?? 10,
      },
    });
  }
  const { pick } = loaderData;
  const pickDescription = lang === "en" ? (pick.descriptionEn ?? pick.description) : pick.description;
  if (loaderData.isYearDetail) {
    const yearEntry = pick.years?.find((y) => y.year === loaderData.activeYear) ?? pick.years?.[0];
    if (yearEntry) {
      const winner = gameName(yearEntry.winnerZh, yearEntry.winner, lang).main;
      const nominees = yearEntry.nominees.map((n) => (lang === "en" ? n.name : `《${gameName(n.zh, n.name, lang).main}》`)).join(lang === "en" ? ", " : "、");
      return pageMeta({
        lang,
        title: picksPageTitle(pick, true, true, yearEntry.year, lang),
        description: pick.kind === "tga"
          ? (lang === "en"
              ? `${yearEntry.year} TGA Game of the Year winner ${winner}: critic review summary and source link${nominees ? `. Fellow nominees: ${nominees}.` : "."}`
              : `${yearEntry.year} 年 TGA 年度游戏获奖作《${winner}》深度评测简述与原文入口${nominees ? `，其余提名包括${nominees}` : ""}。`)
          : pickDescription,
        path: `/picks/${pick.slug}/${yearEntry.year}`,
        image: "/og/pages/picks.png",
      });
    }
  }
  return pageMeta({
    lang,
    title: picksPageTitle(pick, true, false, loaderData.activeYear, lang),
    description: pickDescription,
    path: `/picks/${pick.slug}`,
    image: "/og/pages/picks.png",
  });
}

/** Localized game name: native EN omits redundant Chinese subtitle; ZH shows "中文（English）" when distinct. */
function gameName(zh: string | undefined, name: string, lang: SiteLang): { main: string; original: string | null } {
  if (lang === "en") return { main: name, original: null };
  return zh && zh !== name ? { main: zh, original: name } : { main: name, original: null };
}

/** On-site coverage link at the bottom of an entry. */
function NewsLink({ query, className = "" }: { query: string; className?: string }) {
  const lang = useLang();
  return (
    <Link to={gameNewsHref(query)} className={`inline-flex items-center gap-1 text-[12.5px] font-medium text-ink-3 hover:text-accent hover:underline ${className}`}>
      <IconSearch size={12} className="shrink-0" />
      <span>{t(lang, "Site coverage", "站内动态")}</span>
    </Link>
  );
}

/**
 * Authoritative review quote beside a hairline.
 */
function Review({ review, query }: { review?: PickReviewView | null; query: string }) {
  const lang = useLang();
  if (!review) return <NewsLink query={query} />;
  const sourceName = t(lang, review.sourceEn ?? review.source, review.source);
  const showZhBadge = lang === "en" && (review.zhSource || isChineseSource({ url: review.url, title: review.title }));
  const summary = t(lang, review.summaryEn ?? review.summary, review.summary);
  const titleText = t(lang, review.titleEn ?? review.title, review.title);
  return (
    <figure className="border-l-2 border-accent/25 pl-3.5">
      <figcaption className="flex flex-wrap items-baseline gap-x-2 text-[11.5px] leading-none">
        <span className="inline-flex items-center gap-1.5 font-semibold text-accent">
          <span>{sourceName}</span>
          {showZhBadge && (
            <span className="rounded-mark border border-line bg-bg-sunk px-1 py-px text-[10px] font-medium text-ink-3" title="Chinese outlet">
              (ZH)
            </span>
          )}
        </span>
        <span className="text-ink-4">{t(lang, "Critic review summary", "深度评测简述")}</span>
      </figcaption>
      <p className="mt-1.5 max-w-[40em] text-[13.5px] leading-[1.85] text-ink-2">{summary}</p>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <a
          href={review.url}
          target="_blank"
          rel="noopener noreferrer"
          title={titleText}
          aria-label={t(lang, `Read review: ${titleText}`, `阅读《${titleText}》原文`)}
          className="inline-flex max-w-full items-center gap-1 text-[12.5px] font-medium text-accent hover:underline"
        >
          <span>{t(lang, "Read review", "阅读原文")}</span>
          <IconExternal size={12} className="shrink-0" />
        </a>
        <NewsLink query={query} />
      </div>
    </figure>
  );
}

/** A year's own rule: the numeral set large, a hairline taking the rest of the row. */
function YearHeading({ year, count }: { year: number; count: number }) {
  const lang = useLang();
  return (
    <div className="mb-3 flex items-center gap-3">
      <h2 id={`year-${year}`} className="num text-[22px] font-black leading-none tracking-tight text-ink lg:text-[25px]">{year}</h2>
      <span className="h-px min-w-4 flex-1 bg-line" aria-hidden="true" />
      <span className="shrink-0 text-[11.5px] font-medium text-ink-4">
        {count > 0 ? t(lang, `Game of the Year · ${count} nominees`, `年度游戏 · ${count} 部提名`) : t(lang, "Game of the Year", "年度游戏")}
      </span>
    </div>
  );
}

function NomineeTile({ name, zh, slug, image, eager = true }: { name: string; zh?: string; slug?: string; image?: PickYearView["nominees"][number]["image"]; eager?: boolean }) {
  const lang = useLang();
  const { main, original } = gameName(zh, name, lang);
  const label = (
    <>
      <p className={`mt-1.5 line-clamp-2 break-words text-[13px] font-medium leading-snug text-ink-2${slug ? " group-hover:text-accent group-hover:underline" : ""}`}>{main}</p>
      {original && <p className="mt-0.5 truncate text-[11.5px] font-normal leading-snug text-ink-4">{original}</p>}
    </>
  );
  return (
    <li className="min-w-0">
      <ContentImage image={image} alt={main} eager={eager} maxWidth={720} className="w-full" sizes="(min-width: 1536px) 320px, (min-width: 1280px) 240px, (min-width: 641px) 18vw, 31vw" />
      {slug ? <IntentLink to={gameHubHref(slug, main)} className="group block">{label}</IntentLink> : label}
      <NewsLink query={main} className="mt-1 text-[11.5px]" />
    </li>
  );
}

function YearSection({ year }: { year: PickYearView }) {
  const lang = useLang();
  const { main, original } = gameName(year.winnerZh, year.winner, lang);
  return (
    <section aria-labelledby={`year-${year.year}`}>
      <YearHeading year={year.year} count={year.nominees.length} />
      <article className="card p-4 lg:p-5">
        <div className="flex gap-3.5 sm:gap-4">
          <ContentImage
            image={year.winnerImage}
            alt={main}
            priority
            maxWidth={480}
            className="w-[128px] shrink-0 self-start sm:w-[200px] lg:w-[240px]"
            sizes="(min-width: 700px) 240px, (min-width: 641px) 200px, 128px"
          />
          <div className="min-w-0 flex-1 self-center">
            <p className="text-[11px] font-semibold tracking-[0.18em] text-accent">{t(lang, "GAME OF THE YEAR", "年度游戏")}</p>
            <h3 className="mt-1 break-words text-[17px] font-bold leading-snug text-ink lg:text-[22px]">
              {year.slug ? (
                <IntentLink to={gameHubHref(year.slug, main)} className="hover:text-accent hover:underline">
                  {main}
                </IntentLink>
              ) : main}
              {original && <span className="mt-0.5 block text-[12.5px] font-medium text-ink-4">{original}</span>}
            </h3>
            {year.sourceUrl && (
              <div className="mt-2">
                <a href={year.sourceUrl} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-[12.5px] font-medium text-ink-3 hover:text-accent">
                  {t(lang, "Award source", "奖项来源")}
                  <IconExternal size={11} />
                </a>
              </div>
            )}
          </div>
        </div>
        <div className="mt-3.5 border-t border-line-soft pt-3">
          <Review review={year.review} query={main} />
        </div>
      </article>
      {year.nominees.length > 0 && (
        <div className="mt-3.5">
          <p className="mb-2 flex items-center gap-3 text-[11.5px] font-medium text-ink-4">
            <span className="shrink-0">{t(lang, "Fellow nominees", "其余提名")}</span>
            <span className="h-px flex-1 bg-line-soft" aria-hidden="true" />
          </p>
          <ul className="grid grid-cols-3 gap-2.5 sm:grid-cols-5 sm:gap-3">
            {year.nominees.map((nominee) => (
              <NomineeTile key={nominee.name} name={nominee.name} zh={nominee.zh} slug={nominee.slug} image={nominee.image} eager />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/** A numbered editorial entry: the rank beside the name, the artwork beside the reason, the review below. */
function PickCard({ item, index }: { item: PickItemView; index: number }) {
  const lang = useLang();
  const { main, original } = gameName(item.zh, item.name, lang);
  const top = item.rank <= 3;
  const note = t(lang, item.noteEn ?? item.note, item.note);
  return (
    <li className={`card flex flex-col p-4 lg:p-5${index >= 4 ? " [content-visibility:auto] [contain-intrinsic-size:auto_240px]" : ""}`}>
      <div className="flex gap-3.5 sm:gap-4">
        <ContentImage
          image={item.image}
          alt={main}
          priority={index === 0}
          eager={index > 0 && index < 4}
          maxWidth={480}
          className="w-[92px] shrink-0 self-start sm:w-[140px]"
          sizes="(min-width: 641px) 140px, 92px"
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <span className={`num shrink-0 text-[13px] font-black tabular-nums ${top ? "text-accent" : "text-ink-4"}`}>{item.rank}</span>
            <h3 className="min-w-0 break-words text-[15.5px] font-semibold leading-snug text-ink lg:text-[16.5px]">
              {item.slug ? (
                <IntentLink to={gameHubHref(item.slug, main)} className="hover:text-accent hover:underline">
                  {main}
                </IntentLink>
              ) : main}
              {original && <span className="mt-0.5 block truncate text-[12px] font-normal text-ink-4">{original}</span>}
            </h3>
          </div>
          {item.platforms?.length ? (
            <p className="mt-1.5 flex flex-wrap gap-x-1.5 gap-y-1 text-[11.5px] text-ink-4">
              {item.platforms.map((platform) => (
                <span key={platform} className="rounded-mark border border-line-soft bg-bg-sunk/70 px-1.5 py-px leading-tight">
                  {platform}
                </span>
              ))}
            </p>
          ) : null}
          {note && <p className="mt-2 text-[13.5px] font-medium leading-relaxed text-ink-2">{note}</p>}
        </div>
      </div>
      <div className="mt-3.5 border-t border-line-soft pt-3">
        <Review review={item.review} query={main} />
      </div>
    </li>
  );
}

export default function PicksPage() {
  const lang = useLang();
  const { pick, tabs = [], years: loaderYears, activeYear: loaderActiveYear, totalCount, isDetail, isYearDetail } = useLoaderData<typeof loader>();
  const switcher = tabs.length > 0 ? tabs : [pick];
  const sortedYears = pick.years ? [...pick.years].sort((a, b) => b.year - a.year) : [];
  const yearList = loaderYears && loaderYears.length > 0 ? loaderYears : sortedYears.map((y) => y.year);
  const currentYear = sortedYears.find((y) => y.year === loaderActiveYear) ?? sortedYears[0] ?? null;
  const count = totalCount ?? (sortedYears.length > 0 ? sortedYears.reduce((sum, year) => sum + 1 + year.nominees.length, 0) : (pick.items?.length ?? 0));
  const activeIndex = currentYear ? yearList.indexOf(currentYear.year) : -1;
  const olderYear = activeIndex >= 0 && activeIndex + 1 < yearList.length ? yearList[activeIndex + 1]! : null;
  const newerYear = activeIndex > 0 ? yearList[activeIndex - 1]! : null;
  const titleText = t(lang, pick.titleEn ?? pick.title, pick.title);
  const descText = t(lang, pick.descriptionEn ?? pick.description, pick.description);

  useDocumentTitle(titled(picksPageTitle(pick, isDetail, isYearDetail, currentYear?.year ?? null, lang), lang));

  return (
    <div className="pb-12">
      <PhoneBar back={{ to: "/more", label: t(lang, "More", "我的") }} title={t(lang, "Game Picks", "游戏推荐")} />

      <header className="mt-1 lg:mt-0">
        <p className="text-[11px] font-semibold tracking-[0.28em] text-accent">{SITE.name} · {t(lang, "GAME PICKS", "游戏推荐")}</p>
        <h1 data-page-title="" className="mt-2 max-w-[24em] text-[25px] font-semibold leading-[1.3] tracking-[-0.01em] text-ink lg:text-[30px]">
          {titleText}
        </h1>
        <p className="mt-2 max-w-[44em] text-[13.5px] leading-[1.8] text-ink-3">{descText}</p>
        <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-4">
          <span className="num">
            {yearList.length > 1
              ? t(lang, `${yearList.length} years · ${count} games`, `${yearList.length} 届共 ${count} 款`)
              : t(lang, `${count} games`, `${count} 款`)}
          </span>
          <span aria-hidden="true">·</span>
          <span className="num">{t(lang, `Updated ${pick.updatedAt}`, `更新于 ${pick.updatedAt}`)}</span>
          {pick.sourceUrl && (
            <>
              <span aria-hidden="true">·</span>
              <a href={pick.sourceUrl} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-0.5 hover:text-accent">
                {t(lang, "Source", "数据来源")}
                <IconExternal size={11} />
              </a>
            </>
          )}
        </p>
      </header>

      <div className="mb-5 mt-4 flex flex-wrap items-center justify-between gap-2.5 lg:mt-5">
        <PillTabs
          layoutId="picks-switcher"
          size="sm"
          wrap
          label={t(lang, "Pick collections", "推荐专题切换")}
          active={pick.slug}
          className="min-w-0"
          items={switcher.map((tab) => ({
            key: tab.slug,
            label: t(lang, tab.labelEn ?? tab.titleEn ?? tab.label ?? tab.title, tab.label ?? tab.title),
            to: `/picks/${tab.slug}`,
            prefetchOnPress: true,
          }))}
        />
        <IntentLink
          to="/rankings"
          className="inline-flex shrink-0 items-center gap-1.5 text-[12.5px] font-medium text-ink-3 transition-colors hover:text-accent"
        >
          <IconChart size={13} />
          <span>{t(lang, "Genre Rankings", "全类型热度排行榜")}</span>
          <IconChevronRight size={12} />
        </IntentLink>
      </div>

      {yearList.length > 1 && currentYear && (
        <nav aria-label={t(lang, "Browse by year", "按年份查看")} className="mb-5 flex flex-wrap items-center gap-1.5">
          <span className="shrink-0 pr-1 text-[12px] font-medium text-ink-4">{t(lang, "Year", "年份")}</span>
          {yearList.map((year) => {
            const selected = year === currentYear.year;
            return (
              <IntentLink
                key={year}
                to={`/picks/${pick.slug}/${year}`}
                preventScrollReset
                aria-current={selected ? "page" : undefined}
                className={`num inline-flex h-8 shrink-0 items-center justify-center rounded-full border px-3 text-[12.5px] transition-colors ${
                  selected
                    ? "border-accent bg-accent font-semibold text-accent-contrast"
                    : "border-line bg-surface font-medium text-ink-2 hover:border-accent/40 hover:text-accent"
                }`}
              >
                {year}
              </IntentLink>
            );
          })}
        </nav>
      )}

      {currentYear ? (
        <>
          <YearSection key={currentYear.year} year={currentYear} />
          {(olderYear !== null || newerYear !== null) && (
            <nav aria-label={t(lang, "Adjacent years", "切换相邻年份")} className="mt-6 flex items-center justify-between gap-3 border-t border-line-soft pt-4 text-[13px] font-medium">
              {olderYear !== null ? (
                <IntentLink
                  to={`/picks/${pick.slug}/${olderYear}`}
                  className="inline-flex items-center gap-1 text-ink-2 transition-colors hover:text-accent"
                >
                  <IconChevronLeft size={14} />
                  <span className="num">{t(lang, String(olderYear), `${olderYear} 年`)}</span>
                </IntentLink>
              ) : (
                <span />
              )}
              {newerYear !== null ? (
                <IntentLink
                  to={`/picks/${pick.slug}/${newerYear}`}
                  className="inline-flex items-center gap-1 text-ink-2 transition-colors hover:text-accent"
                >
                  <span className="num">{t(lang, String(newerYear), `${newerYear} 年`)}</span>
                  <IconChevronRight size={14} />
                </IntentLink>
              ) : (
                <span />
              )}
            </nav>
          )}
        </>
      ) : (
        <ol className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:gap-4 side:grid-cols-2">
          {(pick.items ?? []).map((item, index) => (
            <PickCard key={`${item.rank}-${item.name}`} item={item} index={index} />
          ))}
        </ol>
      )}
    </div>
  );
}
