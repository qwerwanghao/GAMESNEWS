import type { ImageView } from "@gamesnews/contracts/site";

/** 喜加一 · 免费领取：one store promotion, prices in the store's minor unit (cents). */
export interface FreeOffer {
  store: "epic" | "steam" | "gog" | "xbox" | "playstation" | "nintendo" | "mobile" | "itch" | "other";
  storeName: string;
  title: string;
  url: string;
  originalPrice: number | null;
  currency: string;
  startsAt: string | null;
  endsAt: string | null;
  /** Collection identity, separate from the store; old Epic snapshots may omit it. */
  sourceId?: "epic" | "steam";
  /** True when the store hides the upcoming free title behind an Epic Vault / mystery entry. */
  mystery?: boolean;
  slug?: string;
  image?: ImageView | null;
}

/** Steam historical low recorded by ITAD, separate from this site's observations. */
export interface SteamHistoricalLow {
  source: "itad";
  country: "CN" | "US";
  currency: "CNY" | "USD";
  shop: "Steam";
  itadId: string;
  /** Store currency minor units, not a cross-currency conversion. */
  price: number;
  at: string;
  checkedAt: string;
  /** Provider's original game page for attribution and verification. */
  url: string;
  /** The low's timestamp does not establish when complete coverage began. */
  coverageSince: null;
}

/** A current Steam deal at or below ITAD's Steam-store historical low. */
export interface SteamHistoricalLowDeal {
  appid: number;
  title: string;
  url: string;
  currency: "CNY" | "USD";
  normalPrice: number;
  finalPrice: number;
  discountPercent: number;
  /** ITAD's Steam-store low in native minor units; finalPrice is at or below it. */
  lowPrice: number;
  lowAt: string;
  checkedAt: string;
  itadId: string;
  /** ITAD game page for attribution. */
  itadUrl: string;
  slug?: string;
  image?: ImageView | null;
}

/** 喜加一 · Steam 价格：native CNY prices and separately attributed historical records. */
export interface SteamPriceWatch {
  appid: number;
  title: string;
  url: string;
  currency: string;
  normalPrice: number;
  finalPrice: number;
  discountPercent: number;
  trackedLow: number;
  trackedLowAt: string;
  /** True only when this reading is below an earlier one; the first snapshot is not a new low. */
  isNewLow?: boolean;
  historicalLow?: SteamHistoricalLow | null;
  slug?: string;
  image?: ImageView | null;
}

export interface PickReviewView {
  title: string;
  titleEn?: string;
  source: string;
  sourceEn?: string;
  url: string;
  summary: string;
  summaryEn?: string;
  zhSource?: boolean;
}

export interface PickNomineeView {
  name: string;
  zh?: string;
  slug?: string;
  platforms?: string[];
  genres?: string[];
  genresEn?: string[];
  image?: ImageView | null;
}

export interface PickYearView {
  year: number;
  winner: string;
  winnerZh?: string;
  slug?: string;
  platforms?: string[];
  genres?: string[];
  genresEn?: string[];
  winnerImage?: ImageView | null;
  review: PickReviewView;
  nominees: PickNomineeView[];
  sourceUrl?: string;
}

export interface PickItemView extends PickNomineeView {
  rank: number;
  platforms?: string[];
  genres?: string[];
  genresEn?: string[];
  note: string;
  noteEn?: string;
  review: PickReviewView;
}

export interface PickCollectionView {
  slug: string;
  kind: "editorial" | "tga";
  label?: string;
  labelEn?: string;
  title: string;
  titleEn?: string;
  description: string;
  descriptionEn?: string;
  sourceUrl?: string;
  updatedAt: string;
  image?: ImageView | null;
  items?: PickItemView[];
  years?: PickYearView[];
}

export interface PicksResponse { picks: PickCollectionView[] }
export interface PickResponse { pick: PickCollectionView }

export interface GenreRankingGroup {
  key: string;
  name: string;
  nameEn?: string;
}

export interface GenreRankingGame {
  rank: number;
  appid: number;
  title: string;
  url: string;
  isFree: boolean;
  finalPrice: number | null;
  normalPrice: number | null;
  discountPercent: number;
  currency: "CNY" | "USD";
  reviewLabel: string | null;
  percentPositive: number | null;
  reviewCount: number | null;
  releaseDate: string | null;
  slug?: string;
  image: ImageView | null;
}

export interface GenreRankingView {
  slug: string;
  label: string;
  labelEn?: string;
  title: string;
  titleEn?: string;
  group: string;
  description: string;
  descriptionEn?: string;
  sourceUrl: string;
  sourceUrlEn?: string;
  fetchedAt: string | null;
  fetchedAtEn?: string | null;
  items: GenreRankingGame[];
  itemsEn?: GenreRankingGame[];
  itemsByLang?: { en: GenreRankingGame[]; zh: GenreRankingGame[] };
}

export interface RankingsResponse {
  fetchedAt: string | null;
  fetchedAtEn?: string | null;
  groups: GenreRankingGroup[];
  genres: GenreRankingView[];
}

export interface RankingResponse {
  fetchedAt: string | null;
  fetchedAtEn?: string | null;
  genre: GenreRankingView;
}

export interface RegionalOffersView {
  freeFetchedAt: string | null;
  freeSources?: Array<{
    id: NonNullable<FreeOffer["sourceId"]>;
    name: string;
    url: string;
    checkedAt: string;
    fetchedAt: string | null;
    status: "ok" | "error";
    /** Number currently publishable, including valid retained entries after a failure. */
    count: number;
  }>;
  pricesFetchedAt: string | null;
  /** The first day of the site's own price history; never claims earlier lows. */
  priceSince: string | null;
  /** When the current Steam store-low list was last verified; null until it has succeeded. */
  lowsFetchedAt: string | null;
  /** Verified current lows in Steam's top-seller results, before the display cap. */
  steamLowTotal: number;
  free: FreeOffer[];
  steam: SteamPriceWatch[];
  /** Current Steam deals at or below ITAD's Steam-store historical low, in Steam top-selling order. */
  steamLows: SteamHistoricalLowDeal[];
}

