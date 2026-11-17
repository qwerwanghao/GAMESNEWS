// 喜加一的数据来源。都是商店自己的公开接口，不需要密钥；抓取失败时保留上一份快照。
export const OFFERS = {
  /** Epic's storefront backend, the same list the free-games page reads; no key and no challenge page. */
  epicFreeGames: "https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=zh-CN&country=CN&allowCountries=CN",
  steamTopPlayed: "https://api.steampowered.com/ISteamChartsService/GetMostPlayedGames/v1/",
  steamAppDetails: "https://store.steampowered.com/api/appdetails",
  /** How many of Steam's most-played games the price watch follows. */
  steamTopLimit: 100,
  /** Price watch reads one app at a time with this pause, so the store does not throttle it. */
  steamPauseMs: 350,
  /** CheapShark's public API (no key, descriptive user-agent required): maps a Steam appid to its cross-store all-time low in USD. */
  cheapsharkGames: "https://www.cheapshark.com/api/1.0/games",
  /** All-time-low lookups pause between games the same way the price watch does. */
  cheapsharkPauseMs: 250,
  /** Steam's own storefront search page: limited free-to-keep promotions (100% off specials), no key. */
  steamFreeSearch: "https://store.steampowered.com/search/results/",
  /** How many rows of the free search are verified against appdetails per run. */
  steamFreeLimit: 12,
  /** GamerPower's public aggregator API (no key): console, mobile and other-platform giveaways with no official feed. */
  gamerPowerGiveaways: "https://www.gamerpower.com/api/giveaways",
  userAgent: "GAMEHOTBot/1.0 (+free-games and price watch)",
} as const;
