// RSS routes. Unknown query parameters are accepted and never change content, except ?lang=en|zh.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { DEFAULT_LANG, normalizeLang, type SiteLang } from "@gamesnews/contracts/locale";
import { feedCacheControl, isFeedCategory, itemFeed, reportFeed, type ItemFeedKind } from "@gamesnews/backend/publication/feeds";
import { serverModules } from "@gamesnews/backend/modules";
import { applyPublicHeaders, sendTextWithEtag } from "@gamesnews/backend/http/respond";

async function sendFeed(req: FastifyRequest, reply: FastifyReply, xml: string, cacheControl: string) {
  applyPublicHeaders(reply, { cors: false });
  for (const m of serverModules()) m.on?.exitServed?.("rss", req);
  return sendTextWithEtag(req, reply, xml, { etagPrefix: "rss", cacheControl, contentType: "application/rss+xml; charset=utf-8" });
}

function feedError(reply: FastifyReply) {
  return reply.code(503).header("Retry-After", "60").header("Cache-Control", "no-store").type("text/plain; charset=utf-8").send("Feed temporarily unavailable");
}

function queryLang(req: FastifyRequest, fallback: SiteLang = DEFAULT_LANG): SiteLang {
  const q = req.query as Record<string, unknown> | undefined;
  return normalizeLang(q?.lang, fallback);
}

export function registerFeeds(app: FastifyInstance) {
  // A preflight gets 204 and the allowed methods; feeds send no CORS headers.
  const urls = [
    "/feed.xml", "/feed/full.xml", "/feed/all.xml", "/feed/daily.xml", "/feed/weekly.xml", "/feed/monthly.xml",
    "/feed/zh.xml", "/feed/zh/full.xml", "/feed/zh/all.xml", "/feed/zh/daily.xml", "/feed/zh/weekly.xml", "/feed/zh/monthly.xml",
    "/feed/category/:file", "/feed/full/category/:file",
  ];
  for (const url of urls) {
    app.options(url, async (_req, reply) => reply.code(204).header("Allow", "GET, HEAD, OPTIONS").send());
  }
  const item = (kind: ItemFeedKind, forcedLang?: SiteLang) => async (req: FastifyRequest, reply: FastifyReply) => {
    const lang = forcedLang ?? queryLang(req);
    try {
      return await sendFeed(req, reply, await itemFeed(kind, null, { lang, ...(forcedLang ? { selfPath: req.url.split("?")[0] } : {}) }), feedCacheControl(kind));
    } catch (error) {
      req.log.error({ err: error }, "feed error");
      return feedError(reply);
    }
  };
  app.get("/feed.xml", item("selected"));
  app.get("/feed/full.xml", item("selected-full"));
  app.get("/feed/all.xml", item("all"));
  app.get("/feed/zh.xml", item("selected", "zh"));
  app.get("/feed/zh/full.xml", item("selected-full", "zh"));
  app.get("/feed/zh/all.xml", item("all", "zh"));
  for (const kind of ["daily", "weekly", "monthly"] as const) {
    app.get(`/feed/${kind}.xml`, async (req, reply) => {
      const lang = queryLang(req);
      try {
        return await sendFeed(req, reply, await reportFeed(kind, { lang }), feedCacheControl(kind));
      } catch (error) {
        req.log.error({ err: error }, "feed error");
        return feedError(reply);
      }
    });
    app.get(`/feed/zh/${kind}.xml`, async (req, reply) => {
      try {
        return await sendFeed(req, reply, await reportFeed(kind, { lang: "zh", selfPath: `/feed/zh/${kind}.xml` }), feedCacheControl(kind));
      } catch (error) {
        req.log.error({ err: error }, "feed error");
        return feedError(reply);
      }
    });
  }
  for (const full of [false, true]) {
    app.get(full ? "/feed/full/category/:file" : "/feed/category/:file", async (req, reply) => {
      const file = (req.params as { file: string }).file;
      const slug = file.replace(/\.xml$/, "");
      if (!file.endsWith(".xml") || !isFeedCategory(slug)) return reply.code(404).type("text/plain; charset=utf-8").send("Not found");
      const kind = full ? "selected-full" : "selected";
      const lang = queryLang(req);
      try {
        return await sendFeed(req, reply, await itemFeed(kind, slug, { lang }), feedCacheControl(kind));
      } catch (error) {
        req.log.error({ err: error }, "feed error");
        return feedError(reply);
      }
    });
  }
}