export interface OffersResponse extends RegionalOffersView {
  /** Dual-region storefront views: US/USD/English (`en`) and CN/CNY/Chinese (`zh`). */
  regions?: {
    en: RegionalOffersView;
    zh: RegionalOffersView;
  };
}

/** 发售日历：Steam 即将发售与近期发售条目 + 人工维护的主机/多平台重磅前瞻。 */
export interface ReleaseCalendarItem {
  slug: string;
  appid?: number | null;
  title: string;
  titleEn?: string;
  releaseDate: string | null;
  releaseWindow?: string | null;
  comingSoon: boolean;
  platforms: string[];
  genres?: string[];
  genresEn?: string[];
  developers?: string[];
  publishers?: string[];
  storeUrl?: string | null;
  source: "steam" | "curated";
  image?: ImageView | null;
  relatedNewsCount?: number;
  summary?: string | null;
  summaryEn?: string | null;
  summarySource?: "native" | "translated" | "en";
  titleDisplayZh?: string;
  highSignal?: boolean;
}

export interface ReleasesResponse {
  fetchedAt: string | null;
  items: ReleaseCalendarItem[];
  total: number;
}

/** 游戏详情聚合页（Game Detail Hub）契约。 */
export interface GameHubPricePoint {
  at: string;
  price: number;
  discountPercent: number;
}

export interface GameHubNewsItem {
  id: string;
  title: string;
  titleEn?: string | null;
  summary: string;
  summaryEn?: string | null;
  category: string;
  timelineAt: string;
  sourceName: string;
  selected: boolean;
}

export interface GameHubRankingBadge {
  genreSlug: string;
  genreLabel: string;
  genreLabelEn: string;
  rank: number;
}

export interface GameHubPickBadge {
  pickSlug: string;
  pickTitle: string;
  pickTitleEn: string;
  rank?: number;
  year?: number;
  isWinner?: boolean;
  note?: string;
  noteEn?: string;
  review?: PickReviewView;
}

export interface GameHubRegionSummary {
  hasFreebie: boolean;
  hasSteamLow: boolean;
  discountPercent: number | null;
  finalPrice: number | null;
  normalPrice: number | null;
  currency: string | null;
  freebieStartsAt?: string | null;
  isFree?: boolean;
  priceSource?: "freebie" | "low" | "watch" | "ranking" | null;
}

export interface GameHubRegionDetail extends GameHubRegionSummary {
  storeUrl?: string | null;
  freebie?: FreeOffer | null;
  steamLow?: SteamHistoricalLowDeal | null;
  steamWatch?: SteamPriceWatch | null;
  priceHistory: GameHubPricePoint[];
  priceHistoryCurrency?: "CNY" | "USD" | null;
}

export interface GameHubSummary {
  slug: string;
  appid?: number | null;
  title: string;
  titleEn: string;
  platforms: string[];
  genres: string[];
  genresEn: string[];
  genreSlugs?: string[];
  releaseDate?: string | null;
  releaseWindow?: string | null;
  comingSoon?: boolean;
  image?: ImageView | null;
  hasFreebie?: boolean;
  hasSteamLow?: boolean;
  discountPercent?: number | null;
  finalPrice?: number | null;
  normalPrice?: number | null;
  currency?: string | null;
  isFree?: boolean;
  reviewPercent?: number | null;
  reviewCount?: number | null;
  reviewLabel?: string | null;
  inRankings?: boolean;
  inPicks?: boolean;
  inReleases?: boolean;
  topRank?: number | null;
  latestPickYear?: number | null;
  regions?: {
    zh: GameHubRegionSummary;
    en: GameHubRegionSummary;
  };
}

export interface GamesIndexResponse {
  updatedAt: string | null;
  asOfDay?: string;
  asOfTime?: string;
  total: number;
  games: GameHubSummary[];
}

export interface GameHubDetail extends GameHubSummary {
  developers: string[];
  publishers: string[];
  storeUrl?: string | null;
  shortDescription?: string | null;
  shortDescriptionEn?: string | null;
  freebie?: FreeOffer | null;
  steamLow?: SteamHistoricalLowDeal | null;
  steamWatch?: SteamPriceWatch | null;
  priceHistory: GameHubPricePoint[];
  priceHistoryCurrency?: "CNY" | "USD" | null;
  regions?: {
    zh: GameHubRegionDetail;
    en: GameHubRegionDetail;
  };
  rankings: GameHubRankingBadge[];
  picks: GameHubPickBadge[];
  news: GameHubNewsItem[];
  related: GameHubSummary[];
  searchQuery: string;
}

export interface GameDetailResponse {
  asOfTime?: string;
  game: GameHubDetail;
}

/** 后台 Steam 游戏元数据补全快照条目（settings: games.metadata）。 */
export interface CatalogMetadataEntry {
  appid: number;
  titleZh?: string | null;
  titleEn?: string | null;
  genres: string[];
  genresEn: string[];
  genreSlugs: string[];
  platforms: string[];
  developers: string[];
  publishers: string[];
  releaseDate?: string | null;
  shortDescription?: string | null;
  shortDescriptionEn?: string | null;
  reviewPercent?: number | null;
  reviewCount?: number | null;
  reviewLabel?: string | null;
  image?: ImageView | null;
}

export interface CatalogMetadataSnapshot {
  fetchedAt: string | null;
  items: Record<string, CatalogMetadataEntry>;
}
