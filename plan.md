# GAMEHOT 分类与导航重构计划

状态：设计完成，待执行（执行阶段交给 GPT-6.1 Terra，Sol 负责设计与验收）
日期：2026-11-16

## 一、为什么要改

线上是 206 条公开资讯、34 个信源的小站，现有分类按“编辑体裁”划分，但读者想按“平台、商店、兴趣、优惠”找内容，两者对不上。实测问题：

1. **“按兴趣找”依赖模型标签，标签本身不可靠。** 标签命中数：限时免费 2、电竞 12、Epic 0、游戏硬件 23；而 `ASUS ROG 发布 47 克电竞鼠标 ROG Harpe II Ace Mini 及 Demon1 特别版` 被标成“电竞”，实际是硬件新闻。标签是模型一次性写入的投影，改词表不会回填旧文，单靠标签做导航必然漏、必然错。
2. **“平台”入口混装。** 现有“平台”分类里同时有主机硬件、商店促销、Epic 限免和系统更新，读者点进去找不到同一类东西。
3. **“限时免费”没有独立价值。** 只有 2 条标签命中，混在“内容”组里，既不是稳定栏目，也没有领取期限、商店、原价等结构化信息。
4. **主题页只展示精选。** 主题收录数与可见列表不一致；读者缺少“历年 TGA”这类可反复查阅的榜单内容。
5. **手机端分类入口藏在筛选图标后。** 平台和内容入口不在首屏，手机上尤其难找。

结论：**导航不再以模型标签为准，而是以规则为准；平台、内容、优惠、榜单分开。** 标签继续用于展示和辅助匹配，但不再单独决定一级入口。

## 二、设计原则

- **公开标识不破坏。** 现有 category key（`game-releases` 等）是网页、RSS、API、MCP 的对外契约，不改名、不删除；新导航用新参数 `section`、`platform`，旧链接继续可用。
- **规则优先于标签。** 一级标签由 `industry/sections.ts` 的判定规则决定，标签只是规则的一部分；硬件优先于电竞，推荐优先于评测/攻略。
- **平台与内容分开。** 平台树回答“在哪玩/在哪买”，内容标签回答“这是什么消息”，喜加一回答“现在能白拿/低价买什么”，排行榜回答“历史上什么是好游戏”。
- **不调用模型回填历史。** 旧文只用标题、URL、已有标签做规则派生；不产生付费请求，不改写数据库正文。
- **静态站同构。** 动态站与 GitHub Pages 快照的入口、筛选、搜索上下文、取消筛选行为一致；静态站明确标注快照范围。
- **诚实标注数据边界。** Steam 史低按本站跟踪记录计算，不冒充全历史；TGA 数据人工维护并标注来源与更新时间。

## 三、新信息架构

### 3.1 导航

桌面侧栏与手机底栏（手机为 5 个 tab）：

```
精选 / 全部动态 / 热点榜 / 日报 / 喜加一 / 主题 / 排行榜 / 收藏
```

- **喜加一** 插在“日报”和“主题”之间，手机底栏也加一个“喜加一”tab。
- **排行榜** 插在“主题”之后；同时作为 `/topics` 页底部的一个分区（“主题下面添加排行榜”两种理解都满足）。
- 路由：`/freebies`（免费领取）、`/freebies/steam`（Steam 史低）、`/rankings`、`/rankings/:slug`。
- 手机底栏顺序：精选、热点、日报、喜加一、我的。

### 3.2 全部动态的一级标签（8 个）

`/all` 与首页共用同一排标签，替换现有 6 个编辑分类：

| key | 名称 | 判定（按优先级从高到低） |
|---|---|---|
| `hardware` | PC主机DIY硬件与外设 | 标题命中硬件词（显卡、GPU、CPU、主板、内存、SSD、显示器、鼠标、键盘、手柄、掌机、主机硬件、外设…）或标签含“游戏硬件”；排除奖品/抽奖/销量/登陆 |
| `picks` | 游戏推荐 | 标签含“游戏推荐”，或标题命中“推荐/盘点/必玩/值得玩/游戏清单/合集/有哪些/TOP N/最佳…游戏”；排除硬件（硬件优先） |
| `esports` | 电竞新闻 | 标签含“电竞”，或标题命中“赛事/战队/选手/联赛/杯赛/锦标赛/冠军/LPL/LCK/KPL/S赛/MSI/世界赛/季后赛/小组赛”；排除硬件 |
| `aaa` | 大厂新作 | `category=game-releases` 且标签含 `entity:*`（现有大厂主体词表） |
| `updates` | 重要游戏更新 | `category=game-updates`，排除硬件 |
| `industry` | 行业工作室新闻 | `category=industry`，排除硬件、电竞 |
| `reviews` | 游戏评测 | `category=opinion`，排除硬件、推荐 |
| `guides` | 游戏攻略 | `category=tip`，排除硬件、推荐 |

