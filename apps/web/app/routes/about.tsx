import { Fragment, useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { IntentLink } from "../components/ui/IntentLink";
import { Link, useLoaderData } from "react-router";
import type { Route } from "./+types/about";
import { pickLocalized, type SiteLang } from "@gamesnews/contracts/locale";
import type { SiteContact, SiteStats } from "@gamesnews/contracts/site";
import { aboutCopy, policyCopy, reportsCopy, seoTitles, siteCopy, subjectAfter } from "@gamesnews/site";
import { apiGet, cachedPage } from "../lib/api.server";
import { metaLang, t, useDocumentTitle, useLang } from "../lib/i18n";
import { pageReuse } from "../lib/page-reuse";
import { organizationLd, pageMeta } from "../lib/seo";
import { formatCount } from "../lib/format";
import { Kicker } from "../components/ui/Kicker";
import { buttonClass } from "../components/ui/Controls";
import { IconArrowRight } from "../components/icons";
import { SignalRiver, type RiverSource } from "../features/about/SignalRiver";
import { PhoneBar } from "../components/shell/PhoneBar";
import type { Screen } from "../components/shell/screens";

export const handle: Screen = { tab: "me", name: "关于", nameEn: "About" };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ request }: { request: Request }) {
  const [contact, stats] = await Promise.all([
    apiGet<SiteContact>("/api/site/contact", { signal: request.signal }).catch(() => null),
    apiGet<SiteStats>("/api/site/stats", { signal: request.signal }).catch(() => null),
  ]);
  return cachedPage(300, { contact, stats });
}

export function meta({ matches, location }: Route.MetaArgs) {
  const lang = metaLang(matches, location);
  const seo = seoTitles(lang);
  const about = aboutCopy(lang);
  return pageMeta({
    title: seo.about,
    rawTitle: true,
    description: about.description,
    path: "/about",
    image: "/og/pages/about.png",
    jsonLd: organizationLd(lang),
    lang,
  });
}

const NO_SOURCES: RiverSource[] = [];

/** 3.6 万 from ten thousand up in zh, standard comma-grouped numbers in en. */
function figure(n: number, lang: SiteLang): { value: string; unit: string } {
  if (lang === "zh" && n >= 10_000) {
    return { value: (n / 10_000).toFixed(1).replace(/\.0$/, ""), unit: "万" };
  }
  return { value: formatCount(n, lang), unit: "" };
}

function Figure({ n, unit, lang }: { n: number; unit: string; lang: SiteLang }) {
  const f = figure(n, lang);
  return (
    <div className="flex items-baseline gap-1.5">
      <span className="num text-[30px] font-black leading-none tracking-[-0.03em] text-ink xl:text-[36px]">{f.value}</span>
      <span className="text-[13px] text-ink-3">
        {f.unit}
        {unit}
      </span>
    </div>
  );
}

const KIND_ORDER: Array<[string, string, string]> = [
  ["x_search", "X", "X"],
  ["rss", "RSS", "RSS"],
  ["web_list", "Web", "网页"],
  ["mp_account", "WeChat", "公众号"],
  ["json_list", "API", "接口"],
];

/**
 * The stage columns' rules: one column on phones, two by two from sm, and from lg four in a row whose
 * edges fall on the river's stage boundaries.
 */
const STAGE_CELL = [
  "sm:pr-6 lg:pr-6",
  "border-t sm:border-l sm:border-t-0 sm:pl-6 lg:px-6",
  "border-t sm:pr-6 lg:border-l lg:border-t-0 lg:px-6",
  "border-t sm:border-l sm:pl-6 lg:border-t-0 lg:px-6",
];

interface Stage {
  no: string;
  title: string;
  figure: ReactNode;
  text: string;
  note: ReactNode;
}

