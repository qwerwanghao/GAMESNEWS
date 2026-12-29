// Steam 高清封面解析与封面质量评分（纯函数，零数据库与网络依赖）：
// 优先选用 16:9 近似比例的 main_capsule_2x (1232×706) / main_capsule (616×353)，
// 取代 231×87 缩略图与 460×215 横幅图，并确保目录合并始终保留更清晰、比例更合适的封面。

export interface SteamCoverAssets {
  asset_url_format?: string;
  main_capsule_2x?: string;
  main_capsule?: string;
  header_2x?: string;
  header?: string;
  small_capsule_2x?: string;
  small_capsule?: string;
}

export interface RawGameCover {
  url: string;
  width: number | null;
  height: number | null;
  alt: string;
  sourceUrl: string;
  type: "game-cover";
}

const DEFAULT_STEAM_CDN_BASE = "https://shared.fastly.steamstatic.com/store_item_assets/";

const STEAM_COVER_PRIORITY: ReadonlyArray<{
  key: Exclude<keyof SteamCoverAssets, "asset_url_format">;
  width: number;
  height: number;
}> = [
  { key: "main_capsule_2x", width: 1232, height: 706 },
  { key: "main_capsule", width: 616, height: 353 },
  { key: "header_2x", width: 920, height: 430 },
  { key: "header", width: 460, height: 215 },
  { key: "small_capsule_2x", width: 462, height: 174 },
  { key: "small_capsule", width: 231, height: 87 },
];

function validHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = URL.parse(value);
  return !!parsed && parsed.protocol === "https:" && !parsed.username && !parsed.password;
}

function unwrapRawImageUrl(url: string | null | undefined): string {
  if (!url) return "";
  const match = /[?&]u=([^&]+)/.exec(url);
  if (match) {
    try {
      return decodeURIComponent(match[1]!);
    } catch {
      return url;
    }
  }
  return url;
}

/** 按高清 16:9 优先级从 Steam IStoreBrowse/IStoreQuery assets 中选出封面图与真实尺寸。 */
export function resolveSteamCoverAsset(
  assets: SteamCoverAssets | null | undefined,
  alt: string,
  sourceUrl: string,
  cdnBase = DEFAULT_STEAM_CDN_BASE,
): RawGameCover | null {
  const format = assets?.asset_url_format;
  if (!format) return null;
  for (const spec of STEAM_COVER_PRIORITY) {
    const filename = assets?.[spec.key];
    if (typeof filename !== "string" || !filename.trim()) continue;
    const url = `${cdnBase}${format.replace("${FILENAME}", filename.trim())}`;
    if (!validHttpsUrl(url)) continue;
    return {
      url,
      width: spec.width,
      height: spec.height,
      alt,
      sourceUrl,
      type: "game-cover",
    };
  }
  return null;
}

/** 估算封面质量分（越高越清晰且越接近 16:9），同时兼容原始 URL 与 /api/img-proxy 包装 URL。 */
export function coverQualityScore(
  image: { url?: string | null; width?: number | null; height?: number | null } | null | undefined,
): number {
  if (!image || typeof image.url !== "string" || !image.url.trim()) return 0;
  const rawUrl = unwrapRawImageUrl(image.url).toLowerCase();
  if (/capsule_231x87(?!_2x)/.test(rawUrl)) return 1;
  if (/capsule_231x87_2x/.test(rawUrl)) return 10;

  const w = typeof image.width === "number" && image.width > 0 ? image.width : null;
  const h = typeof image.height === "number" && image.height > 0 ? image.height : null;
  const ratio = w && h ? w / h : null;
  const near169 = ratio !== null && ratio >= 1.55 && ratio <= 1.95;

  if (/capsule_616x353(?:_[a-z]+)?_2x/.test(rawUrl)) return 100;
  if (/capsule_616x353/.test(rawUrl)) return 70;
  if (w !== null && w >= 1000 && near169) return 100;
  if (w !== null && w >= 600 && near169) return 70;
  if (/\/header(?:_[a-z]+)?_2x\./.test(rawUrl)) return 40;
  if (/\/header(?:_[a-z]+)?\./.test(rawUrl)) return 20;
  if (w !== null && w >= 800) return 45;
  if (w !== null && w >= 500) return 30;
  if (w !== null && w < 300) return 5;
  return 15;
}

/** 比较两张封面并保留更清晰、比例更佳的一张。 */
export function pickBetterCover<T extends { url?: string | null; width?: number | null; height?: number | null }>(
  current: T | null | undefined,
  candidate: T | null | undefined,
): T | null {
  if (!candidate) return current ?? null;
  if (!current) return candidate;
  return coverQualityScore(candidate) > coverQualityScore(current) ? candidate : current;
}
