import { useState } from "react";
import type { ImageView } from "@aihot/contracts/site";
import { Picture } from "./Picture";

/** Content artwork, never an avatar or a decorative substitute for a missing picture. */
export function ContentImage({ image, alt, sizes = "(min-width: 700px) 640px, calc(100vw - 32px)", priority = false, linked = true, nativeRatio = false, className = "" }: {
  image?: ImageView | null;
  alt: string;
  sizes?: string;
  priority?: boolean;
  /** Already inside a link: its surrounding entry provides the source link separately. */
  linked?: boolean;
  /** Article details retain the complete artwork; list cards use a consistent 16:9 crop. */
  nativeRatio?: boolean;
  className?: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<string | null>(null);
  if (!image) return null;
  const width = image.width && image.width > 0 ? image.width : 640;
  const height = image.height && image.height > 0 ? image.height : 360;
  const description = image.alt?.trim() || alt;
  const broken = failed === image.url;
  const picture = broken ? (
    <span role="status" className="flex size-full items-center justify-center px-2 text-center text-[12px] text-ink-4">图片暂不可用</span>
  ) : (
    <Picture src={image.url} srcSet={image.srcSet} sizes={sizes} width={width} height={height} alt={description}
      loading={priority ? "eager" : "lazy"} fetchPriority={priority ? "high" : "auto"} decoding="async"
      onLoad={() => setLoaded(image.url)} onError={() => setFailed(image.url)} className="size-full object-cover" />
  );
  return (
    <span data-content-image="" data-image-status={broken ? "error" : loaded === image.url ? "loaded" : "pending"}
      className={`relative block shrink-0 overflow-hidden rounded-control bg-bg-sunk ${className}`} style={{ aspectRatio: nativeRatio ? `${width} / ${height}` : "16 / 9" }}>
      {linked ? (
        <a href={image.sourceUrl} target="_blank" rel="noopener noreferrer" aria-label={`图片来源：${description}`} className="relative z-10 block size-full">
          {picture}
        </a>
      ) : picture}
    </span>
  );
}
