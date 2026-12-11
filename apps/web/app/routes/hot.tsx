import { useLoaderData } from "react-router";
import type { Route } from "./+types/hot";
import { IntentLink } from "../components/ui/IntentLink";
import { pickLocalized, type SiteLang } from "@gamesnews/contracts/locale";
import type { HotEntryView, HotResponse } from "@gamesnews/contracts/site";
import { beijingDate } from "@gamesnews/contracts/time";
import { shortAddresses } from "@gamesnews/contracts/addresses";
import { seoTitles, subjectAfter, withSubject } from "@gamesnews/site";
import { cachedPage, loadOr404 } from "../lib/api.server";
import { metaLang, t, useDocumentTitle, useLang } from "../lib/i18n";
import { pageReuse } from "../lib/page-reuse";
import { archiveLd, pageMeta, titled } from "../lib/seo";
import { monthDay, monthDayTime } from "../lib/format";
import { Badge } from "../components/ui/Badge";
import { EmptyState } from "../components/ui/Page";
import { IconChevronDown, IconInfo } from "../components/icons";
import { Sparkline } from "../features/hot/Sparkline";
import { Faces } from "../features/hot/Faces";
import { Delta } from "../features/hot/Delta";
import { PhoneBar } from "../components/shell/PhoneBar";
import { Picture } from "../components/ui/Picture";
import { ContentImage } from "../components/ui/ContentImage";
import { navUp } from "../components/shell/nav";
import { scrollBehavior } from "../lib/motion";
import type { Screen } from "../components/shell/screens";

export const handle: Screen = { tab: navUp("/hot").tab, name: "热点", nameEn: "Hot" };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ request }: { request: Request }) {
  return cachedPage(120, { hot: await loadOr404<HotResponse>("/api/site/hot", { signal: request.signal }) });
}

export function meta({ loaderData, matches, location }: Route.MetaArgs) {
  const lang = metaLang(matches, location);
  const hot = loaderData?.hot;
  const entries = hot?.entries ?? [];
  const lead = hot?.computedAt && entries.length
    ? t(
        lang,
        `${monthDay(beijingDate(hot.computedAt), undefined, "en")} trending stories: ${entries.slice(0, 3).map((e) => pickLocalized(lang, e.story.titleEn, e.story.title)).join("; ")}. `,
        `${subjectAfter(monthDay(beijingDate(hot.computedAt), undefined, "zh"), "热点", "zh")}：${entries.slice(0, 3).map((e) => e.story.title).join("；")}。`,
      )
    : "";
  const title = seoTitles(lang).hot;
  return pageMeta({
    lang,
    title,
    description: t(
      lang,
      `${lead}Top 10 gaming events by coverage momentum over the past ${hot?.windowHours ?? 48} hours.`,
      `${lead}${subjectAfter(hot ? `过去 ${hot.windowHours} 小时` : "近期", "圈", "zh")}讨论最多的 10 个事件：热度、走势，以及都有谁在报道。`,
    ),
    path: "/hot",
    image: "/og/pages/hot.png",
    jsonLd: entries.length ? archiveLd("/hot", title, entries.map((e) => ({ path: `/story/${e.story.publicId}`, name: pickLocalized(lang, e.story.titleEn, e.story.title) ?? e.story.title }))) : undefined,
  });
}

const BADGES: Record<HotEntryView["badges"][number], { label: string; labelEn: string; tone: "hot" | "accent" | "amber"; hint: string; hintEn: string }> = {
  surge: { label: "爆", labelEn: "Surge", tone: "hot", hint: "讨论快速增加", hintEn: "Coverage surging rapidly" },
  new: { label: "新", labelEn: "New", tone: "accent", hint: "首报 6 小时内", hintEn: "First reported within 6h" },
  rising: { label: "发酵中", labelEn: "Rising", tone: "amber", hint: "讨论仍在增加", hintEn: "Momentum still climbing" },
};

