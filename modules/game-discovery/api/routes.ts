import type { FastifyInstance } from "fastify";
import { siteHandler } from "@gamesnews/backend/http/site";
import { sendJsonWithEtag, sendProblem } from "@gamesnews/backend/http/respond";
import { loadGameDetail, loadGamesIndex } from "../backend/publication/games.ts";
import { loadOffers } from "../backend/publication/offers.ts";
import { loadPick, loadPicks } from "../backend/publication/picks.ts";
import { loadRanking, loadRankings } from "../backend/publication/rankings.ts";
import { loadReleases } from "../backend/publication/releases.ts";

export function registerGameDiscoveryRoutes(app: FastifyInstance): void {
  app.get("/api/site/rankings", siteHandler(async (req, reply) => {
    return sendJsonWithEtag(req, reply, await loadRankings(), { etagPrefix: "rankings", cacheControl: "public, max-age=300, s-maxage=300" });
  }));

  app.get("/api/site/rankings/:slug", siteHandler(async (req, reply) => {
    const data = await loadRanking((req.params as { slug: string }).slug);
    if (!data) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "ranking not found", cacheControl: "public, max-age=60" });
    return sendJsonWithEtag(req, reply, data, { etagPrefix: "ranking", cacheControl: "public, max-age=300, s-maxage=300" });
  }));

  app.get("/api/site/picks", siteHandler(async (req, reply) => {
    return sendJsonWithEtag(req, reply, loadPicks(), { etagPrefix: "picks", cacheControl: "public, max-age=300, s-maxage=300" });
  }));

  app.get("/api/site/picks/:slug", siteHandler(async (req, reply) => {
    const pick = loadPick((req.params as { slug: string }).slug);
    if (!pick) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "pick collection not found", cacheControl: "public, max-age=60" });
    return sendJsonWithEtag(req, reply, { pick }, { etagPrefix: "pick", cacheControl: "public, max-age=300, s-maxage=300" });
  }));

  app.get("/api/site/offers", siteHandler(async (req, reply) => {
    return sendJsonWithEtag(req, reply, await loadOffers(), { etagPrefix: "offers", cacheControl: "public, max-age=120, s-maxage=120" });
  }));

  app.get("/api/site/releases", siteHandler(async (req, reply) => {
    return sendJsonWithEtag(req, reply, await loadReleases(), { etagPrefix: "releases", cacheControl: "public, max-age=300, s-maxage=300" });
  }));

  app.get("/api/site/games", siteHandler(async (req, reply) => {
    return sendJsonWithEtag(req, reply, await loadGamesIndex(), { etagPrefix: "games", cacheControl: "public, max-age=300, s-maxage=300" });
  }));

  app.get("/api/site/games/:slug", siteHandler(async (req, reply) => {
    const detail = await loadGameDetail((req.params as { slug: string }).slug);
    if (!detail) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "game not found", cacheControl: "public, max-age=60" });
    return sendJsonWithEtag(req, reply, detail, { etagPrefix: "game", cacheControl: "public, max-age=300, s-maxage=300" });
  }));
}
