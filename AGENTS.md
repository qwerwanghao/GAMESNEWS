# 给 Agent 的说明

这是一个行业热点网站的框架：采集信源、用模型筛选和写作、归组事件、出日报周报月报，并通过网站、RSS、公开 API、Agent Markdown 和 MCP 对外提供。默认配置为 GAMESNEWS，覆盖全球 PC、主机和手游。先读 `README.md`，再按任务读 `docs/` 里对应的文档。

## 仓库结构与边界

- `apps/api/` 是 Fastify API；`apps/worker/` 运行 pg-boss 队列、采集、模型处理、归组、报告和定时任务；`apps/web/` 是 React Router SSR 网页。
- 业务逻辑在 `packages/backend/`，跨进程类型在 `packages/contracts/`；行业配置在 `industry/`；站点文案、模型、品牌和页面在 `site/`；只属于本站的功能放 `modules/`。
- `deploy/pages/` 是 GitHub Pages 静态快照导出、交互脚本和发布器；Pages 输出仓库不是源码开发仓库。动态站和静态快照都要验证。
- 前端只通过 HTTP 读 API；数据库、模型调用、付费服务和密钥只在后端。后端直接运行 TypeScript，不生成后端构建产物。

## 最常见的任务：改成另一个行业

按 `docs/customize.md` 的顺序做。这个站自己的东西在 `site/`：站名文案（`site.ts`）、每一步的模型（`models.ts`）、品牌与 Logo（`brand/`）、条款页（`pages/`）、发布在网站根目录的固定文件（`public/`，替换占位符后发布）、更新日志（`changelog.json`）。行业知识在 `industry/`：分类标签（`taxonomy.ts`）、主题（`topics.json`）、示范信源（`sources.json`）、提示词（`prompts/`）、门槛（`selection.ts`）。通常不需要改 `apps/` 和 `packages/`；框架里没有、只有这个站要的功能，做成模块放进 `modules/`（`docs/architecture.md` 的“模块”）。

GAMESNEWS 优先采集平台和厂商公告，辅以游戏媒体，以发售、更新、平台优惠及行业影响为重点。调整站名、选题范围、来源和分类时核对运营方的需求。条款和隐私说明的内容（`site/pages/` 是模板，上线前需要他本人确认）。

改评分标准时保留原有结构（内容类型、五个维度加权、噪声压制、安全边界），替换的是“什么算重要”“什么算噪声”的例子。门槛要用使用者标注的样本重新校准（`docs/selection.md`），不要凭感觉改数字。

## 运行与检查

- Node.js `>=24.22.1`，使用 npm workspaces：`packages/*`、`apps/*`、`industry`、`site`、`modules/*`。依赖由 `package-lock.json` 锁定。
- 首次本机试用：
  ```bash
  npm ci
  node scripts/init-env.ts
  docker compose up -d --build
  ```
  需要模型或采集时再配置 `.env`；只做页面开发时关闭 `COLLECT_ENABLED` 和 `MODEL_CALLS_ENABLED`。
- 不用 Docker 时，先准备 PostgreSQL 16/17 和 `.env`，再运行 `node --env-file=.env scripts/migrate.ts`、`node --env-file=.env scripts/seed.ts`；开发热更新命令是 `npm run dev:api`、`npm run dev:worker`、`npm run dev:web`。完整部署和生产启动顺序见 `docs/deploy.md`。
- 代码改动的检查顺序：
  ```bash
  npm run typecheck
  npm run lint
  npm run check:pages
  npm run build -w @gamesnews/web && npm run test:web
  DATABASE_URL=postgres://127.0.0.1:5432/<名字>_test npm test
  npm run test:standalone
  ```
- 只跑单个测试时保留根 `package.json` 里的对应参数：
  ```bash
  # 接数据库的后端测试（DATABASE_URL 同样需以 _test 或 _ci 结尾）
  DATABASE_URL=postgres://127.0.0.1:5432/<名字>_test node --test-global-setup=tests/databases.ts --import ./tests/databases.ts --test --test-timeout=120000 tests/<文件>.test.ts
  # 不接数据库的测试
  node --import ./tests/standalone.ts --test --test-timeout=120000 tests/<文件>.standalone.test.ts
  # 网页测试（需先构建 Web）
  node --test --test-concurrency=1 --test-timeout=120000 apps/web/tests/<文件>.test.ts
  ```
