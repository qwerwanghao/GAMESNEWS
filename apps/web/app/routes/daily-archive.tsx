import { useLoaderData } from "react-router";
import { IntentLink } from "../components/ui/IntentLink";
import { pickLocalized } from "@gamesnews/contracts/locale";
import { reportDateLabel, type ReportIndexEntry, type ReportIndexResponse } from "@gamesnews/contracts/site";
import { siteCopy, withSubject } from "@gamesnews/site";
import { apiGet, cachedPage } from "../lib/api.server";
import { metaLang, t, useDocumentTitle, useLang } from "../lib/i18n";
import { pageReuse } from "../lib/page-reuse";
import { archiveLd, pageMeta, titled } from "../lib/seo";
import { beijingDate } from "@gamesnews/contracts/time";
import { weekdayShort } from "../lib/format";
import { ReportLayout } from "../features/report/ReportLayout";
import { archiveGroups, entriesUnit } from "../features/report/format";
import { Rows, SectionPage } from "../features/report/ReportPaper";
import { Nameplate } from "../features/report/Nameplate";
import type { Screen } from "../components/shell/screens";

export const handle: Screen = { tab: "daily", name: "往期", nameEn: "Archive" };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ request }: { request: Request }) {
  const { items: index } = await apiGet<ReportIndexResponse>("/api/site/reports/daily", { signal: request.signal });
  return cachedPage(600, { index, today: beijingDate(Date.now()) });
}

export function meta({
  loaderData,
  matches,
  location,
}: {
  loaderData?: { index: ReportIndexEntry[] };
  matches?: ReadonlyArray<{ id?: string; loaderData?: unknown; data?: unknown } | undefined>;
  location?: { search?: string };
}) {
  const lang = metaLang(matches, location);
  const site = siteCopy(lang);
  const entries = (loaderData?.index ?? []).map((e: ReportIndexEntry) => {
    const title = pickLocalized(lang, e.titleEn, e.title);
    return {
      path: `/daily/${e.key}`,
      name: title
        ? `${e.key} · ${title}`
        : lang === "en"
          ? `${site.name} Daily · ${reportDateLabel("daily", e.key, "en")}`
          : `${site.name} 日报 · ${e.key}`,
    };
  });
  const title = lang === "en" ? "Daily Briefing Archive" : `${withSubject("日报", "zh")} · 历史存档`;
  const archiveName = lang === "en" ? `${site.name} Daily Archive` : `${site.name} 日报 · 历史存档`;
  const description = lang === "en"
    ? `${site.name} daily gaming news archive organized by month and date.`
    : `${site.name} 历史日报，按日期归档。`;
  return pageMeta({
    title,
    description,
    path: "/daily/archive",
    image: "/og/pages/daily.png",
    jsonLd: archiveLd("/daily/archive", archiveName, entries),
    lang,
  });
}

export default function DailyArchive() {
  const lang = useLang();
  const site = siteCopy(lang);
  const { index, today } = useLoaderData<typeof loader>();
  useDocumentTitle(titled(t(lang, "Daily Briefing Archive", `${withSubject("日报", "zh")} · 历史存档`), lang));
  const months = archiveGroups("daily", index, lang);
  const archiveLabel = t(lang, "Daily Archive", "日报合订本");
  const unit = entriesUnit(lang);
  return (
    <ReportLayout kind="daily" index={index} current={null} today={today} back={{ to: "/daily", label: t(lang, "Daily", "日报") }} title={archiveLabel}>
      <div className="@container">
        <header className="pt-5 lg:pt-0">
          <div className="flex items-center justify-between gap-4 text-[12px] text-ink-4">
            <span>{t(lang, `${site.name} · Daily Briefing`, `${site.name} · ${withSubject("日报", "zh")}`)}</span>
            <span>
              {lang === "en" ? (
                <>
                  <span className="num">{index[0]?.issueNumber ?? 0}</span> issues
                </>
              ) : (
                <>
                  共 <span className="num">{index[0]?.issueNumber ?? 0}</span> 期
                </>
              )}
            </span>
          </div>
          <div className="py-6 @[880px]:py-8">
            <h1 id="report-start" data-page-title="">
              <span className="sr-only">{archiveLabel}</span>
              <Nameplate which="archive" className="block h-[50px] w-auto @[520px]:h-[70px] @[880px]:h-[98px]" />
            </h1>
          </div>
          <div aria-hidden="true" className="border-t border-line-strong" />
        </header>
        {months.map((m) => (
          <SectionPage key={m.id} id={`m-${m.id}`} label={m.label}>
            <Rows items={m.entries}>
              {(e, cell) => {
                const entryTitle = pickLocalized(lang, e.titleEn, e.title);
                return (
                  <IntentLink viewTransition key={e.key} to={`/daily/${e.key}`} className={`group flex gap-4 py-4 ${cell}`}>
                    <span className="flex w-9 shrink-0 flex-col items-center">
                      <span className="num text-[24px] font-black leading-none tracking-[-0.03em] text-ink transition-colors group-hover:text-accent">{e.key.slice(8, 10)}</span>
                      <span className="mt-1.5 text-[10.5px] leading-none text-ink-4">{weekdayShort(e.key, lang)}</span>
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[15px] font-bold leading-[1.55] text-ink transition-colors group-hover:text-accent">
                        {entryTitle ?? (lang === "en" ? `Daily Briefing · ${reportDateLabel("daily", e.key, "en")}` : `${withSubject("日报", "zh")} ${e.key}`)}
                      </span>
                      {!!e.count && (
                        <span className="mt-1 block text-[12px] text-ink-4">
                          <span className="num">{e.count}</span>{` ${unit}`}
                        </span>
                      )}
                    </span>
                  </IntentLink>
                );
              }}
            </Rows>
          </SectionPage>
        ))}
      </div>
    </ReportLayout>
  );
}
