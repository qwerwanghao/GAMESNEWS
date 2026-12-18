# 12 月 18 日可靠性变更验收与操作说明

本次只准备候选。第一轮修正仅用隔离服务，本文所有生产、信源网络和 GitHub 实测数据均来自首版核查，后续两轮均未重新访问。上线操作以文末专项部署流程为准。所有日期时间按北京时间。没有生产写入、补发、推送、定时器修改或发布。没有新增数据库迁移或付费调用。既有库需要单独处理历史拒绝和 Riot 抓取地址。

## 只读核对

在候选源码根目录运行。下面的查询只返回计数、状态、时间、信源标识和预演指纹，不调用告警发送逻辑，不输出请求、文章、账户或配置。主管可以重复执行。

```bash
readonly89() {
  docker exec -i -e 'PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=15000' gamesnews-db-1 psql -X -v ON_ERROR_STOP=1 -U gamesnews gamesnews "$@"
}
readonly89 <scripts/reliability-summary.sql
readonly89 <scripts/reconcile-1301.sql
```

### 审核与积压

12 月 18 日 13:06 查到 13 条 HTTP 400 拒绝，涉及 12 个当前版本。11 篇失败文章中，最终错误与预筛 4 条、结构 5 条、摘要 2 条相符。理解步骤还拒绝过两篇，其中一篇后来摘要失败，另一篇经转译进入公开精选。**已公开的 1 篇按主管既有复核结论保留，不自动处理**，本次脚本排除所有已有公开投影的条目。不能靠重试、换模型或转译消除拒绝。

同次统计中，超两小时等待 0，失败 11，待确认和进行中的回执均为 0。25 条 received 中 23 条对应这 11 篇的已成功步骤（7 预筛、14 评分、2 结构）。另有已分析文章的 1 条预筛及 1 条归组回执，尚未确认消费关系，保留待查。content.process 自 12 月 11 日 19:40 打开，已有事故会保留首次检测窗口，哪怕只剩一篇失败也会持续提醒。没有调低告警灵敏度或清空告警状态。上线后继续查 overdue、failed、最后发现时间、各源成功时间及连续失败数量。处置后只要还有真实积压就保留告警。

新逻辑仅对已确认的 GLM 路由 HTTP 400 结构化拒绝和敏感内容提示记录 block。失败证据仍在回执及尝试记录中，已成功的本轮步骤随判定一起闭合。并行任务仍要等到结算。预筛、结构与两次评分在发起前按当前文章版本和实际请求逻辑键核对，第一次评分与结构并行，第二次评分等结构结算。普通图片只有明确的图片输入错误能去图重试。审核拒绝会同时撤下详情页。结果未知、预算、限流和网络故障仍走原有机制。

### 信源

6 个目标的库中采集配置与变更前种子逐项相等。13:06 最近 72 小时的结果如下。持续失败继续使用既有调度退避，上限 360 分钟。免费 GET 在原期限内只为暂时错误再试一次，不重试普通 403。

| 信源 | 成功 / 失败 | 验证和处置 |
| --- | --- | --- |
| Droid Gamers | 0 / 11 | 原订阅实测 403，上次成功 12 月 14 日 16:00 |
| TechSpot | 0 / 13 | 原订阅实测 403，上次成功 12 月 15 日 09:14 |
| Pocket Tactics | 0 / 13 | 原订阅实测 403，上次成功 12 月 15 日 09:50 |
| Riot Games News | 0 / 12 | 连续 29 次失败，原 HTML 超 8 MiB，限长前缀没有新闻卡片 |
| 触乐 | 31 / 13 | 7 天内记录 27 次 502，未查到 504。实测 www.chuapp.com 30 条，重复输入仍 30 条，最新 12 月 17 日 19:47。13:06 连败 1 |
| 原神公告 | 61 / 5 | 7 天内 13 次 fetch failed，底层原因未证实。实测 ys.mihoyo.com 8 条，重复输入仍 8 条，最新 12 月 16 日 07:00，连败 0 |

三家 403 无已验证授权替代，保留原地址和失败状态。触乐和原神仍需观察。隔离 Docker 网络使用独立解析器，未读取生产代理或解析配置，无法证明出口完全相同。Riot 的 robots.txt 指明官方 sitemap.xml，实测 368 条英文新闻路径。站点地图约 793 KB，按 lastmod 排序去重后最多读 3 页，逐篇核对同源地址、canonical、标题和原始发布日期。详情每页约 3.4 MB，站点地图的修改时间不作发布时间。原始详情与新解析器离线回放均核到 12 月 8 日、11 月 10 日、10 月 13 日三篇，双份输入仍是 3 条 www.riotgames.com。新解析器在隔离容器直接联网两次异常，后一次 EAI_AGAIN，已停止该路径。回放使用固定公开地址、HTTPS、无重定向、8 MiB 上限。上线前先用后台预览候选配置，确认网络可用、标题、归属及日期后再保存。首轮只应归档旧稿。若站点将多篇旧文同时更新，前三条可能漏掉新文，需观察。

### 发布预检

12 月 17 日 21:03:05 同时记录 403 和容量未知，随后任务失败。无法从该日志判断限流还是权限问题。12 月 18 日 11:48 匿名公开 API 返回 200、173966 KiB，剩余配额 33/60。已有发布认证使用 SSH，本次不读取密钥。预检保留匿名 HTTPS，最多再读一次，单次 10 秒。HTTP 200 且容量有效时即使剩余额度为零也使用本次读取，不再请求，大小加包达到 4 GiB 仍停止。错误响应且剩余额度为零、无明确短期 Retry-After 的 403、401、超长退避、无效响应和持续失败均停止。只打印状态或 curl 错误号，不打印响应体。推送次数及租约不变。

