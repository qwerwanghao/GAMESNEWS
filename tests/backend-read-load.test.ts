import './setup.ts';
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { closeDb, sql } from '@gamesnews/backend/db';
import { latestHotRanking } from '@gamesnews/backend/publication/hot';
import { loadSiteStats } from '@gamesnews/backend/publication/stats';

after(closeDb);

test('a cold read that finds nothing yet does not stick: later reads see the first published ranking', async () => {
  await sql`INSERT INTO sources (id, name, kind, participation_mode, enabled) VALUES
    ('editorial', 'Editorial', 'rss', 'editorial', true),
    ('signal', 'Signal', 'x_search', 'hot_signal', true),
    ('disabled', 'Disabled', 'rss', 'editorial', false)`;
  const stats = await loadSiteStats();
  assert.deepEqual([stats.sources, stats.sourceKinds], [2, { rss: 1, x_search: 1 }]);
  assert.equal(await latestHotRanking(), null);
  const [published] = await sql`INSERT INTO hot_rankings (computed_at, rule_version, entries, published)
    VALUES (now(), 'test', '[]', true) RETURNING id`;
  assert.equal((await latestHotRanking())?.id, published!.id);
});

// The counts are kept for ten minutes, the latest 精选 are not: a withdrawn item leaves the list at
// once instead of staying until the cache expires.
test("the latest 精选 are rechecked on every read while the counts may lag", async () => {
  const at = new Date();
  const id = `stats-latest-${at.getTime()}`;
  await sql`INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at)
    VALUES (${id}, 'editorial', ${id}, ${`https://example.com/${id}`}, ${`Latest ${id}`}, ${at}, ${at})`;
  await sql`INSERT INTO publications (article_id, source_id, title, eligible, selected, visibility, visible_after, discovered_at, timeline_at, sort_at, url, channel)
    VALUES (${id}, 'editorial', ${`Latest ${id}`}, true, true, 'public', ${at}, ${at}, ${at}, ${at}, ${`https://example.com/${id}`}, 'news')`;
  const before = await loadSiteStats();
  assert.ok(before.latest.some((item) => item.id === id), "a selected item is listed");
  await sql`UPDATE publications SET visibility = 'withdrawn' WHERE article_id = ${id}`;
  const after = await loadSiteStats();
  assert.ok(!after.latest.some((item) => item.id === id), "a withdrawal leaves the list immediately");
  assert.equal(after.items, before.items, "the aggregate counts keep their own short cache");
  await sql`DELETE FROM publications WHERE article_id = ${id}`;
  await sql`DELETE FROM articles WHERE id = ${id}`;
});
