import { useEffect, useState } from "react";
import { IntentLink } from "../components/ui/IntentLink";
import { useLoaderData, useNavigate, useSearchParams } from "react-router";
import type { Route } from "./+types/agent";
import type { SiteLang } from "@gamesnews/contracts/locale";
import { PUBLIC_INTERFACE_VERSION } from "@gamesnews/contracts/http-policy";
import { seoTitles, siteCopy } from "@gamesnews/site";
import { apiGet, cachedPage } from "../lib/api.server";
import { metaLang, t, useDocumentTitle, useLang } from "../lib/i18n";
import { pageReuse } from "../lib/page-reuse";
import { listPath, pageMeta, siteUrl, titled } from "../lib/seo";
import { IconArrowUpRight, IconChevronRight, IconCode, IconPlug, IconRss } from "../components/icons";
import { Kicker } from "../components/ui/Kicker";
import { AsideCard, ReadingLayout } from "../components/ui/Page";
import { AGENT_PARTS, GUIDE_CLIENTS, TAG } from "../features/agent/module-parts";
import { ApiPanel, McpPanel, mcpToolCount, RssPanel } from "../features/agent/panels";
import type { AgentTrack } from "../modules";
import { PhoneBar } from "../components/shell/PhoneBar";
import type { Screen } from "../components/shell/screens";

export const handle: Screen = { tab: "me", name: "Agent 接入", nameEn: "Agent & API" };

export { pageHeaders as headers } from "../lib/api.server";

const V = PUBLIC_INTERFACE_VERSION;

/** The ways in, the modules' first. The chooser's cards are the tabs: `?tab=` (the first is the default and not written). */
function tracksOf(lang: SiteLang): AgentTrack[] {
  return [
    ...AGENT_PARTS.flatMap((p) => p.tracks ?? []),
    {
      key: "mcp",
      name: "MCP",
      short: "MCP",
      pitch: t(lang, `One URL adds ${mcpToolCount()} tools`, `填一个地址，多出 ${mcpToolCount()} 个工具`),
      fit: t(lang, "Claude Desktop, Cursor, and any remote MCP client", "Claude 桌面版、Cursor 等远程 MCP 客户端"),
      icon: IconPlug,
      Panel: McpPanel,
    },
    {
      key: "rss",
      name: "RSS",
      short: "RSS",
      pitch: t(lang, "Subscribe directly in any feed reader", "复制地址，用阅读器订阅"),
      fit: t(lang, "Reeder, Folo, Inoreader, n8n", "Reeder、Folo、Inoreader、n8n"),
      icon: IconRss,
      Panel: RssPanel,
    },
    {
      key: "api",
      name: "REST API",
      short: "API",
      pitch: t(lang, "Anonymous JSON GET for scripts & apps", "匿名 GET，自己写程序取数"),
      fit: t(lang, "Scripts, bots, dashboards, and pipelines", "脚本、机器人、小程序、看板"),
      icon: IconCode,
      Panel: ApiPanel,
      anchors: ["agent-api-recovery"],
    },
  ];
}

const DEFAULT_TRACKS = tracksOf("en");
const FIRST = DEFAULT_TRACKS[0]!.key;
const tabKey = (key: string | null) => (key && DEFAULT_TRACKS.some((tr) => tr.key === key) ? key : FIRST);
const hrefOf = (key: string) => (key === FIRST ? "/agent" : `/agent?tab=${key}`);

function waysLabel(count: number, lang: SiteLang): string {
  const words = lang === "en" ? ["zero", "one", "two", "three", "four", "five", "six"] : ["零", "一", "两", "三", "四", "五", "六"];
  return words[count] ?? String(count);
}

/** The modules' sections at the end of a panel. */
const BLOCKS = AGENT_PARTS.flatMap((p) => p.blocks ?? []);
/** Which tab each section that can be linked to is on: the tracks' own, then the modules'. */
const ANCHORS = new Map([
  ...DEFAULT_TRACKS.flatMap((tr) => (tr.anchors ?? []).map((id) => [id, tr.key] as const)),
  ...BLOCKS.map((b) => [b.anchor, b.track] as const),
]);
const anchorHref = (id: string) => `${hrefOf(ANCHORS.get(id)!)}#${id}`;

/** Machine-readable entry points, with what each one is for. */
function resourcesOf(lang: SiteLang): Array<[label: string, href: string, note: string]> {
  return [
    ["llms.txt", "/llms.txt", t(lang, "Plain-text site overview for LLMs", "给大模型读的站点说明")],
    [
      t(lang, "Agent Guide", "Agent 使用说明"),
      "/api/v1/agent",
      t(
        lang,
        `Self-contained usage spec for AI agents${GUIDE_CLIENTS ? ` (used by ${GUIDE_CLIENTS})` : ""}`,
        `Agent 读了就能查${GUIDE_CLIENTS ? `，${GUIDE_CLIENTS} 用的也是它` : ""}`,
      ),
    ],
    ["OpenAPI 3.1", "/openapi-v1.json", t(lang, `Full REST API schema · ${V}`, `REST API 的完整定义 · ${V}`)],
    ...AGENT_PARTS.flatMap((p) => p.resources ?? []),
  ];
}

