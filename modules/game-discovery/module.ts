import { defineModule } from "@gamesnews/contracts/modules";

export const gameDiscovery = defineModule({
  name: "game-discovery",
  pages: [
    { path: "freebies", file: "web/routes/freebies.tsx", id: "routes/freebies" },
    { path: "freebies/steam", file: "web/routes/freebies.tsx", id: "freebies-steam" },
    { path: "rankings", file: "web/routes/rankings.tsx", id: "routes/rankings" },
    { path: "rankings/:slug", file: "web/routes/rankings.tsx", id: "ranking-genre" },
    { path: "picks", file: "web/routes/picks.tsx", id: "routes/picks" },
    { path: "picks/:slug", file: "web/routes/picks.tsx", id: "pick" },
    { path: "picks/:slug/:year", file: "web/routes/picks.tsx", id: "pick-year" },
  ],
});