- 每条资讯最多归入一个一级标签（“全部”除外），避免同一篇在三处重复。
- 判定在 `industry/sections.ts` 一处定义，SQL（后端筛选）与 JS（静态导出、卡片、测试）共用同一套正则与优先级。
- 卡片标签展示做一致性处理：判为硬件的文章不再显示“电竞”标签。
- 旧 `?category=game-releases` 链接保持原行为；页面上不再把它们作为一级入口。

### 3.3 平台树（替换“按兴趣找”）

`/all?platform=<key>`，四组两级：

```
PC        Steam / Epic / Ubisoft / GOG / EA App / Battle.net / 其他 PC
主机      PlayStation / Xbox
手游      Google Play / App Store
掌机      Switch / Switch 2 / Steam Deck / PS Vita / 其他掌机
```

- 匹配方式：标签 + 标题关键词 + 原文 URL 域名（如 `store.steampowered.com`、`epicgames.com`、`playstation.com`、`nintendo.com`、`play.google.com`、`apps.apple.com`），不新增数据库字段、不做回填写入。
- 组本身可点（PC/主机/手游/掌机显示并集），子平台精确筛选。
- `按兴趣找` 改为 `按平台找`；删除“内容”组；硬件/电竞/限免/独立游戏不再出现在这里（分别由一级标签、喜加一承担）。
- 手机端用可展开的分组，入口在首屏可见，不再只藏在筛选按钮后。

### 3.4 喜加一

新页面 `/freebies`，两栏：

**A. 免费领取（所有平台，Epic 优先）**

- 数据源（公开、无需密钥）：
  - Epic：`store-site-backend-static.ak.epicgames.com/freeGamesPromotions`（商店免费游戏页读的公开列表），读取当前和即将开始的促销窗口、原价、结束时间、商店链接。网页版 GraphQL 会被 Cloudflare 拦，不用它。
  - Steam / GOG：现有 Free To Keep 信源产生的文章作为线索（当前无免费保留活动时显示“暂无”），并展示相关报道。
- 字段：商店、游戏名、原价、现价（0）、开始/结束时间（北京时间）、领取链接、商店图标。
- 排序：进行中在前（按结束时间），即将开始在后；过期不展示。
- 每条注明“领取条件、地区、期限以商店为准”。

**B. Steam 史低**

- 跟踪对象：Steam 最热玩榜前 100（`ISteamChartsService/GetMostPlayedGames`）+ `industry/offers.ts` 里的编辑关注列表；去重。
- 每日一次用 `store.steampowered.com/api/appdetails` 读取 `price_overview`（`cc=cn`），写入价格快照。
- “史低”定义：**本站开始跟踪以来的最低到手价**；页面明确写“跟踪始于 {日期}，越早收录越完整”，不声称覆盖上线前历史。
- 展示：当前折扣降幅、现价、跟踪最低价及日期；降幅排序；`当前价 ≤ 跟踪最低价` 标“跟踪期新低”。
- 可选后续增强（本期不做）：配置 ITAD API key 后补全上线前真实史低。

**数据落地**

- 快照 JSON 写在 `AIHOT_DATA_DIR/offers.json`（worker 与 api 共享数据卷），原子替换（临时文件 + rename）。
- 定时任务：免费领取每 3 小时、Steam 价格每日 09:10（北京时间）；遵循 `COLLECT_ENABLED`，关闭时跳过。
- 页面只读快照，不发外部请求、不调用模型；快照缺失时显示“正在建立数据”与相关报道，不报错。
- 读取层放在 `packages/backend/src/publication/offers.ts`；接口 `GET /api/site/offers`。

### 3.5 排行榜

- 数据文件 `industry/rankings.ts`，人工维护，含 `sourceUrl`、`updatedAt`。
- 首发内容：
  1. **TGA 年度游戏 2014–2025**：每年获奖者 + 提名（以 Wikipedia 的 The Game Awards 各年页面为准，逐条核对，附来源）。
  2. **适合情侣的双人游戏**（编辑推荐，标注“编辑推荐”，不冒充销量/评分榜）。
  3. **适合小朋友的 Switch 游戏**（同上）。
  4. **值得一玩的 3A 入门作**（同上）。
- 页面：`/rankings`（列表）、`/rankings/:slug`（条目：名次、年份、平台、一句话理由）；`/topics` 底部加“排行榜”卡片区。
- “游戏推荐”一级标签页顶部展示这三份编辑榜单的入口，下面是推荐类文章。

