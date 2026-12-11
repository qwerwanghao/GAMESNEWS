import { useEffect, useState, type ReactNode } from "react";
import { Link, useRouteLoaderData } from "react-router";
import type { Route } from "./+types/more";
import type { SiteLang } from "@gamesnews/contracts/locale";
import { policyCopy, SITE, siteCopy } from "@gamesnews/site";
import type { loader as rootLoader } from "../root";
import { useChangelogDot } from "../components/shell/Sidebar";
import { PhoneBar } from "../components/shell/PhoneBar";
import { inNav } from "../components/shell/nav";
import type { Screen } from "../components/shell/screens";
import { edgeTtl } from "../lib/api.server";
import { metaLang, t, useDocumentTitle, useLang } from "../lib/i18n";
import { webModules } from "../site-modules";
import { pageMeta, titled } from "../lib/seo";
import { setFontPreference, useFontPreference, useStarred } from "../lib/local-state";
import { Select } from "../components/ui/Controls";
import { LanguageSwitch } from "../components/shell/LanguageSwitch";
import { ThemeSwitch } from "../components/shell/ThemeSwitch";
import { Filings } from "../components/shell/Filings";
import { IconBookmark, IconChevronRight, IconGlobe, IconGrid, IconHeart, IconMessage, IconMoon, IconPlug, IconSparkles } from "../components/icons";

export const handle: Screen = { tab: "me", name: "我的", nameEn: "More" };

export function headers() {
  return edgeTtl(300);
}

export function meta({ matches, location }: Route.MetaArgs) {
  const lang = metaLang(matches, location);
  return pageMeta({ title: lang === "en" ? "More" : "我的", path: "/more", noindex: true, lang });
}

/**
 * "More" / "我的", the phone's last tab (/more): this browser's bookmarks, language, and appearance first,
 * then the tools, then the site's own pages.
 */
type Row = { to: string; label: string; icon: ReactNode; detail?: ReactNode };

/** The ways in that the agent page offers, the modules' first; its row names the first three. */
const agentWays = () => [...webModules().flatMap((m) => m.agentWays ?? []), "MCP", "RSS", "API"];

/** The modules' tools first, then the engine's. */
const tools = (lang: SiteLang): Row[] => [
  ...webModules().flatMap((m) =>
    (m.tools ?? []).map((item) => ({
      to: item.to,
      label: lang === "en" ? (item.labelEn ?? item.label) : item.label,
      icon: item.icon,
      detail: lang === "en" ? (item.detailEn ?? item.detail) : item.detail,
    })),
  ),
  ...(inNav("/topics") ? [{ to: "/topics", label: t(lang, "Topics", "主题"), icon: <IconGrid size={20} /> }] : []),
  { to: "/agent", label: t(lang, "Agent & API", "Agent 接入"), icon: <IconPlug size={20} />, detail: agentWays().slice(0, 3).join(" · ") },
];

function Group({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section>
      {title && <h2 className="px-4 pb-2 pt-6 text-[13px] font-semibold text-ink-3">{title}</h2>}
      <ul className="card divide-y divide-line-soft overflow-hidden">{children}</ul>
    </section>
  );
}

function RowLink({ row, dot = false, lang }: { row: Row; dot?: boolean; lang: SiteLang }) {
  return (
    <li>
      <Link viewTransition to={row.to} className="flex min-h-[52px] items-center gap-3 px-4 text-[16px] font-medium text-ink transition-colors active:bg-bg-sunk lg:hover:bg-bg-sunk">
        <span className="text-ink-3">{row.icon}</span>
        <span className="flex flex-1 items-center gap-2">
          {row.label}
          {dot && <span className="size-[7px] rounded-full bg-hot" aria-label={t(lang, "New update available", "有新的更新")} />}
        </span>
        {row.detail && <span className="text-[14px] font-normal text-ink-4">{row.detail}</span>}
        <IconChevronRight size={16} className="text-ink-4" />
      </Link>
    </li>
  );
}

