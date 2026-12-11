// One report with a newspaper's structure in the site's own look: a nameplate with its 报眼 (the box
// beside it for the issue and date), a band of the issue's figures, the front page (the lead, today's
// highlights and the page index), then one page per section in two columns, the neighbouring issues
// and a colophon. Colours, type and components are the site's; only the structure is a paper's.
// Rules are hairlines in two weights: line-strong closes the masthead and underlines a page's heading
// and the neighbours; line parts stories, columns and list rows. Nothing is set in solid ink. Stories
// sit in rows of two whose rules run across the page, each story as tall as its neighbour.
import { IntentLink } from "../../components/ui/IntentLink";
import { createContext, useContext, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { DEFAULT_LANG, pickLocalized, type SiteLang } from "@gamesnews/contracts/locale";
import { reportName, type ReportCitation, type ReportDetail, type ReportNavigationEntry } from "@gamesnews/contracts/site";
import { reportsCopy, seoTitles, siteCopy, subjectAfter, withSubject } from "@gamesnews/site";
import { linkMentions, type MentionRun } from "@gamesnews/contracts/mentions";
import { MentionText } from "../../components/ui/MentionText";
import { Badge } from "../../components/ui/Badge";
import { IconArrowLeft, IconArrowRight, IconArrowUpRight } from "../../components/icons";
import { Kicker } from "../../components/ui/Kicker";
import type { OutlineEntry } from "../../components/ui/OutlineSheet";
import { SourceAvatar } from "../../components/ui/SourceAvatar";
import { Halftone } from "./Halftone";
import { Nameplate } from "./Nameplate";
import { IssueDots } from "./IssueDots";
import { Picture } from "../../components/ui/Picture";
import { ContentImage } from "../../components/ui/ContentImage";
import { monthDay } from "../../lib/format.ts";
import { t, useLang } from "../../lib/i18n";
import { dateLine, dateMark, editionText, headline, metricItems, mottoText, neighbourLabel, reportPath, shortDay } from "./format";

const pad = (n: number) => String(n).padStart(2, "0");
const keyOf = (c: ReportCitation) => c.itemId ?? c.title;
const anchorOf = (c: ReportCitation) => (c.itemId ? `r-${c.itemId}` : null);
const LINK = "inline-flex min-h-7 items-center gap-0.5 font-medium transition-colors hover:text-accent";
const before = (phrase: string, noun: string) => phrase.slice(0, -noun.length);
const withdrawnNote = (lang: SiteLang) => t(lang, "Content removed or restricted at source request.", "该内容已按来源方要求下架或调整展示方式。");

function Masthead({ report, index, quiet }: { report: ReportDetail; index: ReportNavigationEntry[]; quiet: boolean }) {
  const lang = useLang();
  const mark = dateMark(report.kind, report.key, lang);
  return (
    <header className="pt-5 lg:pt-0">
      <div className="flex items-center justify-between gap-4 text-[12px] text-ink-4">
        <span className="num">{dateLine(report.kind, report.key, lang)}</span>
        <span className="hidden tracking-[0.3em] @[640px]:inline">{mottoText(report.kind, lang)}</span>
        <span>{editionText(report.kind, lang)}</span>
      </div>

      <div className="flex items-stretch justify-between gap-5 py-6 @[880px]:gap-10 @[880px]:py-8">
        <div className="flex min-w-0 flex-col justify-center">
          <h1 id="report-start" className="scroll-mt-[calc(var(--bar-h)+1.5rem)]">
            <span className="sr-only">
              {seoTitles(lang).latestReport(report.kind, dateLine(report.kind, report.key, lang))}
            </span>
            <Nameplate which={report.kind} className="block h-[44px] w-auto @[520px]:h-[58px] @[880px]:h-[74px] @[1040px]:h-[84px]" />
          </h1>
          <p className="mt-3 text-[11.5px] tracking-[0.36em] text-ink-4 @[880px]:mt-4 @[880px]:text-[12.5px]">{reportsCopy(lang).imprint}</p>
        </div>
        <div className="flex shrink-0 items-stretch well rounded-panel">
          <div className="flex w-[112px] flex-col items-center justify-center px-2 py-3 text-center @[880px]:w-[150px] @[880px]:py-4">
            <span className="text-[11px] tracking-[0.2em] text-ink-4">{t(lang, `Issue #${report.issueNumber}`, `第 ${report.issueNumber} 期`)}</span>
            <Halftone seed={`${report.kind}-${report.key}-date`} className="num mt-2 whitespace-nowrap text-[44px] font-black leading-[0.95] tracking-[-0.04em] text-ink @[880px]:text-[64px]">
              {mark.figure}
            </Halftone>
            <span className="mt-2 text-[11.5px] text-ink-2">{mark.top}</span>
            <span className="text-[11.5px] text-ink-4">{mark.bottom}</span>
          </div>
          <IssueDots kind={report.kind} reportKey={report.key} issueNumber={report.issueNumber} index={index} className="hidden w-[176px] border-l border-line px-4 py-4 @[760px]:block @[880px]:w-[196px]" />
        </div>
      </div>

      {quiet ? (
        <div aria-hidden="true" className="border-t border-line-strong" />
      ) : (
        <div className="flex flex-wrap items-baseline gap-x-8 gap-y-1.5 border-y border-line-strong py-3">
          {metricItems(report.metrics, lang).map((m) => (
            <span key={m.unit} className="inline-flex items-baseline gap-1.5 whitespace-nowrap">
              <span className="num text-[22px] font-bold leading-none tracking-[-0.02em] text-ink @[880px]:text-[24px]">{m.value}</span>
              <span className="text-[12px] text-ink-4">{m.unit}</span>
            </span>
          ))}
          <span className="ml-auto whitespace-nowrap text-[12px] text-ink-4">{t(lang, `~${report.readingMinutes} min read`, `约 ${report.readingMinutes} 分钟读完`)}</span>
        </div>
      )}
    </header>
  );
}

/** Source face and name, and the site's Official mark when first-hand. */
function Source({ c, size = 16 }: { c: ReportCitation; size?: number }) {
  const lang = useLang();
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <SourceAvatar name={c.sourceName} iconUrl={c.sourceIconUrl} iconSrcSet={c.sourceIconSrcSet} size={size} />
      <span className="truncate">{c.sourceName}</span>
      {c.firstParty && <Badge tone="accent">{t(lang, "Official", "一手")}</Badge>}
    </span>
  );
}