```bash
python3 deploy/pages/repository-size.py qwerwanghao/gamesnews-pages 1
journalctl --user -u gamesnews-pages.service --since '2026-12-17 20:59' -o short-iso --no-pager |
  awk '/returned error: 403|Cannot verify|Failed with result|Finished /{print $1,($0~/returned error: 403/?"403":($0~/Cannot verify/?"size":($0~/Finished /?"finished":"failed")))}'
```

参数 1 仅用于只读探测。发布器必须传入实测包大小。新脚本只允许 HTTPS，检查 curl 至少 7.84.0 才能读取 %header，本机 8.18.0 已验证。按 [Pages 手册](../deploy/pages/RUNBOOK.md) 复核发布 SHA、容量、RSS、域名和回滚 bundle。不能因为探测成功补推旧快照。

### 日报

**2026-12-11 不补发。** 上方汇总脚本最后一行专查这一期。12 月 10 日 08:00 至 11 日 08:00 左闭右开，截止时发现 0 篇，可计入的已评文章 0。原文时间落在窗口的 41 篇全是补采，最早入库为 11 日 16:29。11 日 16:30 至 12 日 07:00 共 58 次 reports.compose 失败均指向这一期。历史进程原始异常栈未留证。源码 composeDaily 在零条目、零评估时拒绝落库，075fcfa 于次日补了冷启动跳过。现有日报从 12 日到 18 日共 7 期，前插会改变编号，周报 W50 已存在。严禁直接运行全量重算或用占位内容补齐。

另有可复现的首期漏报。若尚无任何日报，前一期有明确失败运行记录且当时有可公开的有效评分材料，旧逻辑跨日仅出最新一期。修复限定在紧邻前一日，已有日报不前插，重复调用不改写。仍受已有出刊条件和批量上限约束。上线后检查最新一期、已有期号、归档和订阅，无须触发历史任务。

## 独立历史处置窗口

1. 按 [部署说明](deploy.md) 排空请求，停止 API、worker、定时执行端、后台重评及导入脚本等**所有写入端**，直至备份验证、变更、核对及是否回退的决策完成。不能只停 worker。保存旧发布 SHA、数据库和附件配对备份以及 Pages bundle，先恢复到独立空库验证。备份目录必须在仓库外并限制访问。下面是数据库额外备份和独立恢复校验的示意，目标库须新建，不得覆盖原库。

```bash
umask 077
docker exec -i gamesnews-db-1 pg_dump -U gamesnews -Fc gamesnews > "$backup_dir/before-89.dump"
pg_restore --list "$backup_dir/before-89.dump" >/dev/null
pg_restore --exit-on-error --no-owner --no-privileges -d gamesnews_restore89_test "$backup_dir/before-89.dump"
psql -X -v ON_ERROR_STOP=1 -d gamesnews_restore89_test -f scripts/reconcile-1301.sql
```

2. 在写入仍冻结时重复只读预演。此阶段须在下方专项部署验证稳定后另行授权，重新备份并验证。首次处置前，应看到 11 篇、23 条及经独立复核的相同指纹。首版独立预演值为 `6ee5303f0742062050e3537585b6629cfee6a195597a3e50f47f5b8aa888a713`，SHA-256 输入字段、UTC、排序和截止时间均未改。本文不承诺当前生产指纹相符。生产与独立恢复库分别核对，任一不符即停，不得以新查询值直接覆盖审核值。确认恢复演练、操作授权和指纹后才可执行下面的历史处置。指纹只在本地传递，不能自动接受新指纹。脚本限定截止时间、当前版本、服务、模型、步骤和错误，排除已分析、已有投影、待确认及进行中的请求。数量或指纹漂移会回滚。只读预演显示 0 / 0 本身不证明成功。apply 仅在同一指纹、34 条审计、11 个受阻版本与判定、23 个已闭合回执的关联和时间均经事务内复核，且重建的原集合摘要一致时才允许幂等返回 0 / 0。processing_error 清空，原值保存在 content:<文章标识> 对应的受限审计中。保留全部历史，新增 11 条规则判定、34 条审计，拒绝回执不改为成功。

```bash
# 在授权维护窗口的独立 shell 中执行。reviewed_digest 仅来自已审批记录。
set -eu
test "${reviewed_digest:?}" = 6ee5303f0742062050e3537585b6629cfee6a195597a3e50f47f5b8aa888a713
docker exec -i gamesnews-db-1 psql -X -U gamesnews gamesnews -v apply=true -v digest="$reviewed_digest" <scripts/reconcile-1301.sql
readonly89 <scripts/reconcile-1301.sql
readonly89 <scripts/reliability-summary.sql
```

3. 使用候选代码后，新库按原有 seed.ts 初始化。已有库切换前单独授权并在生产等价出口预览，不因单测或三篇可达就切源。已有库只在获授权的后端环境执行以下独立命令。脚本仅更新 web-riot-games，遇到不同配置停止，沿用后台版本与重复地址检查并留审计，不重置失败计数或游标。另五个源变更数为零。

