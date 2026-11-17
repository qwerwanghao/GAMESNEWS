# GAMEHOT 后续开发：新闻与游戏全量配图

状态：计划已补齐；用户已发“执行”，进入实现。完成项必须有测试或线上核对后才能勾选。
基线：`a9400a8eb1b813bcf6c15d46f5ab243d9ba6842b`；核查日期：2026-11-17（北京时间）。
模型由用户主动切换；代理不自行切换，也不声称使用了无法验证的模型。

## 1. 本轮交付与范围

1. **所有公开新闻有相关题图**：精选、全部动态、栏目/平台筛选、搜索、主题、收藏、热点/事件里的新闻条目、文章详情，以及日报/周报/月报的新闻条目。
2. **所有结构化游戏条目有自己的封面**：喜加一免费游戏、Steam 折扣、TGA 每年获奖者与每个提名、三份编辑推荐。不能只给获奖者加图，提名仍是纯文字。
3. **旧数据与新数据都覆盖**：补齐存量，接通后续采集；不是只改新文章的提示词。
4. **动态站与 GitHub Pages 都能看图**：包括首屏、分页/滚动加载、搜索、收藏和展开报道。Pages 不依赖生产内网、私有 API 或会过期的代理签名。
5. 保持已上线的八个栏目、四组平台、旧 category URL/RSS/API 契约；不重做导航，不借图片需求重构无关模块。

“所有新闻”指当前允许公开阅读的新闻，不包括撤回、私密、待审原料。盘点正文里普通的游戏名不要求逐字插图；页面上独立呈现的每个游戏条目必须有对应图片。

## 2. 已核实的基线与根因

### 2.1 线上只读盘点

核查时 `/api/site/pool` 共 6 页，声明 233 条，遍历去重也是 233 条，全部是 news；通用新闻卡片图片字段为 0。

同一批 233 条原料中：54 条有 `articles.cover`，99 条有 `articles.media`，159 条正文中有 img；这些数相互重叠，**不能相加当作图片覆盖数**。20 条没有上述任何候选。这里只确认存在候选，没有确认图片可下载、可解码或相关性。

免费活动快照为 1 个游戏，Steam 折扣为 10 个游戏，都没有图片字段。榜单有 12 年 TGA、12 个获奖者、56 个其余提名，以及三份各 12 项编辑推荐；合计 104 次游戏出现，按英文名初步去重为 92 个名字，尚不是已经核实的 92 个游戏实体。

全部动态不等于全部公开详情：其上限是 50 页。执行时还要盘点可公开历史详情、事件引用和报告引用，不能拿这 233 条冒充全站总量。

### 2.2 代码证据

- `packages/backend/src/publication/items.ts`：`ITEM_COLUMNS` 和 `toFeedItemSummary()` 没有普通新闻图片，只投影 X 媒体。
- `packages/contracts/src/site.ts`：`ItemSummary`、`FeedItemSummary`、`FreeOffer`、`SteamPriceWatch` 缺通用配图契约。
- `packages/backend/src/content/cover.ts` 与 `sources/collect.ts`：现有 cover 只补正文无图时的原网页分享图；不能直接当作完整卡片封面机制。
- `publication/detail.ts`：cover 当前仅随允许全文的正文输出，摘要模式没有独立题图。
- `industry/rankings.ts` 与 `routes/ranking.tsx`：游戏只有名字/年份/文字，不存在稳定图片关联。
- `scripts/export-pages.ts:431–454`：只保存前 40 个图片代理地址；`682–694` 隐藏未保存图片并删除 srcset。只改 React 卡片仍然无法让 Pages 全量显示图片。
- `deploy/pages/static.js` 与导出 JSON：搜索、收藏、滚动和展开可能重新生成纯文字行，需一起修改。
- `publication/offers.ts` 过滤掉非折扣游戏，worker 又以此过滤结果作为历史输入；游戏恢复原价后再打折可能丢掉此前最低价。补图时必须修复此条真实数据链路问题，不能进一步覆盖历史。

