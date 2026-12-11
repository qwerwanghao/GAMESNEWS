# GAMESNEWS 免费领取来源收敛与 Steam 史低覆盖修正（历史阶段归档）

- 日期：2026-11-18（北京时间）；2026-11-25 归档同步现行口径。
- 状态：**历史实施文档（已归档）。** 后续 `dc438b9` 已将 `/freebies/steam` 收敛为「按国区热销顺序最多 100 款、每页 20 款、最多 5 页」（不再是下文中所述的 1,000 款 / 10 页）；独立 20 大类型 `/rankings` 与 10 套 `/picks` 已上线；2026-11-25 完成 Steam 官方限时 `-100%` 永久入库只读实测并作为第二个官方来源接入 `/freebies`。
- 基线：`de51b5b`（历史文档基线）。上一轮 FreeToGame 删除和高清图修复已部署，不再重复列为待做。
- 现行范围说明：`/freebies` 展示 Epic 周免 + Steam `-100%` 永久入库（含 `freeSources` 独立状态）+ GamerPower 外链；`/freebies/steam` 展示国区热销顺序前 100 款正在史低（5 页 × 20 款）+ 热门游戏价格跟踪（默认折叠）。下文第 5 节与执行记录中的“1,000 款 / 10 页”为 `595c2e6` 时的历史记录，仅作追溯留存。

## 0. 需求台账

用户明确要求：

1. **PS Plus 美服月度权益不符合这一页的“免费领取”要求**。这一页目前只有 Epic 有价值；其他没有价值的来源可以删掉。
2. **GamerPower 保留赠品入口**：用户认可其赠品管理，不要求本站完整搬运；可以只放 `https://www.gamerpower.com/giveaways` 外链，不再用本站筛出的 0 项误导为该网站没有赠品。
3. **确认 Steam 史低是否只有这几个游戏**，并把覆盖范围修正到合理程度。
4. **先写 `plan.md`，先不要动手**的阶段门禁保留；本次核验不等于已实现或已发布。

本轮要交付的判断标准：

- “免费领取”只收**官方商店/平台、当前可领取、能保留到账号的限时免费游戏**。
- 不收会员权益、限时试玩、长期 F2P 目录、第三方聚合、需要额外购买或没有官方活动依据的条目。
- “Steam 史低”必须是**同一 Steam App、中国区、人民币、Steam 商店自身历史最低价**；不能用跨店最低、美元价或换汇结果冒充。
- 没有可靠来源时如实显示“没有已核实活动/史低”，不用聚合站或猜测填满页面。

## 1. 已核实的现状

### 最新只读复核（2026-11-18 08:23，北京时间）

- 正式 `/api/site/offers` 为 Epic 2 项、PS Plus 3 项、GamerPower 本站收录 0 项；FreeToGame 已不在正式数据和页面中，上一轮生产确实删除了 354 条及来源状态。
- GamerPower 实际网页明确显示 **103 个赠品**，公开 API 同次返回 103 条：Game 14、DLC 81、Early Access 7、Other 1。本站采集器先排除 PC/Steam/Epic/DRM-Free 等条目，又只接收 Beta 或 Prime 权益，所以 0 是本站规则筛出的结果，不是其网站空或没有价值。原文抓取工具的 private-address 拦截不证明网站私有，实际浏览器可正常访问；没有关闭网络安全检查。
- 正式 Steam 快照跟踪 58 款有价热门游戏，公开折扣 9 条，其中只有 **5 条等于已存 Steam 国区历史最低记录**，另 4 条不是记录史低。当前标题容易让读者把热门折扣子集误解成全站史低。
- Steam 官方中国区折扣搜索首轮返回 11,012 条，随后复核为 11,011 条，说明列表会变化；两者都包含 DLC/捆绑包等，不能当成史低游戏总数。
- 最新只抽取官方首屏 100 行，去重得到 98 个 App，精确映射 98 个 ITAD ID；69 个候选当前搜索价不高于提供方 Steam 国区记录。**69 不是已全量核验的游戏数**：其中只进一步核对了 8 个，均通过官方 game 类型、AppID、CNY 当前价、ITAD 商店低价与日期核对。
- 执行阶段又用同一套官方搜索分页扫描完 `category1=998&specials=1` 的全部 69 页：`total_count` 6,815，实际解析 6,672 个唯一游戏；ITAD 精确映射 6,672 个，6,288 个有 Steam 国区低记录；**3,689 个当前价不高于 Steam 商店低**。这是本轮页面上限 1,000 条前的全量候选数，不是已经逐条展示的数量。
- 已证明站内有遗漏的真实样本包括《天国：拯救2》（App 1771300，CNY 75.24）、《转运军团 - Slotbound》（App 4459590，CNY 37.80）、Melvor Idle 2（App 3218350，CNY 52.20）。它们的官方当前价格与提供方 Steam 国区史低记录相等，却不在目前 9 行中。这里是抽样证据，不宣称全站枚举完成。
- ITAD `/deals/v2` 无类型过滤的首 200 条里多数为 DLC/包，23 个达到店内低价的记录也不能称 23 个游戏；实现时必须排除这些污染，不能只数 flag 或金额。

