// 喜加一的数据来源。商店公开接口及可选的 ITAD 正式 API；密钥只在后端读取。
export const OFFERS = {
  /** Epic's storefront backend, the same list the free-games page reads; no key and no challenge page. */
  epicFreeGames: "https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=zh-CN&country=CN&allowCountries=CN",
  steamTopPlayed: "https://api.steampowered.com/ISteamChartsService/GetMostPlayedGames/v1/",
  steamAppDetails: "https://store.steampowered.com/api/appdetails",
  /** How many of Steam's most-played games the price watch follows. */
  steamTopLimit: 100,
  /** Price watch reads one app at a time with this pause, so the store does not throttle it. */
  steamPauseMs: 350,
  /** Official API: country=CN, shop=61 (Steam); requires the backend's ITAD_API_KEY. */
  itadApi: "https://api.isthereanydeal.com",
  /** GamerPower's public aggregator API (no key): console, mobile and other-platform giveaways with no official feed. */
  gamerPowerGiveaways: "https://www.gamerpower.com/api/giveaways",
  /** Official free-to-play directory; attribution link is required, no key, one request per refresh. */
  freeToGameWindows: "https://www.freetogame.com/api/games?platform=windows",
  /** US blog; monthly membership entitlements, not unconditional giveaways. */
  playStationPlusFeed: "https://blog.playstation.com/category/ps-plus/feed/",
  userAgent: "GAMEHOTBot/1.0 (+free-games and price watch)",
} as const;
