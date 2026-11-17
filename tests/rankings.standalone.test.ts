import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { registerSite } from "../apps/api/src/routes/site.ts";
import type { ImageView, RankingView } from "@aihot/contracts/site";
import { readFileSync } from "node:fs";

const candidates = JSON.parse(readFileSync(new URL("../industry/game-images.json", import.meta.url), "utf8")) as { name: string; url: string; sourceUrl: string; width: number; height: number }[];
process.env.IMG_PROXY_SIGN_SECRET = "test-img-secret-0123456789";

test("rankings are available through the site HTTP API", async () => {
  const app = Fastify();
  registerSite(app);
  try {
    const response = await app.inject({ method: "GET", url: "/api/site/rankings" });
    assert.equal(response.statusCode, 200);
    assert.ok(response.json().rankings.some((ranking: { slug: string }) => ranking.slug === "tga-game-of-the-year"));
  } finally {
    await app.close();
  }
});

test("individual ranking HTTP reads match the listing and unknown slugs return 404", async () => {
  const app = Fastify();
  registerSite(app);
  try {
    const list = await app.inject({ url: "/api/site/rankings" });
    const rankings = list.json().rankings as RankingView[];
    const detail = await app.inject({ url: "/api/site/rankings/couples" });
    assert.equal(detail.statusCode, 200);
    assert.deepEqual(detail.json().ranking, rankings.find((ranking) => ranking.slug === "couples"));
    assert.match(detail.headers["cache-control"] as string, /public/);
    const cached = await app.inject({ url: "/api/site/rankings/couples", headers: { "if-none-match": detail.headers.etag! } });
    assert.equal(cached.statusCode, 304);
    const missing = await app.inject({ url: "/api/site/rankings/not-a-ranking" });
    assert.equal(missing.statusCode, 404);
  } finally {
    await app.close();
  }
});

test("winner, nominee and editorial covers use only the exact candidate with its attribution", async () => {
  const app = Fastify();
  registerSite(app);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("public reads must not fetch"); };
  try {
    const response = await app.inject({ url: "/api/site/rankings" });
    assert.equal(response.statusCode, 200);
    const rankings = response.json().rankings as RankingView[];
    const check = (name: string, image: ImageView | null | undefined) => {
      const candidate = candidates.find((entry) => entry.name === name);
      assert.ok(candidate, `an attributed official image is recorded for ${name}`);
      assert.ok(image, name);
      assert.equal(new URL(image.url, "https://site.example").searchParams.get("u"), candidate.url, name);
      assert.equal(image.sourceUrl, candidate.sourceUrl, name);
      assert.equal(image.type, "game-cover", name);
      assert.equal(image.width, candidate.width, name);
      assert.equal(image.height, candidate.height, name);
      assert.ok(image.srcSet, name);
    };
    for (const ranking of rankings) {
      for (const year of ranking.years ?? []) {
        check(year.winner, year.winnerImage);
        for (const nominee of year.nominees) check(nominee.name, nominee.image);
      }
      for (const item of ranking.items ?? []) check(item.name, item.image);
    }
    const tga = rankings.find((ranking) => ranking.slug === "tga-game-of-the-year")!;
    const names = tga.years!.flatMap((year) => [year.winner, ...year.nominees.map((nominee) => nominee.name)]);
    for (const name of ["Death Stranding", "Marvel's Spider-Man", "The Witcher 3: Wild Hunt", "Death Stranding 2: On the Beach", "Elden Ring", "Elden Ring Shadow of the Erdtree"]) assert.ok(names.includes(name), name);
  } finally {
    globalThis.fetch = originalFetch;
    await app.close();
  }
});