以下 1.1—1.3 是此前计划形成时的历史基线；与最新复核冲突的状态以本节为准。

### 1.1 公开页面（GitHub Pages 快照，2026-11-18 00:10 更新）

`/freebies/` 当前显示：

| 来源 | 页面状态 | 条目数 |
| --- | --- | --- |
| Epic Games Store | 已收录 2 项 | 2 |
| FreeToGame | 已收录 354 项 | 354（长期免费/F2P 目录） |
| PlayStation Plus（美服月度权益） | 已收录 3 项 | 3 |
| GamerPower（社区聚合） | 核查成功，暂无符合条件的条目 | 0 |

`/freebies/steam/` 当前只有 **9 行**：

- 全面战争：战锤3
- The Elder Scrolls V: Skyrim Special Edition
- Euro Truck Simulator 2
- 我带过的最差一届
- 《都市：天际线2》
- The Binding of Isaac: Rebirth
- Slay the Spire 2
- Bodycam
- 红色沙漠：增强版

这 9 行不是“Steam 国区全部史低”，而是“Steam 最热玩前 100 名中有折扣、且被本站跟踪到的游戏”。

### 1.2 代码事实

- `packages/backend/src/jobs/offers.ts`
  - Epic 采集：`collectEpicFreeOffers()`，正常。
  - GamerPower 采集：`collectGamerPower()`，只保留 `Beta`（试玩）和 Prime 权益，当前真实结果为 0；属于社区聚合，不能证明永久领取。
  - PS Plus 采集：`collectPlayStationPlus()`，把美服月度会员权益当作活动，当前 3 项；它是订阅权益，不是无条件免费领取。
  - FreeToGame 采集已删除；`scripts/remove-freetogame.ts` 上一轮已在生产执行并验收，354 条已清理。
- `packages/backend/src/publication/offers.ts`
  - `normalizeSnapshot()` 仍有 FreeToGame 退休清洗、`kind`/`sourceNote` 兼容和无时区日期的判断。
  - `loadOffers()` 按 `kind` 分组输出，公开页显示 `keep`、`trial`、`perk`、`f2p` 四类。
- `packages/contracts/src/site.ts`
  - `FreeOffer` 含 `kind`、`startsOn`、`endsOn`、`rawEndDate`、`sourceNote`、`condition`、`region` 和 `sourceId: epic | gamerpower | playstation-plus`。
  - `SteamPriceWatch` 只有当前价、本站跟踪最低和单条 ITAD 历史低；`OffersResponse.steam` 只输出有折扣的热门游戏。
- `apps/worker/src/schedules.ts`
  - `offers.free` 每 3 小时。
  - `offers.free-more` 每 3 小时（GamerPower + PS Plus）。
  - `offers.steam-prices` 每天 09:10。
- `industry/offers.ts`
  - 仍保留 `gamerPowerGiveaways`、`playStationPlusFeed` 两个端点。
- 静态导出 `scripts/export-pages.ts` 只收集 `offers.free` 和 `offers.steam` 的图片；新增 Steam 史低列表要一起改。

### 1.3 Steam 全站规模（2026-11-18 01:45 实测）

- Steam 中国区 `specials=1` 搜索返回 `total_count = 10,172` 个折扣条目（含 DLC、捆绑包、软件等，未逐项过滤类型）。
- 前 5,200 个条目中 `-100%` 为 **0**；第 53 页遇到 Steam HTTP 429，已停止。不能据此宣称“全站没有 100% 折扣”，只能说明本轮没有扫完。
- 结论：**当前页面 9 行是“前 100 热玩 × 有折扣”的交集，不是全站史低，也不是全站折扣。** 用户看到的数量少是数据范围造成的，不是页面漏渲染。

