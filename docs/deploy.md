# 部署

本仓库是 GAMESNEWS（私有源码仓库 `qwerwanghao/GAMESNEWS`），下面的说明沿用上游 [AIHOT](https://github.com/KKKKhazix/AIHOT) 框架的部署文档，再加上本站的发布方式。两种更新方式不要混用：

| 场景 | 做法 |
| --- | --- |
| GAMESNEWS 生产发布 | 只用 [`deploy/release.sh`](../deploy/release.sh)，见「更新」一节。生产目录 `~/apps/gamesnews` 是分离头（detached HEAD）检出，版本由脚本切换，不要在里面 `git pull` 或手动改文件。 |
| 新机器从零搭建、演练环境，或上游通用试用的手动切换 | 按本文「用 Docker」的步骤克隆、生成 `.env`、启动；手动更新时才用 `git pull`，并且只对普通分支的检出使用。 |

向源码仓库推送不会自动部署：合入 `main`、等 `check` 和 `docker` 两项 CI 通过以后再发布。

## 用 Docker（推荐）

需要一台装了 Docker（带 Compose）和 Node.js `>=24.22.1`（只用来生成 `.env`）的机器。云服务器建议至少 2 核、4 GB 内存，构建镜像时要用到。

```bash
git clone git@github.com:qwerwanghao/GAMESNEWS.git gamesnews
cd gamesnews
node scripts/init-env.ts --llm-key <你的模型 API Key>
```

换成别的行业、用上游模板试用时，把克隆地址换成 `https://github.com/KKKKhazix/AIHOT.git`，目录名自定。

`init-env.ts` 会生成 `.env`，填好随机密钥和管理员密码，并把密码打印一次；`.env` 已存在时不覆盖（排它创建，同时跑两次也只写一份）。机器上没有 Node 的话，把 `.env.example` 复制成 `.env`，自己填 `ADMIN_PASSWORD`（至少 12 位）、`SESSION_SECRET`、`IMG_PROXY_SIGN_SECRET`、`POSTGRES_PASSWORD`（各用 `openssl rand -hex 32` 生成）和 `LLM_API_KEY`。

`.env.example` 里 `COLLECT_ENABLED` 和 `MODEL_CALLS_ENABLED` 默认是 `false`：只调界面时保持关闭，不会访问信源，也不产生模型费用。要正式采集和处理，把这两项显式改成 `true`，否则站点不会更新。

启动前检查 `.env` 的 `SITE_URL`：本机试用保留 `http://localhost:3000`；部署到服务器时改成读者实际访问的地址。例如通过服务器 IP 访问时（把示例 IP 换成自己的）：

```dotenv
SITE_URL=http://192.0.2.10:3000
```

RSS、分享链接、站点地图和 Agent Markdown 中的绝对链接都使用这个值，不会随浏览器访问的地址自动改变。使用域名和 HTTPS 时按下方「配域名和 HTTPS」设置。

配置完成后启动：

```bash
docker compose up -d --build
```

启动后打开 `http://服务器地址:3000`，后台在 `/admin`，用管理员密码登录。第一次启动会导入示范信源，一两分钟后开始出现内容；第一次导入的一百多条资料大约半小时处理完（每条都要预筛、评分、结构化、写标题摘要，再归组）。

`docker compose` 会起五个容器：`db`（PostgreSQL 17）、`setup`（每次启动先跑数据库迁移和种子数据，然后退出）、`api`、`worker`（抓取、模型处理、定时任务）、`web`（网页）。`web` 只接收网站地址、API 地址等网页配置，通过 HTTP 读取 API；数据库、模型和管理员密钥，以及数据卷，只交给后端容器。

### 在中国大陆的服务器上

- 构建时 npm 走国内镜像：`docker compose build --build-arg NPM_REGISTRY=https://registry.npmmirror.com`，然后 `docker compose up -d`。
- 拉取 Docker 镜像慢，先给 Docker 配置镜像加速。
- 海外信源抓不到时，在 `.env` 里设置 `EGRESS_PROXY_URL`：抓信源和图片时走这个代理，调用模型接口不走。
- 对外提供网站服务需要先完成 ICP 备案，备案号填在 `site/site.ts` 的 `icp`。

### 配域名和 HTTPS

先把域名解析到服务器，然后在 `.env` 里设置：

```bash
SITE_URL=https://example.com
SITE_DOMAIN=example.com
PORT=127.0.0.1:3000        # 3000 端口只给本机的 Caddy 用，不直接对外
TRUST_PROXY=true           # 访客地址从 Caddy 转来的请求头里读
```

再用带 HTTPS 的方式启动，Caddy 会自动申请和续期证书：

```bash
docker compose --profile https up -d --build
```

已经有 Nginx 的话，不用 Caddy，把站点反向代理到 `http://127.0.0.1:3000`，带上 `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` 和 `proxy_set_header X-Forwarded-Proto $scheme;`（后台登录按它判断访问是不是 HTTPS，少了它登录 cookie 会丢掉 Secure），并在 `.env` 里设 `TRUST_PROXY=true`。`SITE_URL` 一定要写成读者实际访问的地址：生成的链接、RSS、分享图和 MCP 都用它。

MCP 默认接受 `SITE_URL` 的主机以及 `localhost`、`127.0.0.1`、`[::1]`。额外主机用 `MCP_ALLOWED_HOSTS` 配置，以逗号分隔，例如 `extra.example:8443,[2001:db8::1]`。主机名不区分大小写，IPv6 必须加方括号；可带 0–65535 的十进制端口，匹配时忽略端口。包含路径、用户信息或非法端口的配置不会生效。`127.1` 等别名需要明确列入；此配置只影响 Host 校验，不扩大浏览器 Origin 许可。

前面有 Nginx、CDN 这类缓存时，要遵循应用返回的缓存期限（`Cache-Control`）：公开网页、导航数据、API、RSS、条目 Markdown、报告分享图、站点地图，以及接入说明 `/api/v1/agent` 和 `/openapi-v1.json`（五分钟到期后也要重新验证），都不要另加更长的缓存期，不要在到期后离线返回旧内容，也不要在转发旧响应时重新起算它的寿命；不要让代理和 CDN 叠加缓存动态内容。框架不代管自建站的 CDN，也不替它清缓存。

### 更新

**H2 三模块 Harness 化与日预算扩容（item:137，2026 年 12 月 25 日）**：无数据库迁移、无新增 npm 依赖，旧 `rules` / `model` / `hybrid` 引擎与旧提示词不变。`HARNESS_*` 默认值扩容为：`HARNESS_BATCH_LIMIT=30`、`HARNESS_BUDGET_RAW=3500000`（350 万 raw/天）、`HARNESS_BUDGET_CNY=5`（5 元/天安全封顶）。`harness` 模式下 H2 三模块统一复用 `editorial/harness/h2.ts`（2026 节假日/工作日峰窗守卫、严格单路 `chatTurn` + 熔断器、关思考 + 固定前缀缓存、`settings['harness.schedule.budget']` 事务原子共享日预算、缺 `usage` fail-closed 计费与止损）：1) 事件归组（`harness_group`）：确定性规则优先短路（人工、历史、材料不足、综合稿、讨论信号、同 URL、高置信卡片/词面匹配 0 调用），仅未命中且 ±7 天内有 Top-K 候选故事时走工具会话语义消歧；遇峰窗/预算/熔断/关阀安全降级独立成事（不丢文章、不阻塞发布）并写入 `settings['harness.h2.pending_regroup']` 待空闲窗自动补归组；2) 多报道事件综述（`harness_digest`）：单报道事件（`reports.length <= 1`）继续 100% 走确定性模板（0 调用），仅多报道事件（≥2 篇）走工具会话生成双语 `digest`/`digestEn`/`latest`/`latestEn` 并经视觉宽度、Tier-1 数字、品牌身份与防外文灌中文校验；校验耗尽或峰窗/预算不足安全回退 `multiReportDigest` 模板并记待补队列；3) 周报/月报总述（`harness_report`）：工作日峰窗（含周一 10:00 周报与每月 1 日 10:30 月报）绝不调用模型，先以模板正常出刊并记 `settings['harness.h2.pending_report']`，在空闲窗通过 `composeDueReports` 或 `content.harness` 自动补写双语总述与栏目引言并保留 `report_revisions` 审计版本。`providers/llm.ts` 保持拒绝 `harness` 下的 `chatJson`，`chatTurn` 白名单为 `HARNESS_TURN_PURPOSES`（`harness_turn`/`harness_group`/`harness_digest`/`harness_report`）且全部在 `operations/recover.ts` 自动放行中跨模式排除；顺手将 `operations/alerts.ts` 文案 `cron.content.harness` 对齐为 `content.harness`。

**Harness Worker 内置空闲批调度（PR B，2026 年 12 月 25 日，默认关闭）**：无数据库迁移、无新增 npm 依赖。仅在 `worker` 服务的 Compose 白名单新增并透传 5 个选填环境变量（均默认关闭或使用安全默认值）：`HARNESS_BATCH_MODE`（`off | idle | twice`，默认 `off`）、`HARNESS_BATCH_LIMIT`（正整数，默认 `30`）、`HARNESS_BUDGET_RAW`（正整数，默认 `3500000`）、`HARNESS_BUDGET_CNY`（正数，默认 `5`）、`HARNESS_RESCORE_BAND`（非负整数，默认 `4`，`0` 禁用复评）。仅当 `GAMESNEWS_PIPELINE_ENGINE=harness`、`MODEL_CALLS_ENABLED=true` 且 `HARNESS_BATCH_MODE` 为 `idle`（`*/5 * * * *`，按北京时间自然日在 `settings` 共享日预算）或 `twice`（`15 6,19 * * *`，周末与法定节假日同双槽、按槽占用防重入且重启不补发）时才注册 `cron.content.harness`（`retryLimit: 0`、`expireInSeconds: 1800`、singleton、SIGTERM 优雅停机）；参数非法一律拒绝发送请求并记 `harness.configInvalid` 告警。遇异常止损会在 `settings`（`harness.schedule.stop_loss`）落持久停机标记防止 5 分钟 cron 反复重试，排查修复后通过 `clearHarnessStopLoss(actor, reason)`（记录审计）恢复。`harness` 模式下：`jobs/content.ts` 对编辑分析稿不再推入 `content.analyze`（仅安全排空历史残余，不改终态、不耗重试），`admin/content.ts` 手工重评对同 `revision` 已有分析的文章直接返回 `409 Conflict`；`harness/commit.ts` 在同事务内原子完成发布投影、`events.group` 入队与清排队戳；`alerts.ts` 仅报真实 `harness:` 失败稿，并新增 `harness.configInvalid`、`harness.stopLoss`、`harness.missingUsage`、`harness.unknownYearCalendar`、`harness.twiceMissedSlot` 与 `harness.zeroProgress` 告警（高峰与 `twice` 正常等待不误报）；`providers/llm.ts` 增加双保险拒绝 `harness` 下的 `chatJson` 与非 `HARNESS_TURN_PURPOSES` 调用。

