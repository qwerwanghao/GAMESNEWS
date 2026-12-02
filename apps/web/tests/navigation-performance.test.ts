// Failure modes, fixed before changing public loaders or prefetch:
// - returning to a page that was already open still needs the network;
// - query variants mix content/SEO, or restores lose their anchor;
// - hovering downloads pages, a press no longer loads data or its click asks again, scroll-through touches
//   download it, or a failed prefetch breaks the current page;
// - visits renew deadlines, expired/errors stay cached, or refresh stops working;
// - Agent tabs choose an invalid panel or leave canonical/history behind;
// - search downloads two whole pages, requests before opening, or never retries/updates suggestions.
// Reader work failures fixed before changing enhancement and return-position code:
// - offscreen code downloads/runs immediately, visible code stays plain, or raw copying changes;
// - tiny/linked pictures become zoom buttons, or language changes keep old handlers;
// - a deep return loses its anchor, or folded dates confuse the anchor search.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { before, after, test } from "node:test";
import { chromium, webkit, expect, type Browser } from "@playwright/test";
import type { ReportDetail } from "@aihot/contracts/site";
import { SITE_ROOT_META } from "../../../deploy/pages/site-root.ts";
import { FIXTURE_AT as at, fakeApi, feedItem, itemDetail, startWebServer, visit, type WebServer } from "./web-server.ts";

const item = feedItem({id:'navigation-fixture',title:'性能检查文章'});
const detail = itemDetail({id:item.id,title:item.title,originalTitle:'Fixture article'});
const codeSource='import json\n\nwith open("data.json") as file:\n    data = json.load(file)\n\nfor record in data:\n    print(record["title"])\n';
const readerBody=Array.from({length:30},(_,i)=>`<p>阅读段落 ${i}：先阅读文章，再查看后面的代码和图片。正文保持可读，图片和代码在需要时增强。</p>`).join('')
  +`<pre><code>${codeSource}</code></pre><pre><code>x = 1</code></pre>`
  +Array.from({length:12},(_,i)=>`<img src="/reader-image/${i}.svg" alt="正文配图 ${i}" width="640" height="360" loading="lazy">`).join('')
  +'<img src="/reader-image/tiny.svg" alt="小图标" width="16" height="16" loading="lazy"><a href="https://example.org"><img src="/reader-image/linked.svg" alt="链接图片" width="640" height="360" loading="lazy"></a>';
const report = (kind:'daily'|'weekly'|'monthly'): ReportDetail => ({kind,key:kind==='daily'?'2026-10-04':kind==='weekly'?'2026-W40':'2026-10',issueNumber:1,title:'Fixture '+kind,generatedAt:at,lead:{title:'Fixture '+kind,leadParagraph:'Fixture report'},leadItemId:null,overview:null,highlights:[],sections:[],flashes:[],cover:null,metrics:{},readingMinutes:1,prev:null,next:null,mentions:[]});
const hits: string[] = [];
let suggestionsVersion=1;
let failing='';
let ttl=60;
let web:WebServer;
let origin:string;
let chrome:Browser;
let safari:Browser;
const api=fakeApi((url,res,req)=>{
  const p=url.pathname;
  if(p==='/api/site/meta'||p==='/api/site/track')return;
  hits.push(req.url!);
  if(p===failing){res.statusCode=503;return {code:'unavailable'};}
  if(p==='/api/site/search/suggestions')return {topics:[{slug:'openai',name:'OpenAI',group:'company'}],hot:[{rank:1,title:'建议版本 '+suggestionsVersion,to:'/story/fixture'}]};
  if(p==='/api/site/topics')return {groups:[],topics:[{slug:'openai',name:'OpenAI',group:'company',definition:'Fixture',brand:null,total:0,recent:0,indexable:false,latest:null}]};
  if(p==='/api/site/hot')return {computedAt:at,windowHours:48,entries:[{rank:1,story:{publicId:'fixture',title:'建议版本 '+suggestionsVersion},heat:10,trend:'flat',trendPct:0,badges:[],participantCount:0,sourceCount:0,sourceNames:[],participants:[],spark:[],summary:null,latest:null,cover:null}]};
  if(p==='/api/site/timeline'){
    res.setHeader('X-Accel-Expires','@'+(Math.floor(Date.now()/1000)+ttl));
    const category=url.searchParams.get('category');
    const section=url.searchParams.get('section');
    const platform=url.searchParams.get('platform');
    const shown={...item,title:section?'分类 '+section:platform?'平台 '+platform:category?'分类 '+category:'性能检查文章'};
    if(url.searchParams.get('tag')==='long-reading'){
      const cards=Array.from({length:180},(_,i)=>({key:'long-'+i,anchorAt:i<60?at:'2026-10-03T08:00:00.000Z',item:{...item,id:'long-'+i,title:'长列表文章 '+i,summary:'用于核实深处阅读返回的固定摘要。'.repeat(3)},group:null}));
      return {filters:{channel:'all',category:null,tag:'long-reading'},cards,nextCursor:null,hot:null,dayCounts:{'2026-10-04':60,'2026-10-03':120}};
    }
    return {filters:{channel:'all',category,tag:null},cards:[{key:shown.id,anchorAt:at,item:shown,group:null}],nextCursor:null,hot:null,dayCounts:{'2026-10-04':1}};
  }
  if(p==='/api/site/pool'){
    const page=Number(url.searchParams.get('page')||1);
    const tag=url.searchParams.get('tag');
    const category=url.searchParams.get('category');
    const channel=url.searchParams.get('channel')||'all';
    const q=url.searchParams.get('q');
    return {filters:{channel,category,tag,q,tab:'time'},items:[{...item,title:tag?'兴趣 '+tag:'全部第 '+page+' 页'}],page,pageCount:3,total:3,todayCount:1,freshness:at};
  }
  if(p==='/api/site/items/navigation-fixture')return detail;
  if(p==='/api/site/items/navigation-fixture/original')return {...detail,body:{zh:null,original:'<p>Original fixture</p>',zhKind:null,complete:true},bodyLanguage:'original'};
  if(p==='/api/site/items/reader-fixture')return {...detail,id:'reader-fixture',title:'阅读增强检查',body:{...detail.body,zh:readerBody}};
  if(p==='/api/site/items/reader-fixture/original')return {...detail,id:'reader-fixture',title:'阅读增强检查',body:{...detail.body,zh:null,original:'<p>Original reader text</p>'},bodyLanguage:'original'};
  if(p.startsWith('/api/site/items/long-'))return {...detail,id:p.split('/').at(-1),title:'长列表详情'};
  const kind=p.match(/^\/api\/site\/reports\/(daily|weekly|monthly)\/latest-page$/)?.[1] as 'daily'|'weekly'|'monthly'|undefined;
  if(kind){const r=report(kind);return {report:r,index:[{key:r.key,issueNumber:1,title:r.title,count:0}]};}
});

