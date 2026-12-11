// The post an X item quotes, as X shows it under the post: who wrote it, what they said and a way to
// it. The item's own text and translation often only make sense next to it.
import type { QuotedPostView, XPostView } from "@gamesnews/contracts/site";
import { shortAddresses } from "@gamesnews/contracts/addresses";
import { IconArrowUpRight } from "../../components/icons";
import { t, useLang } from "../../lib/i18n";

function Author({ quoted }: { quoted: Pick<QuotedPostView, "authorName" | "handle"> }) {
  const lang = useLang();
  return (
    <>
      <span className="text-ink-4">{t(lang, "Quoted", "引用")}</span>
      <span className="font-semibold text-ink-2">{quoted.authorName || `@${quoted.handle}`}</span>
      {quoted.authorName && quoted.handle && <span className="text-ink-4">@{quoted.handle}</span>}
    </>
  );
}

/**
 * Item page: the whole quoted post.
 */
export function QuotedPost({ quoted, original = false }: { quoted: QuotedPostView; original?: boolean }) {
  const lang = useLang();
  const zh = original || lang !== "zh" ? null : quoted.translationHtml;
  return (
    <figure className="mt-6 rounded-tile border border-line px-4 py-3.5">
      <figcaption className="flex flex-wrap items-baseline gap-x-1.5 text-[13px]">
        <Author quoted={quoted} />
      </figcaption>
      <blockquote className="prose prose-quote mt-2" dangerouslySetInnerHTML={{ __html: zh ?? quoted.html }} />
      {zh && (
        <details className="mt-2 text-[13px] text-ink-4">
          <summary className="cursor-pointer select-none hover:text-ink-3">{t(lang, "Original", "原文")}</summary>
          <div className="prose prose-quote-original mt-1.5" dangerouslySetInnerHTML={{ __html: quoted.html }} />
        </details>
      )}
      {quoted.url && (
        <a href={quoted.url} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-0.5 text-[13px] text-accent hover:text-accent-ink">
          {t(lang, "View quoted post on X", "在 X 查看被引用的帖子")} <IconArrowUpRight size={13} />
        </a>
      )}
    </figure>
  );
}

/** Feed card: who is quoted and the start of what they said. */
export function QuotedLine({ quoted }: { quoted: Omit<NonNullable<XPostView["quoted"]>, "url"> }) {
  const lang = useLang();
  const text = lang === "zh" ? (quoted.translation ?? quoted.text) : quoted.text;
  return (
    <div className="mt-2.5 rounded-tile border border-line-soft px-3 py-2 text-[13px] leading-[1.6]">
      <div className="flex flex-wrap items-baseline gap-x-1.5">
        <Author quoted={quoted} />
      </div>
      <p className="mt-0.5 line-clamp-2 text-ink-3">{shortAddresses(text)}</p>
    </div>
  );
}