## 3. 图片来源、正确性与失败边界

### 3.1 新闻选图顺序

1. 已有、可用的原文专属封面/原网页 og:image 或 twitter:image。
2. 原料自带的有效媒体图、正文首张有效内容图、RSS enclosure/Media RSS 图片。
3. 对确实缺图的文章，worker 单独抓取原网页公开元数据；不为拿图重写正文或重跑模型。
4. 若原文没有图，只能用已经确认主体的官方游戏封面、硬件产品图或厂商新闻素材，并标为相关配图；不从标题模糊猜一个游戏。
5. 没有可靠来源的条目进入待补清单，人工核对；不拿站点 Logo、favicon、随机图库、AI 生成图或其他新闻的图冒充。

过滤跟踪像素、广告、作者头像、导航 Logo、视频网页 URL、HTML 错误页及无关图。URL 存在或 HTTP 200 不等于有效图片，要实际解码。原文图与游戏封面标明来源，遵循来源使用条款和撤回；公开可访问不等于自动取得转载授权。

占位图仅用于加载失败时保持布局，不能计入真实配图覆盖率，不能用删新闻的方式实现 100%。若真实图片仍有缺口，必须报告剩余数量和原因，不能宣布“全部完成”。

### 3.2 游戏身份与封面

- 给游戏维护稳定的本地 key、英文名、中文名/别名、官方页面、可验证的商店 ID、封面原地址、图片来源页。
- 同一个游戏跨榜单/年度复用身份与图片；续作、重制、DLC、合集和不同版本不能靠相似名字合并。
- Steam 优先采用 appdetails 实际返回的封面字段；Epic 采用实际返回的 keyImages。不要根据猜测拼出 CDN 地址。
- PlayStation/Nintendo/Xbox/移动端独占游戏使用可核验的官方产品页/宣传素材；Steam 没有的游戏不能留空或随便替换成相似游戏。
- 榜单的游戏身份/图片资料属于 `industry/`；不要把游戏名单硬编码进框架。新的独立商店集成如需要持续任务，按 `modules/` 约定实现，不为本轮建立无用的通用游戏中心。

## 4. 数据与后端方案

### 4.1 共用图片契约与公开读取

- 在 contracts 增加共用的图片视图：可展示 URL、响应式候选、宽高、alt、来源页/署名，以及原文图或相关游戏/产品配图的区别。
- 普通新闻、详情、引用、免费游戏、价格游戏和榜单条目都使用这个契约；内部保存原地址，公开由后端产生代理地址。
- 保留现有 X 多图/视频画廊行为；原有单图不再在同一卡片重复显示两遍。
- 所有新闻与游戏 DTO 从 `packages/backend/src/publication/` 组装。前端只用 HTTP，不访问数据库、磁盘、商店接口或模型。
- 卡片查询保持轻量，不能为了第一张缩略图把完整正文/译文塞入每条 API 列表；worker 选图，读取层做投影。

### 4.2 复用现有媒体链路

- 复用 `content/cover.ts`、`lib/http-fetch.ts` 的安全请求、`media/images.ts` 的 sharp 解码/缓存、`media/imgproxy.ts`、`media/prepare.ts`、`media.prepare` 队列与 `Picture.tsx`。
- 不另写无防护下载器；对重定向、内网地址、大小、解码失败与格式检查沿用现有安全边界。
- 新闻代表图与“正文无图时插入 cover”的语义分开。优先从已有 cover/media/正文元数据派生；若需持久化独立代表图，使用一个可空 JSONB 字段并新增在线安全迁移，不修改历史迁移、不在迁移里回填。
- 为所有公开新闻准备图片，不只为新入选精选准备；改图走 presentation/detail 变化通知与缓存失效，不改变原发布时间、评分、语义 revision，不重新推送旧新闻。
- 页面请求不抓原网页、不搜索游戏、不调用模型。外部补图在 worker/明确执行的补图操作中完成，受采集安全阀与现有请求预算约束。