```bash
node scripts/riot-sitemap.ts
node scripts/riot-sitemap.ts --apply
node scripts/riot-sitemap.ts
# 仅在需要撤回配置时，先预演，再执行
node scripts/riot-sitemap.ts --rollback
node scripts/riot-sitemap.ts --rollback --apply
```

4. 回退时保持写入冻结，先用候选代码执行上面的 Riot 回退预演及撤回，再核对旧地址。**不得直接启动旧版写入端或重建投影**。旧版不识别 contentBlocked，后台旧覆盖和详情可能重新公开拒绝稿。先用隔离副本核对拒绝清单，保留带撤下保护的发布层或将受影响稿件按后台审计流程逐一撤下，确认普通、旧人工覆盖及历史拒绝样本的详情、Markdown、分享图、静态快照均不可读后，才能切换旧版本及恢复写入。未验证以前维持隔离。历史处置提交前异常由事务回滚。提交后若仍在写入冻结期，按上述方式恢复配套备份至新库，确认预演指纹一致后再切换。保留原库及审计。若已恢复写入，禁止直接覆盖新数据，先隔离比对后续写入和审计。旧版本缺少拒绝保护，恢复处理前须保留人工隔离。Pages 仅按已有 bundle 手册回退。
5. 验证健康端点中的版本和 smoke、MCP、匿名详情 404，核对摘要中未闭合回执减量、真实卡单及连续断采是否仍可见。不要手工删除 alerts.state。检查下一轮计划抓取及下一期日报，不强制触发任务。

## 首版验证记录（修正前）

Linux，Node v24.24.0，分支 fix/gamesnews-reliability-89，HEAD 与 origin/main 均为 38c37a7e17c26e3daa6554c8fae7d5f38620a19a。首次状态为空。数据库使用自建 postgres:17 容器，回环端口 56889，专属 gn89_test 及独立演练库。进程以干净环境运行，未加载生产环境文件。测试模型仅连本地桩，未调用付费接口、推送服务或发布器的真实远端。未启动生产 worker。

| 检查命令 | 退出码和结果 |
| --- | --- |
| `npm ci --no-audit --no-fund` | 0 |
| `node scripts/migrate.ts`、`node scripts/seed.ts` | 隔离库各 0，89 个迁移，63 个种子 |
| `npm run typecheck` | 初次 1，修复可空 scores 后 0，最终复查 0 |
| `npm run lint`、`npm run check:pages` | 各 0，588 个文件，0 告警，静态包一致 |
| `npm run build -w @gamesnews/web`、`npm run test:web` | 各 0，108/108，含 Chromium 和 WebKit |
| `DATABASE_URL=postgres://postgres@127.0.0.1:56889/gn89_test npm test` | 初次 1，1327 过、1 失败、1 跳过。修复后 0，1330 项中 1329 过，0 失败，1 项因已有附加字体按原条件跳过 |
| `npm run test:standalone` | 初次 1，346 过、1 失败。修复后 0，347/347 |
| `bash -n deploy/pages/publish.sh`、上文仓库容量只读探测 | 各 0，真实请求返回 KiB 数量 |
| `node scripts/smoke.ts --base http://127.0.0.1:35890` | 首次 1，隔离环境缺测试图片签名，/picks 500。仅增加本地假签名后 0，37/37 |
| `node scripts/mcp-check.ts http://127.0.0.1:35890/api/mcp` | 0，8 个调用含非法参数验证 |
| `node --import /tmp/gn89/fake.mjs scripts/export-pages.ts --source http://127.0.0.1:35890 --url https://example.invalid/ --output /tmp/gn89/site` | 同一 /picks 问题初次 1，修复测试环境后 0。真实 SSR、API 和导出器，隔离样本，临时加载器只向回环站点请求，图片代理用本地 PNG 替身。117 页、221 文件、1 条精选、1 条可搜、630 处图片，0 缺图。非生产数据或真实外部媒体验证 |
| `git diff --check` | 0，另核对未跟踪文件 |

**复现和回归。** 数据库用例在上述测试库执行 `node --test-global-setup=tests/databases.ts --import ./tests/databases.ts --test` 后接测试文件。原理解拒绝后得到 true/pass，新增断言退出 1。改后为 false/block，4 条成功闭合、1 条拒绝保留，重跑请求数不变。评分拒绝回归另发现详情仍 public，退出 1。修正投影后普通样本 /items/gn89visible 返回 200，拒绝样本 /items/gn89withdrawn 返回 404，静态目录无拒绝样本。并行结构拒绝、一次评分成功后遇到 503 的用例保留 2 个 completed 和 2 个 failed。分析、回执、告警、信源、归档、日期和编号相关回归曾合跑 137/137，补充并发测试后单跑 analyze.test.ts 15/15，最终以全套为准。

`node --test tests/source-parser-audit.standalone.test.ts` 原因 sitemap 无匹配退出 1，修复后与 sources.standalone.test.ts 合跑 21/21，退出 0。六源只读比对结果均与原种子相等，Riot 新地址重复数 0。独立库运行上文 Riot 回退预演、回退、正向预演、应用、再应用各 0，影响数依次 1、1、1、1、0。历史脚本在含错误版本、近似错误码、unknown 的合成库命中 11 / 23。只改变其中一个成功回执的文章归属，数量不变，旧指纹触发退出 3、回滚后仍 14 failed、0 审计。新指纹执行退出 0，11 blocked、3 failed，保留 unknown，34 条审计。再次执行 0 / 0。pg_dump -Fc 和 pg_restore 至不同空库各 0，恢复后预演指纹与执行前相同。

