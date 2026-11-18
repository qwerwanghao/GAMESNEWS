// 喜加一的数据来源。商店公开接口及可选的 ITAD 正式 API；密钥只在后端读取。
export const OFFERS = {
  /** Epic's storefront backend, the same list the free-games page reads; no key and no challenge page. */
  epicFreeGames: "https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=zh-CN&country=CN&allowCountries=CN",
  steamTopPlayed: "https://api.steampowered.com/ISteamChartsService/GetMostPlayedGames/v1/",
  steamAppDetails: "https://store.steampowered.com/api/appdetails",
  /**
   * Steam's own China-region discount search, restricted to games (category1=998) and current specials.
   * The collector reads every page; result counts change while the store refreshes.
   */
  steamSpecials: "https://store.steampowered.com/search/results/?query&start={start}&count=100&dynamic_data=&sort_by=_ASC&snr=1_7_7_230_7&infinite=1&cc=cn&l=schinese&category1=998&specials=1",
  steamSpecialsPauseMs: 1_500,
  /** How many of Steam's most-played games the price watch follows. */
  steamTopLimit: 100,
  /** Price watch reads one app at a time with this pause, so the store does not throttle it. */
  steamPauseMs: 350,
  /** Official API: country=CN, shop=61 (Steam); requires the backend's ITAD_API_KEY. */
  itadApi: "https://api.isthereanydeal.com",
  userAgent: "GAMEHOTBot/1.0 (+free-games and price watch)",
} as const;