- `npm test` 会为每个数据库测试文件创建独立副本；数据库名必须以 `_test` 或 `_ci` 结尾，账号需有建库权限。`*.standalone.test.ts` 不接数据库，由 `npm run test:standalone` 单独运行；测试中的模型、付费接口和推送只连本地假服务。改动数据库迁移时本地可先跑 `node scripts/check-migrations.ts --base main`。
- Web 测试使用 Playwright Chromium/WebKit；缺浏览器时运行 `npx playwright install --with-deps chromium webkit`。`npm run lint`（oxlint）只查未使用的变量和确定的错误，仓库没有格式化脚本，缩进和换行按 `.editorconfig`；CI 的权威检查见 `.github/workflows/check.yml`。
- 站点启动后再运行 `node scripts/smoke.ts --base http://localhost:3000`；MCP 合约检查用 `node scripts/mcp-check.ts http://localhost:3000/api/mcp`。
- 改了 `deploy/pages/` 的打包组件后运行 `npm run build:pages` 重建并提交 `deploy/pages/*.bundle.*`，`npm run check:pages`/CI 检查它们与源码一致。生产发布只用 `bash deploy/release.sh`（见 `docs/deploy.md`），向源码仓库推送不会自动部署。
- `tests/` 的分类、标签断言直接引用 `industry/taxonomy.ts`（如 `tests/sources.standalone.test.ts` 的 `CATEGORIES`、`SUBTYPE_TO_CATEGORY`，`tests/selected-card.test.ts` 的 `CATEGORIES`，`tests/analyze.test.ts` 的 `ITEM_TYPES`），部分样例文案仍是 OpenAI/ChatGPT；改 `industry/taxonomy.ts` 时同步更新依赖具体分类数量和名字的断言与样例，不要误改测试要验证的规则。
- 按任务查文档：换行业/改站配置看 `docs/customize.md`，评分门槛看 `docs/selection.md`，信源看 `docs/sources.md`，归组看 `docs/grouping.md`，综述评测看 `docs/story-digest-evaluation.md`，边界/模块/迁移/公开出口看 `docs/architecture.md`，部署与更新说明看 `docs/deploy.md`，静态站导出与恢复看 `deploy/pages/README.md` 和 `RUNBOOK.md`。

## 要守住的规则