### 4.3 历史补图与审计

- 先在备份恢复的隔离环境盘点，建立逐条清单：公开 ID、候选来源、选中图片、下载/解码结果、相关性状态、失败原因。
- 补图命令默认 dry-run；实际执行必须显式指定写入，按批次和稳定游标推进，仅处理缺图或明确修复的图片，不覆盖已经人工确认的结果。
- 不改标题、正文、原时间、归组、收藏 ID；不触发模型、内容推送或全站重分析。
- 存量与增量共用同一选图逻辑。每批输出实际处理/成功/待补/失败数量；执行前后保留可复核结果，不把未经解码的 URL 当成功。
- 游戏恢复原价或暂时跌出热门榜时保留已记录最低价；把完整内部价格状态与公开“只显示折扣”视图分开，测试首次观察/再次持平/真正破低/原价后重打折。

## 5. 页面改造与静态发布

| 位置 | 要求 |
| --- | --- |
| 精选、全部动态、分类/平台/主题 | 每条新闻展示对应缩略图，保留标题、来源、筛选与合并报道行为 |
| 搜索、收藏、事件/热点、展开报道 | 首次渲染和客户端重绘都带图；旧收藏能按 ID 补到当前图片，不删除旧收藏 |
| 文章详情 | 摘要模式也有合规题图；有正文图时避免同一封面重复；中英文一致 |
| 日报/周报/月报 | 各新闻条目/引用展示对应图；报告头图不得冒充每条新闻已有图；撤回引用的图片一并撤下 |
| 免费领取与 Steam 折扣 | 每个游戏有封面，价格、地区、期限和商店链接仍清晰 |
| TGA 与编辑推荐 | 获奖者、每个提名、每个推荐都带自己的封面；榜单入口可取代表封面但不能代替条目图 |

图片指定宽高/比例，首屏合理优先，其余 lazy + async；沿用设计 token、`Picture` 与现有断点，不把一页所有原图预加载。

Pages 导出必须：

1. 删除“前 40 个”的静默截断，按本次快照实际引用收集并去重图片，包含 HTML、srcset、poster、JSON、延迟块、搜索/收藏和报告可视化数据。
2. 以稳定图片身份/内容管理资源，不能让每日变化的签名成为重复图片；保留必要的小图/大图，不拷贝无用全尺寸原图。
3. 导出到公开 `media/` 并重写所有消费位置；不得留下 localhost、内网、过期签名、私有站回源。游戏外链图也优先随快照保存，遵守图片使用许可。
4. 保留整体 800 MB 发布预算；超过预算要报告原因并保留上一版，不能悄悄隐藏后面的新闻图。图片缺失要有逐条报告，不以导出命令成功代替全量验收。
5. 保留缓存旧页面需要的旧版资源；撤回内容按现有公开范围规则处理，不能因“保留旧资源”把已撤回的引用重新暴露。

## 6. 上轮遗留项的处理边界

- **全平台免费领取**：本轮继续验证 Epic 之外的官方活动/可靠限免来源，结构化区分“免费领取永久保留”“免费周末试玩”“永久 F2P”“订阅/会员权益”，不能都混作喜加一。平台无活动要显示已核查范围/时间，不能伪造活动；来源/接口未核验的不标“全平台已覆盖”。
- **Steam 真正历史低价**：先修复本站历史状态丢失问题。完整历史需可验证的外部历史提供方与可能的 API key/许可；未取得前保持“跟踪期最低”，不抓受保护页面绕验证、不猜旧价、不承诺已经覆盖全 Steam。
- **TGA**：保持每年年度游戏获奖与提名的完整性并逐项配图。此前助手提到“所有奖项”不是已经确认的新需求，不擅自扩张成所有艺术/电竞/人物奖；如以后扩展，另列任务。
- 外部凭据和内容授权由用户决定，不在聊天索要明文密钥；阻塞项与本轮可独立交付的图片工程分别报告。

## 7. 执行顺序与文件范围