容量门禁定向测试先退出 1，修复后与两项本地 Git 发布夹具合跑 3/3，退出 0。覆盖短暂恢复、持续上游错误、普通 401/403、有限 Retry-After、无效数据和 4 GiB 硬顶。脚本不进行 git push。日报回归先退出 1，只生成次日。修复后旧期有资料则按先后各生成一次，有后期时不前插，相关 28/28，退出 0。生产失败文本由队列 String(error) 添加 Error 前缀，58 条完全匹配。

**根域名隔离诊断。** 首轮两套均在中文切换处得到“精选”，夹具断言“精选游戏动态”。检查导出文件的主标题为“精选游戏动态”，入口为 /zh/。静态脚本的短文案用于导航，动态首页文案为“精选”。诊断中记录英文文档 200、导航至 /zh/，没有记录中文文档响应，并观察到 documentElement 尚为空。真域预取影响仅为推断。仅修改测试，用离线浏览器上下文、禁用 DNS、验证本地导航请求，等待 load 且 readyState 为 complete，保留中英文标题、导航、无控制台报错、无 404 断言。没有修改线上页面或脚本。以下最终版定向退出码依次 0、0、0，每次 1/1，文件级 0、42/42。全量运行期间进一步强化离线与加载断言，最终独立套件也通过。

```bash
for n in 1 2 3; do
  node --import ./tests/standalone.ts --test --test-name-pattern='Pages exports root custom domain' tests/pages-publish.standalone.test.ts || break
done
node --import ./tests/standalone.ts --test tests/pages-publish.standalone.test.ts
```

**变更范围。** deploy/pages/{publish.sh,repository-size.py}，industry/sources.json，packages/backend/src/{editorial/analyze.ts,providers/receipts.ts,publication/publish.ts,reports/compose.ts,sources/config-keys.ts,sources/web-list.ts}，scripts/{reconcile-1301.sql,reliability-summary.sql,riot-sitemap.ts}，site/changelog.json，tests/{analyze.test.ts,receipts.test.ts,report-recovery.test.ts,source-parser-audit.standalone.test.ts,pages-publish.standalone.test.ts} 及本文。未跑生产补发、真实发布、付费链路、生产全库快照或整套 Compose 部署。临时脚本、数据库、容器和验证输出仅供本次演练。

13:12 生产强制只读复核仍为 11 / 23，received 共 25，另有 1 篇历史公开精选留给主管复核（第一轮按已复核保留）。触乐滚动 72 小时成功数变为 30，仍连败 1。13:13 清理本次自建 API、Web、PG17、DNS 容器和隔离网络、5 个演练库所在临时卷、临时快照及本次生成的图片缓存，复查容器、卷、网络及 56889、35890、35891 监听残留均为 0。未跟踪文件 5 个，均在上面清单中。新增内容常见密钥及带密码数据库地址模式扫描为 0，无环境文件、构建产物或数据库输出进入差异。未暂存、未提交、未推送，分支和基线复核一致。

## 第一轮修正与隔离复验

本轮只在原任务树工作。起点为 14 个修改、5 个新增，文件指纹与派工记录一致。重置后复核在途修改与协调者记录一致。全程未读取生产数据、日志、配置、环境文件或密钥，未访问外网信源、GitHub 或实际发布仓。保留首版私有备份，不把它传入容器、备份或导出器。此轮结果不代表现网已修复。

### 审查问题和验证结果

- **B1** 原定向测试在其他供应商返回相同数字时错误上抛。已去掉措辞修订的正文匹配，按同一结构化审核条件处理。普通 400 正文含 1301/contentFilter、其他供应商的同码拒绝均保留初稿。明确审核拒绝时不保留可发布副本，前五个成功步骤均闭合。未知结果不进入措辞回退。未新增图片错误码。
- **B2** 首次运行中，结构拒绝落库后原实现仍发出第二次评分，已存评分拒绝重跑又买了一次结构请求。上述两项和 B1 合跑退出 1，共 3 项失败。修正后在第一笔调用前，用当前文章及修订号、真实请求生成的逻辑键核对预筛、结构和两次评分。键复用模型、提示版本、系统及输入哈希、参数和重评标记。首次评分与结构仍并行，后续评分等结构结算。两类已存拒绝的重跑均无新增请求，收到的正常答案随判定闭合，503、未知和预算错误不会被写成成功。后备模型拒绝在主服务恢复后仍被识别，独立重评、提示版本或后备模型变化不会沿用旧拒绝。旧公开覆盖下，内容新修订被拒，重建投影后详情、Markdown、分享卡及海报从 200 变为 404。
- **B3** 旧版两个站点地图反例失败，退出 1。新逻辑只接受 HTTPS 源根目录的 sitemap.xml，且必须有唯一同源目录前缀，详情必须是其下一级合法短名。限制为一次索引、最多三次详情请求，每次 20 秒，沿用 8 MiB 上限与网络校验，入口和详情 maxRedirects 均为 0。时间相同按 URL 排序，去重后再截断。部分无效保留好稿，fetch_runs.detail.sitemapFailures 记录失败数，只读摘要 partial_maps_72h 计部分失败轮次。全坏和没有候选均失败。HTTPS 全由禁止联网的 MockAgent 提供，覆盖凭据、目录、跨源、跳转、错配、无标题、缺日期及超量。没有执行生产预览或切换，真实解析仍需另行放行。
- **B4** 原脚本空目标加错摘要误返回 0，新增测试因此退出 1。现要求 64 位小写十六进制指纹，事务内以 1 秒锁等待上限对 articles、analyses、publications、receipts、receipt_attempts、audit_log 加 SHARE ROW EXCLUSIVE 锁。独立 PG17 回归中，无目标、空或非法摘要、错误摘要、同数换对象、并发写锁、已重新排队、回执回退和缺少一条审计分别返回 psql 3。正确批次执行 11 / 23，再次执行 0 / 0，单篇后台能查到审计。更改只读汇总后在隔离库复查退出 0。截止后线上故障未知，请主管运行本文第一节的两条只读命令，核对 failed_new_discoveries、changed_since_cutoff、rejected_since_cutoff 和 failed_since_cutoff。截止点包含在新增统计中，不纳入本批。不得把模拟结果代入线上统计。
- **容量门禁** 以本地假 curl 返回 4194304 KiB、包大小 -1，原脚本误通过，退出 0。修正后负数在发请求前失败，要求 curl 可用且版本不低于 7.84，限定 HTTPS。假服务覆盖配额为零、超长退避、网络超时后恢复及持续超时。未触发真实推送。
- **日报** 新增反例在原候选上已通过。没有失败记录、失败时间早于窗口或正好等于下个截点、只有补采、资料落在窗口外均不补，已有期号不变。仅使用测试样本，没有重造生产 12 月 11 日日报。