const BANNERS = AGENT_PARTS.flatMap((p) => (p.Banner ? [p.Banner] : []));
/** The tag's value: a hook, called on every render. */
const useTag = TAG?.useValue ?? (() => null);

export async function loader({ request }: Route.LoaderArgs) {
  // Only whether the api answers, within three seconds.
  const healthy = await apiGet("/api/health", { signal: AbortSignal.any([request.signal, AbortSignal.timeout(3000)]) }).then(() => true, () => false);
  return cachedPage(300, {
    healthy,
    // The examples show the configured public address, the same on the server and in the browser.
    base: siteUrl(),
  });
}

/** The tabs read one result, kept under the address without `tab`. */
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>((url) => {
  const params = new URLSearchParams(url.search);
  params.delete("tab");
  return url.pathname + (params.size ? `?${params}` : "");
});

export function meta({ location, matches }: Route.MetaArgs) {
  const lang = metaLang(matches, location);
  const site = siteCopy(lang);
  const tracks = tracksOf(lang);
  const tab = tabKey(new URLSearchParams(location.search).get("tab"));
  const path = listPath("/agent", { tab: tab !== FIRST ? tab : null });
  const ways = waysLabel(tracks.length, lang);
  const description = lang === "en"
    ? `Connect ${site.name} to your AI agent via ${ways} read-only interfaces (${tracks.map((tr) => tr.name).join(", ")}). Anonymous access, no API key required.`
    : `把 ${site.name} 接进你的 Agent：${tracks.map((tr) => tr.name).join("、")} ${ways}种方式，匿名只读，无需 API Key，一分钟接好。`;
  return pageMeta({
    title: seoTitles(lang).agent,
    description,
    path,
    image: "/og/pages/agent.png",
    lang,
  });
}