before(async()=>{
  // Started together; whatever started is stopped in after() even when another one failed.
  const started=await Promise.allSettled([
    startWebServer(api).then(w=>{web=w;origin=w.origin;}),
    chromium.launch({channel:'chromium'}).then(b=>{chrome=b;}),
    webkit.launch().then(b=>{safari=b;}),
  ]);
  for(const result of started)if(result.status==='rejected')throw result.reason;
});
after(async()=>{
  await chrome?.close();await safari?.close();
  await web?.stop();
});

test('interest shortcuts are visible on desktop and phone and open all matching reports',async()=>{
  for(const [browser,viewport] of [[chrome,{width:1440,height:900}],[safari,{width:390,height:844}]] as const){
    const context=await browser.newContext({viewport});const page=await context.newPage();
    try{
      await visit(page,origin+'/');
      const platforms=page.getByRole('navigation',{name:'按平台找全部动态'});
      for(const label of ['PC','主机','手游','掌机','VR'])
        await expect(platforms.getByRole('link',{name:label,exact:true})).toBeVisible();
      for(const hiddenChild of ['Steam','PlayStation','App Store','Meta Quest'])
        await expect(platforms.getByRole('link',{name:hiddenChild,exact:true})).toBeHidden();
      if(viewport.width>=1024){
        const sections=page.getByRole('navigation',{name:'筛选'});
        for(const label of ['全部','新作发售','版本更新','优惠与订阅','游戏硬件','行业与赛事','评测与深度','官方公告'])
          await expect(sections.getByRole('link',{name:label,exact:true})).toBeVisible();
        for(const removed of ['大厂新作','游戏推荐','游戏攻略','一手'])
          await expect(sections.getByRole('link',{name:removed,exact:true})).toHaveCount(0);
      }else{
        await page.getByRole('button',{name:/^筛选/}).click();
        const sheet=page.getByRole('dialog');
        for(const label of ['不限','新作发售','版本更新','优惠与订阅','游戏硬件','行业与赛事','评测与深度','官方公告'])
          await expect(sheet.getByRole('link',{name:label,exact:true})).toBeVisible();
        for(const removed of ['大厂新作','游戏推荐','游戏攻略','一手'])
          await expect(sheet.getByRole('link',{name:removed,exact:true})).toHaveCount(0);
        await sheet.getByRole('button',{name:'关闭'}).click();
      }
      await platforms.getByRole('link',{name:'PC',exact:true}).click();
      await expect.poll(()=>new URL(page.url()).searchParams.get('platform')).toBe('pc');
      await expect(platforms.getByRole('link',{name:'Steam',exact:true})).toBeVisible();
      await expect(platforms.getByRole('link',{name:'PlayStation',exact:true})).toBeHidden();
      await platforms.getByRole('link',{name:'Steam',exact:true}).click();
      await expect.poll(()=>new URL(page.url()).searchParams.get('platform')).toBe('steam');
      await expect(platforms.getByRole('link',{name:'Steam',exact:true})).toHaveAttribute('aria-current','page');
      await platforms.getByRole('link',{name:'手游',exact:true}).click();
      await expect.poll(()=>new URL(page.url()).searchParams.get('platform')).toBe('mobile');
      await platforms.getByRole('link',{name:'App Store',exact:true}).click();
      await expect.poll(()=>new URL(page.url()).searchParams.get('platform')).toBe('apple-store');
      await expect(platforms.getByRole('link',{name:'App Store',exact:true})).toHaveAttribute('aria-current','page');
      await platforms.getByRole('link',{name:'VR',exact:true}).click();
      await expect.poll(()=>new URL(page.url()).searchParams.get('platform')).toBe('vr');
      await expect(platforms.getByRole('link',{name:'VR',exact:true})).toHaveAttribute('aria-current','page');
      for(const vrChild of ['Meta Quest','PS VR2','SteamVR','PICO'])
        await expect(platforms.getByRole('link',{name:vrChild,exact:true})).toBeVisible();
      if(viewport.width>=1024){
        await page.getByRole('navigation',{name:'筛选'}).getByRole('link',{name:'游戏硬件',exact:true}).click();
      }else{
        await page.getByRole('button',{name:/^筛选/}).click();
        await page.getByRole('dialog').getByRole('link',{name:'游戏硬件',exact:true}).click();
      }
      await expect.poll(()=>new URL(page.url()).searchParams.get('section')).toBe('platform');
      for(const label of ['PC','主机','掌机','VR'])
        await expect(platforms.getByRole('link',{name:label,exact:true})).toBeVisible();
      await expect(platforms.getByRole('link',{name:'手游',exact:true})).toHaveCount(0);
      await platforms.getByRole('link',{name:'PC',exact:true}).click();
      await expect.poll(()=>new URL(page.url()).searchParams.get('platform')).toBe('hw-pc');
      await expect(platforms.getByRole('link',{name:'Steam',exact:true})).toHaveCount(0);
      for(const hwChild of ['显卡','CPU','主板','内存','硬盘','电源','机箱','散热','风扇','显示器','笔记本','整机','键盘','鼠标','音响耳机','手柄'])
        await expect(platforms.getByRole('link',{name:hwChild,exact:true})).toBeVisible();
      await platforms.getByRole('link',{name:'显卡',exact:true}).click();
      await expect.poll(()=>new URL(page.url()).searchParams.get('platform')).toBe('hw-gpu');
      assert.equal(new URL(page.url()).searchParams.get('section'),'platform');
      if(viewport.width>=1024){
        await page.getByRole('navigation',{name:'筛选'}).getByRole('link',{name:'行业与赛事',exact:true}).click();
      }else{
        await page.getByRole('button',{name:/^筛选/}).click();
        await page.getByRole('dialog').getByRole('link',{name:'行业与赛事',exact:true}).click();
      }
      await expect.poll(()=>new URL(page.url()).searchParams.get('section')).toBe('industry');
      assert.equal(new URL(page.url()).searchParams.get('platform'),null);
      for(const indGroup of ['厂商与人事','财报与销量','政策与法务','展会与奖项','电竞赛事','开发与技术'])
        await expect(platforms.getByRole('link',{name:indGroup,exact:true})).toBeVisible();
      await expect(platforms.getByRole('link',{name:'手游',exact:true})).toHaveCount(0);
      await platforms.getByRole('link',{name:'电竞赛事',exact:true}).click();
      await expect.poll(()=>new URL(page.url()).searchParams.get('platform')).toBe('ind-esports');
      assert.equal(new URL(page.url()).searchParams.get('section'),'industry');
      if(viewport.width>=1024){
        await page.getByRole('navigation',{name:'筛选'}).getByRole('link',{name:'新作发售',exact:true}).click();
      }else{
        await page.getByRole('button',{name:/^筛选/}).click();
        await page.getByRole('dialog').getByRole('link',{name:'新作发售',exact:true}).click();
      }
      await expect.poll(()=>new URL(page.url()).searchParams.get('section')).toBe('releases');
      assert.equal(new URL(page.url()).searchParams.get('platform'),null);
      await expect(platforms.getByRole('link',{name:'手游',exact:true})).toBeVisible();
    }finally{await context.close();}
  }
});