**2026 年 10 月 31 日的引擎同步**有三个数据库迁移（`0090`–`0092`），照下面的命令更新时 setup 会跑它们：信源多一列可选的类别 `selection_class`，反馈多了 `kind`（类型）和 `idea`（归入的建议）两列，都可以为空，旧数据不用改。没有必填的新环境变量。要注意的变化：

- **`industry/selection.ts` 多了 `classes` 和 `browseFloor`**，见 [精选与校准](selection.md#门槛industryselectionts)；自己改过这个文件的，合并时补上这两项，不补通不过类型检查。
  - `classes`：信源类别和它的门槛下限。后台“信源”页可以给官方信源选一个类别，门槛抬到不低于类别的数，只抬不降；不选类别的信源和原来一样。
  - `browseFloor`（默认 40）：浏览“全部动态”（网页列表，`/api/v1/items` 和 `/api/v1/agent/latest` 的 `mode=all`，MCP 最新列表的 `all`，“全部动态”RSS）只出平均分不低于它的资料，没评上分的照常出；带搜索词时仍搜全部。想和原来一样全部列出，设成 `0`。
- **告警**：
  - 新增“大量信源抓取失败”：开着采集时，最近一次抓取失败的信源不少于 50 个、且占最近抓取过的信源 15% 以上，按“读者受影响”一级告警，多半是服务器连外网的线路或代理断了。
  - 选填的 `WEBHOOK_HUB_URL`、`WEBHOOK_HUB_KEY`（协议见 `.env.example`）：配好后（还要 `FEISHU_INTERNAL_ENABLED=true`），“读者受影响”和“今天要处理”两级的告警先交给你自己的自动处理服务，交出去 1 小时（读者受影响）或 3 小时（今天要处理）后还没恢复，或者同一个问题一天里第三次交出去，才发给你；只有你能处理的（比如模型服务拒绝调用、要核对账号或额度）照常立刻发。09:00 的系统日报被它收下就不再发给你。发给你本人的消息也先交给它的 `/tell`，没收下再走飞书。超过 30 分钟送不出去，会告警“自动处理暂时接不到任务”，这期间告警直接发给你。不配置就和原来一样。以前代码里读过、没写进文档的 `AGENT_WEBHOOK_URL`、`AGENT_WEBHOOK_KEY` 不再读取，请求格式也换了，用过的照 `.env.example` 改。
  - 告警群机器人（`FEISHU_ALERT_WEBHOOK_URL`）一次只发一条，等上一条有答复或失败后再隔 600 毫秒发下一条，不会超过飞书自定义机器人的频率限制。
- **模型服务拒绝调用后的暂停**：拒绝之前已经发出的请求后来成功了，不再解除暂停（它可能用掉了最后的额度），只有拒绝之后发出的请求成功才解除。拒绝时也不再顺手删掉其他模型一天前已经过期的暂停记录：两个模型同时被拒会互相等对方的行锁，死锁后丢掉那次拒绝；过期的暂停本就不再生效，留在 `settings` 里，等那个模型下一次调用成功时删掉。
- **图片**：网页上的图片先给 AVIF（`<picture>`，不支持的浏览器照旧用原来的格式）。AVIF 版本由 worker 在后台按需生成，比原来的格式小一成以上才保留，生成好之前先返回原来的格式；图片缓存会多占一些空间。源站拒绝或已删除（401、403、404、410）的图片，失败结果缓存 6 小时，不再每分钟回源。
- **备份**：每个文件只上传一次，放在一个前缀下（见下方 [备份](#备份)）；原来每天都传一份到 `daily/`、周日和每月 1 日再各多传一份。按前缀设过过期规则的，核对一下。没有附件时只传 `.dump`，不再生成空的文件包。
- **反馈后台**：反馈可以标类型（BUG、建议、提问、其他）；建议可以归入一个建议名，同一个需求用同一个名字，“建议池”按提出人数排序。

新增选填的 `PRIVATE_FEED_HOSTS`：信源订阅或列表地址用自建在内网的服务（比如 RSSHub）时，把它的主机名写进去，不必再打开整站的 `ALLOW_PRIVATE_NETWORK_FETCH`，用法见 [信源](sources.md)。不设置时行为不变；无需数据库迁移。

周报、月报的周期内，应有日报齐全且原始正文条目全部为空时，自动跳过该期，避免每半小时重复报错；归档里不会新增空周报或月报。首个周期从全站最早日报开始检查；没有可汇总条目时，若缺失日报、原有条目后来无法公开或正在人工更正，仍保留原有错误。无需数据库迁移或配置修改，升级后下次定时检查生效。

正文原生视频修复会为已有可用视频补播放控件，并去掉空播放器，不写回文章、不调用模型。旧版清洗时已经丢弃的媒体地址无法从存档恢复；升级不批量重新抽取，已有成功正文会跳过抽取，内容哈希相同时重新抽取也可能保留原 HTML。后续新正文按[信源说明](sources.md)保留原生视频，文件继续由浏览器直连原站，签名地址可能过期。

正文插图里的内嵌 SVG 图改为保留原站写的文字说明（见[信源说明](sources.md)），只作用于之后抽取的正文；已存的正文不变，升级不批量重新抽取。

以上各节是引擎每次更新的内容和注意事项，两种更新方式都要看。

Pages 容量阈值、保留资源及采用已确认健康 bundle 恢复的步骤见 [Pages 运行手册](../deploy/pages/RUNBOOK.md)。恢复 Pages 可独立于动态站和数据库进行。

**审核拒绝保护升级**使用 [隔离验证和分段启动](reliability-89.md#专项部署流程)。先从已审核的目标检出执行 `bash deploy/release.sh "$sha" --stage-only`。这个选项切换检出并在独立恢复库验证，不运行线上 setup，不启动线上 API、worker 或 Web，也不自动回滚。成功或切换后失败均保持写端和 Pages 暂停。普通发布及 `--skip-pages` 仍会启动写端，不能替代此流程。

**GAMESNEWS 生产发布**只用单命令发布脚本 [`deploy/release.sh`](../deploy/release.sh)，不是可选项：在生产主机上、从一个位于目标提交的检出里运行，默认发布 `origin/main`。它把发布收敛为可追溯的流程（校验 `check`/`docker` CI 状态 → 从干净 worktree 构建并注入 `GAMESNEWS_RELEASE` → 暂停 Pages 定时任务与排空服务 → 打标回滚镜像 `gamesnews-app:rollback-pre-<sha>` 并验证数据库/附件备份 → 切换分离头检出与 `.env` 的 `GAMESNEWS_RELEASE` → 执行 `setup` 迁移种子与镜像切换 → 校验 `/api/health` 的 `release`、三容器镜像 ID、`smoke.ts` 与 `mcp-check.ts` → 发布 Pages 并恢复定时任务）：

```bash
bash deploy/release.sh [commit-sha-or-ref]
```

生产目录是分离头检出，由脚本切换版本，**不要在里面 `git pull` 或切到分支拉取**：检出、`.env` 的 `GAMESNEWS_RELEASE` 和实际运行的镜像会互相对不上，运行中的镜像也不会因为拉取而更新。

**上游通用试用的手动更新**（仓库是普通分支检出、没有用发布脚本时）才直接拉取。先按下方 [备份](#备份) 一节备份，构建完成后停止旧服务，再运行迁移和新版服务：

```bash
git pull
docker compose build
docker compose stop api worker web
docker compose run --rm setup && docker compose up -d
```

如需回滚，先停止 `api`/`worker`/`web`，将备份目录中的 `database.dump` 与 `files.tar.gz`（若有）按需恢复并恢复对应 `GAMESNEWS_RELEASE` 与 `gamesnews-app:rollback-pre-<sha>` 标签后再 `docker compose up -d`。

切换开始后，如果站点检查未通过，Pages 定时器保持停用。修复后重新发布会在验证通过时恢复定时器。手动回滚时，先验证恢复的站点，再运行 `systemctl --user enable --now gamesnews-pages.timer`。

迁移检查会比较整个 PR 或这次推送前后的提交。手动运行 Check 时，`migration_base` 填本次变更前的祖先提交 SHA。

迁移成功后再启动服务；迁移失败时先查看错误，不要继续启动。使用 HTTPS 配置的站点继续保留 `--profile https`。旧的 API 和 worker 要在迁移前停下：迁移可能删表删列，旧代码还在跑会出错；正常关闭 worker 会等进行中的付费调用收尾和数据库清理：队列排空最长 470 秒（worker 的 `STOP_TIMEOUT_MS`），`docker-compose.yml` 给 worker 的 `stop_grace_period` 是 515 秒。非 Docker 部署也按“备份、构建、停止 API/worker/web、迁移（`scripts/migrate.ts`）、种子数据（`scripts/seed.ts`）、启动”的顺序更新。

新迁移遇到长期占锁会报出文件名和等待超时，先处理占锁事务，再重跑 setup，不要跳过迁移或改写迁移账本。并发索引创建中断可能留下无效索引：核实报错中的对象后，用 `DROP INDEX CONCURRENTLY <索引名>` 清理该失败索引再重跑；有效但定义不同的同名索引须先核对差异。这些保护不改变上述 Docker 更新顺序，跨旧版本升级仍可能执行历史上的破坏性迁移。

下面按时间从新到旧列出每次更新要注意的事。

#### 分类与标签体系重构（2026 年 12 月 12 日）

- 分类与筛选收口：全站统一使用 6 个互斥内容分类（`releases` / `updates` / `deals` / `hardware` / `industry` / `reviews`），移除 `section` 查询参数及 `industry/sections.ts`、`industry/discovery.ts`；将「只看官方」（`channel=firstParty`）拆为可与任意分类自由组合的独立筛选开关，公开接口版本升为 `6.0.0`。
- 4 层标签与分析结构：结构化输出拆槽位并由严格树形校验生成 4 层标签（细分动作、厂商主体、题材特性、游戏平台，上限 5 个）；预过滤收紧游戏衍生影视/周边与非游戏硬件拦截；信息流卡片自动隐藏与所属分类重复的首个动作标签。
- 无需数据库结构迁移。**有存量数据的站点升级时，必须在首次发布 Pages 前完成分类回填**，避免新筛选页缺少使用旧分类键的历史资讯：
  1. 使用发布脚本升级时传入 `--skip-pages`（脚本会自动暂停 `gamesnews-pages.timer` 并在完成后保持暂停；手工 Compose 升级时先运行 `systemctl --user disable --now gamesnews-pages.timer` 再升级容器）；
  2. 服务就绪后执行零模型成本存量回填（迁移 `analyses`、`editorial_overrides`、`reports` 标准栏目名并重发布 `publications`）：
     ```bash
     docker compose exec -T api node scripts/backfill-taxonomy.ts --dry-run
     docker compose exec -T api node scripts/backfill-taxonomy.ts --apply
     ```
  3. 再次运行 `--dry-run` 确认待更新数为 0 并验证动态站后，再发布 Pages 并恢复定时任务：
     ```bash
     systemctl --user start gamesnews-pages.service
     systemctl --user enable --now gamesnews-pages.timer
     ```

#### GAMESNEWS 切名（2026 年 12 月 11 日）

这次切名采用独立的新 PostgreSQL 和数据卷冷启动。上线前备份并保留旧数据库、附件、部署环境和健康的 Pages 快照供回退；新站只执行迁移并导入初始信源，不导入旧库、附件、管理设置或后台任务。新站核验和回退窗口结束后，再按经审批的清单处理旧资产。

发布环境使用 `GAMESNEWS_*` 配置，Compose 默认项目、数据库和角色都叫 `gamesnews`。Pages 使用 `~/.config/gamesnews-pages/publisher.env` 和 `gamesnews-pages.timer`。保留 `https://gamesnews.top/` 和现有网页、HTTP API、订阅路径。公开接口版本升为 5.0.0，MCP 客户端重新发现工具后使用 `gamesnews_` 前缀，现有 JSON 响应中的 `links.aihot` 字段继续表示站内链接。后台使用新的会话 Cookie 名，管理员需重新登录；收藏、阅读和偏好使用新的浏览器存储键。

#### 读者反馈由 worker 转发

API 保存反馈和附件后返回反馈编号。启用内部飞书推送时，worker 每分钟扫描待处理反馈并转发。发送或上传失败后至少等十分钟再试，重试持续到提交满七天。setup 通过 `0129_feedback_forward_failed_at.sql` 添加可空的失败时间列。升级前已等待转发的反馈会在 worker 恢复后继续处理。

#### 精选校准、Steam 官方 `-100%` 限免与分享图字体/内链优化（2026 年 11 月 25 日）

- 精选门槛与词表：`industry/selection.ts` 将分级门槛校准为 `T1 60`、`T1_5 62`、`T2 64`，并新增 `live_service`（`63`）信源类别；`scripts/seed.ts` 已支持读取 `industry/sources.json` 中的 `selection_class` 写入新库。已有生产部署升级后，请在后台“信源”为单品长线运营官方号手动选择「单品长线运营官号」，并在后台暂停已移除的失效源 `rss-rocket-league`（404）和长期停更的 `json-epic-store-news`；同步启用 `industry/wording.ts` 去营销腔词表，并补齐米哈游、Rockstar、NVIDIA、Atlus/世嘉、`amd` 主题与核心厂商词表。
- Steam 官方限时 `-100%` 永久入库：`apps/worker/src/schedules.ts` 新增每 3 小时运行的 `offers.steam-free` 定时任务（`primeOffers` 启动预热同步补齐）；仅收录经 `IStoreBrowseService` 二次核验原价 &gt; 0、现价 = 0、CNY、非周末试玩与非 F2P 且具备明确未来截止时间的游戏，与 Epic 周免各自独立记录 `freeSources` 状态。无需数据库结构迁移。
- 分享图、内链与镜像发布标识：`site/site.ts` 新增 `freebies`、`rankings`、`picks` 专属 OG 卡片，排行榜/游戏推荐（含 TGA 冠军与其余提名）/喜加一/Steam 史低卡片接入站内搜索内链；`assets/og-fonts/noto-sans-cjk-{400,700}.ttf` 保留同名并裁剪为面向繁日韩缺字的轻量补字子集以降低服务端常驻内存，重启 `api` 后会按文件名/版本自动换新 OG 缓存；`docker-compose.yml` 不再在 `.env` 未设 `GAMESNEWS_RELEASE` 时覆盖镜像内烘入的发布版本。部署新镜像并重启后，建议触发一次 GitHub Pages 发布。

#### 全站（非日报界面）图片加载提速与静态站不可变缓存（2026 年 11 月 20 日）

- 后端档位与预热：`packages/backend/src/media/renditions.ts` 新增 `card-480`（480w）档位及对应 AVIF 变体；`packages/backend/src/media/prepare.ts` 新增 `prepareOffersMedia`、`prepareRankingsMedia`、`preparePicksMedia`、`prepareHotMedia`（由 `apps/worker/src/schedules.ts` 和 `apps/worker/src/main.ts` 在刷新与启动时入队预热）。修复 `modules/game-discovery/game-images.json` 中《Minecraft》失效封面源。
- 前端与动态站：`ContentImage` 支持 `eager` 与 `maxWidth` 候选裁剪；全站页面补齐首屏 `priority`/`eager`、修正 `/hot` 与 `/freebies` 偏宽的 `sizes`，`/rankings` 与 `/picks` loader 仅保留当前视图与切换栏元数据。
- 静态快照与 Service Worker：更新 `deploy/pages/timeline-renderer.bundle.*`、`scripts/export-pages.ts`（首页首屏 15 张分块、按表面裁剪 JSON 宽度候选、剥离冗余 `<source type="image/avif">`、注入 `<link rel="preload" as="image">`）、新增 `deploy/pages/sw.js` 并在 `deploy/pages/static.js` 注册（只缓带哈希 `media/*` 与 `assets/*`，绝不缓存 HTML/JSON）。
- 无需数据库迁移或新增环境变量。部署新镜像并重启后，可执行一次全板块新档位（`card-480` + AVIF）预热：
  ```bash
  docker compose exec -T worker node --input-type=module -e 'const { prepareSurfaceMedia, prepareReportMedia, prepareArticleMedia } = await import("@gamesnews/backend/media/prepare"); const { listReports } = await import("@gamesnews/backend/publication/reports"); const { installModules } = await import("@gamesnews/backend/modules"); const { SERVER_MODULES } = await import("@gamesnews/site/modules/server"); installModules(SERVER_MODULES); const { loadTimeline } = await import("@gamesnews/backend/publication/timeline"); const { loadPool } = await import("@gamesnews/backend/publication/pool"); const { sql } = await import("@gamesnews/backend/db"); try { for (const s of ["offers", "rankings", "picks", "hot"]) console.log(s, await prepareSurfaceMedia(s)); for (const r of await listReports("daily", 7)) console.log("daily", r.key, await prepareReportMedia("daily", r.key)); const f = { channel: "all", category: null, tag: null, section: null }; const tl = await loadTimeline({ ...f, limit: 20 }); const pool = await loadPool({ ...f, page: 1 }); const ids = [...new Set([...tl.cards.slice(0, 20).map(c => c.item.id), ...pool.items.slice(0, 20).map(i => i.id)])]; for (const id of ids) console.log("item", id, await prepareArticleMedia(id)); } finally { await sql.end(); }'
  ```
  随后触发一次 GitHub Pages 发布。

#### 日报图片加载提速与精简配图（2026 年 11 月 19 日）

- 精简日报/周报/月报版面配图：保留头条主图与各版面主条目配图，去掉「今日看点」「相关报道」「快讯」里的重复与密集小图；修复头条无意重复出图的问题（仅在无 `cover` 时以头条条目配图高优兜底），并补全主条目配图与事件页时间线配图的 `sizes="160px"`，避免小缩略图在高分屏请求 `1200w`/`1600w` 大图。
- 动态站后端：日报、周报、月报出刊后在同事务自动入队预热头图、主条目所需小图、信源头像及 AVIF 变体；`media.prepare` worker 并发度提升为 `2`，同图多尺寸变体并行生成。
- 反向代理与静态导出：`deploy/Caddyfile` 将 `/api/img-proxy` 直接转发给 `api:3001`（`docker-compose.yml` 的 `caddy` 服务同步依赖 `api`）；GitHub Pages 导出 `report-data/*.json` 仅保留前端实际读取的导航元数据，不再重复写入和抓取未渲染的 `report` 配图。`deploy/pages/publish.sh` 与 `deploy/pages/retain-assets.py` 改为 `--filter=blob:none --no-checkout` 局部克隆并按需签出近期退役资源，避免仓库图片增长后每次发布重复下载全量历史媒体导致超时。
- 无需数据库迁移或新增环境变量。部署新镜像并重启 Caddy 后，若需立即预热存量近期日报图片（需在 `COLLECT_ENABLED=true` 的容器内运行，例如预热最近 7 期日报），可执行：
  ```bash
  docker compose exec -T worker node --input-type=module -e 'const { listReports } = await import("@gamesnews/backend/publication/reports"); const { prepareReportMedia } = await import("@gamesnews/backend/media/prepare"); for (const r of await listReports("daily", 7)) console.log(r.key, await prepareReportMedia("daily", r.key));'
  ```
  随后重新触发一次 GitHub Pages 发布，让静态快照同步生效。

#### 独立「游戏推荐」与 20 大类型 Steam 热度「排行榜」（2026 年 11 月 18 日）

原排行榜中的 3 份场景推荐（情侣双人、小朋友 Switch 游戏、3A 入门）与历年 TGA 年度游戏（2014–2025）迁至独立板块「游戏推荐」（`/picks`、`/picks/:slug`、`GET /api/site/picks`、`GET /api/site/picks/:slug`），并在电脑侧栏与手机“我的”页新增入口；每款推荐游戏补充权威媒体深度评测原文链接与提炼中文简述，静态页面只读不调用模型。

`/rankings` 与 `/rankings/:slug` 重新设计为覆盖全部 20 个游戏类型的 Steam 国区当前热销前十排行榜（页面顶部 20 类型芯片切换直看 Top 10），数据由 worker 通过 Steam 官方 `IStoreQueryService` 接口每日（北京时间 09:25 定时任务 `rankings.steam-genres` 及开启采集时启动预热 `primeRankings()`）写入 `settings` 表的 `'rankings.snapshot'`。无需数据库迁移或新环境变量；部署上线后先核实 `refreshGenreRankings()` 已生成完整 20 类榜单并由公开接口返回 200 条记录，再触发重新发布 GitHub Pages。

#### Steam 国区热销史低最多展示 100 款（2026 年 11 月 18 日）

采集器改用 Steam 国区热销折扣结果（`filter=topsellers`），保持商店排序，并沿用同 App、同商店、同地区及人民币价格核对。动态站和 Pages 只展示前 100 个符合条件的游戏，每页 20 款，最多 5 页，不生成空白页；更多优惠跳转 IsThereAnyDeal。旧折扣排序快照保留到首次成功的热销采集，但不会被标成热销。部署 worker、API 和 Web 后，确认 `refreshSteamStoreLows()` 已成功并且公开接口返回热销列表，再重新发布 Pages。无需数据库迁移或新环境变量。

已部署 `dc438b9`：候选镜像按提交校验了 12 个改动文件；恢复库演练（`publications` 805、`settings` 11，`offers.snapshot` 与导出逐字节一致）与隔离站点上的真实采集（100 款热销史低）先通过，随后切换镜像、执行 setup、读取 `/api/health` 的 release、调用 `refreshSteamStoreLows()` 并由公开接口确认 100 行。Pages 输出 `f5bae9f` 已部署：`freebies/steam/` 与 `page/2`–`page/5` 各 20 款、共 100 个不同 App，`page/6` 为 404，更新日志含本次条目。回滚镜像 `gamesnews-app:rollback-pre-dc438b9dd69fa72ee0fb977c16141f6dfb55f068`，备份在 `~/apps/gamesnews-backups/2026-11-18-dc438b9-final`。

#### 免费领取收敛为 Epic 与 Steam 当前史低（2026 年 11 月 18 日）

免费领取页移除 PS Plus 会员权益与 GamerPower 自动采集、来源状态；GamerPower 仅保留 `https://www.gamerpower.com/giveaways` 外链，第三方条件以原站为准，不写入快照、不显示本站收录数。FreeToGame 已在上一轮清理，本轮不重复计数。页面只展示已核实的 Epic Games Store 官方限免；会员权益、试玩和 F2P 目录不作为喜加一。

Steam 史低新增“正在史低”：采集 Steam 中国区当前游戏折扣（`category1=998&specials=1`），用精确 AppID 映射到 ITAD，再读取 `country=CN&shops=61` 的商店历史低；只保留当前价不高于 ITAD Steam 国区史低、同一 App、CNY、有低价日期的游戏。全站总数写入 `steamLowTotal`，页面按折扣展示前 1000 款并分页，静态导出前 10 页；DLC、捆绑包、美元价和跨店价格不参与。ITAD 记录不保证覆盖自发售以来全部历史，本站跟踪最低也不包含此前历史。

升级：先备份数据库、数据卷和当前镜像；部署新 worker/api 后运行 `docker compose exec -T api node scripts/retire-offer-sources.ts` 预览，确认删除 PS Plus/GamerPower 条目及来源状态、Steam 数据未变后加 `--apply`，再 dry-run 应为 0。随后触发一次 `refreshSteamStoreLows()` 并发布 Pages。新增定时任务 `offers.steam-lows` 每天 09:40（北京时间），不调用模型；未配置 ITAD key 时保留本站跟踪最低，不生成“正在史低”列表。无需数据库迁移或新环境变量。

#### 移除 FreeToGame 与图片清晰度修复（2026 年 11 月 18 日）

> 当时的 `scripts/remove-freetogame.ts` 已由 `scripts/retire-offer-sources.ts` 取代；以下是上一轮上线记录。

移除 FreeToGame 的 Windows F2P 目录采集和来源状态，不影响 Epic、PlayStation Plus、GamerPower、Steam 当前价格及已记录的历史价。已有部署须先备份 `settings` 中的 `offers.snapshot`，再执行本次提供的定向清理脚本（先 dry-run 核对，后显式 `--apply`）；这是删除已收录目录数据的操作，回退代码不会自动恢复目录。不要清空整个优惠快照或数据库。

替换旧 worker 和 API 后执行 `docker compose exec -T api node scripts/remove-freetogame.ts` 核对范围，再运行同一命令加 `--apply`。最后再次 dry-run，应报告目标条目和来源状态均为 0；其他来源和价格历史须与备份逐项一致。后续快照读取、写入及旧文件导入也会排除已退休目录，防止旧数据重新公开。

内容卡片统一横向比例，详情头图保留原图比例；公开图片投影提供更大的响应式候选，静态快照须重新导出并保存新图片，不能只替换样式。机核旧记录中带 200 像素缩放参数的缩略图通过显式维护脚本验证原图后升级；仅调整图片元数据，不重跑模型、不修改新闻时间和正文。原站只有低清图片时不会插值放大后冒充高清。

存量图片维护使用 `node scripts/upgrade-card-images.ts --limit 1000` 离线盘点；加 `--verify` 联网验证但不写入，加 `--apply` 验证后只更新图片。联网模式需显式设置 `COLLECT_ENABLED=true`，同时保持 `MODEL_CALLS_ENABLED=false`；沿用正式容器的安全 DNS，不放宽私网访问限制。先在恢复副本核对前后解码尺寸及正文、时间、revision、公开记录不变，再备份后执行生产操作。预算停止时按输出 cursor 用 `--after <id>` 续跑；没有可靠更大图的记录保留原图并单列，不能计为高清升级成功。

本次上线验收：功能提交 `be65b7693c88fd915bfbffbc74f6102b19a0e9bc`，源码 CI `44137574937` 成功；Node 24 精确归档复验为后端 1249 通过、1 跳过，standalone 295/295、Web 100/100，类型检查与构建通过。三服务镜像一致，切换前最终备份已隔离恢复并核对优惠快照一致。生产清理 354 条目录和 1 条来源状态，其他活动及 Steam 价格历史不变；65 张配图升级，文章非图片字段、公开记录和署名逐项未变，仍有 14 张受原生分辨率限制小于 720 像素，不插值冒充高清。Pages 输出提交 `8ae7cb4cbed8b6c3ebb16591db789f0ea1b62140`，部署 `44142449629` 成功；公开页桌面和手机无 FreeToGame，卡片比例一致，原 200 像素机核题图在公开详情实际取得 1600×900 图片。worker 与发布定时器已恢复，生产 smoke 全通过；回滚镜像保留为 `gamesnews-app:rollback-pre-be65b7693c88fd915bfbffbc74f6102b19a0e9bc`。

#### 免费活动独立来源与类型（2026 年 11 月 17 日）

免费活动增加 FreeToGame Windows 长期免费/F2P 目录和 PlayStation Blog 美服 PS Plus 月度权益，无新增密钥、环境变量或数据库迁移。F2P 不是限时赠送或永不收费的承诺；会员权益需有效订阅，其他地区不能从美服公告推定。每项保留来源回链、条件和各自的封面。只有日期、没有截止时区的来源保留原始日期，不补 UTC；为避免过期误报，截止日期到来前保守停止展示。来源公告格式无法识别时报告失败，不猜测权益。

各来源独立保存最后核查、最后成功时间和状态；成功空结果只替换该来源，失败保留该来源仍有效的旧记录，不清掉其他平台。GamerPower 的 HTTP 201 按文档视为成功空结果，不将 Early Access 或未核实的 Game 自动当作永久领取。部署后执行一次 `refreshFreeOffers()` 和 `refreshMoreFreeOffers()`，再发布 Pages；网页及 Pages 只读快照、不调用外部采集或模型。动态站与静态站均按限时领取、试玩、会员权益、F2P 排序展示，来源目录并非全平台清单。

#### ITAD Steam 国区历史价格（2026 年 11 月 17 日）

新增选填的 `ITAD_API_KEY`，在 [ITAD 应用页](https://isthereanydeal.com/apps/) 免费注册应用获得，遵守其公开 API 使用条款。密钥放在后端环境或现有 `collectors.env` 凭据组，不能放进前端、Git 或 Pages 发布配置；不要在命令参数或日志里回显密钥。不填时保留原有 Steam 国区跟踪最低价功能，不会请求历史价格服务。没有数据库结构迁移，也不删除本站已有的 CNY 最低价和日期。

每日 Steam 价格任务在更新当前 CNY 价格后，用精确 Steam AppID 映射查询 `/games/storelow/v2?country=CN&shops=61`，并用游戏详情核对 AppID 和原始来源链接；不使用跨店历史最低或货币换算。历史价单独保存来源、币种、低价发生时间及核验时间；发生时间不是历史覆盖起点。页面标为“ITAD记录史低”，只代表提供方收录记录中的最低，不保证发售以来全部历史，豪华版、升级包和捆绑包不由基础 App 的记录推定。

历史接口故障保留之前已核实的历史记录及原核验时间；Steam 本次成功取得的价格仍保存，任务报告来源失败。升级后重新创建 worker 使新环境生效，执行一次 `docker compose run --rm worker node --input-type=module -e 'const { refreshSteamPrices } = await import("@gamesnews/game-discovery/backend/jobs/offers"); await refreshSteamPrices();'`，然后触发 Pages 发布。网页和 Pages 只读已有快照，读者访问不消耗 API 配额；Pages 保存署名、来源链接和数据，不包含密钥。升级前仍须备份、恢复验证并保留回滚镜像；生产环境不要执行 `docker compose down -v`。

#### Steam 国区价格口径修正（2026 年 11 月 17 日）

移除美元跨店最低价采集和定时任务。优惠与价格快照改存 PostgreSQL `settings` 的 `offers.snapshot`，不再由多个进程读改写同一 JSON 文件；没有数据库结构迁移。首次读取会一次性导入数据目录中的旧 `offers.json`，仅文件不存在时建立空快照；损坏或读取失败会报错，不覆盖旧数据。导入时去掉旧 `usdAllTimeLow`、币种不明确的价格和未经核实的旧免费许可；已有人民币记录及其跟踪起点保留。

升级前备份数据库和数据目录，停止旧 API/worker 后启动新版本。核对数据库快照中的人民币历史条目和旧文件一致后，将旧 `offers.json` 移到私有部署备份目录，避免把它误当作仍在更新的文件。回滚到文件版时须先停新服务并核对数据库里的新增记录，不得直接恢复旧文件丢掉新价格。完整的 Steam 中国区历史最低价尚未接入，页面只显示本站跟踪期内的最低价。

#### 新闻与游戏配图、Pages 全量媒体（2026 年 11 月 17 日）

两个在线迁移（`0127`、`0128`）给 `articles` 加可空的 `cover` 和 `card_image`（jsonb），旧数据不动，setup 自动执行；没有新的必填环境变量。

- 普通公开新闻在发布时自动排队准备代表图（沿用现有的媒体下载安全边界和请求预算）；历史文章用 `scripts/backfill-images.ts` 补：默认只读清单，`--apply` 才写入，`NODE_ENV=production` 时拒绝 `--apply`。先在备份恢复的隔离库核对结果，再到生产显式执行 `docker compose run --rm -e NODE_ENV=development worker node scripts/backfill-images.ts --apply --limit 1000 --batch 50`。逐条输出处理结果：没有可用图片的文章如实记为 missing 保留无图，不算成功也不算失败；补图不改标题、正文、时间和 revision。
- 游戏条目（喜加一、Steam 折扣、TGA 榜单、编辑推荐）的封面来自 `modules/game-discovery/game-images.json` 的官方图，重名歧义时留空，不用相似图顶替。
- Pages 导出从“只存前 40 张图”改为保存快照实际引用的全部媒体（本站目前一次约 1500 张、20 MB，仍受 800 MB 预算约束），一次发布要几分钟：`deploy/pages/gamesnews-pages.service` 的 `TimeoutStartSec` 从 5 分钟放宽到 15 分钟。已部署的站点升级后要把新的 service 文件安装到 `~/.config/systemd/user/` 并 `systemctl --user daemon-reload`，否则发布会在导出中途超时。
- Steam “史低”按本站开始跟踪以来的最低价计算，页面标注跟踪起点；游戏恢复原价或跌出热门榜不再丢掉已记录的最低价。

#### 百度主动推送（2026 年 11 月 8 日）

没有迁移。新增两个可选的环境变量 `BAIDU_PUSH_ENABLED` 和 `BAIDU_PUSH_TOKEN`：站点在百度搜索资源平台验证后，把「普通收录 · API提交」推送地址末尾的 token 填进 `BAIDU_PUSH_TOKEN`，开关设成 `true`，worker 每小时把新出现的页面推给百度。第一次只记下已有页面、不推送（它们靠站点地图），之后每个地址只推一次，不超过百度当天给的配额；连续失败一天会出现在每天的跟进清单里。不用就不填，什么都不会发出去。

#### 站长平台的网站验证（2026 年 11 月 8 日）

没有迁移，没有新的环境变量。`site/site.ts` 新增 `SITE.siteVerification`：百度、必应、360、搜狗、神马、头条等站长平台给的 HTML 标签验证码按“meta 名 → 验证码”填进去，就会出现在首页的 head 里；验证通过后也要留着。自己维护 `site/site.ts` 的站，合并时加上这一行，用不到就写 `siteVerification: {}`；不加的话构建会报找不到 `siteVerification`。

#### 页脚的“由 AIHOT 驱动”（2026 年 11 月 8 日）

没有迁移，没有新的环境变量。`site/site.ts` 新增 `SITE.poweredBy`：填了就在侧栏底部和“我的”页底部显示“由 X 驱动”并链到它的网址，模板默认链回 AIHOT。自己维护 `site/site.ts` 的站，合并时把这一行加上；不想显示就写 `poweredBy: null`。不加这一行构建会报找不到 `poweredBy`。

#### 搜索结果里的标题（2026 年 11 月 8 日）

没有迁移，没有新的环境变量。`site/site.ts` 新增必填的 `SEO_TITLES`：热点榜、全部动态、Agent 接入页、关于页、日报周报月报的最新一期和主题页在搜索结果里的标题，读者会搜的词在前，页面自动在最后接上“ · 站名”；首页仍用 `SITE.homeTitle`。自己维护 `site/site.ts` 的站，合并时把模板里的这一段复制过去，再换成你行业的说法；不加的话构建会报找不到 `SEO_TITLES`。

#### 钉钉内容推送（2026 年 11 月 6 日）

新增一个可选的推送渠道：精选卡片可以推到钉钉群（自定义机器人，markdown 消息，支持加签）。没有迁移必做事项，`setup` 启动时自动执行；已有的飞书推送部署升级后行为不变。要用的话在 `.env` 里设 `DINGTALK_CONTENT_PUSH_ENABLED=true` 和 `DINGTALK_PUSH_WEBHOOK_URL`（机器人开了加签再设 `DINGTALK_PUSH_SECRET`），然后到后台“设置 → 通知目的地”启用“钉钉内容群”，与飞书内容推送互相独立、可同时开。详见 `.env.example` 里的说明。

日报缺期告警按北京时间的具体日期跟踪，跨午夜不会自动恢复；只有对应日报存在才发恢复通知。新缺期检查最近 7 个日历日（含今天），不早于最早的日报或 reports.compose 运行记录；没有历史记录时只检查今天。已告警的日期在这 7 天里一直跟踪，关闭采集/模型或 worker 启动宽限期也不会把缺期当成恢复；超出 7 天仍没有日报的，发一条“没能补出、停止提醒”后不再提醒。窗口结束超过 48 小时且既没有条目也没有已评判报道的历史空窗，出刊会跳过且不再报缺期，已有的这类缺期告警在下一次检查静默关闭；窗口结束不超过 48 小时或窗口内有条目（含补入条目）时，缺期仍照常告警。旧的 report.daily 状态自动按首次告警时间迁移，保留提醒间隔。出刊后两小时告警、每小时提醒及飞书开关保持不变；无需数据库迁移。自定义 responder 若按旧 `report.daily` 精确匹配，需改为识别 `report.daily:YYYY-MM-DD` 日期键。

#### 读者文字的改用词（2026 年 10 月 9 日）

没有迁移，没有必填的新环境变量。行业包多了 `industry/wording.ts`（读者文字里不用的词，模板里是空的）和提示词 `mend-wording.md`；合并时这两个文件随更新带进来，自己的行业包没有冲突。词表空着就不查、不多调用模型；写了词以后，用了这些词的标题、摘要、推荐理由会多一次模型调用（模型步骤“改用词”，可用选填的 `WORDING_MODEL` 单独选模型）。说明见 [把它改成你的行业](customize.md)。

#### 导航里可以不放某些入口

没有迁移，没有新环境变量。`site/site.ts` 多了 `NAV.hidden`（目前只支持热点榜 `"/hot"` 和主题 `"/topics"`，见 [把它改成你的行业](customize.md)）；框架从 `@gamesnews/site` 读它，**自己维护 `site/site.ts` 的站，合并时照模板加上 `NAV`**，不加通不过类型检查。模板里是空的，导航和原来一样；隐藏入口不会关闭页面或公开接口。

#### 原帖展示与引擎同步（2026 年 10 月 6 日）

没有新增必填环境变量或数据库迁移。自己维护 `site/site.ts` 的站点需补上 `REPORTS.quiet`，可对照示范配置：日报时段内有资料经过评判、但没有新大事时照常出刊，用这两句做标题与导语；导语的 `{start}`、`{end}` 是时段起止。没有任何条目且没有资料经过评判仍算采集或判断失败，不伪装成平静的一天；其中窗口结束超过 48 小时的历史空窗直接跳过不补发，不超过 48 小时仍算失败重试，窗口内有补入条目时照常出刊。

空正文、纯链接的 X 帖子保留原来的链接、图片和引用，不调用写作或翻译模型；来源允许展示全文时，纯图片帖子也可以显示，现有展示与再分发许可继续生效。已取得实际正文的 X 长文照常处理。旧译文也不会再出现在这些原帖的公开页面里。已生成过错误标题摘要的帖子，可在更新后用 `packages/backend/src/publication/publish.ts` 的 `publishArticle(id)` 重建公开内容，不需要重新调用模型。

MCP 的 `subscriptions/listen` 现在立即返回 HTTP 404 和 JSON-RPC `-32601 Method not found`。服务从不推送变更，普通工具调用照常使用；客户端收到这个回答后不应重试建立常驻订阅。

无需数据库的测试是 `*.standalone.test.ts`：`npm run test:standalone` 单独运行这些文件，不需要 PostgreSQL，CI 里也是一道单独的门禁；页面类测试会启动构建后的站点，所以要先 `npm run build -w @gamesnews/web`。`npm test` 运行全部后端测试（同样包含这些文件），需要 PostgreSQL，只给需要数据库的文件建副本。

#### 社区修复、时间规则与读取优化（2026 年 10 月 4 日）

公开接口版本仍是 4.0.0。没有必填的新环境变量；新增一个选填的 `LLM_REASONING_TOKENS`，见下面 `site/models.ts` 一条。

**开关只认 `true`**：`.env` 里所有 `*_ENABLED` 开关（`COLLECT_ENABLED`、`MODEL_CALLS_ENABLED`、`FEISHU_*_ENABLED`、`INDEXNOW_SUBMIT_ENABLED` 等）只有写成小写的 `true` 才打开。以前写 `1` 或 `TRUE` 也算打开，现在都当作关闭；升级前检查 `.env`，改成 `true`。

**迁移**：新增七个迁移，按上面的步骤等 setup 跑完即可。它们都不删数据，不重写文章或已有向量，也不调用模型；迁移按完整文件名记账，编号相同的不同文件各自执行。

- `0055_publication_selected_published_idx.sql`、`0056_analyses_composite_id_idx.sql`、`0056_publications_pool_category_timeline_idx.sql`、`0057_publications_pool_channel_timeline_idx.sql`：并发建立查询索引，不阻塞正常读写。
- `0056_publication_release_selection_stats.sql`、`0057_analyze_publication_release_selection.sql`：为公开列表创建并收集查询统计。
- `0083_publications_selected_source_idx.sql`：并发建立按信源统计精选的覆盖索引，减少后台统计时的读取。

这次连同这些索引一起减少了公开读取与事件召回的数据库开销，接口内容、搜索权重和事件候选范围不变。

**自己改过这些文件的站，合并时对照新文件**：

- `site/site.ts` 多了几项：
  - `EDITION_TIMES`、`EDITION_WHEN`：日报、周报、月报的出刊时间，原来写死在代码里；排程、日报的时间窗口、缺期告警和提到时间的文案都读它。`public/` 里的文件用占位 `{{dailyTime}}`、`{{weeklyTime}}`、`{{monthlyTime}}`。
  - `ITEM_COPY`：推荐理由叫什么，网页和分享图上显示不显示评分。
  - `REPORTS.descriptions`、`entry`、`metricUnits`、`shareUnit`：报告页面的描述和版面上的说法。
  - `ABOUT`、`CARDS` 里提到出刊时间和推荐理由的文案改成引用上面几项。
  - `DEPLOYMENT.directImageHosts` 改名为 `directFetchHosts`，采集和图片共用这份直连名单。
  - `SITE.feedbackLead`、`SITE.feedbackEmailHint`：反馈页标题下的一句话和邮箱框提示，原来写死在代码里。
  - `SITE.psb`：可选的公安备案号，未办理或不适用时填 `null`。
  - `ABOUT.lead` 里 `{sources}` 两边不再写空格，页面会自动加。
- `site/models.ts`：评分调用参数现在由具名预设的 `scoreCall` 配置；保留 `glm-5.3-flash-selection` 时同步示例中的温度、输出额度和超时。已有自定义模型没写这一项时沿用引擎默认值。
- `site/models.ts` 的 `ModelPreset` 和 `site/site.ts` 的 `Founder` 类型统一从 `@gamesnews/contracts/site-config` 导入，原有站点配置值保留；自定义过这两个文件时同步类型导入，避免漏掉引擎新增的可选字段。
- 数据库迁移遇到正在导出的 `pg_dump` 会先等待，最长与 worker 排空时间相同；超时后在执行这条迁移前退出，等导出结束后重跑更新命令。其他占锁仍快速报错。
- 迁移会删除已停用的 `translation_attempts.request_tag` 列；翻译正文、尝试记录和付费回执保留。来源发布时间的原始精度另行保存，旧资料无法确定的精度保持未知，不把零点自动当作来源只写了日期。
- `site/models.ts`：推理模型的额度改成明确配置。默认模型设 `LLM_REASONING_TOKENS`，具名模型写 `reasoningTokens`。原来只有名字以 `-think` 结尾的具名模型会多给 4000，这个做法去掉了；自己加过这类模型的，补上 `reasoningTokens: 4000` 才保持原来的额度。推理模型把额度用光时，报错会写明 `finish_reason=length` 和该改哪一项。
- `industry/prompts/story-digest.md`：事件概览换了写法，第一句讲清核心变化和目前的结论，再补必要背景，分成短段，不按日期复述下方的时间线，不评论报道本身，也不再写死行业。已有综述不会被批量重写，随新报道逐步换成新写法；想让某几个事件立即重写，见 [综述评测](story-digest-evaluation.md) 的最后一节（`rewriteStoryDigest`，每个事件一次模型调用）。
- 自己维护的 Compose 文件可以删去 `LOCAL_ROUTER_URL`：分享图预热现在直接复用后端渲染器，不再请求固定的本机端口，没有代码再读这一项，自带的 `docker-compose.yml` 已经去掉。分享图地址、格式和缓存约定不变。

**采集与发布时间**：

- **首次导入之后不再收信源的存档**：以前新信源首次导入后，第二次抓取会把订阅里剩下的旧条目全部当历史内容收进来，逐条付费分析（示范源一次就有上千条）。现在之后的抓取只收发布时间在信源第一次导入前 48 小时以内或之后的条目；没有日期的照收，X 账号不受影响，见 [信源](sources.md#规则旧文不刷屏) 的“旧文不刷屏”。升级前已经收进来的旧条目按原文时间归档，不进“今天”和日报，分析也早已跑完，不用处理。
- **没有可信发布时间的新资料先不公开**：先不进公开列表、精选、报告、热点和推送，从原信源或原文页读到日期后再判断新旧。日期未知时，文章页、结构化数据和 Agent Markdown 标“收录时间”，RSS 不写 `pubDate`；OpenAPI 注明事件时间线和日报快讯的 `publishedAt` 这时是收录时间。
- **JSON 接口里不带时区的时间**（如 `2026-09-30 17:43:58`）按信源的 `publishedAtUtcOffset` 读，默认 `+08:00`。以前按服务器时区读，Docker 里是 UTC，所以已有这类信源的新条目时间会提前 8 小时，变成正确值。
- **文章页日期使用同一来源时区**：详情页补日期与正文提取先用 `detail.publishedAtUtcOffset`，未设则继承信源的 `publishedAtUtcOffset`，再默认 `+08:00`。只作用于之后的采集和补日期，不批量重写已有发布时间。
- **详情补全**：失败或超出本轮次数限制的日期、标题、摘要会在后续采集中补齐，已确认的正文保持原样；信源请求成功却漏掉日期、标题或正文时也会补全，并记进信源健康。Jina 详情规则要与实际返回格式匹配；固定采集起点、Intercom 日期章节及视频描述的配置见 [信源](sources.md)。
- **视频播放页不当正文**：对所有信源生效，YouTube、Vimeo 播放页不再作为文章正文抓取，YouTube 视频页也不再被当成图片。RSS 的视频描述只作摘要，订阅直接提供的真实文字保留。升级不会批量删除或重新分析已有正文；旧视频记录混入播放器导航的，先逐条核实，可在后台“内容诊断”的详情页设为仅摘要，停止展示错误正文。
- **RSS**：确认摘要就是全文的文字订阅可以设 `summaryIsBody`（Atom 的 `summary` 也算）。没有网页的播客单集，原文链接改为音频或视频文件，不再去抓网页。
- **预览和正式采集用同一组过滤**：后台“预览抓取”也套用地址前缀、分类、噪声词、地址改写和 `publishedAfter`，预览里看到的条目就是正式采集会存下的。
- **关掉采集后不再取信源图标**：`COLLECT_ENABLED` 不是 `true` 时，每天 04:40 取信源图标的任务也停下，不再访问信源网站。
- **已核实的历史日期可以纠正**：运维脚本先调用 `admin/content.ts` 的 `previewPublicationDateCorrection`，再按预览给出的版本和校验值调用 `correctPublicationDate`，并记录操作者与理由。只接受新旧日期都早于七天窗口的明确更正；保留材料修订、选稿与归组，不重跑模型。材料或日期已变化，或这次纠正会改变其他公开决定时，会拒绝操作并要求重新核对；没有批量回填，也没有新增公开接口。
- **公开评分可以人工更正或撤销**：后台内容详情支持“按模型”“撤销评分”“人工评分”。人工评分接受 0–100，撤销评分使公开值为 `null`；清除评分覆盖后恢复已保存的模型分数。更正要填写理由并核对版本，保留原始分析和审计记录，同步更新网页、API、RSS、Agent Markdown 与 MCP，不重跑模型。既有文章不会因升级而批量改分或重新入选。

**公开出口**：

- **按类别筛选按 `PUBLIC_CATEGORIES` 走**：API、RSS 和 MCP 的 `category` 取所有在公开接口里算作这一类的类别。不合并分类的站（默认就是），按 `tip` 查不再带出观点；没有 `tip` 类别的行业也能通过类型检查。
- **往期报告仍需重新验证**：日期、周和月份确定的是哪一期，不代表内容永久不变。报告保留出刊时写下的标题和摘要，来源名和引用时间跟随当前公开资料；已撤回的引用及依赖它的导读、封面不再分发。保留报告副本的客户端在 `Cache-Control` 到期后带 `If-None-Match` 重新请求。
- **自行配置过 Nginx 或 CDN 缓存的站点要检查规则**：按 [配域名和 HTTPS](#配域名和-https) 末尾的要求核对，并在更新时清理这些路径已有的代理和 CDN 缓存，包括接入说明 `/api/v1/agent` 和 `/openapi-v1.json`。
- **站点地图重建失败时不再无限沿用旧文件**：进程、磁盘副本和 HTTP 响应共用原来的五分钟期限，过期且无法重建时返回 `503` 和 `Retry-After`。MCP 继续使用 `no-store`；API 和 Agent 内容到期后重新验证。

**工具与修复**：

- **综述评测**：`scripts/eval-story-digests.ts` 从库里导出真实事件，在同一批事件上把现有提示词和候选提示词并排跑，见 [综述评测](story-digest-evaluation.md)。三个评测脚本共用 `scripts/eval-tools.ts`；`eval-selection.ts` 的 `--n`、`--concurrency` 和模型名写错时直接报错。
- **迁移不阻塞读写**：新迁移每个文件只放一条允许在线执行的语句，不整表回填或重写，建索引用 `CREATE INDEX CONCURRENTLY IF NOT EXISTS`；CI 用 `scripts/check-migrations.ts` 检查。统计维护只针对明确的表和列，规则见 [架构](architecture.md#数据库迁移)。
- MCP 请求有大小上限，错误日志去掉凭据。
- 桌面侧栏放大后显示细滚动条。
- 测试按每一步实际的提示词认请求、从 `industry/selection.ts` 读门槛，换行业改写提示词和门槛后不再误报；架构测试不再受路径分隔符影响。

#### 站点文件搬进 `site/`（2026 年 10 月 4 日）

公开接口没有变化，版本仍是 4.0.0。

- **站点自己的文件从 `industry/` 搬到了 `site/`**：`site.ts`、`models.ts`、`brand/`、`pages/`、`public/`、`changelog.json`。`industry/` 只留行业知识：`taxonomy.ts`、`topics.json`、`sources.json`、`prompts/`、`selection.ts`。自己改过这些文件的，合并时把改动挪到 `site/` 下的同名文件。
- **`site.ts` 多了几项**，都可以不填：`SITE.github`、`SITE.llmsIntro`、`SITE.rootIcons`，`POLICY.terms.license`、`POLICY.terms.headers`，`ABOUT.termsAnchor`（二维码卡片可以写 `alias`），以及 `ACCESS`、`ADMIN`、`DEPLOYMENT`、`FEED_COPY`、`PUBLIC_CATEGORIES`，说明见 [把它改成你的行业](customize.md)。`PUBLIC_CATEGORIES` 取代了 4.0.0 时的 `publicAs`：原来在类别上写 `publicAs: "tip"` 的，改在 `PUBLIC_CATEGORIES.merge` 里写（键是这个类别的 key，值是 `"tip"`）。
- **`DEPLOYMENT.requiredSecrets`** 是生产 API 启动时额外检查的凭据清单，默认空；基本会话、图片签名和管理员登录校验仍然生效。只有你的部署要求某个可选集成必须配置时才填写。
- **只属于你这个站的功能可以做成模块**：放进 `modules/<名字>/`，在 `site/modules/` 的清单里启用，见 [架构](architecture.md) 的“模块”。框架本身不带模块。
- **Agent 接入页默认打开 MCP**，页面列出 MCP、RSS 和 API 三种接入方式。Agent Markdown 接口仍在 `/api/v1/agent`，可从页面下方“Agent 使用说明”进入。
- **图片代理可以设流量上限**：`IMGPROXY_UPSTREAM_MB_PER_MINUTE`、`IMGPROXY_UPSTREAM_GB_PER_DAY`（或 `site.ts` 的 `DEPLOYMENT.imageUpstreamBudget`），默认不设。
- **修复**：同样的数据每次给出同样的字节（排序遇到并列时补上唯一的次序，API 和 RSS 的 ETag 不再无故变化）；网页转给 api 的请求不再带上逐跳头，`Connection: close` 不再让下一个 POST 失败；`llms.txt` 的接入方式按实际数，不再写成四种。

#### 升级到公开接口 4.0.0（2026 年 10 月 3 日）

- **模型榜、Codex 重置监控和主题页的大事记不再是框架的一部分**，只留在 AIHOT 上。页面（`/leaderboard`、`/codex-reset`）、接口（`/api/v1/codex-resets`、`/api/v1/codex-resets/recent`、`/api/v1/agent/codex-resets`）和 MCP 工具 `<前缀>_get_codex_resets` 都去掉了，MCP 和 `/openapi-v1.json` 的版本号升到 4.0.0。迁移 `0053` 删掉它们的表（`lb_*`、`monitor_*`、`fx_rates`）和设置，定时任务及其执行队列在 worker 启动时自动撤掉，后台运行记录继续保留；要留这些数据的，升级前先备份。公司主题页的标志改成公司名的首字母。
- **行业包有几处变化**，自己改过 `industry/` 的站，合并时对照新文件补上：
  - `site.ts` 多了 `topicsTitle`、`feedbackExample`、`keywords`、`since`、`interfaceVersion`、`POLICY`（使用规则和隐私说明两页的名字与简介、X 帖子算不算全文）、`ABOUT.description`、`ABOUT.sourcesFallback`、`AGENT`、`REPORTS`、`ALERTS`、`SOURCE_DEFAULTS`、`COMMUNITY_FEEDS`、`CARDS`；作者块的两张二维码卡片加了 `kind`，`ABOUT.copyright` 改成反馈页链接前后的两段。
  - 新增 `models.ts`：具名的模型和每一步默认用哪个，原来写在代码里。
  - 网页左上角的标志从 `apps/web/app/components/Logo.tsx` 搬到 `industry/brand/Logo.tsx`（后来搬到 `site/` 下，见上方）。
  - 新增 `public/`：`robots.txt`、`manifest.webmanifest` 原来在代码里生成，OpenAPI 说明原来在 `reference/`，现在都是这里的文件。原来填了 `contactEmail` 就会生成的 `/.well-known/security.txt`，现在要自己放一份 `public/.well-known/security.txt`（后来搬到 `site/` 下，见上方）。
  - 删掉了 `features.ts`、`chronicle.ts` 和 `chronicles/`；`topics.json` 里的 `orgNames`、`leaderboardProvider`、`chronicleTerms` 不再使用，可以删掉。
  - `taxonomy.ts` 的类别可以写 `feedLabel`（分类 RSS 标题里的名字，示例站用“AI 模型”这样的说法）；`ENTITIES` 加了几家公司。当时类别上还可以写 `publicAs`，让它在公开接口里并进另一类；这个字段后来删掉了，改成 `site/site.ts` 的 `PUBLIC_CATEGORIES.merge`（见上方），再写 `publicAs` 通不过类型检查。
- **推送接口的限流可以设置**：`/api/ingest/items` 每个客户端每分钟最多推几次由 `INGEST_RATE_LIMIT` 决定，`docker compose` 默认 10，和以前一样；不用 Docker 时默认不限，前面没有代理限流的话在 `.env` 里设上。
- **不再使用的环境变量**：`ARTIFICIAL_ANALYSIS_API_KEY`、`MONITOR_MODEL`，可以从 `.env` 删掉。

#### 升级到公开接口 3.0.0（2026 年 10 月 3 日）

- **安全阀默认关**：`COLLECT_ENABLED`、`MODEL_CALLS_ENABLED` 只有写成 `true` 才打开，没写就是关。用 `scripts/init-env.ts` 生成的 `.env` 已经有这两行（模板和生成的 `.env` 里现在默认都是 `false`，生产环境要显式改成 `true`）；自己写的 `.env` 没有的话要补上，否则升级后不再采集、不再调用模型。
- **周报月报接口换了形状**：`/api/v1/weeklies`、`/api/v1/monthlies` 的列表和每一期都带 `periodStart`、`periodEnd`，正文改成 `sections[]`（每栏 `label`、`summary`、`items`），不再有 `title`、`themes`，列表的 `limit` 最多 60。读这两个接口的程序要跟着改；MCP 和 `/openapi-v1.json` 的版本号随之升到 3.0.0。
- **精选的机器出口每条新闻一条**：API 的 `mode=selected`、同步接口和精选 RSS 里，同一条新闻只留代表报道，其他报道以 `remove` 出现在同步的变更里（`mode=all` 里还在）。升级前已经入选的旧报道不会被重新整理，等这条新闻再有报道发布时才归并。
- **精选要等去重确认**：分数够了的资料，要等归组确认它不是精选里已有新闻的重复、带来了新信息，才进精选；确认之前只在“全部动态”。归组用的模型回答不合格式时会停在那里，后台“运行”页能看到。
- **一手只看分级**：`T1` 就是一手，`first_party` 不再单独设置；以前单独标成一手的 `T1_5`、`T2` 信源不再算一手，要算就改成 `T1`。
- **行业包多了几项**：`taxonomy.ts` 新增 `RELEASE`、`PLAIN_TERMS`，评论类的类别标 `commentary: true`，`ENTITIES` 可以写 `otherNames`，`CATEGORY_BY_ITEM_TYPE` 不再使用。已经换成别的行业的站，合并时对照 [把它改成你的行业](customize.md) 补上。
- **主题只读 `industry/topics.json`**：迁移会删掉数据库里的 `topics` 表。只改过数据库、没改文件的主题，升级前先写进文件。公司主题只看 `entityId`，`related` 不再使用。
- **日报不再调用模型**：日报按规则编排，周报月报从日报汇编，模型只写总述和栏目导读；已经出过的各期不重写。
- **提示词有改动**：`industry/prompts/` 里的 `structure.md`、`group-*.md`、`story-digest.md`、`report-period.md` 换成了新的写法，`report-daily-lead.md` 删掉了，新加了 `report-period-sections.md`。改过这些提示词的，对照着把自己的改动搬过去。
- **删掉的脚本**：`scripts/delete-sources.ts`、`scripts/regroup-events.ts`、`scripts/enqueue-analysis.ts`。不要的信源在后台暂停；单篇的重新评估、重新归组在后台“内容诊断”里打开这一篇操作。
- **管理员会话绑定登录方式**（迁移 `0041`）：从还没有会话绑定的版本升级后，未绑定的旧会话需要重新登录。此前已试用会话绑定迁移的数据库可直接升级，已有列和绑定会被保留，无需手动修改迁移记录。之后的规则见下方“管理员会话与配置变更”。
- **3.x 的 `/agent` 默认打开 Agent Markdown**，MCP 的接入说明在 `/agent?tab=mcp`；当前接入页见上方“站点文件搬进 `site/`”。
- **飞书内容群只推 `T1`、`T1_5` 信源的精选。**

### 备份

在 `.env` 里配置 `DB_BACKUP_STORE_*`（任何 S3 兼容的对象存储），每天 04:10 自动备份到那里。`DB_BACKUP_STORE_SECRET_ID`、`DB_BACKUP_STORE_SECRET_KEY`、`DB_BACKUP_STORE_BUCKET`、`DB_BACKUP_STORE_REGION` 四项都要填；不填 `DB_BACKUP_STORE_DOMAIN` 时按腾讯云 COS 拼地址（`<桶名>.cos.<地域>.myqcloud.com`），用其他 S3 兼容存储时，把这个存储桶的访问域名（含桶名，例如 AWS S3 的 `<桶名>.s3.<地域>.amazonaws.com`）填进 `DB_BACKUP_STORE_DOMAIN`。

配置分权角色时，先为同一个数据库创建角色并授予所需权限。Compose 用 `RUNTIME_DATABASE_URL` 运行 API 和 worker，用 `MIGRATION_DATABASE_URL` 执行迁移和种子导入。Docker 和非 Docker 的 worker 都可用 `BACKUP_DATABASE_URL` 为定时备份指定有完整导出权限的角色，留空时沿用 worker 的 `DATABASE_URL`。Compose 的发布前备份也使用 `BACKUP_DATABASE_URL`，留空时沿用 Compose 的主库账号。不用 Docker 时，运行和迁移各自通过进程的 `DATABASE_URL` 选择账号。

一次完整备份包含同一时间戳的数据库 `.dump` 和文件包 `.tar.gz`，文件名取自数据库名：Docker 里数据库叫 `gamesnews`，所以是 `gamesnews-<时间>.dump` 和 `gamesnews-files-<时间>.tar.gz`。文件包保留 `uploads/` 以及仍存本地的 `feedback-screenshots/`，不包含图片缓存或本地备份目录；这些目录里没有文件时只有 `.dump`。已经转发到飞书的图片只保留数据库中的外部引用，文件包不保存飞书上的图片。

每个文件只上传一次，放在一个前缀下：每月 1 日放 `monthly/`，周日放 `weekly/`，其他日子放 `daily/`。可以在对象存储里按前缀设不同的过期时间。

恢复时同时取回这一对文件（只有 `.dump` 的就只恢复数据库）：使用与数据库版本兼容的 `pg_restore` 将 `.dump` 恢复到空数据库，再把文件包解压到数据目录根目录（Docker 中为 `/data`，非 Docker 使用 `GAMESNEWS_DATA_DIR`，默认 `.data`），保留包内的子目录结构，并确保运行进程可读取这些文件。只恢复数据库不能找回仍由 `local:` 引用的反馈截图；旧备份中没有包含的文件也无法凭数据库引用恢复。

下面的手动导出只包含数据库，不包含上述附件目录：

```bash
docker compose exec -T db pg_dump -U gamesnews gamesnews | gzip > gamesnews-$(date +%F).sql.gz
```

数据都在三个 Docker 卷里：`db`（数据库）、`data`（上传的图片、图片缓存、本地备份）、`caddy`（证书）。`docker compose down` 不会删除它们；`docker compose down -v` 会。

### 看日志

```bash
docker compose logs -f --tail 100 api worker web
```

后台的“运行”页能看到每个定时任务最近的结果，“信源”页能看到每个信源的抓取状况。

### 管理员会话与配置变更

会话绑定登录方式、登录时的管理员凭据或飞书身份。修改管理员密码、飞书管理员名单或会话密钥后，应重启所有 API 进程，使它们加载相同的新配置；只编辑配置文件不代表正在运行的进程已生效，混用旧代码或旧配置的进程不能提供统一撤权。

有效配置改变后，密码会话不再接受旧密码的授权，飞书会话按登录时实际取得的 union ID 或邮箱检查当前名单（两者任一仍获授权即可）。停用飞书登录应用或更换应用 ID 会使飞书会话失效；只轮换同一应用的 secret 不会使仍获授权的飞书会话退出。轮换或移除 `SESSION_SECRET` 会使两种会话都失效。

鉴权时确认失效的会话会被删除，恢复旧配置也不会让它复活。系统不记录全局凭据变更历史：某次配置变化若从未被进程加载，或在恢复前从未被会话检查观察到，不能据此追溯撤销会话。

## 花多少钱

- **模型**：`GAMESNEWS_PIPELINE_ENGINE` 在运行时读取；已加入 `docker-compose.yml` 的 `backend-env` 白名单，改 `.env` 后必须重建容器才生效（restart 不刷新环境变量），例如切换/回退：`docker compose up --no-start --no-deps --force-recreate --no-build worker`，再启动 worker（或等允许窗口/守卫启动）。
  - **默认 `rules`（未设置、`rules` 或其他值）**：行为不变。只对需要评分的新资料调用一次精简的精选评分（评分输入只保留标题、发布时间与正文前 1200 字）；预筛、结构化、标题摘要、归组/去重和事件综述都由确定性代码完成，不调用模型；中文来源在英文页面、英文 RSS 与英文 API 中也回退显示中文原标题/导语（`titleEn`/`summaryEn` 为空）；周报月报总述仍按旧配置按需调用，日报按规则编排。全文翻译已下线。
  - **`hybrid` 合并分析**：规则预筛（`BLOCK` 不调用模型）后，每篇资料只发起一次合并模型调用（`merged_article`，`MERGED_MODEL`，新 prompt `merged-analysis.md`，`maxTokens=8192`），一次产出评分、分类/标签/主体/事实结构与中英文标题摘要理由。**输入只发送**：标题 + 导语（正文开头，最多 2 段、≤500 字，首段过短时顺延下一段，按句末截断；无正文或 `body_status=unconfirmed` 用订阅摘要 `excerpt`）+ 文末片段（正文末尾 200–250 字，明确标注可能含日期/条件）+ X 原帖/引用帖文字；**不发送**正文全文、首图/图片（纯文本、不使用视觉能力）、发布时间、来源、作者、原文链接。旧 `model` 管线的 structure/understand 读全文，且模型声明 `vision` 且生产启用视觉时 understand 会发首图，这是 `hybrid` 的已知取舍（长文中段细节可能漏检）。文案类字段校验失败（缺失/非中文/超长/数字不来自所发片段等）按方案 A 回退保留原标题与原始摘要/原文，在 `analyses.output.translationFallback` 标记、写 warn 日志，并产生 `analysis.translationFallback`（`later` 级别，进入每日摘要，不即时推送）告警；事实证据/条件只允许逐字引用所发片段，身份守卫只允许所发片段中出现的主体。措辞修正改用本地确定性规则（不调用 `mend_wording`）；X 中文短帖/纯链接原帖保留 verbatim 文案（仍发起合并调用取得评分/结构）。归组保留 `group_article` 与 `group_signal` 模型调用，召回使用词面相似度 `max(0.25, 调用方阈值)`；`hybrid` 下不调用 `group_review`/`group_fact_review`/`group_story`/`group_story_review`/`group_card`/`group_card_review`：<0.85 合并保守跳过、重复事实与双根故事不合并；卡片判重改为中英双语规则 `max(ruleTextSimilarity(zh), ruleTextSimilarity(en))`（阈值 0.84，标题+摘要），不使用 embedding；事件综述单报道与多报道都调用模型。未验证项：合并输入不含全文/首图/时间/来源/作者，`maxTokens=8192` 的成功率与成本、新 prompt 的质量尚未真实模型 A/B。
  - **`model` 回退已批准变化**：旧模型管线仍保留 prefilter、score、structure、understand/summarize、`group_article`/`group_signal`、旧 `group_review`/`group_fact_review`/`group_story`/`group_story_review`/`group_card`/`group_card_review` 与旧综述逻辑（单报道确定性、多报道模型），但**付费向量召回已下线**：即使配置 embedding key 也不再调用；`model` 引擎的召回使用旧无 key 的词面回退（阈值固定 0.25），无引用关系的讨论帖直接 `signal-unmatched`、`rematchSignals` 返回 0、不调用 `group_signal`。全文翻译（`translate_body`/`translate_quoted` 及 worker 定时任务/提示词）与反馈噪音模型判断（`judge_feedback`）已删除，反馈转发配置开关保留；旧译文数据仍可由公开读取路径显示，历史表结构在本 Phase 1 保留（不做 DB 迁移）。
  - **`harness` 编辑 Agent v2 与生产安全底座（仅分析阶段，默认关闭）**：设置 `GAMESNEWS_PIPELINE_ENGINE=harness` 启用，入口仍为 `node --env-file=.env scripts/harness-editor.ts`；旧 `rules`/`model`/`hybrid` 行为与旧提示词不变（除 `operations/recover.ts` 跨模式排除 `harness_turn` 外），无 DB 迁移、无新增 npm 依赖、无新增环境变量。PR A 安全底座补齐：(1) 2026 年中国法定节假日/调休离线表（来源：国务院办公厅 `国办发明电〔2025〕7号`，2025-11-04；坏表拒启、未知年份保守全天避峰告警）与全路径峰窗守卫（每次请求含重试/修复/临界带复评/`finish` 发送前重查峰窗与 30s 安全余量）；(2) 会话级 advisory lock 覆盖读 checkpoint、选候选到终报与 checkpoint 落盘全流程，丢锁终止，锁冲突退出码 `2`；(3) `chatTurn` 接入既有 `circuit.ts` 熔断器并严格保持单路无备用回退（缓存命中与本地拒绝不清熔断）；(4) `callWithStopLoss` 对熔断、`off`、`budget`、`busy`、`unknown`、401/403 鉴权、额度耗尽、不可用输出立即停止，仅瞬断同键退避重试一次，且 `operations/recover.ts` 跨模式排除 `harness_turn` 自动放行；(5) 真实计费调用缺/坏 `usage` 不按 0 计，按保守上界与最坏无缓存高峰费率计费并停批（`missing_usage`），`receiptIds` 全路径保序正整数去重；(6) 候选筛选补齐 `processing_retry_at` 并改 `(discovered_at, id)` 键集翻页，runner 不再直连 `extractArticleBody`（记 `filtered: waits_for_page`），`--article` 严格拒绝空串/重复/>500 条并支持 `id@rev` 与运行中 revision 一致性校验；(7) CLI 退出码规范为 `0`（正常/预期停）、`1`（异常止损）、`2`（参数/锁冲突/开关未开）。不含 worker 批循环与 compose 新环境变量（留待 PR B）。详见 [精选与校准](selection.md#harness-编辑-agent仅分析阶段默认关闭)。**未运行真实模型 A/B**。
  - `hybrid` 的已知降级/未验证项详见 [精选与校准](selection.md#管线模式rules--hybrid--model)。后台“模型与评测”页能看到每一步的调用次数和输入输出 token 数。
- **付费采集**（X、公众号、Jina）：按请求计费，默认不启用，填了 key 才会用。
- 所有付费服务都有每分钟、每小时、每天的调用上限（后台“设置 → 付费请求上限”），超过就暂停，不会一夜之间刷爆账单。填 0 表示立即停用这个服务。

想省钱，按这个顺序来：

1. 先看后台“模型与评测”页，每一步的调用次数和输入输出 token 都在那里，找出大头再动手。
2. 确认关了思考模式：思考过程按输出 token 计费，`.env.example` 里的 `LLM_EXTRA_JSON` 写了怎么关。
3. 量大的步骤换便宜的模型：`.env` 里可以每一步单独选（`PREFILTER_MODEL`、`SCORE_MODEL`、`STRUCTURE_MODEL`……），也能在“模型与评测”页改。换评分模型之前，用 `scripts/eval-selection.ts` 在同一批样本上比一比，别省了钱却选不准。
4. 少放进无关的资料：花费基本跟每天进来的条数成正比。综合新闻站尽量只订和你方向相关的栏目，在“信源”页调低更新频率，暂停量大却很少入选的信源。

## 不用 Docker

需要 Node.js 24.22.1 以上（与 `package.json` 的 `engines` 一致）和 PostgreSQL 16 或 17，系统用 Linux 或 macOS；Windows 上请在 WSL2 里运行，或者用上面的 Docker 方式。

```bash
npm ci
node scripts/init-env.ts --llm-key <你的模型 API Key>
createdb gamesnews
```

在 `.env` 里加上：

```bash
DATABASE_URL=postgres://你的用户名@127.0.0.1:5432/gamesnews
API_BASE_URL=http://127.0.0.1:3001
```

然后：

```bash
node --env-file=.env scripts/migrate.ts
node --env-file=.env scripts/seed.ts
npm run build -w @gamesnews/web

NODE_ENV=production node --env-file=.env apps/api/src/main.ts          # 接口，3001 端口
NODE_ENV=production node --env-file=.env apps/worker/src/main.ts       # 后台任务
cd apps/web && NODE_ENV=production node --env-file=../../.env server.ts   # 网页，3000 端口
```

三个进程都要带 `NODE_ENV=production`。api 和 worker 不带它就按开发环境运行：启动时不检查生产密钥和管理员密码，`DEV_AUTH_ROLE` 免登录也会生效。

三个进程要一直运行，生产环境用 systemd 或 pm2 守护（守护配置里同样设 `NODE_ENV=production`）。停止 worker 时给它 515 秒（systemd 的 `TimeoutStopSec=515`、pm2 的 `kill_timeout: 515000` 和 `treekill: false`），覆盖队列的 470 秒排空和数据库清理；systemd 还需设 `KillMode=mixed`，只先通知主进程停止接任务，让正在备份的 `pg_dump`、`tar` 自然完成。被提前杀掉的调用结果不明，要等至少半小时自动放行后才会重试。

开发时用带热更新的方式：`npm run dev:api`、`npm run dev:worker`、`npm run dev:web`。开发时想免登录进后台，在 `.env` 里设 `DEV_AUTH_ROLE=admin`（生产环境会拒绝启动）。