## 2. 目标状态

### 2.1 免费领取页

目标：只保留真正符合“喜加一”的来源。

- **Epic Games Store**：保留。官方商店公开接口，当前 2 项，有开始/结束时间和原价。
- **PS Plus**：删除。会员订阅权益，不是免费领取。
- **GamerPower**：撤掉本站自动采集、来源状态和条目搬运，但**保留独立赠品入口**，直达 `https://www.gamerpower.com/giveaways`。标注“第三方赠品汇总，活动条件以原站为准”，不显示本站收录数、核查成功/失败或最后成功时间，也不暗示已逐项核验。
- **FreeToGame**：保持已删除，不恢复采集或目录；存量已在上一轮清理。
- **其他平台**：按第 3 节准入表逐个核验。通过才加；不通过就不展示，不为了“看起来覆盖多”加入低价值或未授权来源。

页面不再按 `keep / trial / perk / f2p` 分组，只显示当前可领取、即将开始和已结束前的 Epic 活动；空状态明确写“当前没有已核实的免费领取活动”。

“更多赠品”入口区与本站当前可领取卡片分开，即使当前活动为空仍可访问 GamerPower；电脑和手机、动态站和 Pages 都保留该入口。它是推荐外链，不是一个被判定为空的数据源。

### 2.2 Steam 史低页

目标：把“折扣列表”改成“正在史低 + 热门跟踪”两段。

1. **正在史低**
   - 数据来自 ITAD 正式 API 的 Steam 商店历史最低记录。
   - 条件：同一 Steam App、`shop = Steam (61)`、`country = CN`、`currency = CNY`，当前价 **小于或等于** 该商店历史最低价。
   - 必须带低价发生日期和 ITAD 原始页面；没有可信日期的不发布。
   - 按折扣幅度、现价排序；数量超过一页时分页。
2. **热门游戏跟踪**
   - 保留现有“Steam 最热玩前 100”观察和本站跟踪最低，用于展示“当前折扣 vs 历史低”的对照。
   - 本站跟踪最低仍只代表本站开始跟踪以来的记录，不冒充全历史。

本轮**不做**“全部 10,172 个折扣”的浏览页。全站折扣需要独立的存储、分页、筛选和 Pages 预算，放到下一轮；本轮先把“史低”定义修正，并把所有已核实的当前史低列出来。

## 3. 来源准入与决策表

准入条件（全部满足才实现）：

1. 官方平台/商店页面，不是聚合站或内容农场。
2. 当前有可领取的免费游戏，能确认是**限时免费入库/永久保留**，不是会员权益、试玩、F2P 目录或 DLC。
3. 能确认地区、截止时间；不能确认的保留未知，不编造。
4. 采集方式不绕过登录、验证码、WAF 或付费墙；来源条款允许本站自动访问和展示图片。
5. 有当前真实样本，能从列表页走到领取页并核对标题、版本、价格和期限。

| 来源 | 类型 | 本轮结论 | 依据 / 待办 |
| --- | --- | --- | --- |
| Epic Games Store | 官方周免，免费入库 | **保留** | 当前 2 项；公开接口稳定 |
| PlayStation Plus 美服 | 会员月度权益 | **删除** | 需有效订阅，非无条件赠送 |
| GamerPower | 第三方赠品汇总 | **保留外链，移除本站采集** | 当前网页/API 103 项；本站筛选后的 0 不代表原站没有赠品。用户明确接受只提供入口 |
| FreeToGame | 长期 F2P 目录 | **保持已删除** | 上一轮生产 354 条和来源状态已清理 |
| Steam 100% off | 官方不定期 | **已核验并接入** | 2026-11-25 只读实测：国区 `search/results?...&cc=cn&category1=998&specials=1&maxprice=free` 返回 `total_count=0`、`IStoreQueryService`（`only_free_items+min_discount_percent=1`）返回 `0`、`freetokeep.gg/feed/steam.xml` 为空，证实当日无进行中活动；接入「搜索发现 + `IStoreBrowseService/GetItems/v1` 二次核验」作为第二个官方来源，仅收原价 > 0、现价 = 0、CNY、非 F2P/试玩且带明确未来截止时间的本体游戏 |
| GOG | 官方不定期赠送 | **核验后再定** | 无文档化赠送接口；首页/目录未发现可确认的当前赠送，需事件级核验和条款确认 |
| Amazon Prime Gaming | 会员权益 | **排除** | 与 PS Plus 同类，需订阅；如要做，另开“会员权益”栏目 |
| Xbox Free Play Days | 限时试玩 | **排除** | 不是永久入库 |
| PlayStation 会免 | 会员权益 | **排除** | 同上 |
| IndieGala Freebies | 第三方商店 | **排除** | 既有核验记录显示其条款限制抓取/再发布，且无法自动确认永久权益 |
| Fanatical / Ubisoft | 官方不定期 | **核验后再定** | 当前没有可复现的官方活动接口或领取样本 |
| 移动端 / Switch | 无稳定官方限免 | **排除** | 没有可核验的定期或不定期免费入库来源 |