- [x] 阅读现有实现与线上只读基线，补齐计划。
- [x] P1：普通新闻图片契约/读取/候选选择（tests/news-images.standalone 4/4、article-cover-card 14/14、content-images 8/8；摘要模式与撤回边界有测试）。
- [x] P2：游戏身份与官方封面（industry/game-images.json 92/92 下载解码核验；/api/site/rankings 经 publication 读取层；game-entry-images 8/8）。
- [x] P3：增量准备与历史补图（发布时为普通公开新闻排队媒体准备；补图默认只读清单、--apply 受采集开关；Steam 历史与公开折扣视图分离 tests/offers 7/7）。
- [x] P4：页面与客户端重绘覆盖（Web 92/92）；Pages 去除 40 张截断（快照实收 753 个媒体文件、19.2MB）。
- [x] P5：隔离真实快照验证完成——生产快照恢复回填 491/506；导出 450 页收集 1518 张图、13 张如实报告未存（9 个来源头像 403、Minecraft 封面超时）；快照审计 0 悬空引用、0 私网/过期签名引用；浏览器桌面＋390×844 手机全页 0 坏图、0 横向溢出，静态搜索/收藏卡带图。
- [x] P6：更新 README/部署说明/北京时间更新日志；提交推送，CI 通过后备份验证、部署、Pages 发布和线上核对。（README 无需改动；部署说明见 docs/deploy.md 2026-11-17 条目与 deploy/pages/README；提交 `1d32f39`、`7798c80`，CI 均 success）

优先修改的现有文件：

- `packages/contracts/src/site.ts`；`publication/{items,detail,stories,hot,reports,offers}.ts`；`content/{cover,extract}.ts`、`sources/{collect,rss}.ts`；`media/{prepare,imgproxy,images}.ts`、`jobs/{notify,offers}.ts`。
- `industry/rankings.ts`、`industry/offers.ts`；`apps/api/src/routes/site.ts`。
- `apps/web/app/features/feed/`、`features/item/`、搜索/收藏/事件/报告相关组件，`routes/{freebies,rankings,ranking,topics}.tsx`，`components/ui/Picture.tsx`（仅必要改动）。
- `scripts/export-pages.ts`、`deploy/pages/static.js`、相应 renderer/entry 和确有变化的生成 bundle；新游戏身份数据、补图/审计脚本按需新增，新增文件名属于提案而不是声称已经存在。
- 复现测试并入 `tests/article-cover*.test.ts`、`tests/media-performance.test.ts`、`tests/publication.test.ts`、`tests/report-outlets.test.ts` 与现有 Web 测试；只有独立新增功能才建独立测试。

不修改规则文件、无关依赖/锁文件、`.env`、密钥和 `IDEA.md`。若确需新模块的工作区注册，先说明范围，不能借机升级依赖。

## 8. 验收：有图、图对、可加载、可持续

1. **全量审计**：输出本轮实际公开新闻/结构化游戏的 ID 清单与总数，逐条检查图片归属；占位和无图单独计数。全部配图完成必须真实未解决项为 0，否则如实报告缺口。
2. **图片可用**：图片请求成功且能解码，正文 HTML/登录页/1×1 像素不能算图；失效或错误 URL 有可见异常与补图记录。
3. **来源正确**：硬件新闻不配电竞赛事图，游戏续作不借前作图，TGA 同游戏跨年可复用但每项可独立识别。
4. **不回退**：旧 category/section/platform、筛选清除、分页、合并报道、已读、收藏、无 q 搜索、X 图/视频、图片放大都仍可用。
5. **状态正确**：补图不改原文时间、评分、语义版本，不花模型费用、不推旧文章；撤回与全文许可仍生效；Steam 历史不因原价/出榜而丢失。
6. **动态与静态一致**：真实导出快照含超过 40 个不同图片；首屏、后续分页/懒加载、搜索、收藏、每年提名、每份编辑推荐、报告引用都检查；没有私有回源和签名过期依赖。
7. **浏览器**：桌面与 390×844 手机验证图片加载、比例/裁剪、标题可读性与无横向溢出；检查图片实际 `naturalWidth`，不是只有 img 标签。
8. **工程检查**：Node 24 上运行 typecheck、Web build + Web tests、standalone、隔离 PostgreSQL 完整后端测试、迁移安全检查、`git diff --check`；保存真实结果，不用管道末端成功掩盖测试失败。
9. **发布**：源码 CI、运行容器 SHA/健康、输出仓库文件、Pages 实际页面、发布定时器都核对；保留镜像/数据回滚点，生产禁止 `docker compose down -v`。

