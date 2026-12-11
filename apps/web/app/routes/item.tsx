import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Await, isRouteErrorResponse, Link, useAsyncError, useLoaderData, useNavigate, useRevalidator, type ClientLoaderFunctionArgs } from "react-router";
import type { Route } from "./+types/item";
import { pickLocalized, type SiteLang } from "@gamesnews/contracts/locale";
import { reportDateLabel, reportName, type FeedItemSummary, type SiteItemDetail, type StoryFollowupsResponse } from "@gamesnews/contracts/site";
import { itemCopy, siteCopy, withSubject } from "@gamesnews/site";
import { categoryLabel, isRedundantCardTag, localizeTag } from "@gamesnews/contracts/taxonomy";
import { linkMentions } from "@gamesnews/contracts/mentions";
import { addressRuns } from "@gamesnews/contracts/addresses";
import { cachedPage, loadOr404 } from "../lib/api.server";
import { loadFollowups } from "../features/item/followups.server";
import { itemReason, itemSummary, itemTitle, metaLang, t, useDocumentTitle, useLang } from "../lib/i18n";
import { pageReuse } from "../lib/page-reuse";
import { articleLd, breadcrumbLd, pageMeta, siteUrl, titled } from "../lib/seo";
import { fullDateTime, timeAgo } from "../lib/format";
import { markRead } from "../lib/local-state";
import { copyText } from "../lib/clipboard";
import { CnSourceBadge, SameEventBadge, SelectedBadge } from "../components/ui/Badge";
import { ScoreLabel, shownScore } from "../components/ui/Score";
import { PillTabs } from "../components/ui/Tabs";
import { ArticleLayout, RailSection, useContainedScroll } from "../components/ui/Page";
import { Menu, MenuItem } from "../components/ui/Menu";
import { StarButton } from "../features/feed/parts";
import { GroupButton, GroupSources } from "../features/feed/ReadingGroup";
import { StoryFollowups } from "../features/item/StoryFollowups";
import { MediaGallery } from "../features/item/MediaGallery";
import { QuotedPost } from "../features/item/QuotedPost";
import { ArticleBody } from "../features/item/ArticleBody";
import { ContentImage } from "../components/ui/ContentImage";
import { MentionText } from "../components/ui/MentionText";
import { ActionsSheet, ReaderToolbar, type ActionRow } from "../features/item/ReaderTools";
import { OutlineSheet } from "../components/ui/OutlineSheet";
import { scrollToAnchor } from "../lib/motion";
import { takePreview } from "../features/item/preview";
import { IconArrowLeft, IconCopy, IconDownload, IconExternal, IconImage, IconList, IconMenu, IconMore, IconShare } from "../components/icons";
import { BarButton, PhoneBar } from "../components/shell/PhoneBar";
import { isPhone, type Screen } from "../components/shell/screens";

export const handle: Screen = { home: "featured", toolbar: true };
export { pageHeaders as headers } from "../lib/api.server";

const PosterSheet = lazy(() => import("../features/item/PosterSheet"));

// Body HTML is sanitized server-side. Compare image sources, not signed rendition URLs:
// body images use full mode while the card image uses card mode and can expire independently.
function imageSource(src: string): string {
  const decoded = src.replace(/&amp;/gi, "&");
  const url = URL.parse(decoded, "https://image.local");
  return url?.pathname === "/api/img-proxy" ? url.searchParams.get("u") ?? decoded : decoded;
}