**结论**：本站活动卡片先收敛到 Epic，另保留 GamerPower 赠品入口；Steam/GOG/Fanatical/Ubisoft 只在 P0 核验通过后作为增量来源实现。核验不通过就保持 Epic 活动卡片 + GamerPower 外链，并写明“其他平台不定期，未核实的活动不展示”，不把缺少稳定接口说成该平台从不赠送游戏。

## 4. 数据与后端改动

### 4.1 免费领取契约收敛

`packages/contracts/src/site.ts`：

- `FreeOffer` 去掉不再使用的字段：
  - `kind`、`startsOn`、`endsOn`、`rawEndDate`
  - `sourceNote`、`condition`、`region`
  - `sourceId` 收敛为当前实际来源（本轮 `"epic"`；新增来源时再加）
- 保留：`store`、`storeName`、`title`、`url`、`originalPrice`、`currency`、`startsAt`、`endsAt`、`image`。
- `OffersResponse.freeSources` 保留，但本轮只有 Epic 一项；失败时仍显示“更新失败，保留仍有效的旧记录”。
- `isCurrentFreeOffer()` 只按 ISO 时间判断，不再处理无时区日期。

这样删除的不只是 UI 分组，还包括 PS Plus/GamerPower 专用的日期、来源备注、地区、条件字段和测试。

### 4.2 快照清洗

- 用统一的 `withoutRetiredFreeSources(snapshot)` 代替 `withoutFreeToGame()`：
  - 删除 `sourceId ∈ { freetogame, gamerpower, playstation-plus }` 的活动。
  - 删除对应的 `freeSources` 状态。
  - 兼容旧快照里没有 `sourceId`、但能由 `sourceNote`/`kind` 识别的退休条目。
- 保留 `epic`、`steam`、`steamHistory`、`priceSince`、`pricesFetchedAt`，不改任何 Steam 当前价或历史价。
- `loadOffers()` 不再按 `kind` 分组；所有 `free` 条目按开始/结束时间排序。

### 4.3 一次性生产清理

把 `scripts/remove-freetogame.ts` 替换为 `scripts/retire-offer-sources.ts`：

- 默认 dry-run；只有 `--apply` 才写入。
- 在 `settings.offers.snapshot` 的同一个事务里读取、过滤、写回。
- 输出：`found`、`removedOffers`、`removedSources`、`remainingOffers`、`remainingSources`，以及按来源分的删除数。
- `--apply` 后在同一事务内读回，确认退休来源为 0，Epic 和 Steam 数据仍在。
- 幂等：第二次 dry-run 应报告目标条目和来源状态均为 0。

最新预期生产基线：删除 PS Plus 3 项、GamerPower 0 项及二者的来源状态；FreeToGame 已为 0，不重复记删除 354。剩余 Epic 2 项。实际执行前重读当前快照，所有 Steam 当前价格、历史价、跟踪最低及日期逐项保留；不把会变化的历史盘点数硬编码成永久断言。GamerPower 外链由站点配置提供，不写入免费活动快照或伪造来源状态。

执行顺序：

1. 备份 PostgreSQL、数据卷、`settings.offers.snapshot`、当前镜像和静态输出。
2. 部署新代码后，先 dry-run，逐项核对删除数和保留数。
3. `--apply` 后在事务内读回。
4. 再次 dry-run，目标来源必须为 0。
5. 触发一次 Epic 免费刷新和 Steam 价格刷新，确认新快照结构正常。

