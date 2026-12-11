import { Link } from "react-router";
import type { StoryFollowup, StoryFollowupsResponse, StoryRef } from "@gamesnews/contracts/site";
import { MoreLink } from "../../components/ui/Page";
import { relativeTime } from "../../lib/format";
import { itemTitle, t, useLang } from "../../lib/i18n";

/** Other developments in the event this report belongs to, newest first. */
export function StoryFollowups({ followups, story, currentId }: { followups: StoryFollowupsResponse | null; story: StoryRef; currentId: string }) {
  const lang = useLang();
  const items = followups?.items.filter((d) => d.representative.id !== currentId) ?? [];
  return items.length > 0
    ? <Followups items={items} more={followups!.more} story={story} />
    : <noscript><a href={`/story/${story.publicId}`}>{t(lang, "View full story timeline", "查看事件全部后续")}</a></noscript>;
}

function Followups({items, more, story}: {items: StoryFollowup[]; more: boolean; story: StoryRef}) {
  const lang = useLang();
  return (
    <section className="mt-10 border-t border-line pt-5">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-[14px] font-semibold text-ink">
          {t(lang, "Story Follow-ups", "事件后续")} <span className="num font-normal text-ink-4">· {items.length}{more ? "+" : ""}</span>
        </h2>
        <MoreLink to={`/story/${story.publicId}`}>{t(lang, "Full story", "查看事件全部")}</MoreLink>
      </div>
      <ul className="divide-y divide-line-soft">
        {items.map((d) => (
          <li key={d.factId}>
            <Link viewTransition to={`/items/${d.representative.id}`} className="group flex flex-col gap-0.5 py-2.5 sm:flex-row sm:items-baseline sm:gap-3">
              <span className="flex min-w-0 flex-1 items-baseline gap-2">
                <span className="shrink-0 rounded-mark bg-accent-soft px-1 text-[10.5px] leading-[16px] text-accent">{t(lang, "Related", "同事件")}</span>
                <span className="min-w-0 text-[13.5px] leading-snug text-ink-2 group-hover:text-accent sm:truncate">{itemTitle(d.representative, lang)}</span>
              </span>
              <span className="flex shrink-0 items-center gap-1.5 pl-[46px] text-[12px] text-ink-4 sm:pl-0" suppressHydrationWarning>
                <span>{d.representative.source.name}</span>
                <span>· {relativeTime(d.representative.timelineAt, Date.now(), lang)}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