export default function AgentPage() {
  const lang = useLang();
  const site = siteCopy(lang);
  useDocumentTitle(titled(seoTitles(lang).agent, lang));
  const { healthy, base } = useLoaderData<typeof loader>();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const tag = useTag();
  const tab = tabKey(params.get("tab"));
  // A section to scroll to once its panel is on the page.
  const [target, setTarget] = useState<string | null>(null);
  const tracks = tracksOf(lang);
  const resources = resourcesOf(lang);
  const ways = waysLabel(tracks.length, lang);

  // Opened at a section's anchor: show its tab and scroll there.
  useEffect(() => {
    const hash = location.hash.slice(1);
    const key = ANCHORS.get(hash);
    if (key) {
      if (key !== tab) navigate(`${hrefOf(key)}#${hash}`, { replace: true, preventScrollReset: true });
      setTarget(hash);
    }
  }, []);
  useEffect(() => {
    if (!target || tab !== ANCHORS.get(target)) return;
    document.getElementById(target)?.scrollIntoView({ block: "start" });
    setTarget(null);
  }, [target, tab]);

  const select = (key: string) => {
    if (key === tab) return;
    navigate(hrefOf(key), { replace: true, preventScrollReset: true });
  };
  const open = (id: string) => {
    navigate(anchorHref(id), { replace: true, preventScrollReset: true });
    setTarget(id);
  };
  const track = tracks.find((tr) => tr.key === tab);

  const chip = "inline-flex h-7 items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 text-[12px] text-ink-3";
  const aside = (
    <>
      <AsideCard title={t(lang, "Interfaces", "接入方式")} className="hidden side:block">
        <nav aria-label={t(lang, "Interfaces", "接入方式")} className="-mx-2 -mb-1 space-y-0.5">
          {tracks.map((tr) => {
            const on = tr.key === tab;
            return (
              <a
                key={tr.key}
                href={hrefOf(tr.key)}
                onClick={(e) => {
                  e.preventDefault();
                  select(tr.key);
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }}
                aria-current={on ? "true" : undefined}
                className={`flex items-center gap-2.5 rounded-control px-2 py-2 text-[13.5px] transition-colors ${on ? "bg-accent-soft font-medium text-accent" : "text-ink-2 hover:bg-bg-sunk hover:text-ink"}`}
              >
                <tr.icon size={16} />
                <span className="min-w-0 flex-1">{tr.name}</span>
                {on && <span className="size-1.5 rounded-full bg-accent" aria-hidden="true" />}
              </a>
            );
          })}
        </nav>
      </AsideCard>
      <AsideCard title={t(lang, "Resources", "接入资源")}>
        <nav aria-label={t(lang, "Resources", "接入资源")} className="-mx-2 -mb-1">
          {resources.map(([l, h, note]) => (
            <a key={h} href={h} target={h.startsWith("http") ? "_blank" : undefined} rel="noopener noreferrer" className="group flex items-start gap-2 rounded-control px-2 py-2 transition-colors hover:bg-bg-sunk">
              <span className="min-w-0 flex-1">
                <span className="block text-[13.5px] text-ink-2 group-hover:text-ink">{l}</span>
                <span className="mt-0.5 block text-[12px] text-ink-4">{note}</span>
              </span>
              <IconArrowUpRight size={13} className="mt-1 shrink-0 text-ink-4" />
            </a>
          ))}
        </nav>
      </AsideCard>
      <AsideCard title={t(lang, "Trouble connecting?", "没接上？")}>
        <p className="text-[13px] leading-[1.75] text-ink-3">
          {t(lang, "Share your client, version, and error message on the feedback page — no tokens or secrets needed.", "把平台、版本和报错写在反馈页，别发 token 或本地文件。")}
        </p>
        <IntentLink viewTransition to="/feedback" className="mt-3 inline-flex items-center gap-1 text-[13px] font-medium text-accent hover:underline">
          {t(lang, "Send feedback", "去反馈")} <IconChevronRight size={14} />
        </IntentLink>
      </AsideCard>
    </>
  );

  return (
    <>
    <PhoneBar back={{ to: "/more", label: t(lang, "More", "我的") }} title={t(lang, "Agent & API", "Agent 接入")} />
    <ReadingLayout aside={aside}>
      <header className="lg:pt-5">
        <Kicker>{t(lang, "AGENT & API", "AGENT 接入")}</Kicker>
        <h1 data-page-title="" className="mt-4 text-[28px] font-semibold leading-[1.3] text-ink sm:text-[32px]">
          {t(lang, `Connect ${site.name} to Your Agent`, `把 ${site.name} 接进你的 Agent`)}
        </h1>
        <p className="mt-3 max-w-[40em] text-[15px] leading-[1.8] text-ink-3">
          {t(
            lang,
            `All ${ways} interfaces (${tracks.map((tr) => tr.short).join(", ")}) serve the same curated gaming feed, trending stories, daily, weekly, and monthly briefings — anonymous read-only access with zero sign-up or API key.`,
            `${tracks.map((tr) => tr.short).join("、")} ${ways}种方式读的是同一份数据：精选、热点、日报、周报和月报，按你用的工具选一种就行。全部匿名只读，不用注册，也不用 API Key。`,
          )}
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <span className={`${chip} ${healthy ? "text-ok" : "text-hot"}`}>
            <span className={`size-1.5 rounded-full ${healthy ? "bg-ok" : "bg-hot"}`} aria-hidden="true" />
            {healthy ? t(lang, "Service online", "服务正常") : t(lang, "Service degraded", "服务异常")}
          </span>
          <span className={chip}>{t(lang, "Version", "版本")} <span className="mono text-ink-2">{V}</span></span>
          <span className={chip}>{t(lang, "Anonymous read-only · No key needed", "匿名只读 · 无需 Key")}</span>
        </div>
      </header>

      {BANNERS.map((Banner, i) => <Banner key={i} base={base} tag={tag} href={anchorHref} open={open} />)}

      <div role="tablist" aria-label={t(lang, "Interfaces", "接入方式")} className="mt-8 grid grid-cols-2 gap-2.5 sm:gap-3 2xl:grid-cols-4">
        {tracks.map((tr) => {
          const on = tr.key === tab;
          return (
            <a
              key={tr.key}
              href={hrefOf(tr.key)}
              role="tab"
              id={`agent-tab-${tr.key}`}
              aria-selected={on}
              aria-controls="agent-panel"
              onClick={(e) => {
                e.preventDefault();
                select(tr.key);
              }}
              className={`group flex flex-col rounded-card border p-3.5 transition-[border-color,background-color,box-shadow] duration-200 sm:p-4 ${on ? "border-accent/50 bg-accent-softer shadow-[inset_0_0_0_1px_var(--accent)]" : "border-line bg-surface shadow-[var(--shadow-card)] hover:border-line-strong hover:shadow-[var(--shadow-card-hover)]"}`}
            >
              <span className="flex items-center justify-between gap-2">
                <span className={`grid size-9 place-items-center rounded-control transition-colors ${on ? "bg-accent text-accent-contrast" : "bg-bg-sunk text-ink-3 group-hover:text-ink"}`}>
                  <tr.icon size={18} />
                </span>
                {tr.badge && <span className="inline-flex h-[18px] items-center rounded-full bg-accent-soft px-2 text-[11px] font-medium text-accent">{tr.badge}</span>}
              </span>
              <span className="mt-3 text-[15.5px] font-semibold text-ink">{tr.name}</span>
              <span className="mt-1 text-[13px] leading-snug text-ink-2">{tr.pitch}</span>
              <span className="mt-2 hidden text-[12px] leading-snug text-ink-4 sm:block">{tr.fit}</span>
            </a>
          );
        })}
      </div>
      {TAG && <TAG.Note />}

      <section id="agent-panel" role="tabpanel" aria-labelledby={`agent-tab-${tab}`} className="mt-9">
        {track && <track.Panel key={track.key} base={base} tag={tag} />}
        {BLOCKS.filter((b) => b.track === tab).map((b) => <b.Block key={b.anchor} base={base} tag={tag} />)}
      </section>
    </ReadingLayout>
    </>
  );
}