## 5. Steam 史低展开方案

### 5.1 数据源选择

优先使用现有 ITAD 正式 API，不新增供应商：

- Steam 官方中国区折扣搜索 `category1=998&specials=1`：当前在售游戏折扣、现价、原价和官方列表胶囊图；一页 100 条，逐页限速读取。
- `POST /lookup/id/shop/61/v1`：AppID → ITAD Game ID 的精确映射，禁止按标题猜；每批最多 200 个。
- `POST /games/storelow/v2?country=CN&shops=61`：按 Steam 商店查历史最低价，单次最多 200 个 ITAD Game ID。这是“Steam 国区史低”的唯一历史依据。
- `GET /games/info/v2?id=...`：仅用于现有热门跟踪任务核对 AppID 和原始 Steam 链接；本轮的“正在史低”用 `/lookup` 的精确映射和 ITAD Game ID 页面，不按标题搜索。

不使用：

- `/deals/v2` 作为本轮主数据源：它的首 200 条多数是 DLC/包，`deal.url` 是 `itad.link` 跳转而不是 Steam App 页面，不能低成本稳定取得 AppID；已实测，不作为实现依据。
- `/games/overview/v2` 的 `historyLow`：跨全部商店，不能冒充 Steam 史低。
- 任何美元价、换汇价、跨店最低价。
- `flag` 单独作为结论：只有 `price.amountInt <= storeLow.amountInt` 才进入“正在史低”。

### 5.2 采集流程

1. 逐页读取 Steam 中国区游戏折扣搜索（`category1=998&specials=1`，每页 100 条），限速 1.5 秒/页，遇到 429 读取 `Retry-After` 后有限重试。
2. 只保留：
   - 有 AppID、标题、官方列表图和 `¥` 价格文本的行；
   - 现价 > 0、原价 > 现价、折扣 1–100%；
   - 按 AppID 去重。
3. 对全部 AppID 调用 ITAD `/lookup/id/shop/61/v1` 做精确映射，每批 200 个。
4. 对映射到的 ITAD ID 调用 `/games/storelow/v2?country=CN&shops=61`，每批 200 个；只接受 `shop.id=61`、`currency=CNY`、`amountInt` 与 `amount` 一致且有可信 `timestamp` 的记录。
5. 只保留当前价 ≤ 该 Steam 商店历史低（`finalPrice <= amountInt`）的游戏；按折扣降序、现价升序排序。
6. 保留官方 Steam 列表胶囊图；不按猜测拼 CDN 地址，不为了封面逐条调用全站 appdetails。
7. 全量候选数写入 `steamLowTotal`；公开列表按排序截取前 1,000 款写入 `steamLows`，避免快照和 Pages 无界增长。
8. 单批 ITAD 响应畸形、Steam 页面为空或全部无有效低价时抛错；整体失败保留上一份已验证的 `steamLows`，任务报告失败。

### 5.3 速率与合规

- ITAD 文档：已验证邮箱默认 5 分钟 1000 次请求；遇到 429 读取 `Retry-After`，不绕过。
- 每天一次，按 200/page 顺序执行；不并发打满。
- Steam 搜索/详情遇到 429 时退避；本轮实测已遇到 429，采集器必须有重试上限，不能无限重扫。
- **合规门禁**：ITAD 条款含“不得用于竞争性应用”的限制。扩展到全站当前史低前，需复核该功能是否仍属于“新闻站的附属 Steam 价格观察”；若不能确认，降级为“热门游戏/有限观察名单”的史低，不发布全站当前史低，并在页面写明覆盖范围。不能把注册应用或现有小范围使用当成全站再发布许可。

### 5.4 数据量与页面

先在 P0 用真实 key 测出：

- Steam 当前折扣总数 6,815（`category1=998&specials=1`）；
- 解析并精确映射 6,672 个游戏；
- `price <= storeLow` 的“正在史低”数 **3,689**；
- 6,288 个游戏有 Steam 国区商店低记录；
- 本轮实现直接使用 Steam 搜索的 AppID 和 ITAD `/lookup`，不再依赖 `deals/v2` 的跳转 URL。

页面策略（已实现）：

