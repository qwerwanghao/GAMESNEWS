import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { gameDiscoveryServer } from "@gamesnews/game-discovery/server";
import type { ImageView } from "@gamesnews/contracts/site";
import type { PickCollectionView } from "@gamesnews/game-discovery/contracts";
import { GENRE_RANKINGS } from "../rankings.ts";
import { readFileSync } from "node:fs";

const candidates = JSON.parse(readFileSync(new URL("../game-images.json", import.meta.url), "utf8")) as {
  name: string; url: string; sourceUrl: string; width: number; height: number;
}[];
process.env.IMG_PROXY_SIGN_SECRET = "test-img-secret-0123456789";

test("picks are available through the site HTTP API", async () => {
  const app = Fastify();
  gameDiscoveryServer.http?.(app);
  try {
    const response = await app.inject({ method: "GET", url: "/api/site/picks" });
    assert.equal(response.statusCode, 200);
    const picks = response.json().picks as PickCollectionView[];
    const slugs = picks.map((p) => p.slug);
    assert.deepEqual(slugs, [
      "tga-game-of-the-year",
      "aaa-starters",
      "story-masterpieces",
      "chinese-classics",
      "time-sink",
      "steam-deck",
      "low-spec",
      "couples",
      "party-games",
      "kids-switch",
    ]);
    for (const pick of picks) {
      assert.ok(pick.label && pick.label.trim().length > 0, `${pick.slug} missing short tab label`);
    }
    for (const file of ["site/pages/terms.md", "site/pages/privacy.md"]) {
      const content = readFileSync(new URL(`../../../${file}`, import.meta.url), "utf8");
      assert.ok(!content.includes("请填写") && !content.includes("草稿") && !content.includes("请写明") && !content.includes("请在这里写明"), `${file} still contains placeholder copy`);
      assert.ok(content.includes("GAMESNEWS 项目维护者"), `${file} includes site maintainer`);
    }
  } finally {
    await app.close();
  }
});

test("individual pick HTTP reads match the listing and unknown slugs return 404", async () => {
  const app = Fastify();
  gameDiscoveryServer.http?.(app);
  try {
    const list = await app.inject({ url: "/api/site/picks" });
    const picks = list.json().picks as PickCollectionView[];
    const detail = await app.inject({ url: "/api/site/picks/couples" });
    assert.equal(detail.statusCode, 200);
    assert.deepEqual(detail.json().pick, picks.find((pick) => pick.slug === "couples"));
    assert.match(detail.headers["cache-control"] as string, /public/);
    const cached = await app.inject({ url: "/api/site/picks/couples", headers: { "if-none-match": detail.headers.etag! } });
    assert.equal(cached.statusCode, 304);
    const missing = await app.inject({ url: "/api/site/picks/not-a-pick" });
    assert.equal(missing.statusCode, 404);
  } finally {
    await app.close();
  }
});

test("every pick entry keeps exact cover attribution and a complete authoritative review summary", async () => {
  const app = Fastify();
  gameDiscoveryServer.http?.(app);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("public reads must not fetch"); };
  try {
    const response = await app.inject({ url: "/api/site/picks" });
    assert.equal(response.statusCode, 200);
    const picks = response.json().picks as PickCollectionView[];
    const checkCover = (name: string, image: ImageView | null | undefined) => {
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
    const checkReview = (name: string, review: { title?: string; source?: string; url?: string; summary?: string } | undefined) => {
      assert.ok(review, `missing review for ${name}`);
      assert.ok(review.title && review.title.trim().length >= 4, `review title for ${name}`);
      assert.ok(review.source && review.source.trim().length >= 2, `review source for ${name}`);
      const parsed = URL.parse(review.url ?? "");
      assert.ok(parsed && parsed.protocol === "https:" && parsed.pathname !== "/" && parsed.pathname.length > 1, `review URL for ${name}: ${review.url}`);
      assert.ok(review.summary && review.summary.trim().length >= 80, `review summary too short for ${name}`);
    };
    for (const pick of picks) {
      for (const year of pick.years ?? []) {
        checkCover(year.winner, year.winnerImage);
        checkReview(`${year.year} ${year.winner}`, year.review);
        for (const nominee of year.nominees) checkCover(nominee.name, nominee.image);
      }
      for (const item of pick.items ?? []) {
        checkCover(item.name, item.image);
        checkReview(item.name, item.review);
      }
    }
    const tga = picks.find((pick) => pick.slug === "tga-game-of-the-year")!;
    const names = tga.years!.flatMap((year) => [year.winner, ...year.nominees.map((nominee) => nominee.name)]);
    assert.ok(tga.years!.some((y) => y.year === 2026 && y.winner === "Grand Theft Auto VI"));
    for (const name of [
      "Grand Theft Auto VI",
      "Death Stranding",
      "Marvel's Spider-Man",
      "The Witcher 3: Wild Hunt",
      "Death Stranding 2: On the Beach",
      "Elden Ring",
      "Elden Ring Shadow of the Erdtree",
    ]) {
      assert.ok(names.includes(name), name);
    }

    const validGenres = new Map(GENRE_RANKINGS.map((g) => [g.label, g.labelEn]));
    const checkMeta = (label: string, entry: { platforms?: string[]; genres?: string[]; genresEn?: string[] }) => {
      assert.ok(entry.platforms && entry.platforms.length > 0, `${label} missing platforms`);
      assert.ok(entry.genres && entry.genres.length > 0, `${label} missing genres`);
      assert.ok(entry.genresEn && entry.genresEn.length === entry.genres.length, `${label} genres/genresEn mismatch`);
      for (let i = 0; i < entry.genres.length; i++) {
        const expectedEn = validGenres.get(entry.genres[i]!);
        assert.ok(expectedEn, `${label} uses unknown genre "${entry.genres[i]}"`);
        assert.equal(entry.genresEn[i], expectedEn, `${label} genreEn mismatch for "${entry.genres[i]}"`);
      }
    };
    for (const pick of picks) {
      for (const year of pick.years ?? []) {
        checkMeta(`${pick.slug} ${year.year} winner ${year.winner}`, year);
        for (const nominee of year.nominees) {
          checkMeta(`${pick.slug} ${year.year} nominee ${nominee.name}`, nominee);
        }
      }
      for (const item of pick.items ?? []) {
        checkMeta(`${pick.slug} #${item.rank} ${item.name}`, item);
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
    await app.close();
  }
});