function stagesOf(stats: SiteStats | null, lang: SiteLang): Stage[] {
  const about = aboutCopy(lang);
  const reports = reportsCopy(lang);
  const kinds = stats
    ? KIND_ORDER
        .filter(([k]) => stats.sourceKinds[k])
        .map(([k, enLabel, zhLabel]) => `${lang === "en" ? enLabel : zhLabel} ${stats.sourceKinds[k]}`)
        .join(" · ")
    : null;
  return [
    {
      no: "01",
      title: t(lang, "Collect", "采集"),
      figure: stats && <Figure n={stats.sources} unit={t(lang, "sources", "个信源")} lang={lang} />,
      text: about.steps.collect,
      note: kinds,
    },
    {
      no: "02",
      title: t(lang, "Index", "收录"),
      figure: stats && <Figure n={stats.items} unit={t(lang, "articles", "条动态")} lang={lang} />,
      text: about.steps.store,
      note: stats && t(
        lang,
        `${formatCount(stats.day.collected, "en")} collected in past 24h`,
        `过去 24 小时收进 ${formatCount(stats.day.collected, "zh")} 条`,
      ),
    },
    {
      no: "03",
      title: t(lang, "Curate", "精选"),
      figure: stats && <Figure n={stats.selected} unit={reports.metricUnits.selectedCount} lang={lang} />,
      text: about.steps.select,
      note: stats && t(
        lang,
        `${formatCount(stats.day.selected, "en")} featured in past 24h`,
        `过去 24 小时 ${formatCount(stats.day.selected, "zh")} 条进了精选`,
      ),
    },
    {
      no: "04",
      title: t(lang, "Publish", "成刊"),
      figure: stats && <Figure n={stats.dailies} unit={reports.metricUnits.reportsCovered} lang={lang} />,
      text: about.steps.publish,
      note: t(lang, "Also via RSS, REST API & MCP", "也可以用 RSS、API、MCP 订阅"),
    },
  ];
}

/** The maker's round avatar before the greeting; it steps aside if the image fails. */
function MakerFace({ src, name, lang }: { src: string; name: string; lang: SiteLang }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <img
      src={src}
      alt={t(lang, `Avatar of ${name}`, `${name}的头像`)}
      width={48}
      height={48}
      onError={() => setFailed(true)}
      className="size-11 shrink-0 rounded-full bg-bg-sunk object-cover ring-1 ring-line xl:size-12"
    />
  );
}

function QrCard({ src, kind, title, note, lang }: { src: string; kind: string; title: string; note: string; lang: SiteLang }) {
  return (
    <figure className="card flex items-center gap-5 p-5">
      <img src={src} alt={t(lang, `${kind} QR code`, `${kind}二维码`)} width={112} height={112} loading="lazy" className="size-[104px] shrink-0 rounded-tile border border-line bg-white object-contain p-1.5 sm:size-[112px]" />
      <figcaption className="min-w-0">
        <div className="text-[12px] text-ink-4">{kind}</div>
        <div className="mt-1 text-[16px] font-semibold leading-snug text-ink">{title}</div>
        <p className="mt-2 text-[13px] leading-[1.7] text-ink-3">{note}</p>
      </figcaption>
    </figure>
  );
}

/**
 * The optional maker block (ABOUT.maker): a greeting on the left, the contact codes that are set on the
 * right. Without the contact settings (the api did not answer) the codes stay out, as the figures do.
 */
function Maker({ maker, contact, lang }: { maker: NonNullable<ReturnType<typeof aboutCopy>["maker"]>; contact: SiteContact | null; lang: SiteLang }) {
  const codes = [
    contact?.wechatQr && maker.wechat ? <QrCard key="wechat" src={contact.wechatQr} kind={maker.wechat.kind} title={maker.wechat.title} note={maker.wechat.note} lang={lang} /> : null,
    contact?.feishuQr && maker.feishu ? <QrCard key="feishu" src={contact.feishuQr} kind={maker.feishu.kind} title={maker.feishu.title} note={maker.feishu.note} lang={lang} /> : null,
  ].filter(Boolean);
  return (
    <section aria-labelledby="maker" className="mt-20 grid gap-10 xl:mt-28 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-16">
      <div>
        <Kicker>{t(lang, "Maker", "做这个站的人")}</Kicker>
        <h2 id="maker" className="mt-4 flex items-center gap-3.5 text-[26px] font-black leading-[1.3] tracking-[-0.02em] text-ink xl:gap-4 xl:text-[34px]">
          {contact?.makerAvatar && <MakerFace src={contact.makerAvatar} name={maker.name} lang={lang} />}
          <span>
            {t(lang, "Hi, I'm ", "嗨，我是 ")}
            <span className="whitespace-nowrap text-accent">{maker.name}</span>
          </span>
        </h2>
        <div className="mt-5 space-y-4 text-[15.5px] leading-[1.9] text-ink-2 xl:text-[16.5px]">
          {maker.greeting.map((line) => (
            <p key={line}>{line}</p>
          ))}
          <p className="text-ink-3">
            {lang === "en" ? (
              <>
                See what's new in the{" "}
                <Link viewTransition to="/changelog" className="text-accent hover:underline">changelog</Link>, or share ideas and bug reports on the{" "}
                <Link viewTransition to="/feedback" className="text-accent hover:underline">feedback page</Link>.
              </>
            ) : (
              <>
                它一直在改，改了什么都写在
                <Link viewTransition to="/changelog" className="text-accent hover:underline">更新日志</Link>
                里；有想法、遇到问题，去
                <Link viewTransition to="/feedback" className="text-accent hover:underline">反馈页</Link>
                告诉我。
              </>
            )}
          </p>
        </div>
      </div>
      {codes.length > 0 && (
        <div className="grid content-start gap-3">
          <h3 className="text-[15px] font-semibold text-ink">{t(lang, "Stay connected", "如果觉得有点用，欢迎加入")}</h3>
          {codes}
        </div>
      )}
    </section>
  );
}