test('search from a filtered feed keeps tag and category on desktop and phone',async()=>{
  for(const [browser,viewport] of [[chrome,{width:1440,height:900}],[safari,{width:390,height:844}]] as const){
    const context=await browser.newContext({viewport});const page=await context.newPage();
    try{
      await visit(page,origin+'/all?tag='+encodeURIComponent('游戏硬件')+'&category=platform-offers');
      if(viewport.width<500) await page.getByRole('link',{name:'取消标签：游戏硬件'}).click();
      else await page.getByRole('link',{name:'取消标签',exact:true}).click();
      await expect.poll(()=>new URL(page.url()).searchParams.has('tag')).toBe(false);
      assert.equal(new URL(page.url()).searchParams.get('category'),'platform-offers');
      await visit(page,origin+'/all?tag='+encodeURIComponent('游戏硬件')+'&category=platform-offers');
      if(viewport.width<500){
        await page.getByRole('button',{name:'搜索',exact:true}).click();
        const dialog=page.getByRole('dialog',{name:'搜索'});
        await dialog.getByRole('searchbox').fill('显卡');
        await dialog.getByRole('searchbox').press('Enter');
      }else{
        await page.locator('#site-search').fill('显卡');
        await page.locator('#site-search').press('Enter');
      }
      await expect.poll(()=>new URL(page.url()).searchParams.get('q')).toBe('显卡');
      const params=new URL(page.url()).searchParams;
      assert.equal(params.get('tag'),'游戏硬件');
      assert.equal(params.get('category'),'platform-offers');
      if(viewport.width>=500){
        await page.getByRole('link',{name:'取消标签',exact:true}).click();
        await expect.poll(()=>new URL(page.url()).searchParams.has('tag')).toBe(false);
        assert.equal(new URL(page.url()).searchParams.get('q'),'显卡');
        assert.equal(new URL(page.url()).searchParams.get('category'),'platform-offers');
      }
    }finally{await context.close();}
  }
});

