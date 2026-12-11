import { useLoaderData } from "react-router";
import type { Route } from "./+types/report-latest";
import { reportDateLabel, reportName, type ReportLatestPage } from "@gamesnews/contracts/site";
import { reportsCopy, seoTitles, subjectAfter, withSubject } from "@gamesnews/site";
import { cachedPage, loadOr404 } from "../lib/api.server";
import { metaLang, t, useDocumentTitle, useLang } from "../lib/i18n";
import { pageReuse } from "../lib/page-reuse";
import { pageMeta, reportDescription, reportLd, titled } from "../lib/seo";
import { beijingDate } from "@gamesnews/contracts/time";
import { EmptyState } from "../components/ui/Page";
import { ReportLayout } from "../features/report/ReportLayout";
import { ReportPaper, reportOutline } from "../features/report/ReportPaper";
import { KIND_PATH, feedLink, kindFromPath } from "../features/report/format";
import type { Screen } from "../components/shell/screens";

export const handle: Screen = { tab: "daily", name: "日报", nameEn: "Daily" };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ request }: Route.LoaderArgs) {
  const kind = kindFromPath(new URL(request.url).pathname);
  const { index, report } = await loadOr404<ReportLatestPage>(`/api/site/reports/${kind}/latest-page`, { signal: request.signal });
  return cachedPage(600, { kind, report, index, today: beijingDate(Date.now()) });
}

export function meta({ loaderData, matches, location }: Route.MetaArgs) {
  const lang = metaLang(matches, location);
  const kind = loaderData?.kind ?? "daily";
  const report = loaderData?.report;
  const end = lang === "zh" ? "。" : ".";
  // What this issue says, so a search result shows today's date and news rather than what the page is.
  const description = (report && reportDescription(report, lang)) ?? `${reportsCopy(lang).descriptions[kind]}${end}`;
  // One address however it was written (/daily/, a different case): the router matches them all.
  const path = KIND_PATH[kind];
  return [...pageMeta({
    title: report
      ? seoTitles(lang).latestReport(kind, reportDateLabel(kind, report.key, lang))
      : withSubject(reportName(kind, lang), lang),
    description,
    path,
    image: `/og/pages/${kind}.png`,
    // The latest issue, described at this page's own address (its canonical).
    jsonLd: report ? reportLd(report, path, description, lang) : undefined,
    lang,
  }), feedLink(kind, lang)];
}

export default function ReportLatestPage() {
  const lang = useLang();
  const { kind, report, index, today } = useLoaderData<typeof loader>();
  useDocumentTitle(titled(
    report
      ? seoTitles(lang).latestReport(kind, reportDateLabel(kind, report.key, lang))
      : withSubject(reportName(kind, lang), lang),
    lang,
  ));
  return (
    <ReportLayout kind={kind} index={index} current={report?.key ?? null} today={today} outline={report ? reportOutline(report, lang) : []}>
      {report ? (
        <ReportPaper report={report} index={index} />
      ) : (
        <EmptyState title={t(lang, `No ${reportName(kind, "en").toLowerCase()} briefing published yet`, subjectAfter("还没有发布", reportName(kind, "zh"), "zh"))}>
          {t(lang, "The first issue will appear here once published.", "第一期发布后会出现在这里。")}
        </EmptyState>
      )}
    </ReportLayout>
  );
}