/** The latest 精选 under the river's paper; it moves on each time an item reaches the paper. */
function Latest({ item, className = "", lang }: { item: SiteStats["latest"][number] | undefined; className?: string; lang: SiteLang }) {
  if (!item) return null;
  const title = pickLocalized(lang, item.titleEn, item.title) ?? item.title;
  return (
    <IntentLink viewTransition to={`/items/${item.id}`} data-about-latest="" className={`group block ${className}`}>
      <span className="text-[11px] font-semibold tracking-[0.2em] text-accent">{t(lang, "LATEST FEATURED", "最近精选")}</span>
      <span key={item.id} className="animate-fade-up mt-1.5 block">
        <span className="line-clamp-2 text-[13.5px] font-semibold leading-[1.55] text-ink transition-colors group-hover:text-accent">{title}</span>
        <span className="mt-1 block truncate text-[12px] text-ink-4">{item.source}</span>
      </span>
    </IntentLink>
  );
}

export default function AboutPage() {
  const lang = useLang();
  const site = siteCopy(lang);
  const about = aboutCopy(lang);
  const policy = policyCopy(lang);
  const seo = seoTitles(lang);
  useDocumentTitle(seo.about);
  const { contact, stats } = useLoaderData<typeof loader>();
  const [focus, setFocus] = useState<number | null>(null);
  const [at, setAt] = useState(0);
  const shown = useRef(0);
  const sources = useMemo(() => stats?.sampleSources ?? NO_SOURCES, [stats]);
  const stages = useMemo(() => stagesOf(stats, lang), [stats, lang]);
  const latest = stats?.latest ?? [];
  // A pulse reaches the paper every second or so; the headline under it changes at most every 2.8s.
  const onArrive = useCallback(() => {
    const now = Date.now();
    if (now - shown.current < 2800 || latest.length < 2) return;
    shown.current = now;
    setAt((i) => (i + 1) % latest.length);
  }, [latest.length]);

  return (
    <div className="mx-auto max-w-[var(--page-max-reading)] pb-14 lg:pt-3">
      <PhoneBar back={{ to: "/more", label: t(lang, "More", "我的") }} title={t(lang, `About ${site.name}`, `关于 ${site.name}`)} />
      <header className="grid items-end gap-8 pt-4 lg:grid-cols-[minmax(0,1fr)_auto] lg:pt-0">
        <div>
          <Kicker>{about.kicker}</Kicker>
          <h1 data-page-title="" className="mt-5 text-[34px] font-black leading-[1.18] tracking-[-0.03em] text-ink [text-wrap:balance] sm:text-[46px] xl:text-[56px] 2xl:text-[64px]">
            {about.headline[0]}
            <br />
            <span className="text-accent">{about.headline[1]}</span>
          </h1>
          <p className="mt-5 max-w-[36em] text-[15.5px] leading-[1.85] text-ink-3 xl:text-[17px]">
            {about.lead.split("{sources}").map((part, i) => (
              <Fragment key={i}>
                {i > 0 && (
                  stats
                    ? lang === "en"
                      ? <span className="num font-semibold text-ink">{stats.sources}</span>
                      : <>{" "}<span className="num font-semibold text-ink">{stats.sources}</span>{" "}</>
                    : about.sourcesFallback
                )}
                {part}
              </Fragment>
            ))}
          </p>
        </div>
        <div className="flex flex-wrap gap-3 lg:pb-2">
          <IntentLink to="/" className={buttonClass("primary", "lg")}>
            {t(lang, "Browse Featured", "看今天的精选")} <IconArrowRight size={15} />
          </IntentLink>
          <IntentLink to="/daily" className={buttonClass("secondary", "lg")}>
            {t(lang, "Latest Daily", "读最新日报")}
          </IntentLink>
        </div>
      </header>

      <section aria-labelledby="how" className="mt-10 xl:mt-14">
        <h2 id="how" className="sr-only">
          {t(lang, `How ${site.name} works`, `${site.name} 怎么工作`)}
        </h2>
        <SignalRiver sources={sources} focus={focus} onArrive={onArrive} className="h-[230px] sm:h-[300px] lg:h-[360px] 2xl:h-[420px]">
          <Latest item={latest[at]} lang={lang} className="absolute left-[75%] top-[calc(42%+42px)] hidden w-[25%] px-6 lg:block" />
        </SignalRiver>
        <p className="sr-only">
          {t(
            lang,
            "Diagram: each line represents a source; lines bundle when they cover the same story, pass through the curation gate, and the top selections flow into each daily briefing.",
            `示意图：每条线是一个信源；线汇成一束束，代表同一件事的多篇报道；经过精选的闸门，只有少数几束通过，${subjectAfter("汇入每天的", "日报", "zh")}。`,
          )}
        </p>
        <Latest item={latest[at]} lang={lang} className="mt-2 border-t border-line pt-4 lg:hidden" />
        <ol className="mt-4 grid grid-cols-1 border-t border-line-strong sm:grid-cols-2 lg:mt-0 lg:grid-cols-4">
          {stages.map((s, i) => (
            <li
              key={s.no}
              tabIndex={0}
              onPointerEnter={() => setFocus(i)}
              onPointerLeave={() => setFocus(null)}
              onFocus={() => setFocus(i)}
              onBlur={() => setFocus(null)}
              className={`border-line py-6 outline-none transition-colors ${STAGE_CELL[i]} ${focus === i ? "bg-accent-softer" : ""}`}
            >
              <div className="flex items-baseline gap-2.5">
                <span className="num text-[12px] font-bold tracking-[0.12em] text-accent">{s.no}</span>
                <h3 className="text-[17px] font-bold text-ink">{s.title}</h3>
              </div>
              {s.figure && <div className="mt-4">{s.figure}</div>}
              <p className="mt-3 text-[14px] leading-[1.8] text-ink-3">{s.text}</p>
              {s.note && <p data-about-subscriptions={s.no === "04" ? "" : undefined} className="mt-3 text-[12px] text-ink-4">{s.note}</p>}
            </li>
          ))}
        </ol>
      </section>

      {about.maker && <Maker maker={about.maker} contact={contact} lang={lang} />}

      <p data-about-copyright="" className="mt-16 well rounded-card px-5 py-4 text-[13px] leading-[1.85] text-ink-3">
        {about.copyright[0]}
        <Link viewTransition to="/feedback" className="text-accent hover:underline">
          {t(lang, "Feedback", "反馈页")}
        </Link>
        {lang === "en" ? ` ${about.copyright[1]}` : about.copyright[1]}
      </p>

      <footer className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5 text-[12.5px] text-ink-4">
        <span>{site.footerNote}</span>
        <nav className="flex gap-5" aria-label={t(lang, "Terms and privacy", "规则与隐私")}>
          <Link
            viewTransition
            id={about.termsAnchor ?? undefined}
            to="/terms"
            className="transition-colors hover:text-accent"
          >
            {policy.terms.name}
          </Link>
          <Link viewTransition to="/privacy" className="transition-colors hover:text-accent">
            {t(lang, "Privacy Notice", "隐私说明")}
          </Link>
        </nav>
      </footer>
    </div>
  );
}