- 前端（`apps/web`）只通过 HTTP 读 `apps/api`，数据库、模型调用和密钥只在后端。
- 所有公开出口都从 `packages/backend/src/publication/` 这一个读取层读，新增公开出口也一样；公开范围、精选席位（机器出口每条新闻只出一条）与事实证据条件只在 `publication/scope.ts` 定义；模块边界由 `tests/architecture.test.ts` 检查。
- 读者打开页面不触发模型调用；模型只在 worker 的任务里调用。
- 付费请求都经过回执（`providers/receipts.ts`）和预算熔断，不要绕开。
- 安全阀只有设成 `true` 才打开。开发时保持关闭：`COLLECT_ENABLED`、`MODEL_CALLS_ENABLED`、`FEISHU_*_ENABLED`、`DINGTALK_CONTENT_PUSH_ENABLED`、`INDEXNOW_SUBMIT_ENABLED`、`BAIDU_PUSH_ENABLED`。测试里推送一直关着，采集和模型调用只连本地假服务，不访问任何外部服务。
- 信源默认只展示摘要和原文链接（`site_fulltext` 关）；只有来源明确允许时才打开全文。
- 公开内容匿名，管理员和访客看到的一样；后台只允许管理员。
- 停用或替换一个功能、机制时，同一个改动删掉它的代码、测试、文档和存下的状态（库表与列、定时任务、settings、环境变量和 `.env.example` 里的项）；会删掉使用者已有数据的，在 `docs/deploy.md` 的更新说明里写明。加锁、重试、兼容旧格式、开关和兜底，先要有证据：真实部署里发生过，或平台的语义决定它会发生。
- 数据库迁移放在 `database/migrations/`（只属于某个模块的表放在它的 `migrations/`），按完整文件名排序执行和记账；编号相同的不同文件分别执行，新增迁移使用新的文件名，已经发布的迁移不改。从 `0055` 起，每个文件只放一条允许在线执行的语句，PR 会检查；索引使用 `CONCURRENTLY IF NOT EXISTS`，大批数据回填不放进发布迁移。约束验证和破坏性变更先按 [迁移约定](docs/architecture.md#数据库迁移) 设计，不能修改历史文件或关闭检查绕过。
- 不要提交 `.env`、密钥和 `.data/`；`node_modules/`、`apps/web/build/`、`apps/web/.react-router/` 也是生成或本地目录。不要手改构建产物或 Pages 输出仓库。
- 不要使用 AIHOT 的名字和 Logo。
- 每次改动准备部署上线时，都先在 `site/changelog.json` 顶部补充对应的更新日志（按北京时间更新 `latestVersion` 与 `releases` 首条），再一起提交、推送并部署。

## 写代码

- TypeScript 使用严格模式、ES modules 和显式 `.ts` 相对导入；后端直接由 Node 24 运行。网页路由集中在 `apps/web/app/routes.ts`，每个页面通常对应 `routes/*.tsx`。
- 模块通过 `site/modules/` 的清单接入后端、网页和 MCP；不要让 `packages/` 反向依赖 `apps/`，不要让 Web 直接导入 backend。
- 改读者 UI、图片或 Pages 时，同时检查动态路由/API、`deploy/pages/` 静态导出和搜索/链接改写；静态 bundle 的重建命令见 `deploy/pages/README.md`。
- 匹配周围代码的写法、命名和注释密度。选能清楚解决问题的简单方案，只定义正在使用的抽象。验证改动涉及的重要行为，不为简单的样式改动写测试。

## 给本仓库提 PR

要把改动提回 `KKKKhazix/AIHOT` 时，先读 `CONTRIBUTING.md`。下面是评审里最常被退回或返工的情况：

- **只收对所有站都成立的改进。** 新开关、新的配置入口和新功能再小也算产品行为，先开 Issue 讲清场景：每个开关所有站都要长期维护，没讨论就提交的这类 PR 大多没有收。你们站自己的规定、数字和例子留在自己的 `industry/`、`site/`，不写进共享的提示词模板、注释和测试。
- **先找现有的。** 加函数、插口或配置前先搜一遍，常见能力多半已有一份：模块发自己的文件用 `apps/api/src/routes/static.ts` 的 `sendFile`，接中转站填 `LLM_BASE_URL`。再写一份，两处迟早不一致。
- **测试只证明你想到的情况。** 动了采集、日期、正文清洗、精选或归组的，拿一批公开的真实订阅和网页跑改动前后，在 PR 里写有多少条结果变了、变的是否都对。中文网页的时间常不带时区，按信源时区读（默认 `+08:00`），上面的 “CST” 一般指北京时间；测试结果不能取决于运行机器的时区。
- **测试守行为，不守写法。** 复现问题的测试并进这个功能已有的测试文件，不为一次修复新开文件；不断言私有常量、CSS 类名、像素位置或浏览器自己的行为，不把重构前的输出钉成永久测试。合并前会按这个标准删减测试。
- **这几类文件不收外部 PR 的修改：** 依赖与锁文件（版本升级由 dependabot 提）、`AGENTS.md`、`CLAUDE.md`、`CONTRIBUTING.md`、`SECURITY.md` 和 `.agents/`、`.claude/` 下的规则、二进制文件（测试要的样本请用代码生成）。需要改的先开 Issue 说明，由维护者来改：规则文件决定之后的 Agent 怎么做事，依赖和二进制没法逐行审。
- **改全。** 新的环境变量写进 `.env.example`，新的站点配置写进 `site/`；改了配置字段的意思，示例配置跟着改，让已部署的站升级后行为不变（比如改成只给声明了 `vision` 的模型附图，本来就能看图的预设要补上声明）；改一个读者看到的名字或入口，出现它的地方一起改。新增或更改导航配置时，分别核对默认配置与非默认配置的电脑侧栏、手机底栏、返回和“我的”入口，入口变少时的标签布局也要在浏览器里看；默认值不变只能证明原行为，不能证明配置可用。