function bodyContainsImage(html: string, src: string): boolean {
  const source = imageSource(src);
  for (const tag of html.matchAll(/<img\b[^>]*>/gi)) {
    const match = /\ssrc\s*=\s*(["'])(.*?)\1/i.exec(tag[0]);
    if (match && imageSource(match[2]!) === source) return true;
  }
  return false;
}

export async function loader({ params, request }: Route.LoaderArgs) {
  const item = await loadOr404<SiteItemDetail>(`/api/site/items/${encodeURIComponent(params.id)}`, { signal: request.signal });
  return cachedPage(600, { item, followups: await loadFollowups(item, request.signal) });
}

type Loaded = { item: SiteItemDetail; followups: StoryFollowupsResponse | null };
type Preview = { item: null; preview: FeedItemSummary; detail: Promise<Loaded> };

/**
 * Phones: an article tapped in a list opens at once with what the card showed (title, summary, reason),
 * while its full text loads. Opened any other way, or on desktop, the page waits for its data as usual.
 */
const reuse = pageReuse<typeof loader>();
export const { shouldRevalidate } = reuse;
export async function clientLoader(args: ClientLoaderFunctionArgs) {
  const { params } = args;
  const preview = isPhone() && params.id ? takePreview(params.id) : null;
  if (!preview) return reuse.clientLoader(args);
  return { item: null, preview, detail: reuse.clientLoader(args) } satisfies Preview;
}
clientLoader.hydrate = true as const;

export function meta({ loaderData, matches, location }: Route.MetaArgs) {
  const lang = metaLang(matches, location);
  const site = siteCopy(lang);
  if (!loaderData) return [{ title: titled(t(lang, "Article Not Found", "内容不存在"), lang) }, { name: "robots", content: "noindex" }];
  const { item } = loaderData;
  if (!item) return [{ title: titled(itemTitle(loaderData.preview, lang), lang) }];
  const title = itemTitle(item, lang);
  const summary = itemSummary(item, lang);
  return pageMeta({
    title,
    description: summary ?? undefined,
    path: `/items/${item.id}`,
    image: `/og/items/${item.id}.png`,
    type: "article",
    noindex: !item.indexable,
    googleNoindex: item.googleNoindex,
    lang,
    jsonLd: [
      articleLd(
        {
          path: `/items/${item.id}`,
          headline: title,
          description: summary,
          publishedAt: item.publishedAt ?? item.discoveredAt,
          image: `/og/items/${item.id}.png`,
          basedOn: item.links.original,
        },
        lang,
      ),
      breadcrumbLd([
        { name: site.name, path: "/" },
        { name: item.selected ? t(lang, "Featured", "精选") : t(lang, "All News", "全部动态"), path: item.selected ? "/" : "/all" },
        { name: title, path: `/items/${item.id}` },
      ]),
    ],
  });
}

/** A 2px accent line across the top that follows long bodies. */
function ReadingProgress() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const max = document.documentElement.scrollHeight - window.innerHeight;
      if (ref.current) ref.current.style.transform = `scaleX(${max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0})`;
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, []);
  return <div ref={ref} aria-hidden="true" className="fixed inset-x-0 top-0 z-50 h-[2px] origin-left scale-x-0 bg-accent transition-transform duration-150 ease-out" />;
}

/** An outline link: a plain click scrolls in place (above); modifier clicks keep the browser's behaviour. */
function jumpTo(e: React.MouseEvent, id: string) {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  if (!document.getElementById(id)) return;
  e.preventDefault();
  scrollToAnchor(id);
}

/**
 * The outline takes what is left of its rail and scrolls within it; with room for fewer than six entries it
 * keeps six (an entry is its 12.5px line at leading-snug plus 8px of padding), and the rail scrolls instead.
 */
function ArticleOutline({ outline }: { outline: SiteItemDetail["outline"] }) {
  const lang = useLang();
  const [nav, overscroll] = useContainedScroll<HTMLElement>();
  const containKeys = (e: React.KeyboardEvent<HTMLElement>) => {
    const nav = e.currentTarget;
    if (nav.scrollHeight <= nav.clientHeight || e.altKey || e.ctrlKey || e.metaKey) return;
    const up = ["ArrowUp", "PageUp", "Home"].includes(e.key) || (e.key === " " && e.shiftKey);
    const down = ["ArrowDown", "PageDown", "End"].includes(e.key) || (e.key === " " && !e.shiftKey);
    // WebKit can chain keyboard scrolling even with overscroll-behavior: contain.
    if ((up && nav.scrollTop <= 0) || (down && nav.scrollTop + nav.clientHeight >= nav.scrollHeight - 1)) e.preventDefault();
  };
  const label = t(lang, "Contents", "本文目录");
  return (
    <RailSection title={label} shrink>
      <nav ref={nav} aria-label={label} tabIndex={overscroll ? 0 : undefined} onKeyDown={containKeys} className={`scrollbar-thin min-h-[calc(6*(12.5px*1.375+8px))] overflow-y-auto ${overscroll}`}>
        <ol className="space-y-0.5 border-l border-line">
          {outline.map((o) => (
            <li key={o.id}>
              <a href={`#${o.id}`} onClick={(e) => jumpTo(e, o.id)} className={`-ml-px block border-l border-transparent py-1 text-[12.5px] leading-snug text-ink-3 transition-colors hover:border-accent hover:text-ink focus-visible:outline-offset-[-2px] ${o.level > 2 ? "pl-5" : "pl-3"}`}>
                {o.text}
              </a>
            </li>
          ))}
        </ol>
      </nav>
    </RailSection>
  );
}

