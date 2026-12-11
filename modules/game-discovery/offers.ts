// 喜加一的数据来源。商店公开接口及可选的 ITAD 正式 API；密钥只在后端读取。
export type OffersRegionKey = "en" | "zh";

export interface OffersRegionConfig {
  lang: OffersRegionKey;
  country: "CN" | "US";
  currency: "CNY" | "USD";
  currencySymbol: "¥" | "$";
  steamCc: "cn" | "us";
  steamLang: "schinese" | "english";
  epicFreeGames: string;
  epicProductBase: string;
  epicFreeGamesPage: string;
  steamFreeGamesPage: string;
  steamFreeSpecials: string;
  steamSpecials: string;
}

export const OFFERS = {
  /** Epic's storefront backend, the same list the free-games page reads; no key and no challenge page. */
  epicFreeGames: "https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=zh-CN&country=CN&allowCountries=CN",
  epicFreeGamesEn: "https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=en-US&country=US&allowCountries=US",
  steamFreeGamesPage: "https://store.steampowered.com/search/?specials=1&maxprice=free&category1=998&cc=cn",
  steamFreeGamesPageEn: "https://store.steampowered.com/search/?specials=1&maxprice=free&category1=998&cc=us",
  steamFreeSpecials: "https://store.steampowered.com/search/results/?query&start=0&count=50&dynamic_data=&sort_by=_ASC&infinite=1&cc=cn&l=schinese&category1=998&specials=1&maxprice=free",
  steamFreeSpecialsEn: "https://store.steampowered.com/search/results/?query&start=0&count=50&dynamic_data=&sort_by=_ASC&infinite=1&cc=us&l=english&category1=998&specials=1&maxprice=free",
  steamBrowseItems: "https://api.steampowered.com/IStoreBrowseService/GetItems/v1/",
  steamCdnBase: "https://shared.fastly.steamstatic.com/store_item_assets/",
  steamTopPlayed: "https://api.steampowered.com/ISteamChartsService/GetMostPlayedGames/v1/",
  steamAppDetails: "https://store.steampowered.com/api/appdetails",
  /**
   * Steam's China-region and US-region top-seller search, restricted to discounted games. Keep the store's order.
   */
  steamSpecials: "https://store.steampowered.com/search/results/?query&start={start}&count=100&dynamic_data=&sort_by=_ASC&snr=1_7_7_230_7&infinite=1&cc=cn&l=schinese&category1=998&specials=1&filter=topsellers",
  steamSpecialsEn: "https://store.steampowered.com/search/results/?query&start={start}&count=100&dynamic_data=&sort_by=_ASC&snr=1_7_7_230_7&infinite=1&cc=us&l=english&category1=998&specials=1&filter=topsellers",
  steamLowLimit: 100,
  steamLowPageSize: 20,
  steamSpecialsPauseMs: 1_500,
  /** How many of Steam's most-played games the price watch follows. */
  steamTopLimit: 100,
  /** Price watch reads one app at a time with this pause, so the store does not throttle it. */
  steamPauseMs: 350,
  /** Official API: country=CN/US, shop=61 (Steam); requires the backend's ITAD_API_KEY. */
  itadApi: "https://api.isthereanydeal.com",
  userAgent: "GAMESNEWSBot/1.0 (+free-games and price watch)",
} as const;

export const OFFERS_REGIONS: Record<OffersRegionKey, OffersRegionConfig> = {
  zh: {
    lang: "zh",
    country: "CN",
    currency: "CNY",
    currencySymbol: "¥",
    steamCc: "cn",
    steamLang: "schinese",
    epicFreeGames: OFFERS.epicFreeGames,
    epicProductBase: "https://store.epicgames.com/zh-CN/p/",
    epicFreeGamesPage: "https://store.epicgames.com/zh-CN/free-games",
    steamFreeGamesPage: OFFERS.steamFreeGamesPage,
    steamFreeSpecials: OFFERS.steamFreeSpecials,
    steamSpecials: OFFERS.steamSpecials,
  },
  en: {
    lang: "en",
    country: "US",
    currency: "USD",
    currencySymbol: "$",
    steamCc: "us",
    steamLang: "english",
    epicFreeGames: OFFERS.epicFreeGamesEn,
    epicProductBase: "https://store.epicgames.com/en-US/p/",
    epicFreeGamesPage: "https://store.epicgames.com/en-US/free-games",
    steamFreeGamesPage: OFFERS.steamFreeGamesPageEn,
    steamFreeSpecials: OFFERS.steamFreeSpecialsEn,
    steamSpecials: OFFERS.steamSpecialsEn,
  },
};

export function steamLowPageCount(count: number): number {
  return Math.max(1, Math.ceil(Math.min(count, OFFERS.steamLowLimit) / OFFERS.steamLowPageSize));
}