test('static tag browsing keeps exact tags while combining categories and searches',async()=>{
  const script=await readFile(new URL('../../../deploy/pages/static.js',import.meta.url),'utf8');
  const html=`<!doctype html><html><head><meta charset="utf-8"><meta name="${SITE_ROOT_META}" content="http://snapshot.invalid/"></head>
  <body data-snapshot-view="search"><main id="main"><div><div class="pb-6">
    <header data-phone-bar><button type="button" aria-label="筛选">筛选</button><button type="button" aria-label="搜索">搜索</button></header>
    <h1>全部</h1><nav aria-label="筛选"><a href="/all/">全部</a><a href="/filtered/all/s-offers/">优惠与订阅</a><a href="/filtered/all/s-platform/">游戏硬件</a></nav>
    <nav aria-label="按平台找全部动态"><a href="/search/?platform=steam">Steam</a><a href="/search/?platform=pc">PC</a><a href="/search/?platform=apple-store">App Store</a><a href="/search/?platform=vr">VR</a></nav>
    <form role="search"><input id="site-search"></form><p data-search-status></p><div data-search-results></div>
  </div></div></main><script charset="utf-8" src="/static.js"></script></body></html>`;
  const rows=[
    {id:'hardware',title:'显卡驱动更新',summary:'更新',category:'platform-offers',tags:['游戏硬件'],section:'platform',platforms:['pc'],day:'2026-10-04',available:true},
    {id:'offers-b2g1',title:'Amazon 买二送一游戏促销',summary:'条件优惠',category:'game-offers',tags:['优惠','PC'],section:'offers',platforms:['pc'],day:'2026-10-04',available:true},
    {id:'offer',title:'游戏限免',summary:'限时免费',category:'game-releases',tags:['限时免费'],section:'releases',platforms:['steam','pc'],day:'2026-10-04',available:true},
    {id:'not-tagged',title:'限时免费试玩',summary:'仅标题提及',category:'game-releases',tags:[],section:'releases',platforms:['epic','pc'],day:'2026-10-04',available:true},
    {id:'ios',title:'App Store 周末精选',summary:'iOS 游戏特惠',category:'platform-offers',tags:['App Store'],section:null,platforms:['apple-store','mobile'],day:'2026-10-04',available:true},
    {id:'vr-game',title:'Meta Quest 3 新作上线',summary:'VR 更新',category:'game-releases',tags:['VR'],section:null,platforms:['meta-quest','vr'],day:'2026-10-04',available:true},
  ];
  for(const [browser,viewport] of [[chrome,{width:1440,height:900}],[safari,{width:390,height:844}]] as const){
    const context=await browser.newContext({viewport});const page=await context.newPage();
    try{
      await context.route('http://snapshot.invalid/**',async route=>{
        const path=new URL(route.request().url()).pathname;
        if(path==='/static.js')return route.fulfill({contentType:'text/javascript; charset=utf-8',body:script});
        if(path==='/search-index.json')return route.fulfill({json:rows});
        if(path==='/search-feed.json')return route.fulfill({json:{cards:{},days:{}}});
        return route.fulfill({contentType:'text/html; charset=utf-8',body:html});
      });
      await page.goto('http://snapshot.invalid/search/?tag='+encodeURIComponent('限时免费'));
      const results=page.locator('[data-search-results]');
      await expect(page.locator('[data-search-status]')).toContainText('找到 1 条');
      await expect(results.getByRole('link',{name:'游戏限免'})).toBeVisible();
      await expect(results.getByRole('link',{name:'限时免费试玩'})).toHaveCount(0);
      await expect(page.getByRole('link',{name:'取消标签',exact:true})).toBeVisible();
      await page.getByRole('link',{name:'取消标签',exact:true}).click();
      await expect.poll(()=>new URL(page.url()).pathname).toBe('/all/');
      await page.goto('http://snapshot.invalid/search/?tag='+encodeURIComponent('限时免费'));
      await expect(results.getByRole('link',{name:'游戏限免'})).toBeVisible();
      if(viewport.width<500){
        await page.getByRole('button',{name:'筛选'}).click();
        await page.getByRole('dialog').getByRole('link',{name:'游戏硬件',exact:true}).click();
      }else await page.getByRole('navigation',{name:'筛选'}).getByRole('link',{name:'游戏硬件',exact:true}).click();
      await expect.poll(()=>new URL(page.url()).searchParams.get('section')).toBe('platform');
      assert.equal(new URL(page.url()).searchParams.get('tag'),'限时免费');
      await expect(results.getByRole('link',{name:'显卡驱动更新'})).toHaveCount(0);
      await page.getByRole('link',{name:'取消标签',exact:true}).click();
      await expect.poll(()=>new URL(page.url()).pathname).toBe('/filtered/all/s-platform/');
      await page.goto('http://snapshot.invalid/search/?tag='+encodeURIComponent('限时免费')+'&section=platform');
      await expect(results.getByRole('link',{name:'显卡驱动更新'})).toHaveCount(0);
      if(viewport.width<500){
        await page.getByRole('button',{name:'搜索',exact:true}).click();
        const dialog=page.getByRole('dialog');
        await dialog.getByRole('searchbox').fill('显卡');
        await dialog.getByRole('searchbox').press('Enter');
        await expect.poll(()=>new URL(page.url()).searchParams.get('q')).toBe('显卡');
        assert.equal(new URL(page.url()).searchParams.get('tag'),'限时免费');
        assert.equal(new URL(page.url()).searchParams.get('section'),'platform');
      }else await page.locator('#site-search').fill('显卡');
      await expect(page.locator('[data-search-status]')).toContainText('没有找到相关资讯');
      await page.getByRole('link',{name:'取消标签',exact:true}).click();
      await expect.poll(()=>new URL(page.url()).searchParams.has('tag')).toBe(false);
      assert.equal(new URL(page.url()).searchParams.get('q'),'显卡');
      assert.equal(new URL(page.url()).searchParams.get('section'),'platform');
      await page.goto('http://snapshot.invalid/search/?platform=pc');
      await expect(page.locator('[data-search-status]')).toContainText('找到 4 条');
      await expect(page.getByRole('link',{name:'PC',exact:true})).toHaveAttribute('aria-current','page');
      await page.goto('http://snapshot.invalid/search/?section=offers');
      await expect(page.locator('[data-search-status]')).toContainText('找到 1 条');
      await expect(results.getByRole('link',{name:'Amazon 买二送一游戏促销'})).toBeVisible();
      await page.goto('http://snapshot.invalid/search/?platform=apple-store');
      await expect(page.locator('[data-search-status]')).toContainText('找到 1 条');
      await expect(results.getByRole('link',{name:'App Store 周末精选'})).toBeVisible();
      await expect(page.getByRole('link',{name:'App Store',exact:true})).toHaveAttribute('aria-current','page');
      await page.goto('http://snapshot.invalid/search/?platform=vr');
      await expect(page.locator('[data-search-status]')).toContainText('找到 1 条');
      await expect(results.getByRole('link',{name:'Meta Quest 3 新作上线'})).toBeVisible();
      await expect(page.getByRole('link',{name:'VR',exact:true})).toHaveAttribute('aria-current','page');
      if(viewport.width<500){
        await page.goto('http://snapshot.invalid/filtered/all/s-platform/');
        await page.getByRole('button',{name:'搜索',exact:true}).click();
        await page.getByRole('dialog').getByRole('searchbox').fill('显卡');
        await page.getByRole('dialog').getByRole('searchbox').press('Enter');
        await expect.poll(()=>new URL(page.url()).searchParams.get('q')).toBe('显卡');
        assert.equal(new URL(page.url()).searchParams.get('section'),'platform');
      }
    }finally{await context.close();}
  }
});