### 复验命令和退出码

Linux Node v24.24.0。用以下隔离参数，数据库命令在本地测试容器内执行。应用进程始终关闭采集、模型、推送。测试由仓库预加载器限定回环网络并注入假凭据、关闭推送。

```bash
docker run --pull=never --rm -d --name gn89r-pg -p 127.0.0.1:56889:5432 -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=gn89_test postgres:17 -c fsync=off
test89() {
  env -i PATH="$PATH" HOME=/home/wanghao LANG=C.UTF-8 DATABASE_URL=postgres://postgres@127.0.0.1:56889/gn89_test "$@"
}
db89() {
  test89 node --test-global-setup=tests/databases.ts --import ./tests/databases.ts --test "$@"
}
db89 tests/{analyze,analyze-consistency,analyze-kill,receipts,model-failover,report-recovery,source-health,listing-fetch.standalone,report-ordinals,daily-report-alerts,alerts}.test.ts
db89 tests/{model-failover,admin-corrections,analyze,translate}.test.ts
test89 node --import ./tests/standalone.ts --test tests/{listing-fetch,source-parser-audit,sources}.standalone.test.ts
test89 node --import ./tests/standalone.ts --test --test-name-pattern='repository preflight|publishes the repository README|publish.sh preserves' tests/pages-publish.standalone.test.ts
```

以上容器启动及四组回归均退出 0，分别为 119/119、49/49、25/25、3/3。日报恢复、期号及告警另跑 29/29，退出 0。两次测试集有交集，不相加。独立备份恢复用 `pg_dump -Fc` 和 `pg_restore --exit-on-error --no-owner --no-privileges` 到 gn89restore_test，均退出 0。合成数据为目标 11 篇、23 条成功步骤、截止点新增 1 篇和无关 2 条。恢复库指纹与原隔离库一致。对原隔离库用预演摘要执行及重放，分别 11 / 23、0 / 0，均退出 0，34 条审计，截止点新增 1 篇和无关 2 条保留。独立恢复库仍具备原指纹。此验证没有接触线上备份。

**中断定位。** 首次全套误将应用的 COLLECT_ENABLED=false 和 MODEL_CALLS_ENABLED=false 带入测试，覆盖 tests/setup.ts 第 101–102 行的缺省设置。原进程组运行超过 4 小时，170 个失败标记无汇总，最后剩 translate.test.ts。核对本工作树、父脚本及组成员后终止独立测试组，退出 143，未续跑其后命令，副本清理为 0。用上述 db89 加 `--test-name-pattern='repeating a completed command|a selected item: prefilter' tests/{admin-corrections,analyze}.test.ts` 做对照。显式关闭时退出 1，首条 jobId 为空，另一条报 Model calls are disabled。移除这两个覆盖后 2/2，退出 0。翻译桩需要等到实际本地请求才放行，禁用调用可解释等待，未取得原进程栈，不能断言全部失败同因。重验只调整测试启动方式，没有放宽开发环境安全阀或更改测试网络保护。

