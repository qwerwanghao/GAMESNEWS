import { useState } from "react";
import type { ImageView } from "@gamesnews/contracts/site";
import { t, useLang } from "../../lib/i18n";
import { Picture } from "./Picture";

/**
 * Cap responsive width candidates to what this slot can actually render, keeping non-`w` descriptors
 * and falling back to the narrowest `w` candidate if every candidate exceeds `maxWidth`.
 */
export function capSrcSet(srcSet: string | undefined, maxWidth?: number): string | undefined {
  if (!srcSet || !maxWidth) return srcSet;
  const parts = srcSet.split(",").map((part) => part.trim()).filter(Boolean);
  if (!parts.length) return srcSet;
  const parsed = parts.map((part) => {
    const match = part.match(/\s(\d+)w$/);
    return { part, width: match ? Number(match[1]) : null };
  });
  const kept = parsed.filter((entry) => entry.width === null || entry.width <= maxWidth).map((entry) => entry.part);
  if (kept.length) return kept.join(", ");
  const smallest = parsed.reduce((best, entry) => (best.width ?? Infinity) <= (entry.width ?? Infinity) ? best : entry);
  return smallest.part;
}

/** Content artwork, never an avatar or a decorative substitute for a missing picture. */
export function ContentImage({ image, alt, sizes = "(min-width: 700px) 640px, calc(100vw - 32px)", priority = false, eager = false, maxWidth, linked = true, nativeRatio = false, className = "" }: {
  image?: ImageView | null;
  alt: string;
  sizes?: string;
  priority?: boolean;
  /** Eagerly load above-the-fold secondary images without competing for high fetch priority. */
  eager?: boolean;
  /** Upper bound (in image pixels) for responsive `w` candidates in this slot. */
  maxWidth?: number;
  /** Already inside a link: its surrounding entry provides the source link separately. */
  linked?: boolean;
  /** Article details retain the complete artwork; list cards use a consistent 16:9 crop. */
  nativeRatio?: boolean;
  className?: string;
}) {
  const lang = useLang();
  const [failed, setFailed] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<string | null>(null);
  if (!image) return null;
  const width = image.width && image.width > 0 ? image.width : 640;
  const height = image.height && image.height > 0 ? image.height : 360;
  const description = image.alt?.trim() || alt;
  const broken = failed === image.url;
  const srcSet = capSrcSet(image.srcSet, maxWidth);
  const hasDims = Boolean(image.width && image.width > 0 && image.height && image.height > 0);
  const ratio = hasDims ? image.width! / image.height! : 16 / 9;
  // Auto-contain non-16:9 covers (e.g. 2.14:1 Steam headers, 1:1 PS covers) over a blurred backdrop so art is never cropped.
  const needsContain = !nativeRatio && hasDims && (image.type === "game-cover" ? (ratio < 1.55 || ratio > 1.95) : (ratio < 1.4 || ratio > 2.05));
  const picture = broken ? (
    <span role="status" className="flex size-full items-center justify-center px-2 text-center text-[12px] text-ink-4">{t(lang, "Image unavailable", "图片暂不可用")}</span>
  ) : (
    <>
      {needsContain && (
        <img
          src={image.url}
          alt=""
          aria-hidden="true"
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className="pointer-events-none absolute inset-0 size-full scale-110 object-cover opacity-40 blur-md"
        />
      )}
      <Picture src={image.url} srcSet={srcSet} sizes={sizes} width={width} height={height} alt={description}
        loading={priority || eager ? "eager" : "lazy"} fetchPriority={priority ? "high" : "auto"} decoding="async"
        onLoad={() => setLoaded(image.url)} onError={() => setFailed(image.url)}
        className={needsContain ? "relative z-[1] size-full object-contain" : "size-full object-cover"} />
    </>
  );
  return (
    <span data-content-image="" data-image-status={broken ? "error" : loaded === image.url ? "loaded" : "pending"}
      className={`relative block shrink-0 overflow-hidden rounded-control bg-bg-sunk ${className}`} style={{ aspectRatio: nativeRatio ? `${width} / ${height}` : "16 / 9" }}>
      {linked ? (
        <a href={image.sourceUrl} target="_blank" rel="noopener noreferrer" aria-label={t(lang, `Image source: ${description}`, `图片来源：${description}`)} className="relative z-10 block size-full">
          {picture}
        </a>
      ) : picture}
    </span>
  );
}