// One engine per behaviour: WebKit for what phone readers do (iPhone Safari), Chromium for desktop-only
// pointer behaviour such as hover and mouse presses. The router and caches are the same code in both.
test('SSR list and visited query variants return offline without another read',async()=>{
  const context=await safari.newContext({viewport:{width:390,height:844}});
  const page=await context.newPage();
  try{
    await visit(page,origin+'/');
    await expect(page.getByRole('link',{name:'性能检查文章',exact:true})).toBeVisible();
    await page.getByRole('link',{name:'性能检查文章',exact:true}).click();
    await expect(page.getByText('固定正文',{exact:true})).toBeVisible();
    await context.setOffline(true);
    await page.goBack();
    await expect(page.getByRole('link',{name:'性能检查文章',exact:true})).toBeVisible({timeout:1500});
    await context.setOffline(false);
    await page.getByRole('button',{name:/^筛选/}).click();
    await page.getByRole('link',{name:'新作发售',exact:true}).click();
    await expect(page.getByRole('link',{name:'分类 releases',exact:true})).toBeVisible();
    await page.getByRole('button',{name:/^筛选/}).click();
    await page.getByRole('link',{name:'版本更新',exact:true}).click();
    await expect(page.getByRole('link',{name:'分类 updates',exact:true})).toBeVisible();
    await context.setOffline(true);
    await page.goBack();
    await expect(page.getByRole('link',{name:'分类 releases',exact:true})).toBeVisible({timeout:1500});
    await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href',origin+'/?section=releases');
  }finally{await context.close();}
});

