// Failure cases at the publication → hot-cover boundary: a warmed ranking must drop a withdrawn
// secondary report's image and a revoked full-text image; another public report may replace it.
// These checks use the real database/read path, with the same ranking kept throughout each change.
import './setup.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';
import { sql, closeDb } from '@gamesnews/backend/db';
import type { HotEntry } from '@gamesnews/backend/events/hot';
import { loadHot, loadStoryDetail, v1Story, v1HotTopics } from '@gamesnews/backend/publication/stories';
import { itemAvailability } from '@gamesnews/backend/publication/availability';
import { hotSearchLinks, loadHotStrip } from '@gamesnews/backend/publication/hot';
import { imageView } from '@gamesnews/backend/publication/images';

after(closeDb);

test('saved items expose only current public card images', async () => {
  await sql`INSERT INTO sources (id,name,kind,tier,participation_mode) VALUES ('saved-image','Saved image','rss','T1','editorial'), ('saved-signal','Signal','rss','T1','hot_signal')`;
  const image = { url: 'https://example.org/saved.png', width: 800, height: 450, alt: 'Scene', sourceUrl: 'https://example.org/original', type: 'article' as const };
  for (const [id, visibility] of [['saved-public','public'],['saved-summary','summary-only'],['saved-withdrawn','withdrawn']] as const) {
    await sql`INSERT INTO articles (id,source_id,identity_key,url,title,discovered_at,timeline_at,card_image,body_text)
      VALUES (${id},'saved-image',${id},${'https://example.org/'+id},${id},now(),now(),${sql.json(image)},'secret body')`;
    await sql`INSERT INTO publications (article_id,source_id,title,url,timeline_at,discovered_at,sort_at,visibility,channel)
      VALUES (${id},'saved-image',${id},${'https://example.org/'+id},now(),now(),now(),${visibility},'news')`;
  }
  await sql`INSERT INTO articles (id,source_id,identity_key,url,title,discovered_at,timeline_at,card_image)
    VALUES ('saved-signal','saved-signal','saved-signal','https://example.org/signal','Signal',now(),now(),${sql.json(image)})`;
  await sql`INSERT INTO publications (article_id,source_id,title,url,timeline_at,discovered_at,sort_at,visibility,channel)
    VALUES ('saved-signal','saved-signal','Signal','https://example.org/signal',now(),now(),now(),'public','news')`;
  const result = await itemAvailability(['saved-public','saved-summary','saved-withdrawn','saved-signal','missing']);
  assert.deepEqual(result['saved-public']?.image, imageView(image));
  assert.deepEqual(result['saved-summary']?.image, imageView(image));
  assert.deepEqual(result['saved-withdrawn'], {status:'unavailable'});
  assert.deepEqual(result['saved-signal'], {status:'unavailable'});
  assert.deepEqual(result['missing'], {status:'unavailable'});
  assert.ok(!JSON.stringify(result).includes('secret body'));
  await sql`UPDATE publications SET visibility = 'withdrawn' WHERE article_id = 'saved-public'`;
  assert.deepEqual((await itemAvailability(['saved-public']))['saved-public'], {status:'unavailable'});
});