/** WeChat's in-app browser cannot save downloads: there the Markdown is copied instead. */
function inWeChat(): boolean {
  return typeof navigator !== "undefined" && /MicroMessenger/i.test(navigator.userAgent);
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** The byline, unless the source's name already says it (游研社 by 游研社, PlayStation Blog by PlayStation). */
function bylineOf(author: string | null, source: string): string | null {
  const key = (s: string) => s.toLowerCase().replace(/[\s\p{P}]/gu, "");
  const a = author ? key(author) : "";
  const s = key(source);
  return a && !s.includes(a) && !a.includes(s) ? author : null;
}

/** "Dec 6 Daily · Lead" / "12月6日 游戏日报 · 头条": the daily that carries the article. */
function dailyName(daily: NonNullable<SiteItemDetail["daily"]>, lang: SiteLang): string {
  if (lang === "en") return `${reportDateLabel("daily", daily.key, "en")} Daily${daily.lead ? " · Lead" : ""}`;
  return `${reportDateLabel("daily", daily.key, "zh")} ${withSubject(reportName("daily", "zh"), "zh")}${daily.lead ? " · 头条" : ""}`;
}

/**
 * The visible tag chips beside the item's category: matches feed-card deduplication (dropping only an
 * index-0 subtype that literally repeats the category label) while routing topic-backed tags directly
 * to their topic pages for readers and search engines.
 */
function detailTagChips(item: SiteItemDetail, lang: SiteLang): Array<{ tag: string; to: string }> {
  return item.tags
    .filter((tag, index) => !(index === 0 && isRedundantCardTag(item.category, tag, lang)))
    .map((tag) => {
      const topic = item.tagTopics[tag];
      return { tag, to: topic ? `/topics/${topic}` : `/all?tag=${encodeURIComponent(tag)}` };
    });
}

async function shareOrCopy(id: string, title: string): Promise<"shared" | "copied" | null> {
  const url = `${siteUrl()}/items/${id}`;
  try {
    if (navigator.share && matchMedia("(pointer: coarse)").matches) {
      await navigator.share({ title, url });
      return "shared";
    }
    await copyText(`${title}\n${url}`);
    return "copied";
  } catch {
    return null;
  }
}

/** A short line over the page's foot, gone after a moment. */
function useToast(): [string | null, (text: string) => void] {
  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 1600);
    return () => clearTimeout(t);
  }, [toast]);
  return [toast, setToast];
}

function Toast({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <div role="status" className="fixed bottom-[calc(80px+env(safe-area-inset-bottom))] left-1/2 z-50 -translate-x-1/2 rounded-full bg-ink px-4 py-2 text-[13px] text-bg shadow-[var(--shadow-pop)] lg:bottom-8">
      {text}
    </div>
  );
}

export default function ItemPage() {
  const data = useLoaderData<typeof clientLoader>() as Loaded | Preview;
  if (data.item) return <ItemView key={`${data.item.id}:${data.item.bodyLanguage}`} item={data.item} followups={data.followups} />;
  return (
    <Suspense fallback={<ItemPreview preview={data.preview} />}>
      <Await resolve={data.detail} errorElement={<ItemGone />}>
        {(loaded) => <ItemView key={`${loaded.item.id}:${loaded.item.bodyLanguage}`} item={loaded.item} followups={loaded.followups} />}
      </Await>
    </Suspense>
  );
}

/** Phones, while the article loads: what the card showed, in the article's own places. */
function ItemPreview({ preview }: { preview: FeedItemSummary }) {
  const lang = useLang();
  const [toast, setToast] = useToast();
  const title = itemTitle(preview, lang);
  const summary = itemSummary(preview, lang);
  const reason = itemReason(preview, lang);
  const isX = preview.channel === "x" && !!preview.x;
  // A post reads under its author; one that publishes a long X Article reads like an article, under its headline.
  const isPost = isX && !preview.x!.article;
  // Without a reliable date from the original, the card's time is when it was collected, and says so.
  const shownAt = preview.publishedAt ?? preview.timelineAt;
  return (
    <div className="mx-auto max-w-[var(--page-max-reading)] pb-8">
      <PhoneBar back={{ to: preview.selected ? "/" : "/all", label: preview.selected ? t(lang, "Featured", "精选") : t(lang, "All", "全部") }} title={isPost ? preview.x!.authorName : title} />
      <article className="pb-6 pt-3" aria-busy="true">
        <div className="mb-3 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] text-ink-3">
          <span className="font-semibold text-ink-2">{isX ? preview.x!.authorName : preview.source.name}</span>
          <CnSourceBadge sourceLanguage={preview.sourceLanguage} />
          {isX && <span>· @{preview.x!.handle} · X</span>}
          <span>·</span>
          {!preview.publishedAt && <span>{t(lang, "Collected", "收录于")}</span>}
          <time dateTime={shownAt} className="mono">{fullDateTime(shownAt, lang)}</time>
          {preview.selected && <span className="ml-1">{preview.sameEvent ? <SameEventBadge /> : <SelectedBadge />}</span>}
          {shownScore(preview.score) !== null && (
            <span className="ml-1">
              <ScoreLabel score={preview.score} />
            </span>
          )}
        </div>
        {!isPost && <h1 data-page-title="" className="text-[26px] font-bold leading-[1.38] tracking-[-0.01em] text-ink">{title}</h1>}
        {summary && (
          <section className={isPost ? "mt-4" : "mt-7"}>
            <div className="mb-2 text-[12px] font-semibold text-accent">
              {isPost && summary.replace(/\s+/g, " ").trim() === title ? t(lang, "Original Post", "原文") : t(lang, "AI Summary", "AI 导读")}
            </div>
            <p className="text-[18px] leading-[1.7] text-ink"><MentionText runs={addressRuns(summary)} /></p>
          </section>
        )}
        {reason && (
          <section className="mt-6 border-t border-line pt-4">
            <div className="mb-1 text-[12px] font-semibold text-ink-3">{itemCopy(lang).reasonLabel}</div>
            <p className="text-[15px] leading-[1.75] text-ink-2">{reason}</p>
          </section>
        )}
        <div className="mt-9 space-y-3 border-t border-line pt-6" aria-hidden="true">
          {[92, 100, 96, 88, 98, 64].map((w, i) => (
            <div key={i} className="skeleton h-4" style={{ width: `${w}%` }} />
          ))}
        </div>
      </article>
      <ReaderToolbar
        item={preview}
        originalLabel={isX ? t(lang, "Post", "原推") : t(lang, "Source", "原文")}
        onShare={async () => {
          if ((await shareOrCopy(preview.id, title)) === "copied") setToast(t(lang, "Link copied", "链接已复制"));
        }}
      />
      <Toast text={toast} />
    </div>
  );
}