function Original({ c, className = "" }: { c: ReportCitation; className?: string }) {
  const lang = useLang();
  const titleText = pickLocalized(lang, c.titleEn, c.title) ?? c.title;
  return (
    <a href={c.sourceUrl} target="_blank" rel="noopener noreferrer" aria-label={t(lang, `Read original at ${c.sourceName}: ${titleText} (new tab)`, `阅读${c.sourceName}原文：${titleText}（新标签页）`)} className={`${LINK} text-[12.5px] text-ink-3 ${className}`}>
      {t(lang, "Source", "原文")} <IconArrowUpRight size={12} />
    </a>
  );
}

function Related({ items, className = "" }: { items: ReportCitation[]; className?: string }) {
  const lang = useLang();
  return (
    <ul className={`space-y-1.5 ${className}`}>
      {items.map((r) => {
        const titleText = pickLocalized(lang, r.titleEn, r.title) ?? r.title;
        return (
          <li key={keyOf(r)} className="flex gap-2.5 text-[13.5px] leading-[1.65]">
            <span className="mt-[9px] size-1 shrink-0 rounded-full bg-ink-4" aria-hidden="true" />
            <span className="min-w-0">
              {r.available && r.itemId ? (
                <IntentLink viewTransition to={`/items/${r.itemId}`} className="text-ink-2 transition-colors hover:text-accent">
                  {titleText}
                </IntentLink>
              ) : (
                <span title={withdrawnNote(lang)} className="text-ink-4 line-through">{titleText}</span>
              )}
              {r.available && <span className="ml-2 text-[12px] text-ink-4">{r.sourceName}</span>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** How many more sources reported the entry's event, and whether an earlier daily covered it. */
function Coverage({ c }: { c: ReportCitation }) {
  const lang = useLang();
  const otherLabel = t(lang, `${c.otherSources} more ${c.otherSources === 1 ? "source" : "sources"}`, `另外 ${c.otherSources} 家也报道了`);
  return (
    <>
      {!!c.otherSources && (c.storyId
        ? <IntentLink viewTransition to={`/story/${c.storyId}`} className="shrink-0 text-ink-4 transition-colors hover:text-accent">{otherLabel}</IntentLink>
        : <span className="shrink-0 text-ink-4">{otherLabel}</span>)}
      {c.followUp && <Badge title={t(lang, `First covered on ${monthDay(c.followUp, undefined, "en")}; new development`, `${monthDay(c.followUp, undefined, "zh")}的日报报道过这件事，这里是新进展`)}>{t(lang, "Update", "跟进")}</Badge>}
    </>
  );
}

/** One story: source, headline, at most four lines of summary, and the original at the foot. */
function Story({ c, slot, dated, className = "" }: { c: ReportCitation; slot: string; dated: boolean; className?: string }) {
  const lang = useLang();
  const titleText = pickLocalized(lang, c.titleEn, c.title) ?? c.title;
  const summaryText = pickLocalized(lang, c.summaryEn, c.summary);
  return (
    <article id={anchorOf(c) ?? undefined} className={`flex min-w-0 scroll-mt-[calc(var(--bar-h)+1.5rem)] flex-col py-6 ${className}`}>
      <div className="flex items-center gap-2 text-[12px] text-ink-3">
        <Source c={c} />
        {c.available && <Coverage c={c} />}
        {dated && c.publishedAt && <span className="num ml-auto shrink-0 text-ink-4">{shortDay(c.publishedAt)}</span>}
      </div>
      {c.available ? (
        <>
          <h3 className="mt-3 text-[19px] font-bold leading-[1.5] tracking-[-0.01em] text-ink [text-wrap:pretty] @[880px]:text-[20px]">
            {c.itemId ? (
              <IntentLink viewTransition to={`/items/${c.itemId}`} className="transition-colors hover:text-accent">
                {titleText}
              </IntentLink>
            ) : (
              titleText
            )}
          </h3>
          {c.image && <ContentImage image={c.image} alt={titleText} maxWidth={480} sizes="160px" className="mt-3 w-40 max-w-full" />}
          {summaryText && <p className="mt-2 line-clamp-4 text-[15px] leading-[1.85] text-ink-2 @[560px]:text-justify"><Prose slot={slot} text={summaryText} /></p>}
          {!!c.related?.length && <Related items={c.related} className="mt-3" />}
          <div className="mt-auto pt-3">
            <Original c={c} />
          </div>
        </>
      ) : (
        <p className="mt-3 text-[14px] leading-relaxed text-ink-4">
          <span className="line-through">{titleText}</span> · {withdrawnNote(lang)}
        </p>
      )}
    </article>
  );
}

/**
 * Rows of two once the page is wide enough: both cells as tall as the taller, a hairline between them
 * and one rule under the row across the whole page, even under a single cell.
 */
export function Rows<T>({ items, children }: { items: T[]; children: (item: T, cell: string) => ReactNode }) {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += 2) rows.push(items.slice(i, i + 2));
  return (
    <div>
      {rows.map((row, r) => (
        <div key={r} className="grid border-b border-line @[760px]:grid-cols-2">
          {row.map((item, i) => children(item, i === 0 ? "@[760px]:pr-10 @[1040px]:pr-12" : "border-t border-line @[760px]:border-l @[760px]:border-t-0 @[760px]:pl-10 @[1040px]:pl-12"))}
        </div>
      ))}
    </div>
  );
}

interface Page {
  id: string;
  label: string;
  summary: string | null;
  items: ReportCitation[];
}

/**
 * The story an issue leads with: the item it names.
 * Only a public item leads: a withdrawn one stays in its page, marked.
 */
function leadStoryOf(report: ReportDetail): ReportCitation | null {
  if (!report.leadItemId) return null;
  return report.sections.flatMap((s) => s.items).find((c) => c.itemId === report.leadItemId && c.available) ?? null;
}

function dekOf(report: ReportDetail, leadStory: ReportCitation | null, lang: SiteLang): string | null {
  const leadParagraph = pickLocalized(lang, report.lead?.leadParagraphEn, report.lead?.leadParagraph);
  const storySummary = leadStory ? pickLocalized(lang, leadStory.summaryEn, leadStory.summary) : null;
  const overview = pickLocalized(lang, report.overviewEn, report.overview);
  return report.kind === "daily" || !leadStory ? (leadParagraph ?? storySummary ?? overview) : storySummary;
}

/** The issue's own paragraphs with the names they link, by where each stands (ReportPaper). */
const Linked = createContext<ReadonlyMap<string, MentionRun[]>>(new Map());

function Prose({ slot, text }: { slot: string; text: string }) {
  const runs = useContext(Linked).get(slot);
  return runs ? <MentionText runs={runs} /> : text;
}

/**
 * Sections as pages. A story cited twice appears once, and
 * the story leading the front page is not repeated inside.
 */
function pagesOf(report: ReportDetail, leadStory: ReportCitation | null, lang: SiteLang = DEFAULT_LANG): Page[] {
  const seen = new Set<string>(leadStory ? [keyOf(leadStory)] : []);
  return report.sections
    .map((s, i) => ({
      id: `s-${i + 1}`,
      label: pickLocalized(lang, s.labelEn, s.label) ?? s.label,
      summary: pickLocalized(lang, s.summaryEn, s.summary),
      items: s.items
        .filter((c) => {
          const k = keyOf(c);
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        }),
    }))
    .filter((p) => p.items.length > 0);
}

function LeadPicture({ cover, onError, priority = false, className = "" }: { cover: NonNullable<ReportDetail["cover"]>; onError: () => void; priority?: boolean; className?: string }) {
  const lang = useLang();
  const ratio = cover.width && cover.height ? cover.width / cover.height : 16 / 9;
  const shown = ratio >= 1.25 ? Math.min(2, Math.max(1.6, ratio)) : Math.max(0.8, ratio);
  const caption = pickLocalized(lang, cover.captionEn, cover.caption);
  return (
    <figure className={className}>
      <div className="overflow-hidden well rounded-panel" style={{ aspectRatio: shown }}>
        <Picture src={cover.url} srcSet={cover.srcSet}
          sizes={priority ? "(min-width: 1700px) 780px, (min-width: 1580px) calc(100vw - 920px), (min-width: 1420px) calc(100vw - 880px), (min-width: 1176px) calc(100vw - 540px), (min-width: 1140px) calc(100vw - 600px), (min-width: 941px) calc(100vw - 260px), (min-width: 700px) calc(100vw - 144px), (min-width: 640px) 608px, calc(100vw - 32px)" :"auto, (min-width: 1180px) 300px, (min-width: 640px) 608px, calc(100vw - 32px)"}
          width={cover.width ?? undefined} height={cover.height ?? undefined}
          alt="" loading={priority ? "eager" : "lazy"} fetchPriority={priority ? "high" : "auto"} decoding="async" onError={onError} className="size-full object-cover" />
      </div>
      {caption && <figcaption className="mt-2.5 line-clamp-2 text-[12.5px] leading-[1.6] text-ink-4">{t(lang, `Caption · ${caption}`, `图 · ${caption}`)}</figcaption>}
    </figure>
  );
}

function Overview({ text }: { text: string }) {
  const lang = useLang();
  return (
    <section aria-label={t(lang, "Overview", "本期导读")} className="border-b border-line py-7 @[880px]:py-9">
      <Kicker>{t(lang, "Overview", "本期导读")}</Kicker>
      <p className="mt-4 max-w-[46em] text-[16.5px] leading-[1.9] text-ink-2 @[560px]:text-justify @[880px]:text-[17.5px]"><Prose slot="overview" text={text} /></p>
    </section>
  );
}

/** The front page: the lead beside a column of highlights and the index of pages. */
function FrontPage({ report, pages, leadStory, count }: { report: ReportDetail; pages: Page[]; leadStory: ReportCitation | null; count: number }) {
  const lang = useLang();
  const daily = report.kind === "daily";
  const byEvent = daily || !!leadStory;
  const [broken, setBroken] = useState<string | null>(null);
  const cover = report.cover && report.cover.url !== broken ? report.cover : null;
  const wide = !cover?.width || !cover.height || cover.width / cover.height >= 1.25;
  const title = pickLocalized(lang, report.lead?.titleEn, report.lead?.title)
    ?? (leadStory ? pickLocalized(lang, leadStory.titleEn, leadStory.title) : null)
    ?? headline(report.kind, report.key, count, lang);
  const dek = dekOf(report, leadStory, lang);
  const highlights = report.highlights.filter((h) => !leadStory || keyOf(h) !== keyOf(leadStory)).slice(0, 3);
  const inPage = new Set(pages.flatMap((p) => p.items.map((c) => c.itemId)).filter(Boolean));
  const period = daily ? t(lang, "Today's", "今日") : report.kind === "weekly" ? t(lang, "This week's", "本周") : t(lang, "This month's", "本月");
  const index = [
    ...pages.map((p) => ({ id: p.id, label: p.label, n: lang === "en" ? `${p.items.length}` : `${p.items.length} 件` })),
    ...(report.flashes.length > 0 ? [{ id: "s-flash", label: t(lang, "Briefs", "快讯"), n: lang === "en" ? `${report.flashes.length}` : `${report.flashes.length} 条` }] : []),
  ];

  return (
    <section aria-label={t(lang, "Front Page", "头版")} className="grid @[880px]:grid-cols-[minmax(0,1fr)_300px] @[1040px]:grid-cols-[minmax(0,1fr)_340px]">
      <div id={leadStory ? (anchorOf(leadStory) ?? undefined) : undefined} className="flex min-w-0 scroll-mt-[calc(var(--bar-h)+1.5rem)] flex-col py-7 @[880px]:border-r @[880px]:border-line @[880px]:py-10 @[880px]:pr-10">
        <Kicker>{byEvent ? t(lang, "Lead Story", "头条") : t(lang, "Overview", "本期导读")}</Kicker>
        {cover && wide && <LeadPicture cover={cover} onError={() => setBroken(cover.url)} priority className="order-2 mt-5 @[560px]:order-1" />}
        <h2 className="order-1 mt-4 text-[32px] font-black leading-[1.28] tracking-[-0.03em] text-ink [text-wrap:balance] @[520px]:text-[40px] @[560px]:order-2 @[1040px]:text-[48px] @[1040px]:leading-[1.22]">
          {leadStory?.itemId ? (
            <IntentLink viewTransition to={`/items/${leadStory.itemId}`} className="transition-colors hover:text-accent">
              {title}
            </IntentLink>
          ) : (
            title
          )}
        </h2>
        {!cover && leadStory?.image && <ContentImage image={leadStory.image} alt={pickLocalized(lang, leadStory.titleEn, leadStory.title) ?? leadStory.title} priority maxWidth={480} sizes="160px" className="order-2 mt-5 w-40 max-w-full" />}
        {dek && (
          <div className={cover && !wide ? "order-3 mt-6 grid gap-6 @[640px]:grid-cols-[minmax(0,1fr)_minmax(0,38%)] @[880px]:mt-7" : "order-3"}>
            <p className={`text-[16.5px] leading-[1.9] text-ink-2 @[880px]:text-[17.5px] ${cover && !wide ? "" : "mt-6 @[560px]:text-justify @[880px]:mt-7"}`}><Prose slot="dek" text={dek} /></p>
            {cover && !wide && <LeadPicture cover={cover} onError={() => setBroken(cover.url)} />}
          </div>
        )}
        {leadStory && (
          <div className="order-4 mt-5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-ink-3">
            <Source c={leadStory} size={18} />
            <Coverage c={leadStory} />
            <Original c={leadStory} />
          </div>
        )}
        {!!leadStory?.related?.length && <Related items={leadStory.related} className="order-5 mt-5 border-t border-line pt-4" />}
      </div>

      <aside className="min-w-0 border-t border-line py-7 @[880px]:border-t-0 @[880px]:py-10 @[880px]:pl-8">
        {highlights.length > 0 && (
          <>
            <Kicker>{t(lang, `${period} Highlights`, `${period}看点`)}</Kicker>
            <ol className="mt-2">
              {highlights.map((h, i) => {
                const anchor = anchorOf(h);
                const to = anchor && inPage.has(h.itemId) ? `#${anchor}` : h.itemId ? `/items/${h.itemId}` : h.sourceUrl;
                const hTitle = pickLocalized(lang, h.titleEn, h.title) ?? h.title;
                if (!h.available) {
                  return (
                    <li key={keyOf(h)} className="flex gap-3.5 border-b border-line py-4">
                      <span className="num w-6 shrink-0 text-[26px] font-black leading-[0.95] tracking-[-0.03em] text-ink-4">{i + 1}</span>
                      <span className="min-w-0 text-[13.5px] leading-[1.55] text-ink-4">
                        <span className="line-through">{hTitle}</span>
                        <span className="mt-1 block text-[12px]">{withdrawnNote(lang)}</span>
                      </span>
                    </li>
                  );
                }
                return (
                  <li key={keyOf(h)}>
                    <Link to={to} viewTransition={to.startsWith("/")} className="group flex gap-3.5 border-b border-line py-4">
                      <span className="num w-6 shrink-0 text-[26px] font-black leading-[0.95] tracking-[-0.03em] text-accent">{i + 1}</span>
                      <span className="min-w-0">
                        <span className="block text-[15px] font-bold leading-[1.55] text-ink transition-colors group-hover:text-accent">{hTitle}</span>
                        <span className="mt-1.5 block truncate text-[12px] text-ink-4">{h.sourceName}</span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ol>
          </>
        )}
        {index.length > 0 && (
          <nav aria-label={t(lang, "Sections", "本期版面")} className={highlights.length > 0 ? "mt-8" : ""}>
            <Kicker>{t(lang, "Sections", "本期版面")}</Kicker>
            <ol className="mt-3">
              {index.map((p, i) => (
                <li key={p.id}>
                  <a href={`#${p.id}`} className="group flex items-baseline gap-2 py-1.5 text-[13.5px]">
                    <span className="num w-7 shrink-0 text-[14px] font-bold text-ink">{pad(i + 1)}</span>
                    <span className="min-w-0 flex-1 truncate text-ink-2 transition-colors group-hover:text-accent">{p.label}</span>
                    <span className="num shrink-0 text-[12px] text-ink-4">{p.n}</span>
                  </a>
                </li>
              ))}
            </ol>
          </nav>
        )}
      </aside>
    </section>
  );
}

function QuietFront({ lead }: { lead: NonNullable<ReportDetail["lead"]> }) {
  const lang = useLang();
  const title = pickLocalized(lang, lead.titleEn, lead.title) ?? lead.title;
  const paragraph = pickLocalized(lang, lead.leadParagraphEn, lead.leadParagraph);
  return (
    <section aria-label={t(lang, "Front Page", "头版")} className="pt-10 @[880px]:pt-16">
      <h2 className="text-[32px] font-black leading-[1.28] tracking-[-0.03em] text-ink [text-wrap:balance] @[520px]:text-[40px] @[1040px]:text-[48px] @[1040px]:leading-[1.22]">
        {title}
      </h2>
      {paragraph && <p className="mt-6 max-w-[46em] text-[16.5px] leading-[1.9] text-ink-2 @[880px]:mt-7 @[880px]:text-[17.5px]">{paragraph}</p>}
    </section>
  );
}

/** A page of the report: its number in the accent beside its name. */
export function SectionPage({ id, no, label, children }: { id: string; no?: number; label: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-t`} className="scroll-mt-[calc(var(--bar-h)+1.5rem)] pt-12 @[880px]:pt-16">
      <header className="flex items-baseline gap-3 border-b border-line-strong pb-3 @[880px]:gap-4">
        {no !== undefined && <span className="num text-[26px] font-black leading-none tracking-[-0.03em] text-accent @[880px]:text-[30px]">{pad(no)}</span>}
        <h2 id={`${id}-t`} className="min-w-0 text-[24px] font-black leading-[1.25] tracking-[-0.02em] text-ink @[880px]:text-[28px]">
          {label}
        </h2>
      </header>
      {children}
    </section>
  );
}

/** Two columns with a hairline between them, once the page is wide enough (快讯). */
const COLUMNS = "@[760px]:columns-2 @[760px]:gap-x-12 @[760px]:[column-rule:1px_solid_var(--line)]";

/** Issues change through these links, never by a sideways swipe: on iOS that would fight the edge swipe back. */
function Neighbours({ report, index }: { report: ReportDetail; index: ReportNavigationEntry[] }) {
  const lang = useLang();
  const titleOf = (key: string) => {
    const entry = index.find((e) => e.key === key);
    return (entry ? pickLocalized(lang, entry.titleEn, entry.title) : null) ?? `${withSubject(reportName(report.kind, lang), lang)} · ${key}`;
  };
  const cell = "group flex min-w-0 flex-col py-6";
  const title = "mt-2.5 line-clamp-2 text-[16px] font-bold leading-[1.5] text-ink transition-colors group-hover:text-accent @[880px]:text-[18px]";
  return (
    <nav aria-label={report.kind === "daily" ? t(lang, "Adjacent daily issues", "前后日报") : t(lang, "Adjacent issues", "前后各期")} className="mt-16 grid grid-cols-2 border-y border-line-strong">
      {report.prev ? (
        <Link to={reportPath(report.kind, report.prev)} className={`${cell} pr-5 @[880px]:pr-10`}>
          <span className="inline-flex items-center gap-1 text-[12px] text-ink-4">
            <IconArrowLeft size={13} /> {neighbourLabel(report.kind, report.prev, "prev", undefined, lang)}
          </span>
          <span className={title}>{titleOf(report.prev)}</span>
        </Link>
      ) : (
        <span />
      )}
      {report.next ? (
        <Link to={reportPath(report.kind, report.next)} className={`${cell} items-end border-l border-line pl-5 text-right @[880px]:pl-10`}>
          <span className="inline-flex items-center gap-1 text-[12px] text-ink-4">
            {neighbourLabel(report.kind, report.next, "next", undefined, lang)} <IconArrowRight size={13} />
          </span>
          <span className={title}>{titleOf(report.next)}</span>
        </Link>
      ) : (
        <span className="border-l border-line" />
      )}
    </nav>
  );
}

function History({ report, index }: { report: ReportDetail; index: ReportNavigationEntry[] }) {
  const lang = useLang();
  const others = index.filter((e) => e.key !== report.key).slice(0, 12);
  if (others.length === 0) return null;
  const label = reportName(report.kind, lang);
  const copy = siteCopy(lang);
  return (
    <section id="report-history" className="scroll-mt-[calc(var(--bar-h)+1.5rem)] pt-12">
      <Kicker>{lang === "en" ? `Past ${label} Issues` : `${before(subjectAfter("往期", label, "zh"), label)}${label}`}</Kicker>
      <ul className="mt-3">
        {others.map((e) => {
          const entryTitle = pickLocalized(lang, e.titleEn, e.title);
          return (
            <li key={e.key}>
              <Link to={reportPath(report.kind, e.key)} className="group flex items-baseline gap-4 border-b border-line py-3">
                <span className="num w-[76px] shrink-0 text-[12.5px] text-ink-4">{e.key}</span>
                <span className="min-w-0 flex-1 truncate text-[14px] text-ink-2 transition-colors group-hover:text-accent">{entryTitle ?? `${copy.name} ${label} · ${e.key}`}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The issue's pages for the phone outline: the front page, each page under its number, then Briefs. */
export function reportOutline(report: ReportDetail, lang: SiteLang = "en"): OutlineEntry[] {
  const pages = pagesOf(report, leadStoryOf(report), lang);
  if (pages.length === 0 && report.flashes.length === 0) return [];
  return [
    { id: "report-start", text: t(lang, "Front Page", "头版"), level: 2, mark: "" },
    ...pages.map((p, i) => ({ id: p.id, text: p.label, level: 2, mark: pad(i + 1), note: lang === "en" ? `${p.items.length}` : `${p.items.length} 件` })),
    ...(report.flashes.length > 0 ? [{ id: "s-flash", text: t(lang, "Briefs", "快讯"), level: 2, mark: pad(pages.length + 1), note: lang === "en" ? `${report.flashes.length}` : `${report.flashes.length} 条` }] : []),
  ];
}

export function ReportPaper({ report, index }: { report: ReportDetail; index: ReportNavigationEntry[] }) {
  const lang = useLang();
  const daily = report.kind === "daily";
  const leadStory = leadStoryOf(report);
  const pages = pagesOf(report, leadStory, lang);
  const count = pages.reduce((sum, p) => sum + p.items.length, 0) + (leadStory ? 1 : 0);
  const quiet = count === 0 && report.flashes.length === 0;
  const overviewText = pickLocalized(lang, report.overviewEn, report.overview);
  const slots: Array<[string, string | null]> = [
    ...(!daily && leadStory ? [["overview", overviewText] as [string, string | null]] : []),
    ["dek", dekOf(report, leadStory, lang)],
    ...pages.flatMap((p) => [
      [`page:${p.id}`, p.summary] as [string, string | null],
      ...p.items.map((c) => [`story:${p.id}:${keyOf(c)}`, c.available ? pickLocalized(lang, c.summaryEn, c.summary) : null] as [string, string | null]),
    ]),
  ];
  const runs = linkMentions(slots.map(([, text]) => text), report.mentions);
  const linked = new Map(slots.map(([slot], i) => [slot, runs[i]]));
  const kindLabel = reportName(report.kind, lang);
  const copy = siteCopy(lang);
  return (
    <Linked.Provider value={linked}>
    <article className="@container [overflow-wrap:anywhere]">
      <Masthead report={report} index={index} quiet={quiet} />
      {quiet ? (
        report.lead && <QuietFront lead={report.lead} />
      ) : (
        <>
          {!daily && leadStory && overviewText && <Overview text={overviewText} />}
          <FrontPage report={report} pages={pages} leadStory={leadStory} count={count} />
        </>
      )}

      {pages.map((p, i) => (
        <SectionPage key={p.id} id={p.id} no={i + 1} label={p.label}>
          {p.summary && (
            <p className="border-b border-line py-5 text-[15.5px] leading-[1.9] text-ink-2 @[560px]:text-justify">
              <span className="mr-2 font-semibold text-accent">{t(lang, "Section lead", "本版导读")}</span>
              <Prose slot={`page:${p.id}`} text={p.summary} />
            </p>
          )}
          <Rows items={p.items}>{(c, cell) => <Story key={`${p.id}-${keyOf(c)}`} c={c} slot={`story:${p.id}:${keyOf(c)}`} dated={!daily} className={cell} />}</Rows>
        </SectionPage>
      ))}

      {report.flashes.length > 0 && (
        <SectionPage id="s-flash" no={pages.length + 1} label={t(lang, "Briefs", "快讯")}>
          <ul className={`${COLUMNS} @[1040px]:columns-3`}>
            {report.flashes.map((f, i) => {
              const fTitle = pickLocalized(lang, f.titleEn, f.title) ?? f.title;
              return (
              <li key={`${keyOf(f)}-${i}`} className="flex break-inside-avoid gap-2.5 border-b border-line py-3 text-[14.5px] leading-[1.65]">
                <span className="mt-[9px] size-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                <span className="min-w-0">
                  {!f.available ? (
                    <span className="text-ink-4">
                      <span className="line-through">{fTitle}</span>
                      <span className="ml-2 text-[12px]">{withdrawnNote(lang)}</span>
                    </span>
                  ) : f.itemId ? (
                    <Link viewTransition to={`/items/${f.itemId}`} className="text-ink transition-colors hover:text-accent">
                      {fTitle}
                    </Link>
                  ) : (
                    <span className="text-ink">{fTitle}</span>
                  )}
                  {f.available && <span className="ml-2 text-[12px] text-ink-4">{f.sourceName}</span>}
                  {f.available && f.followUp && <Badge className="ml-2 align-[1px]" title={t(lang, `First covered on ${monthDay(f.followUp, undefined, "en")}; new development`, `${monthDay(f.followUp, undefined, "zh")}的日报报道过这件事，这里是新进展`)}>{t(lang, "Update", "跟进")}</Badge>}
                </span>
              </li>
              );
            })}
          </ul>
        </SectionPage>
      )}

      <Neighbours report={report} index={index} />
      {!daily && <History report={report} index={index} />}
      <footer className="py-10 text-center">
        <div className="text-[13px] font-semibold tracking-[0.6em] text-ink-4">{t(lang, "— END OF ISSUE —", "（本期完）")}</div>
        <p className="mt-3 text-[12px] text-ink-4">
          {t(
            lang,
            `${copy.name} ${kindLabel} is automatically compiled from public coverage with source links on every item · `,
            `${copy.name} ${kindLabel}根据公开报道自动${daily ? "整理" : "汇总"}，每条都附原文 · `,
          )}
          <Link to={daily ? "/daily/archive" : "#report-history"} viewTransition={daily} className="font-medium text-ink-3 transition-colors hover:text-accent">
            {daily ? t(lang, "Daily Archive", "日报合订本") : t(lang, `Past ${kindLabel}s`, `往期${kindLabel}`)}
          </Link>
        </p>
      </footer>
    </article>
    </Linked.Provider>
  );
}