- 公开列表按折扣、现价排序截取前 1,000 款，`steamLowTotal` 保留 3,689 的全量数。
- 动态页 `?page=N`，每页 100 款；静态 Pages 导出前 10 页（1,000 条），与动态分页一致。
- 每条显示：官方列表胶囊图、游戏名、折扣、现价、ITAD 史低、低价发生日期、ITAD 原始链接。
- 无数据时显示“当前没有已核实的 Steam 国区史低”，不显示空表。
- “热门游戏跟踪”保留现有 9 行逻辑；数据不足时说明“只跟踪最热玩前 100”。

## 6. 文件清单

修改：

- `packages/contracts/src/site.ts`：`FreeOffer` 收敛；新增 `SteamHistoricalLowDeal`、`OffersResponse.steamLows` 和 `steamLowTotal`。
- `packages/backend/src/jobs/offers.ts`：删除 GamerPower、PS Plus；新增 Steam 搜索 + ITAD 映射/商店低采集；保留 Epic 和 Steam 热门跟踪。
- `packages/backend/src/publication/offers.ts`：统一退休来源清洗；公开 `steamLows`、`steamLowTotal`、`lowsFetchedAt`；简化 `FreeOffer` 投影。
- `industry/offers.ts`：删除 GamerPower/PS Plus 端点；保留 Epic、Steam、ITAD 和 Steam 搜索配置。
- `site/site.ts`：新增读者可见的 `moreFreeGames` 外链配置（GamerPower 赠品入口）。
- `apps/worker/src/schedules.ts`：删除 `offers.free-more`；新增每日 `offers.steam-lows`。
- `apps/web/app/routes/freebies.tsx`：删除 `kind` 分组、PS Plus 和 GamerPower 收录状态；保留独立 GamerPower 外链卡，新增“正在史低”。
- `apps/web/tests/game-entry-images.test.ts`：把 PS Plus 图片 fixture 换成 Epic/通用免费活动，保留图片加载断言。
- `tests/offers.test.ts`：删除 PS Plus/GamerPower/FreeToGame 专用测试；新增退休来源清洗、Steam 史低、分页和空状态测试。
- `scripts/remove-freetogame.ts` → `scripts/retire-offer-sources.ts`。
- `scripts/export-pages.ts`：收集 `steamLows` 图片；如分页，增加 `freebies/steam/page/N/` 路由。
- `deploy/pages/static.js`：如分页，补链接重写和筛选上下文。
- `README.md`、`docs/deploy.md`、`site/changelog.json`：移除旧来源描述，新增本轮说明。

不修改：

- 新闻采集、分类、归组、模型、排行榜、收藏、搜索。
- 依赖和锁文件。
- `.env`、密钥、`IDEA.md`。
- 已经发布的数据库迁移。

## 7. 执行顺序与门禁

### P0：只读测量（不改代码）

- [x] 已用生产同等 ITAD key 实测 Steam 搜索分页、`/lookup/id/shop/61/v1`、`/games/storelow/v2`：6,672 个游戏精确映射，6,288 个有 Steam 国区低，3,689 个当前价不高于商店低；抽样 App 的 AppID、标题、CNY、金额和低价日期均核对。
- [x] 已确认 `/deals/v2` 的 `deal.url` 是 `itad.link` 跳转，且首 200 条多为 DLC/包；不作为本轮主数据源。
- [x] Steam 搜索 `category1=998&specials=1` 可稳定分页；执行时已遇到 429，采集器按 `Retry-After` 限速重试。
- [x] GamerPower/PS Plus 的自动采集结论已确认：只保留外链/删除；未把聚合站 0 项当作原站没有赠品。

**门禁**：ITAD 仍按 Steam 商店低（shop 61、CNY）执行；未使用跨店 `historyLow`、美元价或换汇。`/deals/v2` 不作为实现依据已记录。

### P1：删除退休来源

- [x] 代码、端点、定时任务、契约字段、测试和文档已删除/收敛；`remove-freetogame.ts` 已由 `retire-offer-sources.ts` 取代。
- [x] 生产快照清理：部署后 dry-run、apply、读回、再 dry-run（2026-11-18：删除 PS Plus 3 项、GamerPower 0 项及 2 条来源状态；剩余 Epic 2 项、1 条来源状态；Steam 58 条与 61 条历史未变；再 dry-run 为 0）。
- [x] 部署文档已改为统一清理脚本；历史 FreeToGame 记录保留并标注脚本已被取代。