## 9. 阶段交接

### 执行记录（2026-11-17）

- 真实生产快照（506 篇公开新闻）隔离回填：491 篇取得解码可用的代表图，15 篇如实保留无图（11 篇页面无候选、4 篇候选图无法解码），0 篇失败；补图不改标题、正文、时间、revision，不推送旧文。
- 喜加一真实刷新：免费 2 款全部带图；Steam 折扣 8 款全部带图（Steam 采集价按当日中国区实时重读）。
- Linux Node 24 权威后端套件 1188 通过 / 0 失败 / 1 跳过；Web 测试 88/88；typecheck、迁移安全检查通过。
- 榜单 92 张官方图片在部署服务器逐张下载并解码核验（Windows 本机抽验 3 张超时为本地网络所致，服务器上全部通过）。
- 生产上线与回填（2026-11-17）：`1d32f39` 健康检查、迁移 `0127`/`0128`、镜像 SHA 与候选一致；备份与恢复验证先行。生产回填 518 篇公开新闻：503 篇取得代表图，15 篇如实保留无图（与隔离结果同一批：Steam 客户端更新/SteamOS 公告/POE 开发者日志等无候选或不可解码），0 失败；不改标题、正文、时间、revision。Steam 价格快照用新代码一次性补刷：58/58 带官方封面，免费 2/2 带图。
- Pages（2026-11-17）：导出 463 页、1528 张图（13 张如实未存：9 个来源头像 403、Minecraft 封面超时/502）；`gamehot-pages.service` 超时 5→15 分钟（`7798c80`，CI success），恢复定时器后两次发布推送 `ed929db`、`fd194e9`。线上核对（可见标签页浏览器）：动态站与公开 Pages 的热点榜、喜加一（Epic+Steam）、TGA 榜单 0 破图，公开站 Steam 8/8 封面实际加载。

用户已明确授权本轮执行。后续只按以上任务推进；外部授权缺失、无法取得的真实图片或历史价格单独列出，不把计划完成或脚本退出 0 当作交付完成。

## 10. 第二轮：多平台限免与全网史低（2026-11-17 起）

用户确认执行两项；TGA 全奖项扩展本轮不做（用户明确搁置）；不申请 ITAD key。

### 范围与边界（均已实测数据源）

1. **Steam 全网史低（CheapShark，免 key）**：`/api/1.0/games?steamAppID=` 精确映射（实测 TWWH3→1142710 与本站一致）；`/games?id=` 返回 `cheapestPriceEver{price:"7.75", date:unix秒}`。逐 appid 查询后写入 `usdAllTimeLow`（美元分+日期）；公开页与“本站跟踪最低（CNY）”并列展示，不换算、不合并；未命中为 null、查询异常保留原值。新任务 `offers.all-time-lows`（每日 09:40）。
2. **多平台限免**：
   - Steam 限免：官方搜索 `maxprice=free&specials=1`（实测可用）+ appdetails `is_free_license` 判定限时保留，`is_free` 排除 F2P；无公开截止时间，如实留空。
   - 其他平台：GamerPower 聚合 API（免 key，实测可用），仅收未被官方源覆盖的平台（GOG/主机/手机/itch），排除 pc/steam/epic 重复与 Loot/非 Active；标注“社区聚合”来源。
   - 类型 kind：keep（限时保留）/f2p（永久免费）/trial（限时试玩）/perk（会员权益）；旧快照无 kind 读作 keep。
   - Epic 由 `offers.free` 管理并在 `refreshMoreFreeOffers`（`offers.free-more`，每 3 小时）中保留；两类条目合并排序：进行中在前按截止时间。