const RANK_COLOR = ["text-rank-1", "text-rank-2", "text-rank-3"];
const rankColor = (rank: number) => RANK_COLOR[rank - 1] ?? "text-rank-rest";
const pad = (rank: number) => String(rank).padStart(2, "0");

function Voices({ e }: { e: HotEntryView }) {
  const lang = useLang();
  const names = e.sourceNames.slice(0, 2);
  return (
    <span className="min-w-0 text-[12.5px] leading-snug text-ink-4">
      <span className="whitespace-nowrap">
        {names.length > 0 && <span className="text-ink-3">{names.join(lang === "en" ? ", " : "、")}</span>}
        {e.sourceCount > names.length
          ? t(lang, ` & ${e.sourceCount - names.length} more (${e.sourceCount} sources)`, ` 等 ${e.sourceCount} 个来源`)
          : names.length
            ? t(lang, "", " 报道")
            : t(lang, `${e.sourceCount} sources`, `${e.sourceCount} 个来源`)}
      </span>
      <span className="mx-1.5 text-line-strong">·</span>
      <span className="whitespace-nowrap">
        <span className="num">{e.participantCount}</span> {t(lang, e.participantCount === 1 ? "participant" : "participants", "位参与者")}
      </span>
    </span>
  );
}

function Badges({ e }: { e: HotEntryView }) {
  const lang = useLang();
  return e.badges.map((b) => (
    <Badge key={b} tone={BADGES[b].tone} title={t(lang, BADGES[b].hintEn, BADGES[b].hint)}>
      {t(lang, BADGES[b].labelEn, BADGES[b].label)}
    </Badge>
  ));
}

function storyTitleOf(e: HotEntryView, lang: SiteLang): string {
  return pickLocalized(lang, e.story.titleEn, e.story.title) ?? e.story.title;
}

/** The whole card opens the event; the title carries the link and stretches over the card. */
function StoryLink({ e, className }: { e: HotEntryView; className: string }) {
  const lang = useLang();
  return (
    <IntentLink viewTransition to={`/story/${e.story.publicId}`} className={`transition-colors after:absolute after:inset-0 after:content-[''] ${className}`}>
      {storyTitleOf(e, lang)}
    </IntentLink>
  );
}

function HeatPanel({ e }: { e: HotEntryView }) {
  const lang = useLang();
  const seen = e.spark.filter((v): v is number => v !== null);
  const peak = Math.max(...seen);
  const peakAt = e.spark.findIndex((v) => v === peak);
  return (
    <div className="order-first flex aspect-[2/1] flex-col rounded-panel bg-accent-softer p-4 ring-1 ring-inset ring-line-soft xl:order-none xl:aspect-[16/10] dark:bg-accent-soft">
      <div className="flex items-baseline justify-between text-[11.5px] text-ink-4">
        <span className="font-semibold text-ink-3">{t(lang, "24h Heat", "24 小时热度")}</span>
        <span>
          {t(lang, "Peak", "峰值")} <span className="mono text-ink-2">{Math.round(peak)}</span>
          {peakAt >= 0 && (
            <span>
              {" · "}
              {peakAt === e.spark.length - 1
                ? t(lang, "now", "当前")
                : t(lang, `${e.spark.length - 1 - peakAt}h ago`, `${e.spark.length - 1 - peakAt} 小时前`)}
            </span>
          )}
        </span>
      </div>
      <Sparkline values={e.spark} className="mt-3 min-h-0 w-full flex-1" />
      <div className="mt-2 flex justify-between text-[11px] text-ink-4">
        <span>{t(lang, "24h ago", "24 小时前")}</span>
        <span>{t(lang, "Now", "现在")}</span>
      </div>
    </div>
  );
}