- `npm run typecheck`、`npm run check:pages`、`npm run build -w @gamesnews/web` 均退出 0。`npm run lint` 初次退出 1，移除两处未使用局部变量后退出 0，588 文件、0 错误、0 告警。`npm run test:web` 退出 0，108/108。
- 独立 snapshot89_test 中 `node scripts/migrate.ts`、`node scripts/seed.ts`、Riot 撤回预演、撤回、正向预演、应用和重复应用均退出 0，63 个种子，影响依次为 1、1、1、1、0。回环 35890/35891 运行真实 API 与 SSR，图片由临时进程内 PNG 桩提供。`node scripts/smoke.ts --base http://127.0.0.1:35890` 37/37、`node scripts/mcp-check.ts http://127.0.0.1:35890/api/mcp`、`node --import /tmp/g89r/fake.mjs scripts/export-pages.ts --source http://127.0.0.1:35890 --url https://example.invalid/ --output /tmp/g89r/snapshot` 均退出 0。117 页、221 文件、1 条精选、1 条可搜、630 处模拟图片，普通详情 200，撤下详情 404。无生产快照、外网验证或部署。
- 最终 `test89 timeout --kill-after=10s 240s npm test` 退出 0，1341 项中 1340 通过、0 失败、1 项按已有附加字体条件跳过。`test89 timeout --kill-after=10s 240s npm run test:standalone` 退出 0，348/348。两次均通过禁用 DNS、离线上下文、本地中文文档命中、load 完成、标题、导航、无漏页和无浏览器报错的根域名测试。真实页面和语言脚本未改，首版预取推断未升级为事实。
- 复核 17 个修改文件与 5 个新增文件。相对首版新增变更范围为 providers/llm.ts、sources/collect.ts、tests/listing-fetch.standalone.test.ts 和 tests/model-failover.test.ts，原 tests/source-parser-audit.standalone.test.ts 的 HTTP 样例改由 listing-fetch 的离线 HTTPS 测试覆盖，该文件恢复原状。完整清单以工作树状态为准。候选文件指纹单列在交付消息，不写入被计算文件。
- 结束时清理本轮独立容器、三个测试库及其临时卷、测试临时目录、回环 API、Web 和模拟导出，复查 56889、35890、35891 无监听，挂起进程组与副本均无残留。保留首版私有备份目录和未提交差异。没有执行生产变更、实际切源、推送、群发或外部计费。

## 专项部署流程

本节仅用于未来获批窗口。默认发布和 `--skip-pages` 都会在健康、smoke、MCP 通过前执行生产 setup 并启动 worker，失败还会尝试恢复旧版服务。旧版不认识审核撤下标记。此次必须从目标 SHA 的已审查检出使用 `--stage-only`。它与 Pages 参数互斥，仍需正常的 CI 检查。预先记录旧 SHA、镜像、Pages 定时器状态及健康 bundle，确认 PostgreSQL 17 镜像本地可用并为独立恢复预留空间。入口先进入维护状态，关停独立导入、手工重评和其他外部写端，不并行运行任何发布。

```bash
set -eu
test "$(git rev-parse HEAD)" = "$sha"
docker image inspect postgres:17 --format '{{.Id}}'
bash deploy/release.sh "$sha" --stage-only
```

脚本沿用原锁、停写、备份和切换检出流程。切换开始后，即使恢复、迁移、候选验证或连接比对失败，退出处理也只停止服务，保留 pages-paused，禁止自动启动旧代码。临时 PG17 使用独立的无外网网络命名空间，候选和 MCP 检查只共享它的回环地址，不挂载线上数据目录，不注入线上环境文件，不对外映射端口。恢复完整数据库副本后，在副本上执行迁移和种子，API 的心跳也仅写副本。该环境采用开发模式 API、本地图片签名替身、生产构建 Web，不能证明生产凭据或外部连接可用。通过版本、健康、smoke 和 MCP 后才给候选打正式镜像标签，验证生产运行连接和迁移账本与备份一致。脚本返回成功表示暂存完成，线上进程仍需后续授权。若退出异常或主机意外中断，首先确认写端确已停止、暂存容器已移除、Pages 仍暂停，不能从不明阶段继续。

### 受控启动

在维护状态下从发布目录运行，确保没有第二个发布过程。先持有发布锁，核对脚本退出码为 0、检出、镜像和暂停标记。任何一步失败均执行停写并保留现场，不自动回切。生产 setup 是独立的显式写入步骤，只在隔离验证通过并获准后执行。先让 API 和 Web 接受本机校验，worker 仍停。以下命令运行时需保留终端，失败后保持维护状态。

```bash
set -eu
cd "$HOME/apps/gamesnews"
exec 8>"$HOME/.local/state/gamesnews/release.lock"
flock -n 8
test -e "$HOME/.local/state/gamesnews/pages-paused"
test "$(git rev-parse HEAD)" = "$sha"
image=$(docker image inspect "gamesnews-candidate:$sha" --format '{{.Id}}')
test "$image" = "$(docker image inspect gamesnews-app:latest --format '{{.Id}}')"
compose89() { docker compose -p gamesnews "$@"; }
hold89() {
  local failed=0
  compose89 stop worker || failed=1
  compose89 stop api web || failed=1
  return "$failed"
}
cleanup89() {
  local status=$?
  if ! hold89; then
    echo '停服未确认，保持维护状态并人工复核所有写端' >&2
    if (( status == 0 )); then status=1; fi
  fi
  exit "$status"
}
trap cleanup89 EXIT
hold89
running89=$(compose89 ps --status running -q worker api web)
test -z "$running89"
compose89 run --rm --no-deps -T setup
compose89 up -d --no-deps --no-build --force-recreate api web
for n in $(seq 1 60); do
  if curl --disable -fsS --max-time 3 http://127.0.0.1:3000/api/health |
     python3 -c 'import json,sys; h=json.load(sys.stdin); sys.exit(0 if h.get("ok") is True and h.get("db")=="ok" and h.get("release")==sys.argv[1] else 1)' "$sha"
  then break; fi
  test "$n" -lt 60
  sleep 2
done
for role in api web; do
  test "$(docker inspect "gamesnews-$role-1" --format '{{.Image}}')" = "$image"
done
node scripts/smoke.ts --base http://127.0.0.1:3000
node scripts/mcp-check.ts http://127.0.0.1:3000/api/mcp >/dev/null
```

