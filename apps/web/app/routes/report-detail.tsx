import { data, useLoaderData } from "react-router";
import type { Route } from "./+types/report-detail";
import { reportDateLabel, reportName, type ReportDetail, type ReportNavigationResponse, type ReportKind } from "@gamesnews/contracts/site";
import { siteCopy, subjectAfter } from "@gamesnews/site";
import { apiGet, cachedPage, loadOr404 } from "../lib/api.server";
import { metaLang, useDocumentTitle, useLang } from "../lib/i18n";
import { pageReuse } from "../lib/page-reuse";
import { pageMeta, reportDescription, reportLd, reportTitle, titled } from "../lib/seo";
import { beijingDate } from "@gamesnews/contracts/time";
import { ReportLayout } from "../features/report/ReportLayout";
import { ReportPaper, reportOutline } from "../features/report/ReportPaper";
import { feedLink, kindFromPath } from "../features/report/format";
import type { Screen } from "../components/shell/screens";

export const handle: Screen = { tab: "daily", name: "日报", nameEn: "Daily" };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

const PATTERN: Record<ReportKind, RegExp> = {
  daily: /^\d{4}-\d{2}-\d{2}$/,
  weekly: /^\d{4}-W\d{2}$/,
  monthly: /^\d{4}-\d{2}$/,
};

export async function loader({ request, params }: Route.LoaderArgs) {
  const kind = kindFromPath(new URL(request.url).pathname);
  const key = params.key ?? "";
  if (!PATTERN[kind].test(key)) throw data({ message: "not_found" }, { status: 404 });
  const [report, { items: index }] = await Promise.all([
    loadOr404<ReportDetail>(`/api/site/reports/${kind}/${key}`, { signal: request.signal }),
    apiGet<ReportNavigationResponse>(`/api/site/reports/${kind}/navigation/${key}`, { signal: request.signal }),
  ]);
  return cachedPage(3600, { report, index, today: beijingDate(Date.now()) });
}

export function meta({ loaderData, matches, location }: Route.MetaArgs) {
  const lang = metaLang(matches, location);
  if (!loaderData) {
    return [{ title: titled(lang === "en" ? "Report Not Found" : "报告不存在", lang) }, { name: "robots", content: "noindex" }];
  }
  const r = loaderData.report;
  const site = siteCopy(lang);
  const fallbackDesc = lang === "en"
    ? `${site.name} ${reportName(r.kind, "en")} briefing for ${reportDateLabel(r.kind, r.key, "en")}.`
    : `${site.name} ${r.key} ${subjectAfter("的", reportName(r.kind, "zh"), "zh")}。`;
  const description = reportDescription(r, lang) ?? fallbackDesc;
  const path = `/${r.kind}/${r.key}`;
  return [...pageMeta({
    title: reportTitle(r, lang),
    description,
    path,
    image: `/og/reports/${r.kind}/${r.key}.png`,
    type: "article",
    jsonLd: reportLd(r, path, description, lang),
    lang,
  }), feedLink(r.kind, lang)];
}

export default function ReportDetailPage() {
  const lang = useLang();
  const { report, index, today } = useLoaderData<typeof loader>();
  useDocumentTitle(titled(reportTitle(report, lang), lang));
  return (
    <ReportLayout kind={report.kind} index={index} current={report.key} today={today} outline={reportOutline(report, lang)}>
      <ReportPaper report={report} index={index} />
    </ReportLayout>
  );
}