test('hover downloads nothing, a press fetches article data once for its click, touches that move do not, and failed prefetch does not replace the current page',async()=>{
  const context=await chrome.newContext();const page=await context.newPage();
  const press={button:0,pointerType:'mouse',isPrimary:true};
  try{
    await visit(page,origin+'/');
    const link=page.getByRole('link',{name:'性能检查文章',exact:true});
    const start=hits.length;
    // In one task, as a scroll moves within the hold that makes a still touch a press; two calls can be further apart.
    await link.evaluate(a=>{for(const type of ['touchstart','touchmove'])a.dispatchEvent(new TouchEvent(type,{bubbles:true,cancelable:true,composed:true}));});
    await link.hover();
    await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    await expect(page.locator('link[rel="prefetch"]')).toHaveCount(0);
    await page.getByRole('heading',{name:'精选',exact:true}).click();
    assert.equal(hits.slice(start).filter(x=>x.startsWith('/api/site/items/')).length,0);
    await link.click();await expect(page.getByText('固定正文',{exact:true})).toBeVisible();
    assert.equal(hits.slice(start).filter(x=>x.startsWith('/api/site/items/')).length,1,'the click reuses the prefetch its press started');
    const fresh=await chrome.newContext();const freshPage=await fresh.newPage();
    try{
      await visit(freshPage,origin+'/');failing='/api/site/items/navigation-fixture';
      const failed=freshPage.waitForResponse(r=>r.url().includes('/items/navigation-fixture.data')&&r.status()===503);
      await freshPage.getByRole('link',{name:'性能检查文章',exact:true}).dispatchEvent('pointerdown',press);await failed;
      await expect(freshPage.getByRole('heading',{name:'精选',exact:true})).toBeVisible();
    }finally{await fresh.close();}
  }finally{failing='';await context.close();}
});

test('SSR all-pages and report kinds return offline with their own content',async()=>{
  const context=await chrome.newContext();const page=await context.newPage();
  try{
    await visit(page,origin+'/all');
    await page.locator('a[href="/all?page=2"]').first().click();
    await expect(page.getByRole('link',{name:'全部第 2 页',exact:true})).toBeVisible();
    await context.setOffline(true);await page.goBack();
    await expect(page.getByRole('link',{name:'全部第 1 页',exact:true})).toBeVisible({timeout:1500});
    await context.setOffline(false);await visit(page,origin+'/daily');
    await page.getByRole('link',{name:'周报',exact:true}).click();
    await expect(page.locator('#report-start')).toContainText('周报');
    await context.setOffline(true);await page.getByRole('link',{name:'日报',exact:true}).click();
    await expect(page.locator('#report-start')).toContainText('日报',{timeout:1500});
  }finally{await context.close();}
});

// A prefetch of the newly selected link must not be mistaken for an explicit refresh of that page.
// Disable HTTP reuse here: otherwise the browser cache can hide a lost document-level result.
test('a press on a selected link preserves visited data and the next revisit starts no data request',async()=>{
  const context=await chrome.newContext();const page=await context.newPage();
  const requests:string[]=[];
  await context.route('**/*.data*',route=>route.continue());
  page.on('request',request=>{if(request.url().includes('.data'))requests.push(request.url());});
  try{
    await visit(page,origin+'/');
    await page.getByRole('link',{name:'新作发售',exact:true}).click();
    await expect(page.getByRole('link',{name:'分类 releases',exact:true})).toBeVisible();
    await page.getByRole('link',{name:'新作发售',exact:true}).dispatchEvent('pointerdown',{button:0,pointerType:'mouse',isPrimary:true});
    await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    await expect(page.locator('link[rel="prefetch"]')).toHaveCount(0);
    await page.getByRole('link',{name:'版本更新',exact:true}).click();
    await expect(page.getByRole('link',{name:'分类 updates',exact:true})).toBeVisible();
    await page.getByRole('link',{name:'版本更新',exact:true}).dispatchEvent('pointerdown',{button:0,pointerType:'mouse',isPrimary:true});
    await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    await expect(page.locator('link[rel="prefetch"]')).toHaveCount(0);
    const before=requests.length;
    await page.getByRole('link',{name:'新作发售',exact:true}).click();
    await expect(page.getByRole('link',{name:'分类 releases',exact:true})).toBeVisible();
    assert.deepEqual(requests.slice(before),[],'neither prefetch nor navigation may evict and reload a still-valid visited page');
  }finally{await context.close();}
});