test('hot lists and strip show current story card images without exposing bodies', async () => {
  const source = 'hot-image';
  const at = new Date(Date.now() - 60_000);
  const image = {url:'https://example.org/hot-picture.png',width:800,height:450,alt:'Scene',sourceUrl:'https://example.org/original',type:'article' as const};
  await sql`INSERT INTO sources (id,name,kind,tier,participation_mode) VALUES (${source},${source},'rss','T1','editorial')`;
  const entries: HotEntry[] = [];
  for (let n = 1; n <= 3; n++) {
    const id = `hot-image-${n}`;
    const [story] = await sql<{id:number;public_id:string}[]>`INSERT INTO stories (public_id,title) VALUES (${randomUUID()},${id}) RETURNING id,public_id`;
    const [fact] = await sql<{id:number}[]>`INSERT INTO facts (public_id,story_id,title) VALUES (${randomUUID()},${story!.id},${id}) RETURNING id`;
    await sql`INSERT INTO articles (id,source_id,identity_key,url,title,discovered_at,timeline_at,card_image,body_text)
      VALUES (${id},${source},${id},${'https://example.org/'+id},${id},${at},${at},${sql.json(image)},'secret hot body')`;
    await sql`INSERT INTO fact_articles (fact_id,article_id,role) VALUES (${fact!.id},${id},'report')`;
    await sql`INSERT INTO publications (article_id,source_id,title,url,timeline_at,discovered_at,sort_at,body_mode,eligible,channel,story_id,fact_id)
      VALUES (${id},${source},${id},${'https://example.org/'+id},${at},${at},${at},'full',true,'news',${story!.id},${fact!.id})`;
    entries.push({rank:n,storyId:story!.id,storyPublicId:story!.public_id,title:id,heat:10,trend:'flat',trendPct:0,badges:[],participantCount:0,sourceCount:1,signalCount:0,reportCount:1,sourceNames:[source],latestAt:at.toISOString(),firstReportAt:at.toISOString(),representativeItemId:id,representativeUrl:'https://example.org/'+id,representativeSource:source,participants:[]});
  }
  await sql`INSERT INTO hot_rankings (computed_at,rule_version,entries,published) VALUES (now(),'test',${sql.json(entries as never)},true)`;
  const hot = await loadHot();
  const strip = await loadHotStrip();
  assert.deepEqual(hot.entries.map(e => e.image), entries.map(() => imageView(image)));
  assert.deepEqual(strip?.map(e => e.image), entries.map(() => imageView(image)));
  assert.deepEqual((await hotSearchLinks()).map(e => (e as { image?: unknown }).image), entries.map(() => imageView(image)));
  const detail = await loadStoryDetail(entries[0]!.storyId);
  assert.deepEqual(detail?.timeline[0]?.image, imageView(image));
  assert.deepEqual(detail?.developments[0]?.representative.image, imageView(image));
  assert.ok(!JSON.stringify([hot, strip, detail]).includes('secret hot body'));
  const machine = [await v1Story(entries[0]!.storyId), await v1HotTopics()];
  assert.ok(!JSON.stringify(machine).includes('secret hot body'));
  assert.ok(!JSON.stringify(machine).includes('hot-picture.png'), 'machine API does not inherit website image fields');
  await sql`UPDATE publications SET body_mode = 'summary' WHERE article_id = 'hot-image-1'`;
  assert.deepEqual((await loadHot()).entries[0]?.image, imageView(image), 'card image follows existing listed scope, independently of legacy cover');
  assert.deepEqual((await loadStoryDetail(entries[0]!.storyId))?.timeline[0]?.image, imageView(image));
  await sql`UPDATE publications SET visibility = 'withdrawn' WHERE article_id = 'hot-image-1'`;
  assert.ok(!(await loadHot()).entries.some(e => e.story.publicId === entries[0]!.storyPublicId));
  assert.equal(await loadStoryDetail(entries[0]!.storyId), null);
  assert.equal(await loadHotStrip(), null);
  assert.ok(!(await hotSearchLinks()).some(e => e.to === `/story/${entries[0]!.storyPublicId}`));
});

test('hot covers follow current visibility and full-text rights within one ranking', async () => {
  const source = 'cover-scope';
  const at = new Date(Date.now() - 60_000);
  await sql`INSERT INTO sources (id,name,kind,tier,participation_mode,site_fulltext,next_fetch_at)
    VALUES (${source},${source},'rss','T1','editorial',true,'2100-01-01')`;
  const [story] = await sql<{id:number;public_id:string}[]>`INSERT INTO stories (public_id,title)
    VALUES (${randomUUID()},'封面范围') RETURNING id,public_id`;
  const [fact] = await sql<{id:number}[]>`INSERT INTO facts (public_id,story_id,title)
    VALUES (${randomUUID()},${story!.id},'封面范围') RETURNING id`;
  for (const [id, image] of [['cover-representative',null],['cover-primary','primary'],['cover-fallback','fallback']] as const) {
    await sql`INSERT INTO articles (id,source_id,identity_key,url,title,discovered_at,timeline_at,media)
      VALUES (${id},${source},${id},${'https://example.org/'+id},${id},${at},${at},
        ${sql.json(image ? [{kind:'image',url:'https://example.org/'+image+'.png',width:800,height:450}] : [])})`;
    await sql`INSERT INTO fact_articles (fact_id,article_id,role) VALUES (${fact!.id},${id},'report')`;
    await sql`INSERT INTO publications (article_id,source_id,title,url,timeline_at,discovered_at,sort_at,body_mode,eligible,channel,story_id,fact_id,score)
      VALUES (${id},${source},${id},${'https://example.org/'+id},${at},${at},${at},${image ? 'full' : 'summary'},true,'news',${story!.id},${fact!.id},${image === 'primary' ? 90 : 80})`;
  }
  const entry: HotEntry = { rank:1,storyId:story!.id,storyPublicId:story!.public_id,title:'封面范围',heat:10,trend:'flat',trendPct:0,badges:[],
    participantCount:2,sourceCount:1,signalCount:0,reportCount:3,sourceNames:[source],latestAt:at.toISOString(),firstReportAt:at.toISOString(),
    representativeItemId:'cover-representative',representativeUrl:'https://example.org/cover-representative',representativeSource:source,participants:[] };
  await sql`INSERT INTO hot_rankings (computed_at,rule_version,entries,published)
    VALUES (now(),'test',${sql.json([entry] as never)},true)`;
  const cover = async () => {
    const hot = await loadHot();
    assert.equal(hot.entries.length,1,'the public representative keeps the story on the same ranking');
    const url = hot.entries[0]!.cover?.url;
    return url ? new URL(url,'http://localhost').searchParams.get('u') : null;
  };
  assert.equal(await cover(),'https://example.org/primary.png');
  await sql`UPDATE publications SET visibility = 'withdrawn' WHERE article_id = 'cover-primary'`;
  assert.equal(await cover(),'https://example.org/fallback.png','a withdrawn secondary report cannot remain the cover');
  await sql`UPDATE sources SET site_fulltext = false WHERE id = ${source}`;
  assert.equal(await cover(),null,'revoking full-text permission also removes its cover');
});
