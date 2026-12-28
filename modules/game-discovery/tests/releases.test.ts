import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import Fastify from "fastify";
import { beijingDate } from "@gamesnews/contracts/time";
import { closeDb, sql } from "@gamesnews/backend/db";
import { gameDiscoveryServer } from "@gamesnews/game-discovery/server";
import { discoveryEntries } from "@gamesnews/game-discovery/backend/publication/discovery";
import { loadGameDetail, loadGamesIndex } from "@gamesnews/game-discovery/backend/publication/games";
import { loadReleases, saveReleasesSnapshot } from "@gamesnews/game-discovery/backend/publication/releases";
import { saveOffers } from "@gamesnews/game-discovery/backend/publication/offers";

process.env.IMG_PROXY_SIGN_SECRET = "test-img-secret-0123456789";

after(closeDb);
beforeEach(async () => {
  await sql`DELETE FROM settings WHERE key IN ('offers.snapshot', 'rankings.snapshot', 'releases.snapshot')`;
  await sql`DELETE FROM publications WHERE article_id LIKE 'test-hub-%'`;
  await sql`DELETE FROM articles WHERE id LIKE 'test-hub-%'`;
  await sql`DELETE FROM sources WHERE id = 'test-hub-source'`;
});

test("empty DB serves HTTP 200 for /api/site/releases, /api/site/games, valid game detail, and 404 for unknown slug", async () => {
  const app = Fastify();
  gameDiscoveryServer.http?.(app);
  try {
    const relRes = await app.inject({ url: "/api/site/releases" });
    assert.equal(relRes.statusCode, 200);
    const relJson = relRes.json();
    assert.equal(relJson.fetchedAt, null);
    assert.ok(relJson.items.length > 0, "curated releases populate empty DB");
    assert.ok(relJson.items.every((item: { slug: string }) => Boolean(item.slug)));

    const gamesRes = await app.inject({ url: "/api/site/games" });
    assert.equal(gamesRes.statusCode, 200);
    const gamesJson = gamesRes.json();
    assert.ok(gamesJson.total > 0);
    assert.ok(gamesJson.games.length <= 400);

    const firstSlug = gamesJson.games[0].slug as string;
    const detailRes = await app.inject({ url: `/api/site/games/${firstSlug}` });
    assert.equal(detailRes.statusCode, 200);
    assert.equal(detailRes.json().game.slug, firstSlug);
    assert.deepEqual(detailRes.json().game.news, []);

    const missingRes = await app.inject({ url: "/api/site/games/definitely-does-not-exist-zzz" });
    assert.equal(missingRes.statusCode, 404);
  } finally {
    await app.close();
  }
});

test("loadGameDetail and loadReleases obey listedCondition and extract priceHistory from steamHistory", async () => {
  await sql`
    INSERT INTO sources (id, name, kind)
    VALUES ('test-hub-source', 'Test Game Wire', 'rss')
    ON CONFLICT (id) DO NOTHING`;

  const now = new Date();
  const earlier = new Date(now.getTime() - 3600_000);
  const fixtures = [
    { id: "test-hub-pub-1", visibility: "public", eligible: true, selected: true, visibleAfter: earlier, title: "Elden Ring Shadow Patch Released" },
    { id: "test-hub-pub-2", visibility: "withdrawn", eligible: true, selected: false, visibleAfter: earlier, title: "Elden Ring Withdrawn Draft" },
    { id: "test-hub-pub-3", visibility: "public", eligible: false, selected: false, visibleAfter: earlier, title: "Elden Ring Ineligible Item" },
  ];

  for (const fx of fixtures) {
    await sql`
      INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at)
      VALUES (${fx.id}, 'test-hub-source', ${fx.id}, ${`https://example.com/${fx.id}`}, ${fx.title}, ${earlier}, ${earlier})`;
    await sql`
      INSERT INTO publications (
        article_id, visibility, eligible, selected, title, summary, category,
        source_id, channel, url, discovered_at, timeline_at, sort_at, visible_after, search_text
      ) VALUES (
        ${fx.id}, ${fx.visibility}, ${fx.eligible}, ${fx.selected}, ${fx.title},
        'Patch notes summary', 'update', 'test-hub-source', 'news',
        ${`https://example.com/${fx.id}`}, ${earlier}, ${earlier}, ${earlier}, ${fx.visibleAfter},
        ${fx.title.toLowerCase()}
      )`;
  }

  await saveOffers({
    freeFetchedAt: null,
    pricesFetchedAt: "2026-12-28T00:00:00Z",
    priceSince: "2026-11-01",
    free: [],
    steam: [
      {
        appid: 1245620,
        title: "Elden Ring",
        url: "https://store.steampowered.com/app/1245620/",
        currency: "CNY",
        normalPrice: 29800,
        finalPrice: 17880,
        discountPercent: 40,
        trackedLow: 17880,
        trackedLowAt: "2026-12-20T00:00:00Z",
      },
    ],
    steamHistory: [
      {
        appid: 1245620,
        title: "Elden Ring",
        url: "https://store.steampowered.com/app/1245620/",
        currency: "CNY",
        normalPrice: 29800,
        finalPrice: 20860,
        discountPercent: 30,
        trackedLow: 19800,
        trackedLowAt: "2026-11-15T00:00:00Z",
        historicalLow: {
          source: "itad",
          country: "CN",
          currency: "CNY",
          shop: "Steam",
          itadId: "018d937f-21e1-728e-86d7-9acb3c59f2bb",
          price: 17880,
          at: "2026-10-01T00:00:00Z",
          checkedAt: "2026-12-28T00:00:00Z",
          url: "https://isthereanydeal.com/game/elden-ring/",
          coverageSince: null,
        },
      },
    ],
  });

  await saveReleasesSnapshot({
    fetchedAt: now.toISOString(),
    items: [
      {
        appid: 1245620,
        title: "艾尔登法环",
        titleEn: "Elden Ring",
        releaseDate: beijingDate(now.getTime()),
        comingSoon: false,
        platforms: ["PC"],
        source: "steam",
        image: null,
      },
    ],
  });

  const detail = await loadGameDetail("elden-ring");
  assert.ok(detail);
  assert.deepEqual(detail.game.news.map((n) => n.id), ["test-hub-pub-1"]);
  assert.ok(detail.game.priceHistory.length >= 2, "priceHistory includes recorded points");

  const releases = await loadReleases(now.getTime());
  const erRelease = releases.items.find((i) => i.appid === 1245620);
  assert.ok(erRelease);
  assert.equal(erRelease.relatedNewsCount, 1);

  const index = await loadGamesIndex();
  const entries = await discoveryEntries();
  assert.ok(entries.some((e) => e.loc === "/releases"));
  assert.ok(entries.some((e) => e.loc === "/games"));
  assert.ok(entries.some((e) => e.loc === `/games/${index.games[0]!.slug}`));
});
