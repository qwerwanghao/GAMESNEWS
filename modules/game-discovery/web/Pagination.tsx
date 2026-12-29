// 游戏库与发售日历共用的分页导航控件（无障碍标签、紧凑省略号、44/36px 触控高度）。
import { t, useLang } from "@gamesnews/web/lib/i18n.tsx";

export type PageToken = number | "ellipsis";

function pageTokens(page: number, totalPages: number): PageToken[] {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  if (page <= 4) {
    return [1, 2, 3, 4, 5, "ellipsis", totalPages];
  }
  if (page >= totalPages - 3) {
    return [1, "ellipsis", totalPages - 4, totalPages - 3, totalPages - 2, totalPages - 1, totalPages];
  }
  return [1, "ellipsis", page - 1, page, page + 1, "ellipsis", totalPages];
}

export function Pagination({
  page,
  totalPages,
  total,
  onPageChange,
  dataAttr,
}: {
  page: number;
  totalPages: number;
  total: number;
  onPageChange: (nextPage: number) => void;
  dataAttr?: string;
}) {
  const lang = useLang();
  if (totalPages <= 1) return null;

  const tokens = pageTokens(page, totalPages);
  const attrProps: Record<string, string> = { "data-pagination": "" };
  if (dataAttr) attrProps[dataAttr] = "";

  const go = (target: number) => {
    const clamped = Math.min(totalPages, Math.max(1, target));
    if (clamped !== page) onPageChange(clamped);
  };

  const navBtn =
    "inline-flex min-h-9 items-center justify-center rounded-full border border-line bg-surface px-3 text-[12.5px] font-medium text-ink-2 transition-colors hover:border-line-strong hover:text-accent disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:border-line disabled:hover:text-ink-2";
  const pageBtn = (active: boolean) =>
    `num inline-flex min-h-9 min-w-9 items-center justify-center rounded-control border px-2 text-[12.5px] font-medium transition-colors ${
      active
        ? "border-accent bg-accent font-semibold text-accent-contrast"
        : "border-line bg-surface text-ink-2 hover:border-line-strong hover:text-accent"
    }`;

  return (
    <nav
      {...attrProps}
      aria-label={t(lang, "Pagination", "分页导航")}
      className="mt-6 flex flex-col items-center justify-between gap-3 border-t border-line-soft pt-4 sm:flex-row"
    >
      <p data-pagination-summary="" className="num text-[12.5px] text-ink-4">
        {t(lang, `Page ${page} of ${totalPages} · ${total} titles`, `第 ${page} / ${totalPages} 页 · 共 ${total} 款`)}
      </p>
      <div className="flex flex-wrap items-center justify-center gap-1.5">
        <button
          type="button"
          data-page={1}
          disabled={page <= 1}
          onClick={() => go(1)}
          aria-label={t(lang, "First page", "第一页")}
          className={navBtn}
        >
          {t(lang, "First", "首页")}
        </button>
        <button
          type="button"
          data-page={Math.max(1, page - 1)}
          disabled={page <= 1}
          onClick={() => go(page - 1)}
          aria-label={t(lang, "Previous page", "上一页")}
          className={navBtn}
        >
          {t(lang, "Prev", "上一页")}
        </button>
        {tokens.map((token, idx) =>
          token === "ellipsis" ? (
            <span key={`ellipsis-${idx}`} aria-hidden="true" className="inline-flex min-h-9 min-w-6 items-center justify-center text-[12.5px] text-ink-4">
              …
            </span>
          ) : (
            <button
              key={token}
              type="button"
              data-page={token}
              aria-current={token === page ? "page" : undefined}
              aria-label={t(lang, `Page ${token}`, `第 ${token} 页`)}
              onClick={() => go(token)}
              className={pageBtn(token === page)}
            >
              {token}
            </button>
          ),
        )}
        <button
          type="button"
          data-page={Math.min(totalPages, page + 1)}
          disabled={page >= totalPages}
          onClick={() => go(page + 1)}
          aria-label={t(lang, "Next page", "下一页")}
          className={navBtn}
        >
          {t(lang, "Next", "下一页")}
        </button>
        <button
          type="button"
          data-page={totalPages}
          disabled={page >= totalPages}
          onClick={() => go(totalPages)}
          aria-label={t(lang, "Last page", "最后一页")}
          className={navBtn}
        >
          {t(lang, "Last", "末页")}
        </button>
      </div>
    </nav>
  );
}
