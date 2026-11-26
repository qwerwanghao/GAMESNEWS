# GitHub Pages 发布

GAMEHOT 从本机匿名读者页面和公开资讯接口生成静态快照，沿用原站编译后的样式、桌面侧栏、手机导航、时间线、热点和文章详情。精选时间线按需加载。全部动态及单项筛选分页覆盖原站资讯池接口提供的页数（最多 50 页），主题保留原站链接中的归档分页。搜索和组合筛选在浏览器中对快照已收录的资讯分页，收藏只保存在当前浏览器。新闻原文链接指向信源，同一事件的报道也可展开。管理后台、在线反馈和 Agent 接口留在本机站点。

快照可提供精选、全部动态和日报、周报、月报五个 RSS 订阅。导出成功的订阅及其站内阅读链接使用配置的 Pages 项目路径。

关于页使用原站的信源河流组件，事件页使用原站的热度图。首页热点少于三条时，也显示真实榜单；当天没有入选精选时，首页单独展示当天最新动态。热点页单独列出最近的单条报道，不把它们当成多信源热点。更新日志记录网站功能改动，新闻仍在资讯流中更新。更新这些原站组件后，安装开发依赖并重新生成随仓库保存的快照组件：

```bash
node node_modules/rolldown/bin/cli.mjs deploy/pages/river-entry.tsx --tsconfig apps/web/tsconfig.json --platform browser --format iife --minify --transform.define 'process.env.NODE_ENV:"production"' --file deploy/pages/river.bundle.js
node node_modules/rolldown/bin/cli.mjs deploy/pages/report-entry.tsx --tsconfig apps/web/tsconfig.json --platform browser --format iife --minify --transform.define 'process.env.NODE_ENV:"production"' --file deploy/pages/report.bundle.js
node node_modules/rolldown/bin/cli.mjs deploy/pages/story-entry.tsx --tsconfig apps/web/tsconfig.json --platform browser --format iife --minify --transform.define 'process.env.NODE_ENV:"production"' --file deploy/pages/story.bundle.js
node node_modules/rolldown/bin/cli.mjs deploy/pages/hot-renderer.tsx --tsconfig apps/web/tsconfig.json --platform node --format esm -e react -e react/jsx-runtime -e react-dom -e react-dom/server -e react-router --file deploy/pages/hot-renderer.bundle.mjs
node node_modules/rolldown/bin/cli.mjs deploy/pages/timeline-renderer.tsx --tsconfig apps/web/tsconfig.json --platform node --format esm -e react -e react/jsx-runtime -e react-dom -e react-dom/server -e react-router --file deploy/pages/timeline-renderer.bundle.mjs
node node_modules/rolldown/bin/cli.mjs deploy/pages/archive-renderer.tsx --tsconfig apps/web/tsconfig.json --platform node --format esm -e react -e react/jsx-runtime -e react-dom -e react-dom/server -e react-router --file deploy/pages/archive-renderer.bundle.mjs
```

发布目标使用独立的公开仓库，默认分支为 `main`，Pages 发布源为 `main` 的根目录。同步器用本次快照替换该分支的文件，因此输出仓库专门存放生成的页面和资源。采集、模型、数据库和管理后台继续在 Ubuntu 上运行。Ubuntu 主动向 GitHub 推送，网页服务在本机回环接口监听。

公开仓库的 `README.md` 由此处的 [output-README.md](output-README.md) 随快照发布。需要修改说明时改源码仓库中的这个文件，并将它和更新后的发布脚本部署到发布服务器；不要直接修改输出仓库，因为下一次发布会覆盖。

发布时保留最近两小时的旧版样式、脚本和图片，让缓存中的旧页面仍能加载资源；过期资源会自动移除。

快照的图片文件合计最多 512 MiB，按文件内容去重，优先保留页面和搜索卡片直接使用的图片，再保留响应式图片版本。达到图片上限时，导出器会省略放不下的版本并记录数量，继续导出页面和搜索。整个新快照仍受 800 MiB 上限约束。导出加推送需要几分钟，`gamehot-pages.service` 为此预留 `TimeoutStartSec=15min`。

## 首次配置

1. 在 GitHub 创建空白公开输出仓库并用 README 初始化。启用 GitHub Pages 的分支发布。
2. 在 Ubuntu 生成专用 SSH 密钥。把公钥作为具有写权限的 deploy key 添加到输出仓库。私钥放在构建目录之外，仅运行发布任务的用户可读。按照 [GitHub 公布的指纹](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints) 验证 `github.com` 的主机密钥。
3. 在 `~/.config/gamehot-pages/publisher.env` 配置目标和凭据路径。此文件在服务器本地维护。

```dotenv
GAMEHOT_PAGES_REPO=OWNER/gamehot-pages
GAMEHOT_PAGES_URL=https://OWNER.github.io/gamehot-pages/
GAMEHOT_PAGES_KEY=/absolute/path/to/pages-deploy-key
GAMEHOT_PAGES_KNOWN_HOSTS=/absolute/path/to/github-known-hosts
GAMEHOT_PAGES_AUTHOR_EMAIL=verified-github-commit-address
```

站点采用 Docker Compose 启动。发布配置假定服务部署在 `~/apps/gamehot`，网络为 `gamehot_default`，构建镜像为 `gamehot-app`。导出器读取该镜像中正在运行的站点页面和编译样式，因此更新原站后需先重新构建并启动镜像。路径不同时，相应调整 service 文件。

```bash
install -d ~/.config/systemd/user
install -m 644 deploy/pages/gamehot-pages.{service,timer} ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user start gamehot-pages.service
systemctl --user enable --now gamehot-pages.timer
```

Ubuntu 启用了用户 linger 时，定时器可在退出登录后运行。用 `journalctl --user -u gamehot-pages.service` 检查结果。相同资讯快照复用已有提交。接口请求或推送失败时，GitHub Pages 保留之前已发布的内容。
