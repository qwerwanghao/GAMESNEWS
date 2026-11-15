# GAMEHOT

GAMEHOT 是中文游戏资讯站，覆盖全球 PC、主机和手游。站点跟踪平台、厂商和游戏媒体的公开消息，按新作与发售、更新与 DLC、平台与优惠、行业动态组织新闻，并收录有实测价值的攻略与评测。

它使用 AIHOT 的采集、双评分、去重和事件归组流程，提供精选、全部动态、热点榜、主题、搜索、收藏、后台、RSS、公开 API 和 MCP。日报每天 08:00、周报每周一 10:00、月报每月 1 日 10:30 出刊，均为北京时间。站内默认发布中文摘要和原文链接。

[English](README.en.md) · [启动信源](industry/sources.json) · [精选标准](industry/prompts/selection-score.md)

## 本机试用

准备 Docker 和 Compose，以及 Node.js 24.22.1 或更新的 24.x 版本。从仓库根目录运行：

```bash
node scripts/init-env.ts
```

在生成的 `.env` 中填入 OpenAI 兼容的 `LLM_API_KEY`、`LLM_BASE_URL` 和 `LLM_MODEL`，再启动：

```bash
docker compose up -d --build
```

网页在 [localhost:3000](http://localhost:3000)，管理入口是 `/admin`，管理员密码在 `.env` 的 `ADMIN_PASSWORD`。首次启动时 PostgreSQL 会迁移并导入信源，worker 随后开始采集、评分和出刊。只验证页面时，可把 `COLLECT_ENABLED` 和 `MODEL_CALLS_ENABLED` 都设为 `false`。

对外分享读者页面时，可用 [GitHub Pages 发布](deploy/pages/README.md) 将静态新闻快照定期推送到独立的公开仓库。

## 部署到 gamehot.news

在装有 Docker Compose 的服务器上克隆此仓库，按本机试用步骤生成并填写 `.env`，再将 `gamehot.news` 的 DNS 解析到服务器。配置中的 Caddy 使用 TCP 80 和 443 端口签发和续期 HTTPS 证书。

```bash
docker compose --env-file .env --env-file deploy/gamehot.news.env --profile https config --quiet
docker compose --env-file .env --env-file deploy/gamehot.news.env --profile https up -d --build
```

[域名环境配置](deploy/gamehot.news.env) 自动设置公开链接、Caddy 主机名、代理头和本机端口。数据库与附件使用 Docker 卷。查看日志、应用更新时沿用相同的环境文件及 profile。正式对外服务前，请根据实际运营信息填写 [使用规则](site/pages/terms.md) 和 [隐私说明](site/pages/privacy.md)。

站点运行后，可在检出目录安装依赖并检查 HTTPS 和 MCP。

```bash
npm ci --no-audit --no-fund
node scripts/smoke.ts --base https://gamehot.news
node scripts/mcp-check.ts https://gamehot.news/api/mcp
```

## 运营与维护

- 在后台的「信源」页可试抓、调整频率、停用或添加来源。首次启动导入的官方和媒体信源见 [industry/sources.json](industry/sources.json)。
- 分类、主题与提示词集中在 [industry/](industry/)。入选门槛沿用上游默认值，运营后可用自己的已标注样本通过 `scripts/eval-selection.ts` 校准。
- 站点的品牌、出刊时间和文案见 [site/](site/)。读者的收藏、阅读状态与主题设置保存在浏览器。
- [部署、更新与备份](docs/deploy.md) · [信源配置](docs/sources.md) · [精选与校准](docs/selection.md) · [技术架构](docs/architecture.md)

## 来源与许可

基于 [KKKKhazix/AIHOT](https://github.com/KKKKhazix/AIHOT) 的 MIT 开源模板。代码及其原作者署名见 [LICENSE](LICENSE)，字体许可见 [NOTICE](NOTICE)。GAMEHOT 的站点图标与内容配置在本仓库维护；各信源原文归其权利人所有。