### P2：Epic-only 页面

- [x] 免费领取页只显示 Epic 当前/即将开始的活动。
- [x] 独立“更多赠品”入口保留 GamerPower，不展示本地收录数或核查状态；空活动时也能访问。
- [x] 删除 `keep/trial/perk/f2p` 分组、来源备注、条件、地区、原文日期等 UI。
- [x] 空状态和页面说明改为只展示已核实的 Epic 官方限免；其他平台未核实的不展示。

### P3：Steam 史低

- [x] 实现 `steamLows` 采集、快照、公开读取和页面；全量 3,689、展示前 1,000 条。
- [x] 保留热门跟踪表。
- [x] 动态页每页 100 条；静态导出前 10 页，与动态分页一致。
- [x] 更新 Pages 导出的图片收集、分页路由和链接。

### P4：验证与发布

- [x] 更新 README、`docs/deploy.md`、`site/changelog.json`。
- [x] 完整检查、真实快照导出、桌面/手机浏览。
- [x] 部署、备份、读回、Pages 发布；保留回滚镜像和数据库备份。

### 执行结果（2026-11-18，北京时间）

- 类型检查 `npm run typecheck` 通过；完整后端 `npm test` 为 1,233 项、1,232 通过、1 跳过、0 失败；Web `npm run test:web` 100/100；独立测试 `npm run test:standalone` 295/295；smoke 全部通过。
- 真实采集：生产一次性运行 `refreshSteamStoreLows()` 在 `2026-11-18T02:02:39Z` 完成，`steamLowTotal = 3735`，保存展示 1,000 条；页面首条为 OVERPASS（¥3.85，ITAD Steam 国区史低 ¥3.85，95%）。
- 生产快照清理：dry-run/apply/再 dry-run 分别删除 3 项 PS Plus、0 项 GamerPower 和 2 条来源状态；剩余 2 项 Epic、1 条来源状态；Steam 58 条当前价和 61 条历史未变。
- 生产读回：`/api/health` release 为 `595c2e6`，`/api/site/offers` 为 free 2 / steam 9 / steamLows 1000 / steamLowTotal 3735；`/freebies` 不再出现 PlayStation 或 PS Plus，保留 GamerPower 外链；`/freebies/steam?page=2` 为 200。
- 静态导出测试快照：`freebies/steam/` 及 `page/2` 至 `page/10` 均生成，逐页 100 条当前史低，分页链接指向静态路径；第 1 页含 100 条当前史低 + 9 条热门跟踪，图片已落盘；免费页不含 PS Plus，GamerPower 外链保留。
- Pages 发布：`gamesnews-pages` 主分支为 `f63a6b6`，Pages build/deploy 成功；公开缓存绕过页显示“全站共 3735 款，展示降幅最大的 1000 款”，免费页不含 PlayStation/PS Plus，保留 GamerPower 外链；`freebies/steam/page/2/` 为 200。
- 发布后定时器 `gamesnews-pages.timer` 已恢复为每 30 分钟运行。
- 首次 GitHub Actions 运行在 “Browser test engines” 的 apt/Playwright 安装阶段撞到工作流 25 分钟上限被取消（不是测试失败）；重跑后同一 commit `595c2e6` 的 CI 已成功，Web、后端与 smoke 均通过。
- 部署：候选镜像从 commit `595c2e6` 构建，变更文件 SHA-256 与 Git archive 一致；回滚镜像 `gamesnews-app:rollback-pre-595c2e6...` 与数据库/数据卷备份已保留。Pages 发布与定时器恢复状态见最终回读。

## 8. 验收标准

### 8.1 免费领取

- `/api/site/offers` 只包含 Epic 的免费领取活动；不再输出退休来源或旧 `kind`。`/freebies/` 不出现 PS Plus、FreeToGame 或 GamerPower 的收录/核查状态，但必须保留指向 `https://www.gamerpower.com/giveaways` 的独立入口，说明第三方活动条件以原站为准。
- 生产快照以执行前 fresh baseline 为准，定向清理 PS Plus/GamerPower，保留 Epic 和所有 Steam 当前价、历史价、跟踪最低及日期；不把上一轮已删除的 354 条算作本轮清理成果。
- 第二次 dry-run 删除数为 0。
- 静态 Pages 不再出现旧的 354 条 F2P 和 3 条 PS Plus 卡片。
- 来源失败时仍显示最后成功时间和错误状态，不清空 Epic 有效记录。