以上最后两条命令需要在装有锁定依赖的同 SHA 验证检出运行，若生产目录无依赖，应使用该检出的绝对脚本路径。还需核对匿名详情、原文权限、Markdown、分享图、当前撤下清单和双语快照。确认后在同一会话继续，仅启动候选 worker，不自动开放 Pages。

```bash
compose89 up -d --no-deps --no-build --force-recreate worker
test "$(docker inspect gamesnews-worker-1 --format '{{.Image}} {{.State.Running}}')" = "$image true"
trap - EXIT
flock -u 8
```

观察队列和回执、撤下投影及处理失败计数。确认服务稳定后，另开全停写维护窗口，重新持锁、停止所有写端、重新做库和附件配套备份、异库恢复验证，再按前文“独立历史处置窗口”核对原审核指纹与目标。不要把上线前的旧备份当成这个窗口的回退点。既有公开历史稿与无证据回执不变。Riot 必须另行批准真实预览、核对正文并单独切源。恢复 Pages 前按 [运行手册](../deploy/pages/RUNBOOK.md) 复核上一版 SHA、租约、bundle、撤下内容和容量，单独授权恢复发布及定时器。暂存分支不负责更新宿主机的发布单元。

### 失败恢复边界

任何阶段都不允许旧版自动接管新状态。先冻结入口及写端，保留当前数据库、日志和审核证据。若已切 Riot，先用仍支持站点地图的候选代码预演再撤回其配置。未确认撤下保护前禁止旧版重建投影，尤其要检查旧人工公开覆盖和静态缓存。生产已有新写入后不得用旧库覆盖，只能隔离恢复比对、向前修正或经独立审核迁移。仅在确认没有后续写入、验证配套恢复库及附件并完成撤下保护复验后才可另行批准回切。若隔离验证失败，没有自动启动或补发步骤。命令和故障演练不构成实际生产授权。

## 跨步骤故障注入记录

2026 年 12 月 18 日，Linux、Node v24.24.0。开工为 17 个修改、5 个新增，候选摘要与派工记录一致，重置后重新核对一致。复用本轮 gn89c-pg（本机 56889，PG17，gn89_test）和 /tmp/gn89c。仅使用合成数据、禁连外网的测试桩及本地已有镜像。没有修改历史处置脚本、截止时间、目标、两版私有备份或生产资源。以下 test89、db89 沿用前文定义。

1. **中断和重启。** 旧公开修订带人工公开覆盖，在撤下投影 UPDATE 上注入数据库异常。最初任务进入重试但已经留下 1 条新版判定。修正后判定、成功回执闭合、受阻状态及 republishTx 的投影、账本和失效事件同事务回滚，未留下半笔判定。此时上一次已提交的版本仍是旧公开版本。恢复后直接执行 analyzeArticle 模拟只完成判定就中断，外呼增量 0，详情、Markdown、分享图及海报均为 404。作业不会再重复发布。另有过时结果在重建时错误撤下新内容，定向测试退出 1。过时拒绝现只作审计，修正后重建保留新版本可见性。错误包缺少 message、仅在输入或提示词回显中出现敏感词的负例也已转绿。
2. **重放和归属。** 图片格式拒绝转纯文后收到明确拒绝，原实现再次运行可得到 pass。修正后首次理解桩调用 2 次，带图 invalid_image_url 与纯文 1301 分别留失败记录，第二轮增量 0，仍为 block。同一评分输入的不同归属原先会继承首个拒绝。现在仅在已有失败属于其他文章或修订时使用独立键。预查、实际请求及后备请求使用一致的归属规则。合成首稿 @1、@2 两份失败，另一篇成功并复用，显式重评成功，共 4 次桩调用、4 条归属清楚的回执，旧记录未清。另以 `test89 node --import ./tests/setup.ts --input-type=module` 调用 paidRequest 合成同键跨文章成功和断线两组，各组仅外呼 1 次，分别保留 received 与 unknown，退出 0。
3. **事件摘要。** 现有保护可阻止同键重买。对相同事件、报道集合、模型和请求重试 3 次，只有 1 次桩调用及 1 条 failed 尝试，公开文章保持 public。增加报道后使用新键，首次 503，重试成功，第二条回执 completed、2 次尝试。未改事件逻辑，没有对线上第三次成功的历史原因作推断。首次夹具的成功文本短于 schema 要求，补足桩文本后通过。
4. **Riot。** 原测试确认新旧两篇均 pending，会排入通用提取。修正后直接用已核对的详情文档提取正文，明确不做第二次封面探测，不允许叠加额外 detail 规则，遗留缺正文提取任务记 unconfirmed。模拟地图 1 次、详情 3 次（含 302）共 4 次，不跟随跳转。新稿非补采、七天旧稿补采，均为 ok，只排分析，重复提取不联网。缺正文轮只有索引和详情 2 次，整轮失败，付费回执增量 0。真实站点是否能提取足量正文尚未核实，仍需独立审批后预览。
5. **部署和容量。** 普通发布、跳过 Pages、原自动回退对照保留。新增模式最初退出 2，不识别选项。模拟恢复、smoke、MCP 分别注入退出 24、25、26，均保持生产写端和 Pages 停止，未执行生产 setup、旧版回滚启动或发布。成功分支同样不启动写端。另将发布脚本的隔离恢复至 MCP 命令段抽出，在无外网临时 PG17 上执行真实 pg_restore，以本地 node:24-trixie-slim 只读挂载源码白名单和已构建 Web，排除项目根目录及私有备份。用 89 项迁移和 63 个合成环境种子库的本机 pg_dump -Fc 作为输入。`timeout --kill-after=15s 160s bash /tmp/gn89c/verify-stage` 退出 0，健康版本匹配，smoke 37/37，MCP 合约通过。没有构建或运行生产镜像、使用线上备份或操作真实发布服务。容量脚本原有 200 分支已经先验 size，最初测试的额外换行与 curl 实际输出不符。校正桩后 200 + 余量 0 且容量合格只读一次即通过，达到 4 GiB 仍拒绝，403 + 余量 0 一次即停。