export default function MorePage() {
  const lang = useLang();
  const site = siteCopy(lang);
  const policy = policyCopy(lang);
  const heading = t(lang, "More", "我的");
  useDocumentTitle(titled(heading, lang));
  const root = useRouteLoaderData<typeof rootLoader>("root");
  const changelogDot = useChangelogDot(root?.changelogVersion ?? null);
  const starred = useStarred();
  const font = useFontPreference();
  // The count is this browser's: shown once the page runs here, never in the shared server copy.
  const [here, setHere] = useState(false);
  useEffect(() => setHere(true), []);
  const Account = webModules().find((m) => m.account)?.account;
  return (
    <div className="mx-auto max-w-[var(--page-max-reading)] pb-8">
      <PhoneBar title={heading} large />
      <h1 className="hidden pb-4 pt-1 text-[22px] font-bold text-ink lg:block">{heading}</h1>
      <div className="wide:grid wide:grid-cols-2 wide:items-start wide:gap-x-4 2xl:grid-cols-3">
        <Group>
          {Account && <Account place="me" />}
          <RowLink
            lang={lang}
            row={{
              to: "/starred",
              label: t(lang, "Saved", "收藏"),
              icon: <IconBookmark size={20} />,
              detail: here && starred.length > 0 ? <span className="num">{starred.length}</span> : undefined,
            }}
          />
          <li className="flex min-h-[56px] items-center gap-3 px-4 text-[16px] font-medium text-ink">
            <span className="text-ink-3">
              <IconGlobe size={20} />
            </span>
            <span className="flex-1">{t(lang, "Language", "语言")}</span>
            <LanguageSwitch className="w-[126px]" />
          </li>
          <li className="flex min-h-[56px] items-center gap-3 px-4 text-[16px] font-medium text-ink">
            <span className="text-ink-3">
              <IconMoon size={20} />
            </span>
            <span className="flex-1">{t(lang, "Appearance", "外观")}</span>
            <ThemeSwitch className="w-[126px]" />
          </li>
          <li className="flex min-h-[56px] items-center gap-3 px-4 text-[16px] font-medium text-ink">
            <span className="w-5 text-center text-ink-3" aria-hidden="true">Aa</span>
            <span className="flex-1">{t(lang, "Font", "字体")}</span>
            <Select data-font-select="" aria-label={t(lang, "Font", "字体")} value={font ?? "system"} onChange={(e) => setFontPreference(e.target.value === "browser" ? "browser" : null)}>
              <option value="system">{t(lang, "Default", "默认字体")}</option>
              <option value="browser">{t(lang, "Browser default", "浏览器默认字体")}</option>
            </Select>
          </li>
        </Group>
        <Group title={t(lang, "Tools & Access", "工具与入口")}>
          {tools(lang).map((r) => (
            <RowLink key={r.to} row={r} lang={lang} />
          ))}
        </Group>
        <Group title={t(lang, "About", "关于")}>
          <RowLink lang={lang} row={{ to: "/about", label: t(lang, `About ${site.name}`, `关于 ${site.name}`), icon: <IconHeart size={20} /> }} />
          <RowLink lang={lang} row={{ to: "/changelog", label: t(lang, "Changelog", "更新日志"), icon: <IconSparkles size={20} /> }} dot={changelogDot} />
          <RowLink lang={lang} row={{ to: "/feedback", label: t(lang, "Feedback", "意见反馈"), icon: <IconMessage size={20} /> }} />
        </Group>
      </div>
      <div className="mt-6 flex flex-wrap justify-center gap-x-4 gap-y-1 text-[12px] leading-[2] text-ink-4">
        <Link viewTransition to="/terms" className="hover:text-ink-2">{policy.terms.name}</Link>
        <Link viewTransition to="/privacy" className="hover:text-ink-2">{t(lang, "Privacy", "隐私说明")}</Link>
        <a href="/feed.xml" className="hover:text-ink-2">{t(lang, "RSS (EN)", "RSS")}</a>
        <a href="/feed/zh.xml" className="hover:text-ink-2">{t(lang, "RSS (中文)", "RSS (中文)")}</a>
        {SITE.github && <a href={SITE.github} target="_blank" rel="noopener noreferrer" className="hover:text-ink-2">{t(lang, "GitHub", "GitHub 开源")}</a>}
        {SITE.poweredBy && (
          <a href={SITE.poweredBy.url} target="_blank" rel="noopener" className="hover:text-ink-2">
            {t(lang, `Powered by ${SITE.poweredBy.name}`, `由 ${SITE.poweredBy.name} 驱动`)}
          </a>
        )}
        <Filings className="hover:text-ink-2" badgeSize={13} />
      </div>
    </div>
  );
}