### 8.2 Steam 史低

- “正在史低”每行都满足：同一 App、Shop 61、CNY、当前价 ≤ Steam 商店历史低、低价日期可核对。
- 没有美元、换汇、跨店最低、DLC/捆绑包混入。
- 全量候选中 3,689 个当前价不高于商店低；`steamLowTotal` 与采集结果一致；公开列表展示前 1,000 款并按 100 条/页分页，静态导出 10 页，不静默截断。
- 热门跟踪表仍能显示本站跟踪最低和“跟踪期新低”，恢复原价或跌出榜单不丢历史。
- 无数据时显示空状态，不显示空表或伪造记录。

### 8.3 工程与页面

- `npm run typecheck` 通过。
- `DATABASE_URL=postgres://127.0.0.1:5432/<name>_test npm test` 通过（库名以 `_test` 结尾）。
- `npm run build -w @gamesnews/web && npm run test:web` 通过。
- `node scripts/smoke.ts --base http://localhost:3000` 通过。
- 真实 Pages 快照在 1440 桌面和 390 手机：无坏图、无横向溢出、分页链接可用、搜索/收藏不回归。
- `git diff --check` 通过；提交前检查没有密钥、没有 `.env`、没有 `.data/`。

## 9. 风险与回退

| 风险 | 处理 |
| --- | --- |
| ITAD 条款对“全站史低”有竞争性用途限制 | P0 先复核；不能确认就降级为有限名单，页面写明覆盖范围 |
| ITAD 限流 / 429 | 每天一次、顺序请求、读取 `Retry-After`、保留上一份快照 |
| `deals/v2` 的 `storeLow` 与 `storelow/v2` 金额/日期不一致 | 以 `storelow/v2` 的 `shop=61`、CNY、`amountInt` 为准；不一致的行不发布 |
| Steam 429 / 页面结构变化 | 采集器限速、重试上限；失败保留旧数据并报告，不无限重扫 |
| 全站史低数量过大 | 分页 + 静态前 10 页；不把 1 万条塞进 settings 或单个静态页 |
| 生产清理删错数据 | 先备份数据库和数据卷；dry-run 逐项核对；只删退休来源，保留 Epic/Steam；读回验证 |
| 旧静态页面缓存 | 发布后直接访问公开 Pages 核对，不用本地导出代替 |

回退：

- 代码回退到 `be65b76` 的镜像标签。
- 生产快照从备份恢复；不执行 `docker compose down -v`。
- 静态输出保留上一版，失败时不要推送半成品。

## 10. 已确认的执行取舍

1. **免费领取页**：已按用户反馈收敛为 Epic 活动 + 独立 GamerPower 赠品入口；不把会员权益、试玩、F2P 目录混入。
2. **Steam 史低**：已定义为“当前价不高于 ITAD Steam 国区商店史低”的全部游戏；全量 3,689，公开前 1,000 款并分页；全部折扣浏览仍留到下一轮。
3. **数量上限**：公开列表 1,000 款、10 页；全量数 `steamLowTotal` 照实显示，不静默截断。
4. **会员权益**：PS Plus、Prime Gaming 这类订阅权益继续排除，不混进喜加一。

实现完成情况与剩余验收在 P1–P4 勾选项中维护；部署和线上读回未完成前不把本轮标记为已交付。

---

## 附：上一轮已上线记录（摘要，不作为本轮完成证据）

- `8a719c9`：接入多来源免费活动（Epic、PS Plus、GamerPower、FreeToGame）与 ITAD 国区历史价，Pages 发布 359 个活动。
- `04971ba`：移除美元跨店低价，保留国区跟踪价。
- `be65b76`：已上线移除 FreeToGame、统一图片比例与高清候选；生产定向清理 354 条及来源状态、升级 65 张图片，Pages 输出 `8ae7cb4` 已部署并浏览验收。部署证据补记于 `de51b5b` 的 `docs/deploy.md`。
- 本轮之前的详细验证记录保留在 Git 历史和 `docs/deploy.md`；本文件只描述下一轮要做的事，不把旧记录当成本轮已完成。