/** The article could not load after the tap: gone (withdrawn, merged away), or the service is busy. */
function ItemGone() {
  const lang = useLang();
  const error = useAsyncError();
  const revalidator = useRevalidator();
  const gone = isRouteErrorResponse(error) && error.status === 404;
  return (
    <div className="mx-auto max-w-sm pb-8">
      <PhoneBar back={{ to: "/", label: t(lang, "Featured", "精选") }} />
      <div className="py-24 text-center">
        <div className="text-[20px] font-bold text-ink">{gone ? t(lang, "Article not found", "找不到这篇内容") : t(lang, "Unable to load right now", "暂时无法加载")}</div>
        <p className="mt-2 text-[13.5px] leading-relaxed text-ink-3">
          {gone
            ? t(lang, "The link may be outdated, or this article has been removed.", "链接可能有误，或者这篇内容已经下架。")
            : t(lang, "The service is temporarily busy. Please try again in a moment.", "服务暂时繁忙，请稍后再试。")}
        </p>
        {!gone && (
          <button type="button" onClick={() => void revalidator.revalidate()} className="mt-6 h-11 rounded-full border border-line-strong bg-surface px-5 text-[14px] font-medium text-ink-2 active:bg-bg-sunk">
            {t(lang, "Retry", "重试")}
          </button>
        )}
      </div>
    </div>
  );
}