function Lead({ e }: { e: HotEntryView }) {
  const lang = useLang();
  const panel = !e.image && !e.cover && e.spark.filter((v) => v !== null).length >= 3;
  const summaryText = pickLocalized(lang, e.summaryEn, e.summary);
  const latestText = pickLocalized(lang, e.latestEn, e.latest);
  const titleText = storyTitleOf(e, lang);
  return (
    <article className="card card-hover group relative flex flex-col overflow-hidden p-5 sm:p-6">
      <div className="flex items-center gap-2.5">
        <span className={`mono text-[12px] font-bold tracking-[0.16em] ${rankColor(e.rank)}`}>NO.{pad(e.rank)}</span>
        <Badges e={e} />
        <Delta trend={e.trend} pct={e.trendPct} className="ml-auto" />
      </div>
      <div className={`mt-4 grid gap-5 ${e.image || e.cover || panel ? "xl:grid-cols-[minmax(0,1fr)_minmax(0,0.72fr)] xl:gap-7" : ""}`}>
        <div className="min-w-0">
          <h2 className="text-[21px] font-bold leading-[1.4] tracking-[-0.01em] text-ink sm:text-[23px] lg:text-[25px] lg:leading-[1.38]">
            <StoryLink e={e} className="group-hover:text-accent" />
          </h2>
          {summaryText && <p className="mt-3 line-clamp-3 text-[14px] leading-[1.75] text-ink-3">{shortAddresses(summaryText)}</p>}
        </div>
        {e.image ? (
          <ContentImage image={e.image} alt={t(lang, `${titleText} illustration`, `${titleText}配图`)} priority maxWidth={1200} sizes="(min-width: 1280px) 320px, (min-width: 640px) 568px, calc(100vw - 74px)" className="order-first w-full xl:order-none" />
        ) : e.cover ? (
          <div className="order-first overflow-hidden well rounded-panel xl:order-none">
            <Picture src={e.cover.url} srcSet={e.cover.srcSet} sizes="(min-width: 1280px) 320px, (min-width: 1024px) calc(58vw - 180px), (min-width: 640px) 568px, calc(100vw - 74px)" width={e.cover.width ?? undefined} height={e.cover.height ?? undefined} alt="" loading="eager" fetchPriority="high" decoding="async" className="aspect-[16/9] size-full object-cover transition-transform duration-500 group-hover:scale-[1.02] xl:aspect-[16/10]" />
          </div>
        ) : (
          panel && <HeatPanel e={e} />
        )}
      </div>
      <div className="mt-auto flex flex-wrap items-end gap-x-6 gap-y-4 pt-5">
        <div className="min-w-0 flex-[1_1_18rem] space-y-2.5">
          {latestText && (
            <p className="line-clamp-2 text-[13px] leading-[1.7] text-ink-2">
              <span className="mr-2 text-[12px] font-semibold text-accent">{t(lang, "Latest", "最新进展")}</span>
              {latestText}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <Faces participants={e.participants} total={e.participantCount} size={24} />
            <Voices e={e} />
          </div>
        </div>
        <div className="flex w-full shrink-0 items-end justify-between gap-5 sm:ml-auto sm:w-auto sm:justify-end">
          {!panel && <Sparkline values={e.spark} className="h-10 w-[140px]" />}
          <div className="text-right">
            <div className="mono text-[34px] font-semibold leading-none tracking-[-0.03em] text-ink">{Math.round(e.heat)}</div>
            <div className="mt-1 text-[11.5px] text-ink-4">{t(lang, "Heat Index", "热度指数")}</div>
          </div>
        </div>
      </div>
    </article>
  );
}

function Runner({ e }: { e: HotEntryView }) {
  const lang = useLang();
  const summaryText = pickLocalized(lang, e.summaryEn, e.summary);
  const titleText = storyTitleOf(e, lang);
  return (
    <article className="card card-hover group relative flex flex-col px-5 py-4">
      <div className="flex items-center gap-2.5">
        <span className={`mono text-[12px] font-bold tracking-[0.16em] ${rankColor(e.rank)}`}>NO.{pad(e.rank)}</span>
        <Badges e={e} />
        <Delta trend={e.trend} pct={e.trendPct} className="ml-auto" />
      </div>
      <h2 className="mt-2.5 line-clamp-2 text-[16px] font-[650] leading-[1.5] text-ink">
        <StoryLink e={e} className="group-hover:text-accent" />
      </h2>
      {summaryText && <p className="mt-1.5 line-clamp-2 text-[13px] leading-[1.7] text-ink-3 lg:line-clamp-1">{shortAddresses(summaryText)}</p>}
      <ContentImage image={e.image} alt={t(lang, `${titleText} illustration`, `${titleText}配图`)} eager maxWidth={720} sizes="(min-width: 1024px) 240px, 160px" className="mt-2 w-40 lg:w-60" />
      <div className="mt-auto flex flex-wrap items-end justify-between gap-x-4 gap-y-2 pt-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <Faces participants={e.participants} total={e.participantCount} size={20} />
          <span className="text-[12px] text-ink-4">
            <span className="whitespace-nowrap"><span className="num">{e.sourceCount}</span> {t(lang, e.sourceCount === 1 ? "source" : "sources", "个来源")}</span> ·{" "}
            <span className="whitespace-nowrap"><span className="num">{e.participantCount}</span> {t(lang, e.participantCount === 1 ? "participant" : "participants", "位参与者")}</span>
          </span>
        </div>
        <div className="ml-auto flex items-end gap-3">
          <Sparkline values={e.spark} className="h-7 w-[92px]" />
          <span className="mono text-[24px] font-semibold leading-none tracking-[-0.02em] text-ink">{Math.round(e.heat)}</span>
        </div>
      </div>
    </article>
  );
}

function Row({ e }: { e: HotEntryView }) {
  const lang = useLang();
  const summaryText = pickLocalized(lang, e.summaryEn, e.summary);
  const titleText = storyTitleOf(e, lang);
  return (
    <li className="cv-row group relative grid grid-cols-[30px_minmax(0,1fr)] items-start gap-x-3 px-4 py-3 transition-colors hover:bg-bg-sunk/70 sm:px-5 wide:grid-cols-[44px_minmax(0,1fr)_auto_104px_76px] wide:items-center wide:gap-x-6 wide:px-6 wide:py-3.5 dark:hover:bg-bg-muted/40">
      <span className={`mono text-[16px] font-semibold leading-[24px] wide:text-[17px] ${rankColor(e.rank)}`} aria-label={t(lang, `Rank #${e.rank}`, `热度排名第 ${e.rank} 位`)}>
        {pad(e.rank)}
      </span>
      <div className="min-w-0">
        <h3 className="text-[15px] font-[650] leading-[1.55] text-ink">
          <StoryLink e={e} className="group-hover:text-accent" />
          {e.badges.length > 0 && (
            <span className="ml-2 inline-flex translate-y-[-2px] gap-1 align-middle">
              <Badges e={e} />
            </span>
          )}
        </h3>
        {summaryText && <p className="mt-0.5 line-clamp-2 text-[13px] leading-[1.65] text-ink-4 wide:line-clamp-1">{shortAddresses(summaryText)}</p>}
        <ContentImage image={e.image} alt={t(lang, `${titleText} illustration`, `${titleText}配图`)} maxWidth={480} sizes="160px" className="mt-2 w-40" />
        <div className="mt-2 flex items-center gap-2.5 wide:hidden">
          <Faces participants={e.participants} total={e.participantCount} size={20} />
          <span className="text-[12px] text-ink-4">
            <span className="num">{e.sourceCount}</span> {t(lang, e.sourceCount === 1 ? "source" : "sources", "个来源")}
          </span>
          <span className="ml-auto flex items-center gap-2">
            <span className="mono text-[17px] font-semibold leading-none text-ink">{Math.round(e.heat)}</span>
            <Delta trend={e.trend} pct={e.trendPct} />
          </span>
        </div>
      </div>
      <div className="hidden items-center gap-2.5 wide:flex">
        <Faces participants={e.participants} total={e.participantCount} size={20} />
      </div>
      <Sparkline values={e.spark} className="hidden h-7 w-[104px] wide:block" />
      <div className="hidden flex-col items-end gap-1 wide:flex">
        <span className="mono text-[20px] font-semibold leading-none tracking-[-0.02em] text-ink">{Math.round(e.heat)}</span>
        <Delta trend={e.trend} pct={e.trendPct} />
      </div>
    </li>
  );
}

function showMethod() {
  const method = document.getElementById("hot-method") as HTMLDetailsElement | null;
  if (!method) return;
  method.open = true;
  method.scrollIntoView({ behavior: scrollBehavior(), block: "center" });
}

export default function HotPage() {
  const lang = useLang();
  const { hot } = useLoaderData<typeof loader>();
  useDocumentTitle(titled(seoTitles(lang).hot, lang));
  const [lead, ...rest] = hot.entries;
  const runners = rest.slice(0, 2);
  const others = rest.slice(2);
  return (
    <div className="pb-10">
      <PhoneBar
        title={t(lang, "Hot", "热点")}
        large
        sub={
          <>
            {lang === "en"
              ? `Top ${hot.entries.length || 10} gaming stories over the past ${hot.windowHours}h`
              : <>过去 {hot.windowHours}{`${subjectAfter(" 小时", "圈", "zh")}讨论最多的 `}{hot.entries.length || 10} 件事</>}
            {hot.computedAt && (
              <>
                {" · "}
                {t(lang, <>updated <span className="num">{monthDayTime(hot.computedAt, "en")}</span></>, <><span className="num">{monthDayTime(hot.computedAt, "zh")}</span> 更新</>)}
              </>
            )}
          </>
        }
        actions={
          <button type="button" onClick={showMethod} className="flex h-11 items-center gap-1 px-3 text-[14px] text-accent active:opacity-50">
            <IconInfo size={17} /> {t(lang, "Method", "怎么算")}
          </button>
        }
      />
      <header className="hidden flex-wrap items-end justify-between gap-x-6 gap-y-2 pb-5 pt-1 lg:flex">
        <div>
          <div data-hot-status-label="" className="flex items-center gap-2 text-[12px] font-semibold tracking-[0.08em] text-hot">
            <span className="relative flex size-2" aria-hidden="true">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-hot opacity-30" />
              <span className="relative inline-flex size-2 rounded-full bg-hot" />
            </span>
            {t(lang, "LIVE HEAT", "实时热度")}
          </div>
          <h1 className="mt-1.5 text-[24px] font-bold leading-[1.3] tracking-[-0.01em] text-ink lg:text-[26px]">
            {t(lang, "Trending Topics", withSubject("热点榜", "zh"))}
          </h1>
          <p className="mt-1.5 text-[13.5px] text-ink-3">
            {t(
              lang,
              `Top ${hot.entries.length || 10} gaming stories by discussion momentum over the past ${hot.windowHours} hours`,
              `过去 ${hot.windowHours} 小时，${withSubject("圈", "zh")}讨论最多的 ${hot.entries.length || 10} 件事`,
            )}
          </p>
        </div>
        {hot.computedAt && (
          <p className="text-[12px] text-ink-4">
            {t(lang, <>Updated <span className="num">{monthDayTime(hot.computedAt, "en")}</span> · Ranked by heat</>, <><span className="num">{monthDayTime(hot.computedAt, "zh")}</span> 更新 · 按讨论热度排序</>)}
          </p>
        )}
      </header>

      {!lead ? (
        <div className="card rounded-sheet">
          <EmptyState title={t(lang, "No trending stories right now", "暂时没有热点")}>
            {t(lang, "No events have reached the multi-source heat threshold yet.", "还没有足够多来源共同讨论的事件。")}
          </EmptyState>
        </div>
      ) : (
        <>
          <section aria-label={t(lang, "Top 3 trending", "热度前三")} className="grid grid-cols-1 gap-3 lg:grid-cols-12 lg:gap-4">
            <div className="grid grid-cols-1 lg:col-span-7 lg:row-span-2 xl:col-span-8">
              <Lead e={lead} />
            </div>
            {runners.map((e) => (
              <div key={e.story.publicId} className="grid grid-cols-1 lg:col-span-5 xl:col-span-4">
                <Runner e={e} />
              </div>
            ))}
          </section>

          {others.length > 0 && (
            <section aria-label={t(lang, "More trending stories", "其余热点")} className="mt-6 lg:mt-7">
              <div className="mb-3 flex items-baseline justify-between px-1">
                <h2 className="text-[15px] font-semibold text-ink">
                  {t(lang, "More Stories", "继续看")} <span className="num font-normal text-ink-4">No.{pad(others[0]!.rank)}–{pad(others[others.length - 1]!.rank)}</span>
                </h2>
                <span className="hidden text-[12px] text-ink-4 wide:block">{t(lang, "Voices · 24h Trend · Heat Index", "参与者 · 24 小时走势 · 热度指数")}</span>
              </div>
              <ol className="card divide-y divide-line-soft overflow-hidden">
                {others.map((e) => (
                  <Row key={e.story.publicId} e={e} />
                ))}
              </ol>
            </section>
          )}
        </>
      )}

      <details id="hot-method" className="disclosure group/method mt-8 scroll-mt-[calc(var(--bar-h)+16px)] text-[12px] text-ink-4">
        <summary className="flex items-center gap-1.5 py-1 transition-colors hover:text-ink-2">
          <IconInfo size={15} />
          {t(lang, "How heat is calculated", "热度是怎么算的？")}
          <span className="ml-auto inline-flex items-center gap-0.5">
            <span className="group-open/method:hidden">{t(lang, "Methodology", "了解榜单")}</span>
            <span className="hidden group-open/method:inline">{t(lang, "Collapse", "收起")}</span>
            <IconChevronDown size={13} className="transition-transform duration-200 group-open/method:rotate-180" />
          </span>
        </summary>
        <div className="max-w-[760px] space-y-2 pb-2 pl-[21px] pt-2 leading-[1.75] text-ink-3">
          <p>
            {t(
              lang,
              "Heat measures how many distinct outlets and accounts are discussing the same story: repeat posts from the same outlet count once, newer coverage weighs more, and scores halve every 24 hours. It measures attention volume rather than reporting quality.",
              "热度看的是有多少账号和机构在讨论同一件事：同一家重复发只算一次，越近的讨论分量越重，每过 24 小时减半。它反映讨论有多热闹，不代表报道质量。",
            )}
          </p>
          <p>
            {t(
              lang,
              "The ranking scans the past 48 hours. Sparklines compare only continuously observed sources; when comparable history is insufficient, no line is drawn.",
              "榜单只看过去 48 小时。走势只拿同一批一直在看的来源比较，反映的是我们看得到的范围，不代表全网人数；没有可比的历史时，不画走势线。",
            )}
          </p>
          <p>
            {t(
              lang,
              "The visible list shows readable articles, while additional heat-only signals also contribute; multiple accounts belonging to one publisher merge into one participant.",
              "来源名单只列能公开阅读的报道；参与讨论的还有一些不在名单里展示的账号和机构。同一家机构在不同平台发帖合并算一家，所以参与者可能比来源还少。点进事件，可以看各方的报道和观点。",
            )}
          </p>
          <dl className="flex flex-wrap gap-x-5 gap-y-1.5 pt-1">
            {Object.values(BADGES).map((b) => (
              <div key={b.label} className="flex items-center gap-1.5">
                <dt>
                  <Badge tone={b.tone}>{t(lang, b.labelEn, b.label)}</Badge>
                </dt>
                <dd>{t(lang, b.hintEn, b.hint)}</dd>
              </div>
            ))}
          </dl>
        </div>
      </details>
    </div>
  );
}