### 专项命令及结果

```bash
db89 --test-name-pattern='filtered text retry|a rejected new revision|different owners|echoes without' tests/{analyze,receipts}.test.ts
db89 --test-name-pattern='late moderation' tests/analyze-consistency.test.ts
db89 --test-name-pattern='sitemap intake|unchanged rejected digest' tests/{collection,story-digest-eval}.test.ts
db89 tests/{analyze,analyze-consistency,receipts,model-failover,collection,story-digest-eval,listing-fetch.standalone}.test.ts
test89 node --import ./tests/standalone.ts --test --test-name-pattern='GAMESNEWS release holds|repository preflight' tests/pages-publish.standalone.test.ts
bash -n deploy/release.sh
```

前三组修复前分别退出 1，见上文四个失败断言、过时拒绝误撤下和正文 pending 及摘要夹具过短。修正后第四组 65/65、退出 0。发布与容量定向组从退出 1 到 2/2、退出 0，追加 MCP 故障注入后另跑发布定向 1/1、退出 0。Shell 语法检查退出 0。首次类型检查发现图片请求的 text 字面量类型被推宽，固定字面量后复查通过。下面每条命令均在隔离环境分别限时 300 秒执行，超时再给 10 秒结束子进程，测试预加载器自行接管本地桩。

```bash
test89 timeout --kill-after=10s 300s npm run typecheck
test89 timeout --kill-after=10s 300s npm run lint
test89 timeout --kill-after=10s 300s npm run check:pages
test89 timeout --kill-after=10s 300s npm run build -w @gamesnews/web
test89 timeout --kill-after=10s 300s npm run test:web
test89 timeout --kill-after=10s 300s npm test
test89 timeout --kill-after=10s 300s npm run test:standalone
```

最终七项退出码依次为 0、0、0、0、0、0、0。lint 588 文件，0 警告、0 错误。Web 108/108，全套 1347 项中 1346 通过、0 失败、1 项已有字体条件跳过，独立 348/348。两套均通过禁外网根域名中文导航、标题、无错误、无漏页断言。最终文件为 24 个修改和 5 个新增。相对上一轮增加 deploy/release.sh、docs/deploy.md、content/article-body.ts、jobs/content.ts、tests/analyze-consistency.test.ts、tests/collection.test.ts、tests/story-digest-eval.test.ts。本次指纹单独回报。已检查 git diff --check、未跟踪文件和新增敏感模式，未暂存、提交或发布。测试副本归零，隔离容器及其测试卷、临时脚本和数据已清理，保留两版私有备份。

### 专项复审后的最终验证

12 月 18 日 23:24，Linux Node v24.24.0，独立 PostgreSQL 17 测试库 `gn89_test`，仅使用本地服务桩。复审发现上文关于“作业不会再重复发布”的结论在当时缺少作业级验证。以下结果以修正后的候选为准。

- `analyzeArticle` 的外层返回值曾丢失 `projectionCommitted`。在 `publications` 上设置语句级触发器拒绝第二次写入，修前作业返回 `retrying`。透传事务结果后，作业返回 `block`，写入计数为 1，未设置重试时间。分析与一致性用例共 22/22 通过。
- 暂存验证成功后，若临时应用停止失败，原 EXIT 钩子返回 1 而脚本仍退出 0。修正后，分别模拟临时应用、临时库、worker、API/Web 清理失败，均退出 1，继续尝试其余清理并保留 Pages 暂停标记。smoke 与清理同时失败时仍退出 25。只有验证和清理都成功才打印通过信息。默认发布及原回退分支仍在同一测试中验证。
- 用无外部命令的 Bash 环境和本地 docker 函数替身执行受控启动代码，从 `compose89()` 定义到第一次 setup。worker 或 API/Web 停止失败分别退出 1，均尝试停止另一组。状态查询异常退出 53，查询仍有运行进程退出 1。仅无异常且无运行进程时进入模拟 setup，退出 0。

定向复查沿用前文的 `db89` 和 `test89`。部署测试只使用隔离夹具。

```bash
db89 tests/{analyze,analyze-consistency}.test.ts
test89 node --import ./tests/standalone.ts --test --test-name-pattern='GAMESNEWS release holds' tests/pages-publish.standalone.test.ts
```

类型、lint、Pages 检查、Web 构建和 Web 测试均退出 0，Web 108/108。全量测试首次运行中断，877 通过、68 取消、1 跳过，该次未计入验收。原终端退出后，在同一工作树和隔离库用上节最后两条限时命令重新执行。全量退出 0，1,346 通过、1 项字体条件跳过；独立测试退出 0，348/348。两套均无失败或取消。两次运行之间没有修改被测代码。历史处置 SQL 与上一轮私有备份逐字节一致。生产镜像、真实 Riot 正文、生产历史处置及真实发布均未执行。
