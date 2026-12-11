# GAMESNEWS

**面向游戏玩家的中英双语资讯站，关注值得了解的游戏动态。**

GAMESNEWS 基于 [AIHOT](https://github.com/KKKKhazix/AIHOT) 开源框架，覆盖全球 PC、主机和手游。它从平台、厂商公告和游戏媒体采集公开信息，通过模型筛选、评分与撰写摘要，将同一事件的多篇报道归组，生成热点与报告。

[访问 GAMESNEWS](https://gamesnews.top/) · [English](README.en.md) · [上游 AIHOT](https://github.com/KKKKhazix/AIHOT)

## 读什么

- **精选与全部动态**：按新作发售、版本更新、优惠与订阅、游戏硬件、行业与赛事、评测与深度以及官方公告浏览；全部动态按新闻事件折叠同一条新闻的多家报道。
- **热点与事件**：把同一事件的不同报道组织在一起，查看来源和进展。
- **报告**：按配置每天 08:00 出日报、每周一 10:00 出周报、每月 1 日 10:30 出月报（北京时间）。实际出刊取决于采集和处理情况。
- **喜加一**：只收录已核实的 Epic Games Store 当前及即将开始的限时免费领取与 Steam 官方限时 `-100%` 永久入库活动（确认原价 > 0、现价 = 0、非免费周末试玩与长期 F2P 且带明确截止时间）；会员权益、限时试玩和长期 F2P 目录不作为喜加一。另提供 [GamerPower](https://www.gamerpower.com/giveaways) 第三方赠品汇总入口，其条件以原站为准，本站不逐项核实、不计入收录数。Steam 史低按国区热销顺序展示最多 100 款已核实达到史低的游戏，每页 20 款、最多 5 页，更多优惠可到 [IsThereAnyDeal](https://isthereanydeal.com/) 查看。史低核对同一 Steam App、国区人民币价格和低价日期；ITAD 记录不保证覆盖发售以来的全部历史。本站热门游戏价格跟踪仍可展开查看，免费活动与史低卡片均支持一键跳转站内相关动态。领取条件、地区和期限以商店页面为准。
- **搜索、主题、排行榜、游戏推荐与收藏**：可搜索已收录内容、按栏目与标签筛选及按主题浏览；独立的 20 大游戏类型「排行榜」每日同步 Steam 国区热销前十与口碑售价，10 套「游戏推荐」涵盖历年 TGA 年度游戏与场景必玩清单（附权威媒体深度评测简述与原文链接），各游戏卡片均可一键查找站内相关资讯；可在当前浏览器保存收藏和阅读状态。静态站覆盖快照已收录的内容。

界面默认使用英文，支持切换中文。资讯卡片展示摘要和原文链接；原文及其权利归相应来源所有，模型生成内容也可能有误，请以原始报道为准。

## 两个仓库和两种运行方式

| 位置 | 用途 |
| --- | --- |
| 本仓库 `qwerwanghao/GAMESNEWS` | 私有源码仓库：应用、行业配置、采集与 Pages 导出代码。需要获授权才能访问。 |
| [`qwerwanghao/gamesnews-pages`](https://github.com/qwerwanghao/gamesnews-pages) | 公开的静态快照输出仓库，用于 GitHub Pages（<https://gamesnews.top/>）阅读；不是源码开发仓库。 |

动态站由 Web、API、worker 和 PostgreSQL 组成，负责采集、处理、后台管理和公开接口。当前读者站是 Ubuntu 定时导出并推送的 GitHub Pages 静态快照，**不是**完整的动态站：采集、模型、数据库和管理后台留在服务器上；收藏和阅读状态保存在各自的浏览器。静态站部分交互使用独立脚本和打包组件，功能仍在逐步完善，不能默认与上游或动态站完全一致。

Pages 发布器会用快照替换输出仓库的 `main` 文件，不要直接在那里改源码或长期维护文件。前端改动需要分别验证动态站和导出的静态站，详见 [Pages 部署说明](deploy/pages/README.md)。

## 本机试用

需要 Node.js **`>=24.22.1`**（以 `package.json` 的 `engines` 为准）、Docker 和 Compose。克隆本私有仓库需要 GitHub 访问权限。

```bash
git clone git@github.com:qwerwanghao/GAMESNEWS.git
cd GAMESNEWS
npm ci
node scripts/init-env.ts
```

初始化会生成独立的 `.env` 和管理员密码（排它创建；已有 `.env` 时不会覆盖）。模板默认**关闭**采集和模型调用，启动后不会访问信源，也不产生模型费用；只做本地页面开发时保持默认即可，建议再把端口限到本机：

```dotenv
COLLECT_ENABLED=false
MODEL_CALLS_ENABLED=false
PORT=127.0.0.1:3000
```

然后运行 `docker compose up -d --build`，访问 <http://localhost:3000>；管理入口为 `/admin`。需要采集和模型处理时，先配置 OpenAI 兼容的模型服务并了解相关费用，再把 `COLLECT_ENABLED` 和 `MODEL_CALLS_ENABLED` 显式改成 `true`；不改的话站点不采集、不处理。不要把 `.env`、密码或密钥提交到仓库：除 `.env` 外，分拆的 `models.env`、`collectors.env`、`integrations.env`、`auth.env` 和 `credentials/` 目录也被 Git 和镜像构建忽略，密钥目录仍建议放在仓库之外或 `.data/` 里。

新设备会创建新的本地数据库，不包含生产环境的新闻、后台设置或信源状态；关闭采集后也不会自动产生新闻。Compose 的 Web 是生产构建；热更新和数据库配置见 [部署文档](docs/deploy.md)。

## 开发与检查

主要代码和配置：

| 目录 | 内容 |
| --- | --- |
| [`apps/web/`](apps/web/) | 动态 Web 界面 |
| [`apps/api/`](apps/api/)、[`apps/worker/`](apps/worker/) | API、采集和后台任务 |
| [`packages/`](packages/) | 后端共享逻辑、公开读取层与契约 |
| [`industry/`](industry/) | 游戏行业的信源、分类、主题和提示词 |
| [`site/`](site/) | 站点文案、品牌、模型和出刊配置 |
| [`scripts/export-pages.ts`](scripts/export-pages.ts)、[`deploy/pages/`](deploy/pages/) | 静态快照导出、交互及发布 |

常用检查：

```bash
npm run typecheck
npm run build -w @gamesnews/web
npm run test:web
npm run test:standalone
```

测试分两层。`npm run test:standalone` 只跑不接数据库的 `*.standalone.test.ts`，不需要 PostgreSQL，CI 里单独作为一道门禁运行；其中几项页面测试会启动构建后的站点，运行前先 `npm run build -w @gamesnews/web`。`npm test` 跑全部后端测试（也包含这些文件），需要独立的 PostgreSQL 测试数据库：`DATABASE_URL` 指向的数据库名必须以 `_test` 或 `_ci` 结尾，账号需具备建库权限，每个接数据库的测试文件各用一个副本。两层里的模型、付费接口和推送都只连本地假服务。服务启动后还可运行 `node scripts/smoke.ts --base http://localhost:3000`。完整约束和检查见 [AGENTS.md](AGENTS.md)。

`package.json` 的 `overrides` 把 `fflate` 统一锁定在 `0.7.5`：生成分享图的 `satori` 把它精确钉在 `0.7.3`，而 `0.7.5` 修复了解析 ZIP64 扩展字段时的缓冲区越界读取（见 `node_modules/fflate/CHANGELOG.md`），`satori` 和它依赖的 `@shuding/opentype.js` 因此共用这一个版本。升级 `satori` 或 `fflate` 时复核这一项：`satori` 自己的依赖范围已经覆盖 `0.7.5` 或更新的版本后，就可以删掉这条覆盖并重新生成 `package-lock.json`，确认 `npm ls fflate` 只剩一个不低于 `0.7.5` 的版本。

## 运维注意事项

- 生产部署目录 `~/apps/gamesnews` 为只读分离头 Git 检出，版本由发布脚本切换，不要在里面 `git pull` 或手动改动；**向源码仓库推送不会自动部署**。发布统一通过 [`deploy/release.sh`](deploy/release.sh) 执行（校验 CI → 从干净 worktree 构建并写入 `GAMESNEWS_RELEASE` → 排空并备份 → 迁移 → 切换镜像 → 核对 `/api/health` release 与 smoke/MCP → 触发 Pages 发布）；详情见 [部署文档](docs/deploy.md)。
- [`industry/sources.json`](industry/sources.json) 只为数据库添加缺失的信源 ID；修改已有条目不会自动覆盖数据库中的配置。运行中信源应在后台核对和维护。
- 硬件信源包括厂商公告和游戏技术媒体；Free To Keep 是第三方限免聚合源，链接指向聚合站。采集器不会自动核验商店地区、资格或过期状态，领取前应以平台页面为准。
- 已停用 FreeToGame、GamerPower 和 PS Plus 的自动采集/收录。升级后先备份数据库，在已加载生产 `DATABASE_URL` 的后端环境运行 `node scripts/retire-offer-sources.ts` 预览；确认后加 `--apply`，只删除 `settings` 中 `offers.snapshot` 的退休来源条目和来源状态，保留 Epic、Steam 当前价格及历史。GamerPower 只保留页面外链，不写入快照。脚本不会清空整份快照，重复运行无副作用；旧目录文件导入与公开读取也会排除退休来源。
- 数据库和附件位于 Docker 卷中。不要在生产环境执行 `docker compose down -v`。更新前应确认备份已完成且可恢复；不要假设已配置自动备份。
- 自建动态站可用 [Caddy HTTPS 配置示例](deploy/gamesnews.https.env.example)，公开读者站的域名由 GitHub Pages 托管。
- [部署与备份](docs/deploy.md) · [信源配置](docs/sources.md) · [精选与校准](docs/selection.md) · [技术架构](docs/architecture.md) · [安全问题报告](SECURITY.md)

## 致谢与许可

GAMESNEWS 基于 [KKKKhazix/AIHOT](https://github.com/KKKKhazix/AIHOT) 的 MIT 开源框架。代码许可和原作者署名见 [LICENSE](LICENSE)，字体许可见 [NOTICE](NOTICE)。GAMESNEWS 的站点品牌与游戏行业配置在本项目中维护；原始报道的权利归各自权利人所有。