## 四、数据与接口

### 4.1 契约

`packages/contracts/src/site.ts`：

```ts
interface TimelineFilters {
  channel: ChannelKey;
  category: CategoryKey | null;   // 保留，旧链接与 API
  tag: string | null;             // 保留
  section: SectionKey | null;     // 新增
  platform: PlatformKey | null;   // 新增
}
```

- `SectionKey`、`PlatformKey` 从 `industry/sections.ts`、`industry/platforms.ts` 导出（经 contracts 重新导出，前端不直接依赖 industry 包）。
- `/api/site/pool`、`/api/site/timeline` 接受 `section`、`platform`；与 `category`、`tag`、`channel`、`q` 可组合。
- 公开 v1 / RSS / MCP 不变（仍按 category），避免破坏对外契约。

### 4.2 后端

- `packages/backend/src/publication/items.ts`：新增 `sectionCondition()`、`platformCondition()`；`tagCondition` 的硬件逻辑改为复用 `industry/sections.ts`。
- `timeline.ts`、`pool.ts`：把两个新条件加进筛选与缓存 key；计数、分页、搜索共用。
- `rules.ts`：`displayTags` 在硬件新闻里过滤“电竞”。
- `publication/offers.ts`：读快照、校验结构、返回 `OffersResponse`；相关报道复用 `loadPool({tag:"限时免费"})` 或按标题匹配。
- `packages/backend/src/jobs/offers.ts`：两个定时任务（免费、价格），进程启动时注册；无付费回执。
- `apps/api/src/routes/site.ts`：`GET /api/site/offers`；静态文件仍走 `sendFile`。

### 4.3 前端

- `Filters.tsx`：`sectionOptions()` 替代 `filterOptions` 的分类部分；`DiscoverLinks` → `PlatformNav`（两级、可展开）；`ActiveFilters` 支持取消 section/platform；手机搜索保留 section/platform。
- `all.tsx` / `home.tsx`：读写 `section`、`platform`；标题、空状态、SEO 文案按新维度。
- `routes/freebies.tsx`：两栏页面；手机顶栏 tab 切换；空状态。
- `routes/rankings.tsx`、`routes/ranking.tsx`（或单文件 + client loader）。
- `nav.ts`、`screens.ts`、`TabBar`：新增 `freebies` tab、排行榜入口；`navUp` 增加 `/rankings`。
- `topics.tsx`：底部排行榜卡片区。

### 4.4 静态发布

- `scripts/export-pages.ts`：
  - 新路由：`freebies/`、`freebies/steam/`、`rankings/`、`rankings/<slug>/`。
  - 筛选路径：`filtered/{selected|all}/s-<section>/`、`filtered/{selected|all}/p-<platform>/`，`inputFor` 反向映射；分页路径同现有规则。
  - `destination()` 识别 `?section=`、`?platform=`，与 `q`/`tag`/`category`/`channel` 一起进搜索页。
- `deploy/pages/static.js`：
  - 搜索、筛选、取消筛选保留/切换 section/platform；无关键词清除标签仍回到全部或原筛选。
  - 平台树链接在快照里指向对应静态路径。
- 页面文案注明“静态快照收录范围”，不承诺全历史。

## 五、提示词与词表

- `industry/prompts/content-understanding.md`：
  - “电竞”只用于赛事、战队、选手、赛程、赛事运营；硬件、外设、驱动、促销不得标“电竞”。
  - “游戏硬件”用于硬件产品、DIY 配件、外设、驱动/固件；游戏登陆某平台不算。
  - 推荐类盘点标“游戏推荐”，与“评测/攻略”区分。
- `industry/taxonomy.ts`：`TOPIC_TAGS` 增加“游戏推荐”；补充同义词（盘点→游戏推荐、史低→优惠等）；不新增平台标签，平台匹配走 URL/标题规则。
- 提示词改动只影响新文章，不追溯历史；历史归类由规则层承担。

## 六、文件清单

新增：

- `industry/sections.ts`（一级标签规则与优先级）
- `industry/platforms.ts`（平台树与匹配规则）
- `industry/offers.ts`（Epic 免费、Steam 关注列表、跟踪配置）
- `industry/rankings.ts`（TGA 与编辑榜单）
- `packages/backend/src/publication/offers.ts`
- `packages/backend/src/jobs/offers.ts`
- `apps/web/app/routes/freebies.tsx`
- `apps/web/app/routes/rankings.tsx`
- `apps/web/app/routes/ranking.tsx`
- `apps/web/app/features/offers/*`、`apps/web/app/features/rankings/*`（组件）
- `tests/sections.test.ts`、`tests/offers.test.ts`、`tests/rankings.test.ts`（或并入现有相关测试文件）
- `apps/web/tests/navigation-performance.test.ts` 增补用例

