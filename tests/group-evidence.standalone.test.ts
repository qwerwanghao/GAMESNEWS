// Failure cases: the new report or selected reading background loses evidence after character 6500;
// a very long body consumes an unbounded context; changing the body allowance damages short reports.
import './standalone.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CARD_RULE_MIN_SIM,
  batchUser,
  cardSimilarity,
  describeReport,
  lexicalSimilarity,
  reportText,
  ruleTextSimilarity,
  type ReportView,
} from '@gamesnews/backend/events/relate';

test('grouping includes late evidence from both sides within its eight-thousand-character allowance',()=>{
  const sourceText='前'.repeat(6500)+'后半部的独立分析证据'+'后'.repeat(3500)+'上限之外';
  const report:ReportView={title:'研究发布后的长文解读',source:'Example',firstParty:false,at:new Date(),summary:'概述',sourceText};
  const prompt=batchUser(report,[],'新报道',[{report:{...report,sourceText:null},sourceText}]);
  assert.equal(prompt.split('后半部的独立分析证据').length-1,2);
  assert.ok(!prompt.includes('上限之外'));
  assert.ok(describeReport({...report,sourceText:'短正文'},'新报道').includes('短正文'));
});

test('lexicalSimilarity recalls cross-language and differently summarized reports of the same news while rejecting unrelated pairs',()=>{
  const pairs: Array<[string, string, string]> = [
    [
      '星布谷地',
      reportText('米哈游《星布谷地》PC、iOS及安卓正式公测，主打慢生活模拟与AI NPC社交', '米哈游首款生活模拟游戏《星布谷地》于12月4日在PC、iOS及安卓正式公测，此前已吸引千万玩家预约。'),
      reportText('HoYoverse 生活模拟新作《星布谷地》开启全球公测，登陆 PC、iOS 和 Android', 'HoYoverse 首款温馨星球生活模拟游戏《星布谷地》正式上线，支持三平台互通。'),
    ],
    [
      'FF14 Evercold',
      reportText('《Final Fantasy XIV》Evercold PC 基准测试工具 2026 年 12 月 7 日开放下载', 'Square Enix 在第 94 期制作人信直播后公布官方 PC 基准测试工具。'),
      reportText('《最终幻想14》Live Letter 94 演示 8.0 捏人新功能，Evercold Benchmark 12月7日上线', '资料片 Evercold 配套 Benchmark 工具将于12月7日发布。'),
    ],
    [
      '掘地求财',
      reportText('《一起挖一个洞》登陆Steam，支持最多四人跨平台联机，售价5.99美元', "Mi'pu'mi Games开发的《A Game About Digging A Hole》续作已在Steam发售，支持最多四人跨平台联机。"),
      reportText('《掘地求财：铲友齐上阵》12月4日正式发售，支持四人跨平台联机并加入Game Pass', 'Mipumi Games 开发的合作挖掘游戏于12月4日正式发售。'),
    ],
  ];
  for (const [name, a, b] of pairs) {
    assert.ok(lexicalSimilarity(a, b) >= 0.25, `${name} should meet LEXICAL_MIN`);
  }
  assert.ok(
    lexicalSimilarity(
      reportText('《仙剑奇侠传四》重制版定于2027年5月28日发售，数字版售价198元', '官方公布发售日与数字版定价。'),
      reportText('《堡垒之夜》确认加场 Treasure Hours，提高海盗代币掉率', '官方宣布本周继续开启活动。'),
    ) < 0.25,
  );
});

test('grouping similarities normalize Traditional and Simplified Chinese symmetrically without relaxing thresholds', () => {
  const trad = { title: '傳說對決總決賽開賽', summary: '總決賽賽程與獎金池' };
  const simp = { title: '传说对决总决赛开赛', summary: '总决赛赛程与奖金池' };

  assert.equal(lexicalSimilarity(reportText(trad.title, trad.summary), reportText(simp.title, simp.summary)), 1);
  assert.equal(ruleTextSimilarity(trad, simp), 1);
  assert.equal(cardSimilarity(trad, simp), 1);
  assert.ok(lexicalSimilarity(reportText(trad.title, trad.summary), reportText(simp.title, simp.summary)) >= 0.25);
  assert.ok(cardSimilarity(trad, simp) >= CARD_RULE_MIN_SIM);

  // Traditional recurring titles keep the same suppression against differing summaries.
  assert.ok(
    ruleTextSimilarity(
      { title: 'Steam 週銷量榜', summary: '第一款射擊新作連續三週登頂全球熱銷榜。' },
      { title: 'Steam 周销量榜', summary: '另一款策略资料片周末上线后跻身榜首。' },
    ) < CARD_RULE_MIN_SIM,
  );

  // Unrelated Traditional vs Simplified stories stay below both recall and card dedupe thresholds.
  assert.ok(
    lexicalSimilarity(
      reportText('《仙劍奇俠傳四》重製版定於2027年5月28日發售', '官方公布發售日與數位版定價。'),
      reportText('《堡垒之夜》确认加场 Treasure Hours，提高海盗代币掉率', '官方宣布本周继续开启活动。'),
    ) < 0.25,
  );
  assert.ok(
    cardSimilarity(
      { title: '《仙劍奇俠傳四》重製版定於2027年5月28日發售', summary: '官方公布發售日與數位版定價。' },
      { title: '《堡垒之夜》确认加场 Treasure Hours', summary: '官方宣布本周继续开启活动。' },
    ) < CARD_RULE_MIN_SIM,
  );

  // Missing summary stays capped at 0.5 and recurring titles stay suppressed identically to before.
  assert.equal(ruleTextSimilarity({ title: 'Top 10 Games', summary: null }, { title: 'Top 10 Games', summary: null }), 0);
  assert.equal(ruleTextSimilarity({ title: 'TOP-10', summary: null }, { title: 'TOP-10', summary: null }), 1);
  assert.ok(ruleTextSimilarity({ title: '《傳說對決》版本總決賽', summary: '官方公布賽程' }, { title: '《传说对决》版本总决赛', summary: null }) <= 0.5);
});