test('a revisit never renews the original deadline; an expired read shows an error and a reload asks again',async()=>{
  const context=await chrome.newContext();const page=await context.newPage();
  try{
    await page.clock.install();ttl=1;
    await visit(page,origin+'/');
    await page.getByRole('link',{name:'性能检查文章',exact:true}).click();await expect(page.getByText('固定正文',{exact:true})).toBeVisible();
    failing='/api/site/timeline';
    await page.clock.runFor(1500);
    await page.goBack();await expect(page.getByRole('heading',{name:'暂时无法加载',exact:true})).toBeVisible();
    failing='';ttl=60;
    await page.reload();await expect(page.getByRole('link',{name:'性能检查文章',exact:true})).toBeVisible();
  }finally{ttl=60;failing='';await context.close();}
});

test('SSR freshness spent in an upstream cache is not renewed by HTML hydration',async()=>{
  const context=await chrome.newContext();const page=await context.newPage();
  try{
    ttl=0;await visit(page,origin+'/');
    await page.getByRole('link',{name:'性能检查文章',exact:true}).click();await expect(page.getByText('固定正文',{exact:true})).toBeVisible();
    const start=hits.length;ttl=60;
    await page.goBack();await expect(page.getByRole('link',{name:'性能检查文章',exact:true})).toBeVisible();
    assert.equal(hits.slice(start).filter(x=>x.startsWith('/api/site/timeline')).length,1);
  }finally{ttl=60;await context.close();}
});

test('Agent tabs finish offline with matching canonical; invalid direct tabs and anchored links keep a panel',async()=>{
  const context=await chrome.newContext();const page=await context.newPage();
  try{
    await visit(page,origin+'/agent');
    await context.setOffline(true);
    await page.getByRole('tablist',{name:'接入方式'}).getByRole('tab',{selected:true}).click();
    await expect(page.locator('#agent-panel')).not.toBeEmpty();
    for(const [tab,name] of [['mcp',/^MCP/],['rss',/^RSS/],['api',/^REST API/]] as const){
      const choice=page.getByRole('tab',{name});
      // The active track was exercised above; compare navigation through every remaining track.
      if(await choice.getAttribute('aria-selected')==='true')continue;
      const target=await choice.getAttribute('href');
      await choice.click();
      await expect(page).toHaveURL(origin+target,{timeout:1500});
      await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href',origin+target);
      await expect(page.locator('#agent-panel')).toHaveAttribute('aria-labelledby','agent-tab-'+tab);
      await expect(page.locator('#agent-panel')).not.toBeEmpty();
    }
    await context.setOffline(false);
    await visit(page,origin+'/agent?tab=unknown');
    await expect(page.getByRole('tab').first()).toHaveAttribute('aria-selected','true');
    await expect(page.locator('#agent-panel')).not.toBeEmpty();
    await visit(page,origin+'/agent#agent-api-recovery');
    await expect(page.locator('#agent-api-recovery')).toBeVisible();
    // Non-link PillTabs (客户端) supports roving tabindex and Arrow/Home/End keyboard navigation.
    await visit(page,origin+'/agent?tab=mcp');
    const clientTabs=page.getByRole('tablist',{name:'客户端'}).getByRole('tab');
    const tabCount=await clientTabs.count();
    assert.ok(tabCount>=2,'expected multiple client tabs');
    const firstTab=clientTabs.first();
    const secondTab=clientTabs.nth(1);
    const lastTab=clientTabs.last();
    await expect(firstTab).toHaveAttribute('tabindex','0');
    await expect(secondTab).toHaveAttribute('tabindex','-1');
    await firstTab.focus();
    await page.keyboard.press('ArrowRight');
    await expect(secondTab).toBeFocused();
    await expect(secondTab).toHaveAttribute('aria-selected','true');
    await expect(secondTab).toHaveAttribute('tabindex','0');
    await expect(firstTab).toHaveAttribute('tabindex','-1');
    await page.keyboard.press('End');
    await expect(lastTab).toBeFocused();
    await expect(lastTab).toHaveAttribute('aria-selected','true');
    await page.keyboard.press('Home');
    await expect(firstTab).toBeFocused();
    await expect(firstTab).toHaveAttribute('aria-selected','true');
    await page.keyboard.press('ArrowLeft');
    await expect(lastTab).toBeFocused();
  }finally{await context.close();}
});