修改：

- `industry/discovery.ts`（保留硬件正则，迁出入口；或并入 sections）
- `industry/taxonomy.ts`、`industry/prompts/content-understanding.md`
- `packages/contracts/src/site.ts`、`taxonomy.ts`
- `packages/backend/src/publication/{items,timeline,pool,rules}.ts`
- `packages/backend/src/jobs/queue.ts`（如使用引擎队列）
- `apps/api/src/routes/site.ts`
- `apps/web/app/routes/{all,home,topics}.tsx`、`components/shell/{nav.ts,screens.ts}`、`features/feed/Filters.tsx`、`features/search/SearchOverlay.tsx`
- `apps/web/app/routes.ts`
- `scripts/export-pages.ts`、`deploy/pages/static.js`
- `site/changelog.json`、`README.md`
- 相关测试

## 七、实施顺序

1. **规则层与契约**：`sections.ts`、`platforms.ts`、contracts、后端条件、单元测试。先把 ROG 鼠标归到硬件、把“登陆 Steam Deck”排除硬件这两类用例钉死。
2. **导航与一级标签**：Filters、all/home、nav/tabs、旧链接兼容；动态站验证。
3. **平台树**：替换兴趣区，URL/标题匹配，手机展开。
4. **喜加一**：采集任务、快照、读取层、接口、页面；用当前 Epic 免费游戏（Knightica，截止 2026-11-19）做真实数据验证；Steam 价格用真实 appid 小样本验证。
5. **排行榜**：核对 TGA 2014–2025 数据（附来源），页面、主题页入口、“游戏推荐”榜单入口。
6. **静态发布**：导出、链接重写、静态搜索筛选、手机/桌面真实快照验收。
7. **收尾**：更新日志、README、typecheck、后端/前端测试、CI、部署、Pages、线上核对。

## 八、验收标准

- `/all` 桌面与手机显示 8 个一级标签 + 全部；点击每个标签有内容或明确空状态；旧 `?category=` 链接仍可打开。
- `ASUS ROG 发布 47 克电竞鼠标…` 只出现在“PC主机DIY硬件与外设”，不出现在“电竞新闻”，卡片不再显示“电竞”标签。
- `《艾尔登法环》登陆 Steam Deck`、`Steam Deck 版销量增长` 不出现在硬件。
- 平台树：PC/主机/手游/掌机及子平台均可点击，手机首屏可见，组与子平台并集关系正确。
- `/freebies`：Epic 当前免费游戏显示名称、原价、结束时间、链接；无数据时显示空状态；`/freebies/steam` 显示跟踪说明与当前折扣，不出现“全历史最低”字样。
- `/rankings`：TGA 2014–2025 每年有获奖者与提名，条目可核对来源；编辑榜单标注“编辑推荐”。
- 静态站：上述页面与筛选在 GitHub Pages 快照可用；搜索保留 section/platform；取消筛选回到正确位置。
- `npm run typecheck`、后端测试（隔离 PostgreSQL）、`npm run build -w @aihot/web && npm run test:web`、`git diff --check` 全部通过。
- 生产部署后：健康检查、公开 API、更新日志、Pages 发布与线上页面核对通过。

## 九、风险与边界

- **标签历史不准**：规则层能纠正一级入口，但卡片上的其他标签仍是模型旧结果；提示词只影响新文章。计划中明确“按标题与标签归集，可能遗漏”。
- **Steam 史低深度不足**：上线时只有跟踪期数据，不能宣称全历史；页面文案与更新日志都写清楚。若读者需要真正的全历史，后续接 ITAD（需要免费 API key）。
- **Epic 接口非正式公开 API**：字段可能变化；采集失败时保留上一份快照并显示更新时间，页面不空白。
- **TGA 数据人工维护**：每年 12 月更新一次；数据文件带来源与更新时间，避免口口相传。
- **静态快照体积**：新增页面与筛选分页会增加文件数，仍受 800 MB 预算限制；导出失败时保留上一版站点。
- **分类收敛**：一级标签互斥后，部分资讯只出现在“全部”；这是有意的取舍，避免重复展示。

## 十、部署

- `site/changelog.json` 增加一条北京时间条目，写清导航、喜加一、排行榜与数据边界。
- 提交、推送、CI；按现有流程构建带 revision 的镜像、备份、切换、验证、回滚点保留。
- 手动触发 Pages 发布并核对公开页面、搜索索引、手机视口。
- 生产不执行 `docker compose down -v`。
