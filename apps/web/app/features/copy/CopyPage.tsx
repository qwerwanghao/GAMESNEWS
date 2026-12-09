import type { ReactNode } from "react";
import { Link } from "react-router";
import type { CopyDocument, RenderedCopy } from "../../lib/markdown";
import { t, useLang } from "../../lib/i18n";
import { ArticleLayout, RailSection } from "../../components/ui/Page";
import { PhoneBar } from "../../components/shell/PhoneBar";

const META_KEYS_ZH = ["版本", "生效日期", "运营主体", "联系方式", "备案号"] as const;
const META_KEYS_EN = ["Version", "Effective Date", "Maintainer", "Contact", "Filing"] as const;

export function CopyPage({ doc, rendered, eyebrow, footer }: { doc: CopyDocument; rendered: RenderedCopy; eyebrow?: ReactNode; footer?: ReactNode }) {
  const lang = useLang();
  const keys = lang === "en" ? META_KEYS_EN : META_KEYS_ZH;
  const facts = keys.filter((k) => doc.meta[k]);
  const fallbackFacts = facts.length > 0 ? facts : [...META_KEYS_ZH, ...META_KEYS_EN].filter((k) => doc.meta[k]);
  const info = fallbackFacts.length > 0 && (
    <RailSection title={t(lang, "Document Info", "文档信息")}>
      <dl className="space-y-2 text-[12.5px]">
        {fallbackFacts.map((k) => (
          <div key={k}>
            <dt className="text-ink-4">{k}</dt>
            <dd className="mt-0.5 text-ink-2">{doc.meta[k]}</dd>
          </div>
        ))}
      </dl>
    </RailSection>
  );
  const outlineTitle = t(lang, "Contents", "目录");
  const outline = rendered.outline.length > 2 && (
    <RailSection title={outlineTitle}>
      <nav aria-label={outlineTitle}>
        <ol className="-ml-px space-y-0.5 border-l border-line">
          {rendered.outline.map((o) => (
            <li key={o.id}>
              <a href={`#${o.id}`} className="-ml-px block border-l border-transparent py-1 pl-3 text-[12.5px] leading-snug text-ink-3 transition-colors hover:border-accent hover:text-ink">
                {o.text}
              </a>
            </li>
          ))}
        </ol>
      </nav>
    </RailSection>
  );
  return (
    <>
    <PhoneBar back={{ to: "/more", label: t(lang, "More", "我的") }} title={doc.title} />
    <ArticleLayout
      left={info}
      right={
        <>
          <div className="space-y-8 2xl:hidden">{info}</div>
          {outline}
        </>
      }
    >
      <article className="pb-14 pt-3 lg:pt-2">
        {eyebrow && <div className="mb-2.5 text-[12px] font-semibold text-accent">{eyebrow}</div>}
        <h1 data-page-title="" className="text-[26px] font-bold leading-[1.35] text-ink lg:text-[32px] xl:text-[36px] xl:leading-[1.3]">{doc.title}</h1>
        {doc.intro && <p className="mt-4 text-[15px] leading-[1.8] text-ink-3 xl:text-[16px]">{doc.intro}</p>}
        {fallbackFacts.length > 0 && (
          <dl className="mt-5 grid grid-cols-1 border-y border-line text-[12.5px] sm:grid-cols-2 side:hidden">
            {fallbackFacts.map((k) => (
              <div key={k} className="flex gap-4 border-b border-line-soft py-2.5 last:border-b-0 sm:[&:nth-last-child(-n+2)]:border-b-0">
                <dt className="w-24 shrink-0 text-ink-4">{k}</dt>
                <dd className="min-w-0 text-ink-2">{doc.meta[k]}</dd>
              </div>
            ))}
          </dl>
        )}
        <div className="prose prose-compact mt-6 lg:mt-8" dangerouslySetInnerHTML={{ __html: rendered.html }} />
        {footer && <div className="mt-12 border-t border-line pt-5 text-[12.5px] text-ink-3">{footer}</div>}
      </article>
    </ArticleLayout>
    </>
  );
}

export function LegalFooterLinks({ links, note }: { links: Array<{ to: string; label: string; id?: string }>; note?: string }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      {links.map((l) => (
        <Link key={l.to} id={l.id} to={l.to} className="text-accent hover:underline">{l.label}</Link>
      ))}
      {note && <span className="text-ink-4">{note}</span>}
    </div>
  );
}