test('phone suggestions load only on opening, use one small read, retry failures and update on reopening',async()=>{
  const context=await safari.newContext({viewport:{width:390,height:844}});const page=await context.newPage();
  try{
    const prior=hits.filter(x=>x==='/api/site/search/suggestions').length;
    suggestionsVersion=1;await visit(page,origin+'/');
    assert.equal(hits.filter(x=>x==='/api/site/search/suggestions').length,prior);
    let start=hits.length;
    await page.getByRole('button',{name:'搜索',exact:true}).click();
    await expect(page.getByRole('link',{name:'1 建议版本 1',exact:true})).toBeVisible();
    assert.deepEqual(hits.slice(start),['/api/site/search/suggestions']);
    await page.getByRole('button',{name:'取消',exact:true}).click();
    suggestionsVersion=2;start=hits.length;
    await page.getByRole('button',{name:'搜索',exact:true}).click();
    await expect(page.getByRole('link',{name:'1 建议版本 2',exact:true})).toBeVisible();
    assert.deepEqual(hits.slice(start),['/api/site/search/suggestions']);
    await page.getByRole('button',{name:'取消',exact:true}).click();
    failing='/api/site/search/suggestions';await page.getByRole('button',{name:'搜索',exact:true}).click();
    await expect(page.getByRole('link',{name:'1 建议版本 2',exact:true})).not.toBeVisible();
    await page.getByRole('button',{name:'取消',exact:true}).click();failing='';suggestionsVersion=3;
    await page.getByRole('button',{name:'搜索',exact:true}).click();
    await expect(page.getByRole('link',{name:'1 建议版本 3',exact:true})).toBeVisible();
  }finally{failing='';await context.close();}
});

test('reader enhancements wait for visible code and update only the picture that loaded',async()=>{
  const context=await safari.newContext({viewport:{width:390,height:844}});
  const page=await context.newPage();
  const scripts:string[]=[];page.on('request',r=>{if(r.url().includes('/assets/')&&r.url().includes('highlight-'))scripts.push(r.url());});
  await page.route('**/reader-image/*.svg',route=>route.fulfill({contentType:'image/svg+xml',body:`<svg xmlns="http://www.w3.org/2000/svg" width="${route.request().url().endsWith('/tiny.svg')?16:640}" height="360"><rect width="640" height="360" fill="red"/></svg>`}));
  try{
    await visit(page,origin+'/items/reader-fixture');
    await expect(page.getByRole('heading',{name:'阅读增强检查',exact:true})).toBeVisible();
    await expect(page.locator('.code-block-copy')).toHaveCount(2);
    assert.deepEqual(scripts,[],'reading the introduction must not download the offscreen highlighter');
    const source=page.locator('.prose pre code').first();
    assert.equal(await source.textContent(),codeSource);
    await source.scrollIntoViewIfNeeded();
    await expect(source).toHaveClass(/hljs/);
    assert.equal(await source.textContent(),codeSource,'colouring preserves the copyable text');
    assert.equal(scripts.length,1);
    await page.locator('.code-block-copy').first().click();
    await expect(page.locator('.code-block-copy').first()).toHaveText('已复制');
    assert.equal(await page.locator('.prose pre code').nth(1).textContent(),'x = 1');
    for(let i=0;i<12;i++){
      const picture=page.locator(`.prose img[alt="正文配图 ${i}"]`);
      await picture.scrollIntoViewIfNeeded();
      await expect(picture).toHaveAttribute('role','button');
    }
    const tiny=page.locator('.prose img[alt="小图标"]');await tiny.scrollIntoViewIfNeeded();
    await expect(tiny).not.toHaveAttribute('role','button');
    await expect(page.locator('.prose a img')).not.toHaveAttribute('role','button');
    await page.getByRole('navigation',{name:'正文语言'}).getByRole('link',{name:'原文',exact:true}).click();
    await expect(page.getByText('Original reader text',{exact:true})).toBeVisible();
    assert.equal(await page.locator('.code-block-copy').count(),0);
  }finally{await context.close();}
});

test('deep reading returns to its anchor, including folded dates',async()=>{
  const context=await safari.newContext({viewport:{width:390,height:844}});
  const page=await context.newPage();
  try{
    await visit(page,origin+'/?tag=long-reading');
    await expect(page.locator('[data-card-key]')).toHaveCount(180);
    await page.getByRole('button',{name:'收起10月4日',exact:true}).click();
    await expect(page.locator('[data-card-key]')).toHaveCount(120);
    await page.getByRole('link',{name:'长列表文章 160',exact:true}).scrollIntoViewIfNeeded();
    const before=await page.evaluate(()=>{
      const first=[...document.querySelectorAll<HTMLElement>('[data-card-key]')].find(e=>e.getBoundingClientRect().bottom>72)!;
      return {key:first.dataset.cardKey!,top:first.getBoundingClientRect().top};
    });
    await page.getByRole('link',{name:'长列表文章 160',exact:true}).click();
    await expect(page.getByText('固定正文',{exact:true})).toBeVisible();
    await page.goBack();
    await expect(page.locator('[data-card-key]')).toHaveCount(120);
    await expect.poll(()=>page.locator(`[data-card-key="${before.key}"]`).evaluate((e,top)=>Math.abs(e.getBoundingClientRect().top-top),before.top)).toBeLessThan(2);
    await expect(page.getByRole('button',{name:'展开10月4日',exact:true})).toBeVisible();
  }finally{await context.close();}
});