3. GOG 官方接口、ITAD 全历史不做；GOG 活动经聚合来源覆盖。

### 验收

- 快照/DTO：steam 条目可选 `usdAllTimeLow`；free 条目可选 `kind`/`sourceNote`；旧快照兼容。
- 页面：Steam 表新增“全网最低（USD）”；免费卡类型徽章+来源标注；页脚写清两套口径与来源清单；手机无溢出。
- 测试并入 `tests/offers.standalone.test.ts` 与 `apps/web/tests/game-entry-images.test.ts`；全量套件、CI、部署、Pages 发布与线上核对。

---

# 附录：第一轮分类与导航设计（历史归档，不是待执行清单）

以下为 2026-11-16 的原始设计，主体已经在 `a9400a8` 前上线。保留用于追溯；与本轮计划冲突时以上文为准。尤其“当前价等于最低即新低”、待执行状态、仅 Epic 的范围和静态媒体限制都不能照旧实现。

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
- 手机端四组平台都在首屏可见，筛选面板里也有平台入口，不再只藏在筛选按钮后。

### 3.4 喜加一

新页面 `/freebies`，两栏：

**A. 免费领取（所有平台，Epic 优先）**

- 数据源（公开、无需密钥）：
  - Epic：`store-site-backend-static.ak.epicgames.com/freeGamesPromotions`（商店免费游戏页读的公开列表），读取当前和即将开始的促销窗口、原价、结束时间、商店链接。网页版 GraphQL 会被 Cloudflare 拦，不用它。
  - Steam / GOG：现有 Free To Keep 信源继续产生文章，但本期不把文章合并进领取列表；页面注明“Steam、GOG 的限免以站内资讯为准”。
- 字段：商店、游戏名、原价、现价（0）、开始/结束时间（北京时间）、领取链接。
- 排序：进行中在前（按结束时间），即将开始在后；过期不展示。
- 每条注明“领取条件、地区、期限以商店为准”。

**B. Steam 史低**

- 跟踪对象：Steam 最热玩榜前 100（`ISteamChartsService/GetMostPlayedGames`），去重后逐个读取价格。
- 每日一次用 `store.steampowered.com/api/appdetails` 读取 `price_overview`（`cc=cn`），写入价格快照。
- “史低”定义：**本站开始跟踪以来的最低到手价**；页面明确写“跟踪始于 {日期}，越早收录越完整”，不声称覆盖上线前历史。
- 展示：当前折扣降幅、现价、跟踪最低价及日期；降幅排序；`当前价 ≤ 跟踪最低价` 标“跟踪期新低”。
- 可选后续增强（本期不做）：配置 ITAD API key 后补全上线前真实史低。

**数据落地**

- 快照 JSON 写在 `AIHOT_DATA_DIR/offers.json`（worker 与 api 共享数据卷），原子替换（临时文件 + rename）。
- 定时任务：免费领取每 3 小时、Steam 价格每日 09:10（北京时间）；遵循 `COLLECT_ENABLED`，关闭时跳过。
- 页面只读快照，不发外部请求、不调用模型；快照缺失时显示“正在建立数据”，不报错。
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
- `publication/offers.ts`：读快照、校验结构、返回 `OffersResponse`。
- `packages/backend/src/jobs/offers.ts`：两个定时任务（免费、价格），进程启动时注册；无付费回执。
- `apps/api/src/routes/site.ts`：`GET /api/site/offers`；静态文件仍走 `sendFile`。

### 4.3 前端

- `Filters.tsx`：一级标签替代分类选项；`DiscoveryLinks` → `PlatformLinks`（四组两级）；`ActiveFilters` 支持取消 section/platform；手机搜索保留 section/platform。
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
