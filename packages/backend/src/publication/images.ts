// The same attributed image projection for news, games, citations and saved items.
import type { ImageView } from "@gamesnews/contracts/site";
import { proxiedImage, proxiedImageSet } from "../media/imgproxy.ts";
import { isNonArticleImage } from "../lib/image-url.ts";

export interface ImageSource {
  url: string;
  width: number | null;
  height: number | null;
  alt: string | null;
  sourceUrl: string;
  type?: ImageView["type"];
}

export function imageView(raw: unknown, fallbackSource?: string): ImageView | null {
  if (!raw || typeof raw !== "object") return null;
  const image = raw as Partial<ImageSource>;
  if (typeof image.url !== "string") return null;
  if (isNonArticleImage(image.url, image.width == null ? undefined : String(image.width), image.height == null ? undefined : String(image.height))) return null;
  const address = URL.parse(image.url);
  const source = URL.parse(image.sourceUrl ?? fallbackSource ?? "");
  if (!address || !/^https?:$/.test(address.protocol) || address.username || address.password
    || !source || !/^https?:$/.test(source.protocol) || source.username || source.password) return null;
  const url = proxiedImage(image.url, "card");
  if (!url) return null;
  return {
    url,
    srcSet: proxiedImageSet(image.url, "card") ?? undefined,
    width: typeof image.width === "number" && image.width > 0 ? image.width : null,
    height: typeof image.height === "number" && image.height > 0 ? image.height : null,
    alt: typeof image.alt === "string" ? image.alt : null,
    sourceUrl: source.toString(),
    ...(image.type ? { type: image.type } : {}),
  };
}