function ItemView({ item, followups }: Loaded) {
  const lang = useLang();
  const navigate = useNavigate();
  const hasTranslation = item.hasTranslation;
  const bodyLang = item.bodyLanguage;
  const title = itemTitle(item, lang);
  const summary = itemSummary(item, lang);
  const reason = itemReason(item, lang);
  useDocumentTitle(titled(title, lang));
  const [posterRequested, setPosterRequested] = useState(false);
  const [posterOpen, setPosterOpen] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [toast, setToast] = useToast();
  useEffect(() => { markRead(item.id); }, [item.id]);
  const closePoster = useCallback(() => setPosterOpen(false), []);
  const openPoster = () => {
    setPosterRequested(true);
    setPosterOpen(true);
  };
  const share = async () => {
    const r = await shareOrCopy(item.id, title);
    if (r === "copied") setToast(t(lang, "Link copied", "链接已复制"));
  };
  const copyLink = async () => {
    try {
      await copyText(`${siteUrl()}/items/${item.id}`);
      setToast(t(lang, "Link copied", "链接已复制"));
    } catch {
      // clipboard unavailable
    }
  };
  const copyMarkdown = async () => {
    try {
      const res = await fetch(`/items/${item.id}/markdown`);
      if (!res.ok) throw new Error(String(res.status));
      await copyText(await res.text());
      setToast(t(lang, "Markdown copied", "Markdown 已复制"));
    } catch {
      setToast(t(lang, "Copy failed — open in browser to export", "复制失败，请在浏览器中打开后导出"));
    }
  };

  const bodyHtml = bodyLang === "zh" ? (item.body?.zh ?? item.body?.original) : (item.body?.original ?? item.body?.zh);
  // Avoid repeating the representative picture when it is already in the body.
  const leadImage = item.image && bodyHtml && bodyContainsImage(bodyHtml, item.image.url) ? null : item.image;
  const bodyLabel = !item.body
    ? null
    : bodyLang === "zh" && item.body.zhKind === "translation"
      ? t(lang, "Full text · Chinese AI translation", "正文 · AI 翻译")
      : bodyLang === "original"
        ? t(lang, "Full text · Original", "正文 · 原文")
        : t(lang, "Full text", "正文");
  const isX = item.channel === "x" && !!item.x;
  // A post reads under its author; one that publishes a long X Article reads like an article, under its headline.
  const isPost = isX && !item.x!.article;
  const byline = isX ? null : bylineOf(item.author, item.source.name);
  // Without a reliable date from the original, the time shown is when it was collected, labelled as such.
  const shownAt = item.publishedAt ?? item.discoveredAt;
  const timeLabel = item.publishedAt ? t(lang, "Published", "发布时间") : t(lang, "Collected", "收录时间");
  const summaryOnly = item.readingMode === "summary-only";
  const showOutline = item.outline.length >= 3;
  const originalLabel = isX ? t(lang, "View on X", "在 X 查看原推") : t(lang, "Read original", "打开原文");

  const related = item.relatedStories.filter((s) => s.publicId !== item.story?.publicId);
  const [summaryRuns] = useMemo(() => linkMentions([summary], item.mentions), [summary, item.mentions]);
  const daily = item.daily && { to: `/daily/${item.daily.key}`, name: dailyName(item.daily, lang) };
  const tags = detailTagChips(item, lang);
  const relatedTopics = item.topics.filter((tItem) => tItem.group !== "genre");

  const back = () => {
    if (window.history.state?.idx > 0) navigate(-1);
    else navigate(item.selected ? "/" : "/all");
  };
  // In the left rail (a flex column) it keeps its own height and width.
  const backButton = (
    <button type="button" onClick={back} className="-ml-1.5 inline-flex h-8 shrink-0 items-center gap-1.5 self-start rounded-full px-1.5 text-[13px] text-ink-3 transition-colors hover:text-ink touch:h-11">
      <IconArrowLeft size={16} /> {t(lang, "Back", "返回")}
    </button>
  );
  const moreMenu = (
    <Menu label={t(lang, "More actions", "更多操作")} trigger={<IconMenu size={17} />}>
      {(close) => (
        <>
          <MenuItem icon={<IconShare size={15} />} onSelect={() => { close(); void share(); }}>{t(lang, "Share link", "分享链接")}</MenuItem>
          <MenuItem icon={<IconImage size={15} />} onSelect={() => { close(); openPoster(); }}>{t(lang, "Create share poster", "生成分享海报")}</MenuItem>
          <MenuItem icon={<IconCopy size={15} />} onSelect={() => { close(); void copyLink(); }}>{t(lang, "Copy link", "复制链接")}</MenuItem>
          {item.markdownAvailable &&
            (inWeChat() ? (
              <MenuItem icon={<IconDownload size={15} />} onSelect={() => { close(); void copyMarkdown(); }}>{t(lang, "Copy Markdown", "复制 Markdown")}</MenuItem>
            ) : (
              <MenuItem icon={<IconDownload size={15} />} href={`/items/${item.id}/markdown`} download onSelect={close}>
                {t(lang, "Download Markdown", "导出 Markdown")}
              </MenuItem>
            ))}
        </>
      )}
    </Menu>
  );
  // Phones: the same actions as a sheet from the bar (分享 and 原文 are on the toolbar).
  const phoneActions: ActionRow[] = [
    { key: "poster", label: t(lang, "Create share poster", "生成分享海报"), icon: <IconImage size={20} />, onSelect: openPoster },
    { key: "copy", label: t(lang, "Copy link", "复制链接"), icon: <IconCopy size={20} />, onSelect: () => void copyLink() },
    ...(item.markdownAvailable
      ? [inWeChat()
        ? { key: "markdown", label: t(lang, "Copy Markdown", "复制 Markdown"), icon: <IconDownload size={20} />, onSelect: () => void copyMarkdown() }
        : { key: "markdown", label: t(lang, "Download Markdown", "导出 Markdown"), icon: <IconDownload size={20} />, href: `/items/${item.id}/markdown`, download: true }]
      : []),
  ];
  const originalLink = (className: string) => (
    <a
      href={item.links.original}
      target="_blank"
      rel="noopener noreferrer"
      data-original-link=""
      className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-full border border-line-strong bg-surface px-3.5 text-[12.5px] font-medium text-ink-2 transition-colors hover:border-ink-4 hover:text-ink ${className}`}
    >
      {originalLabel} <IconExternal size={13} />
    </a>
  );
  // Desktop actions head the right rail, one row as tall as 返回 at the head of the left one.
  const actions = (
    <div className="flex items-center gap-1">
      {originalLink("flex-1 touch:h-11")}
      <StarButton item={item} className="size-8 touch:size-11" />
      {moreMenu}
    </div>
  );
  const verdict = (item.selected || shownScore(item.score) !== null) && (
    <div className="flex items-center gap-2">
      {item.selected && (item.sameEvent ? <SameEventBadge /> : <SelectedBadge />)}
      <ScoreLabel score={item.score} />
    </div>
  );

  // Rails: the piece's facts on the left (wide screens), the editor's notes on the right, the outline
  // under the facts (or under the notes when only the right rail shows).
  const facts = (
    <RailSection title={t(lang, "Source", "来源")}>
      <div className="flex flex-wrap items-center gap-1.5 text-[14px] font-semibold leading-snug text-ink">
        <span>{isX ? item.x!.authorName : item.source.name}</span>
        <CnSourceBadge sourceLanguage={item.sourceLanguage} />
      </div>
      <div className="mt-1 text-[12.5px] leading-relaxed text-ink-3">
        {isX ? `@${item.x!.handle} · X` : byline ?? hostOf(item.links.original)}
      </div>
      <div className="mt-3 text-[12px] text-ink-4">{timeLabel}</div>
      <time dateTime={shownAt} className="mono mt-0.5 block text-[12.5px] text-ink-2">
        {fullDateTime(shownAt, lang)}
      </time>
      <div className="mt-0.5 text-[12px] text-ink-4 empty:hidden" suppressHydrationWarning>
        {timeAgo(shownAt, Date.now(), lang)}
      </div>
    </RailSection>
  );
  const outline = showOutline && <ArticleOutline outline={item.outline} />;
  const notes = (
    <>
      {reason && !summaryOnly ? (
        <RailSection title={itemCopy(lang).reasonLabel}>
          {verdict && <div className="mb-3">{verdict}</div>}
          <p className="text-[13.5px] leading-[1.8] text-ink-2">{reason}</p>
        </RailSection>
      ) : (
        verdict && <RailSection title={shownScore(item.score) !== null ? t(lang, "Editorial Score", "AI 评分") : undefined}>{verdict}</RailSection>
      )}
      {daily && (
        <RailSection title={t(lang, "Featured In", "收录于")}>
          <div className="flex flex-wrap gap-1.5">
            <Link viewTransition to={daily.to} className="chip">
              {daily.name}
            </Link>
          </div>
        </RailSection>
      )}
      {(item.category || tags.length > 0) && (
        <RailSection title={t(lang, "Category & Tags", "分类与标签")}>
          <div className="flex flex-wrap gap-1.5">
            {item.category && (
              <Link to={`/all?category=${item.category}`} className="chip font-medium text-ink">
                {categoryLabel(item.category, lang)}
              </Link>
            )}
            {tags.slice(0, 8).map(({ tag, to }) => (
              <Link key={tag} to={to} className="chip">
                #{localizeTag(tag, lang)}
              </Link>
            ))}
          </div>
        </RailSection>
      )}
      {relatedTopics.length > 0 && (
        <RailSection title={t(lang, "Topics", "相关主题")}>
          <div className="flex flex-wrap gap-1.5">
            {relatedTopics.map((tItem) => (
              <Link viewTransition key={tItem.slug} to={`/topics/${tItem.slug}`} className="chip">
                {pickLocalized(lang, tItem.nameEn, tItem.name) ?? tItem.name}
              </Link>
            ))}
          </div>
        </RailSection>
      )}
    </>
  );

  return (
    <div className="mx-auto max-w-[var(--page-max-reading)] pb-8">
      {item.body && <ReadingProgress />}

      {/* Phones: back to where the reader came from, the title once it has scrolled away, more actions. */}
      <PhoneBar
        back={{ to: item.selected ? "/" : "/all", label: item.selected ? t(lang, "Featured", "精选") : t(lang, "All", "全部") }}
        title={isPost ? item.x!.authorName : title}
        actions={
          <BarButton label={t(lang, "More actions", "更多操作")} onClick={() => setActionsOpen(true)}>
            <IconMore size={22} />
          </BarButton>
        }
      />

      {/* The text on the page in one column; back and the facts in the left rail, actions and notes in the right. */}
      <ArticleLayout
        left={
          <>
            {backButton}
            {facts}
            {outline}
          </>
        }
        right={
          <>
            {actions}
            {notes}
            <div className="flex min-h-0 flex-col space-y-8 2xl:hidden">{outline}</div>
          </>
        }
      >
        {/* Between lg and 2xl the left rail is hidden: 返回 stays at the top while reading, as on the original site.
            Below side the right rail is hidden too, and its actions and the outline join 返回. */}
        <div className="sticky top-0 z-20 -mx-2 hidden items-center justify-between gap-3 bg-bg/95 px-2 py-1.5 backdrop-blur lg:flex 2xl:hidden">
          {backButton}
          <div className="flex items-center gap-1 side:hidden">
            {showOutline && (
              <button type="button" onClick={() => setOutlineOpen(true)} className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium text-ink-3 transition-colors hover:bg-bg-sunk hover:text-ink touch:h-11">
                <IconList size={15} /> {t(lang, "Outline", "目录")}
              </button>
            )}
            {originalLink("touch:h-11")}
            <StarButton item={item} className="size-8 touch:size-11" />
            {moreMenu}
          </div>
        </div>
        <article className="pb-6 pt-3 lg:pt-2 2xl:pt-1">
          <div className={`flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] text-ink-3 2xl:hidden ${isPost ? "" : "mb-3"}`}>
            <span className="font-semibold text-ink-2">{isX ? item.x!.authorName : item.source.name}</span>
            <CnSourceBadge sourceLanguage={item.sourceLanguage} />
            {isX && <span>· @{item.x!.handle} · X</span>}
            {byline && <span>· {byline}</span>}
            <span>·</span>
            {!item.publishedAt && <span>{t(lang, "Collected", "收录于")}</span>}
            <time dateTime={shownAt} className="mono">{fullDateTime(shownAt, lang)}</time>
            <span className="empty:hidden" suppressHydrationWarning>{timeAgo(shownAt, Date.now(), lang) && `· ${timeAgo(shownAt, Date.now(), lang)}`}</span>
            {item.selected && (
              <span className="ml-1 side:hidden">
                {item.sameEvent ? <SameEventBadge /> : <SelectedBadge />}
              </span>
            )}
            {shownScore(item.score) !== null && (
              <span className="ml-1 side:hidden">
                <ScoreLabel score={item.score} />
              </span>
            )}
          </div>
          {!isPost && <h1 data-page-title="" className="text-[26px] font-bold leading-[1.38] tracking-[-0.01em] text-ink lg:text-[32px] lg:leading-[1.34] xl:text-[36px] xl:leading-[1.3]">{title}</h1>}
          {!isPost && item.originalTitle && item.originalTitle.trim() !== title.trim() && (
            <p className="mt-2.5 text-[14px] leading-relaxed text-ink-4">{item.originalTitle}</p>
          )}

          {!isPost && (
            <ContentImage image={leadImage} alt={t(lang, `Illustration for ${title}`, `${title}配图`)} priority nativeRatio
              sizes="(min-width: 1180px) 720px, calc(100vw - 48px)"
              className="mt-6 w-full lg:mt-7" />
          )}

          {summary && (!isPost || summary.replace(/\s+/g, " ").trim() !== title) && (
            <section className={isPost ? "mt-4" : "mt-7 xl:mt-8"}>
              <div className="mb-2 text-[12px] font-semibold text-accent">{summaryOnly ? t(lang, "Summary", "摘要") : t(lang, "AI Summary", "AI 导读")}</div>
              <p className="text-[18px] leading-[1.7] text-ink xl:text-[20px] xl:leading-[1.7]"><MentionText runs={summaryRuns} /></p>
            </section>
          )}

          {reason && !summaryOnly && (
            <section className="mt-6 border-t border-line pt-4 side:hidden">
              <div className="mb-1 text-[12px] font-semibold text-ink-3">{itemCopy(lang).reasonLabel}</div>
              <p className="text-[15px] leading-[1.75] text-ink-2">{reason}</p>
            </section>
          )}

          {item.sameEvent && (
            <p className="mt-5 text-[13px] leading-relaxed text-ink-4">
              {t(lang, "Featured slot for this event is held by ", "同一件事，精选收录的是")}
              <Link viewTransition to={`/items/${item.sameEvent.id}`} className="text-ink-3 transition-colors hover:text-accent">
                {t(
                  lang,
                  pickLocalized(lang, item.sameEvent.titleEn, item.sameEvent.title) ?? item.sameEvent.title,
                  `《${item.sameEvent.title}》`,
                )}
              </Link>
            </p>
          )}

          {item.group && item.group.reportCount > 1 && (
            <div className="mt-5">
              <div className="hidden lg:block"><GroupSources group={item.group} parentId={item.id} /></div>
              <GroupButton group={item.group} parentId={item.id} />
            </div>
          )}

          {summaryOnly && (
            <p className="mt-7 rounded-control bg-bg-sunk px-4 py-3 text-[13.5px] leading-relaxed text-ink-3">
              {t(lang, "Per the publisher's preference, only the summary and source link are shown here. Please visit the original page for the full article.", "应来源方要求，这里只提供摘要与原文入口。完整内容请阅读原文。")}
            </p>
          )}

          {item.body && bodyHtml && (
            <section className="mt-9 border-t border-line pt-4 xl:mt-10">
              <div className="mb-6 flex items-center justify-between gap-3">
                <span className="text-[12px] text-ink-4">{bodyLabel}</span>
                {hasTranslation && (
                  <PillTabs
                    size="xs"
                    layoutId="item-body-lang"
                    label={t(lang, "Article language", "正文语言")}
                    active={bodyLang}
                    items={[
                      { key: "zh", label: t(lang, "Chinese", "中文"), prefetchOnPress: true, replace: true, to: `/items/${item.id}` },
                      { key: "original", label: t(lang, "Original", "原文"), prefetchOnPress: true, replace: true, to: `/items/${item.id}/original` },
                    ]}
                  />
                )}
              </div>
              {hasTranslation && bodyLang === "zh" && !item.body.complete && (
                <p data-item-incomplete-translation="" className="mb-5 rounded-control bg-bg-sunk px-3 py-2 text-[13px] text-ink-3">
                  {t(lang, "Translation is incomplete; switch to Original for the full text.", "译文尚不完整，完整内容请切换到原文。")}
                </p>
              )}
              <ArticleBody html={bodyHtml} />
            </section>
          )}

          {isX && item.x!.media.length > 0 && <MediaGallery media={item.x!.media} postUrl={item.links.original} />}
          {isX && item.x!.quoted?.html && <QuotedPost quoted={item.x!.quoted} original={bodyLang === "original"} />}

          <p className="mt-8 flex flex-wrap items-center gap-1.5 text-[13px] text-ink-4">
            <span>{t(lang, "Source:", "来源：")}</span>
            <a href={item.links.original} target="_blank" rel="noopener noreferrer" className="text-ink-3 hover:text-accent">
              {isX ? item.x!.authorName : item.source.name}
            </a>
            <CnSourceBadge sourceLanguage={item.sourceLanguage} />
            <span>· {hostOf(item.links.original)}</span>
          </p>

          {(daily || item.category || relatedTopics.length > 0 || tags.length > 0) && (
            <div className="mt-4 flex flex-wrap gap-1.5 side:hidden">
              {daily && (
                <Link viewTransition to={daily.to} className="chip">
                  {t(lang, `In ${daily.name}`, `收录于 ${daily.name}`)}
                </Link>
              )}
              {item.category && (
                <Link to={`/all?category=${item.category}`} className="chip font-medium text-ink">
                  {categoryLabel(item.category, lang)}
                </Link>
              )}
              {tags.slice(0, 6).map(({ tag, to }) => (
                <Link key={tag} to={to} className="chip">
                  #{localizeTag(tag, lang)}
                </Link>
              ))}
              {relatedTopics.map((tItem) => (
                <Link viewTransition key={tItem.slug} to={`/topics/${tItem.slug}`} className="chip">
                  {pickLocalized(lang, tItem.nameEn, tItem.name) ?? tItem.name}
                </Link>
              ))}
            </div>
          )}

          {item.story && <StoryFollowups followups={followups} story={item.story} currentId={item.id} />}

          {related.length > 0 && (
            <section className="mt-8">
              <h2 className="mb-2 text-[14px] font-semibold text-ink">{t(lang, "Related Stories", "相关事件")}</h2>
              <ul className="divide-y divide-line-soft">
                {related.map((s) => (
                  <li key={s.publicId}>
                    <Link viewTransition to={`/story/${s.publicId}`} className="block py-2.5 text-[14px] text-ink-2 hover:text-accent">
                      {pickLocalized(lang, s.titleEn, s.title) ?? s.title}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </article>
      </ArticleLayout>

      <ReaderToolbar
        item={item}
        originalUrl={item.links.original}
        originalLabel={isX ? t(lang, "Post", "原推") : t(lang, "Source", "原文")}
        onOutline={showOutline ? () => setOutlineOpen(true) : undefined}
        onShare={() => void share()}
      />
      {showOutline && <OutlineSheet open={outlineOpen} onClose={() => setOutlineOpen(false)} outline={item.outline} />}
      <ActionsSheet open={actionsOpen} onClose={() => setActionsOpen(false)} rows={phoneActions} />

      {posterRequested && (
        <Suspense fallback={null}>
          <PosterSheet id={item.id} title={title} open={posterOpen} onClose={closePoster} />
        </Suspense>
      )}
      <Toast text={toast} />
    </div>
  );
}
