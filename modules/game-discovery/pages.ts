import type { PagesExportModule } from "@gamesnews/contracts/modules";
import type { GamesIndexResponse, OffersResponse, RankingsResponse, ReleasesResponse } from "./contracts.ts";
import { MAX_CATALOG_GAMES } from "./games.ts";
import { gameDiscovery } from "./module.ts";
import { OFFERS, steamLowPageCount } from "./offers.ts";
import { PICKS } from "./picks.ts";
import { GENRE_RANKINGS } from "./rankings.ts";

export const gameDiscoveryPages: PagesExportModule = {
  name: gameDiscovery.name,
  destination(url, pathname) {
    if (pathname === "/freebies/steam") {
      const page = Number(url.searchParams.get("page") ?? 1);
      return Number.isSafeInteger(page) && page > 1 && page <= steamLowPageCount(OFFERS.steamLowLimit)
        ? `freebies/steam/page/${page}/` : "freebies/steam/";
    }
    if (/^\/(?:freebies|picks|rankings|releases|games)$|^\/(?:picks|rankings|games)\/[a-zA-Z0-9_-]{1,100}$|^\/picks\/[a-zA-Z0-9_-]{1,80}\/\d{4}$/.test(pathname)) return `${pathname.slice(1)}/`;
    return null;
  },
  backRoutes: {
    "排行榜": "rankings/",
    "游戏推荐": "picks/",
    "喜加一": "freebies/",
    "发售日历": "releases/",
    "游戏库": "games/",
    Rankings: "rankings/",
    "Game Picks": "picks/",
    Freebies: "freebies/",
    "Release Calendar": "releases/",
    Games: "games/",
  },
  async read(get) {
    const [offers, rankings, releases, gamesIndex] = await Promise.all([
      get("/api/site/offers").then((r) => r.json() as Promise<OffersResponse>).catch(() => null),
      get("/api/site/rankings").then((r) => r.json() as Promise<RankingsResponse>).catch(() => null),
      get("/api/site/releases").then((r) => r.json() as Promise<ReleasesResponse>).catch(() => null),
      get("/api/site/games").then((r) => r.json() as Promise<GamesIndexResponse>).catch(() => null),
    ]);
    const gamePaths = (gamesIndex?.games ?? [])
      .slice(0, MAX_CATALOG_GAMES)
      .filter((g) => /^[a-z0-9-]{1,100}$/i.test(g.slug))
      .map((g) => `/games/${g.slug}`);
    const paths = ["/freebies", "/freebies/steam", "/releases", "/games", "/rankings", "/picks",
      ...GENRE_RANKINGS.map(({ slug }) => `/rankings/${slug}`),
      ...PICKS.map(({ slug }) => `/picks/${slug}`),
      ...PICKS.flatMap(({ slug, years }) => (years ?? []).map(({ year }) => `/picks/${slug}/${year}`)),
      ...gamePaths];
    const routes = Object.fromEntries(paths.map((p) => [`${p.slice(1)}/`, p]));
    const pages = steamLowPageCount(offers?.steamLows?.length ?? 0);
    for (let page = 2; page <= pages; page++) routes[`freebies/steam/page/${page}/`] = `/freebies/steam?page=${page}`;
    const regionOffers = [
      ...(offers ? [offers] : []),
      ...(offers?.regions?.en ? [offers.regions.en] : []),
      ...(offers?.regions?.zh ? [offers.regions.zh] : []),
    ];
    const media = [
      ...regionOffers.flatMap((view) => [
        ...(view.free ?? []).map(({ image }) => ({ image, maxWidth: 1200 })),
        ...(view.steam ?? []).map(({ image }) => ({ image, maxWidth: 336 })),
        ...(view.steamLows ?? []).slice(0, OFFERS.steamLowLimit).map(({ image }) => ({ image, maxWidth: 336 })),
      ]),
      ...(rankings?.genres ?? []).flatMap((genre) => [
        ...(genre.items ?? []).map(({ image }) => ({ image, maxWidth: 336 })),
        ...(genre.itemsEn ?? []).map(({ image }) => ({ image, maxWidth: 336 })),
        ...(genre.itemsByLang?.en ?? []).map(({ image }) => ({ image, maxWidth: 336 })),
        ...(genre.itemsByLang?.zh ?? []).map(({ image }) => ({ image, maxWidth: 336 })),
      ]),
      ...(releases?.items ?? []).map(({ image }) => ({ image, maxWidth: 480 })),
    ];
    return {
      routes,
      media,
    };
  },
};
