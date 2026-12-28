# GitHub Pages 发布

GAMESNEWS 从本机匿名读者页面和公开资讯接口生成静态快照，沿用原站编译后的样式、桌面侧栏、手机导航、时间线、热点和文章详情。可索引的双语页面为英文保留原地址，为中文生成独立的 `/zh/` 静态地址。两种版本的正文都随 HTML 返回，各自使用自己的 canonical，并通过 `hreflang` 互相标注；手动切换会打开同一篇内容的另一语言版本。旧的 `?lang=zh|en` 阅读链接仍可用，搜索、收藏等不进入索引的工具页继续共用原路径。精选时间线按需加载。全部动态保留最近 2,000 条（最多 50 页）。单项筛选预渲染首页，继续浏览和组合筛选由读者浏览器执行。超出近期窗口的过期内容会在后续发布时直接移除。收藏保存在当前浏览器。新闻原文链接指向信源，同一事件的报道也可展开。管理后台、在线反馈和 Agent 接口留在本机站点。

快照可提供英文与中文共 10 个公开 RSS 订阅：默认英文的精选、全部动态与日报/周报/月报（`feed.xml`、`feed/all.xml`、`feed/daily.xml`、`feed/weekly.xml`、`feed/monthly.xml`），以及对应的中文订阅（`feed/zh.xml`、`feed/zh/all.xml`、`feed/zh/daily.xml`、`feed/zh/weekly.xml`、`feed/zh/monthly.xml`）。导出成功的订阅及其站内阅读链接使用配置的公开站地址（如 `https://gamesnews.top/`）。

同时，导出器会基于配置的公开地址自动生成根目录 `robots.txt` 与 `sitemap.xml`（收录有实际内容且可索引的中英文静态页面，自动排除 `filtered/`、`all/page/`、`search/`、`starred/`、`more/`、专题分页、`/original/` 及带 `noindex` 标记的页面）。当 `GAMESNEWS_PAGES_URL` 使用自定义根域名（路径为 `/` 且非 `*.github.io`、IP 或 `localhost`）或显式指定 `GAMESNEWS_PAGES_CNAME`（或 `--cname`）时，导出器与发布器会在快照根目录生成并校验单行 `CNAME` 文件；若回退至 `*.github.io` 子路径则不生成 `CNAME`。

关于页使用原站的信源河流组件，事件页使用原站的热度图。首页热点少于三条时，也显示真实榜单；当天没有入选精选时，首页单独展示当天最新动态。热点页单独列出最近的单条报道，不把它们当成多信源热点。更新日志记录网站功能改动，新闻仍在资讯流中更新。更新这些原站组件后，重新生成随仓库保存的快照组件：

```bash
npm run build:pages
```

CI 运行 `npm run check:pages`：在临时目录重新打包并与仓库中的文件逐字节比较，改了原站组件却忘记重新生成时检查失败。

发布目标使用独立的公开仓库，默认分支为 `main`，Pages 发布源为 `main` 的根目录。同步器用本次快照替换该分支的文件，因此输出仓库专门存放生成的页面和资源。采集、模型、数据库和管理后台继续在 Ubuntu 上运行。Ubuntu 主动向 GitHub 推送，网页服务在本机回环接口监听。

公开仓库的 `README.md` 由此处的 [output-README.md](output-README.md) 随快照发布。需要修改说明时改源码仓库中的这个文件，并将它和更新后的发布脚本部署到发布服务器；不要直接修改输出仓库，因为下一次发布会覆盖。

发布器保留两个可达提交。父提交记录上一版已发布的树，子提交记录当前快照。更新以克隆时读到的分支 SHA 做租约检查。上一版树额外写入本地独立 bundle，见[容量闸与回滚](RUNBOOK.md)。

新快照的分配预算为 640 MiB、10,498 文件。媒体预算为 160 MiB，按实际下载字节 SHA-256 去重，优先保留直接使用的图片。新增响应式版本在 144 MiB 以下准入，已收录版本可留至硬顶。发布时保留最近两小时的旧版脚本、样式、时间线与图片。旧资源重叠上限为 60 MiB、1,500 文件。脚本、样式和时间线优先触及硬顶时整轮停止。合并后的站点以分配账本和文件系统实测共同检查，硬顶为 700 MiB、12,000 文件。

动态全文仍受来源授权规则约束。

## 首次配置

1. 在 GitHub 创建空白公开输出仓库并用 README 初始化。启用 GitHub Pages 的分支发布；若绑定自定义域名（如 `gamesnews.top`），在 DNS 配置解析后于仓库 Settings → Pages 设置 Custom domain（如 `gamesnews.top`，GitHub Pages 会自动将 `www.gamesnews.top` 重定向至裸域）并勾选 **Enforce HTTPS**。
2. 在 Ubuntu 生成专用 SSH 密钥。把公钥作为具有写权限的 deploy key 添加到输出仓库。私钥放在构建目录之外，仅运行发布任务的用户可读。按照 [GitHub 公布的指纹](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints) 验证 `github.com` 的主机密钥。
3. 在 `~/.config/gamesnews-pages/publisher.env` 配置目标和凭据路径。此文件在服务器本地维护。

```dotenv
GAMESNEWS_PAGES_REPO=qwerwanghao/gamesnews-pages
GAMESNEWS_PAGES_URL=https://gamesnews.top/
# GAMESNEWS_PAGES_CNAME=gamesnews.top
GAMESNEWS_PAGES_KEY=/absolute/path/to/pages-deploy-key
GAMESNEWS_PAGES_KNOWN_HOSTS=/absolute/path/to/github-known-hosts
GAMESNEWS_PAGES_AUTHOR_EMAIL=verified-github-commit-address
# MEDIA_BASE_URL=https://media.example.com/gamesnews/
# 可选：IndexNow 验证密钥（32 位小写十六进制）；配置后导出根目录 <key>.txt。
# INDEXNOW_KEY=
# 可选：站长验证 meta 标签（仅写入首页 / 与 /zh/，不会覆盖站点代码或 SSR 已输出的同名标签）。
# BAIDU_SITE_VERIFICATION=
# BING_SITE_VERIFICATION=
# 可选：外部对象存储媒体同步（同时设置 MEDIA_BASE_URL 与 PAGES_MEDIA_STORE_BUCKET 时启用，媒体不再写入 Pages 仓库）。
# PAGES_MEDIA_STORE_SECRET_ID=
# PAGES_MEDIA_STORE_SECRET_KEY=
# PAGES_MEDIA_STORE_BUCKET=
# PAGES_MEDIA_STORE_REGION=
# PAGES_MEDIA_STORE_DOMAIN=
# PAGES_MEDIA_STORE_PATH_STYLE=false
# PAGES_MEDIA_STORE_PREFIX=gamesnews
# 可选：发布前查询仓库体积的 GitHub API 令牌（只读即可，认证后配额 5000/h；不设时匿名查询 60/h）。
# GITHUB_TOKEN=
```

仅配置 `MEDIA_BASE_URL` 而未配置 `PAGES_MEDIA_STORE_BUCKET` 时，`media/` 文件仍会写入快照；启用前须将同名文件同步到该 HTTPS 根路径并验证存量哈希文件的保留期。

同时配置 `MEDIA_BASE_URL` 与 `PAGES_MEDIA_STORE_BUCKET` 时，发布器会向导出器传入 `--external-media-dir /external-media`（媒体不再占用快照 `media/` 与 160 MiB 媒体预算，所有 HTML/JSON/RSS 图片地址仍重写为 `${MEDIA_BASE_URL}media/<sha256>.<ext>`），并在暂存和推送 GitHub Pages 前调用 `scripts/pages-media-sync.ts` 做增量哈希同步（兼容 Cloudflare R2、腾讯云 COS、阿里云 OSS、AWS S3 与 MinIO）：

- 本地 manifest 保存在 `~/.local/state/gamesnews/pages-media-manifest.json`（容器发布器挂载 `~/.local/state/gamesnews/media-sync/manifest.json`）；已记录相同 SHA-256 的文件直接跳过。
- 未知文件先发 `HEAD`（`200` 跳过并写入 manifest，`404` 再以准确的 `Content-Type` 与 `Cache-Control: public, max-age=31536000, immutable` 执行 `PUT`）。
- 任意 `HEAD`（非 `200`/`404`）、`PUT`（非 2xx）或网络错误均立即非零退出，并在推送 GitHub Pages 前中止本轮发布。
- R2 / MinIO 通常设 `PAGES_MEDIA_STORE_PATH_STYLE=true` 并填写 `PAGES_MEDIA_STORE_DOMAIN`（如 `<account>.r2.cloudflarestorage.com` 或 `http://127.0.0.1:9000`）；COS / OSS 填写对应虚拟主机端点或自定义域名。

站点采用 Docker Compose 启动。发布配置假定服务部署在 `~/apps/gamesnews`，网络为 `gamesnews_default`，构建镜像为 `gamesnews-app`。导出器读取该镜像中正在运行的站点页面和编译样式，因此更新原站后需先重新构建并启动镜像。路径不同时，相应调整 service 文件。

```bash
install -d ~/.config/systemd/user
install -m 644 deploy/pages/gamesnews-pages.{service,timer} ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user start gamesnews-pages.service
systemctl --user enable --now gamesnews-pages.timer
```

Ubuntu 启用了用户 linger 时，定时器可在退出登录后运行。用 `journalctl --user -u gamesnews-pages.service` 检查结果。相同资讯快照复用已有提交。导出详情页时区分正常的下架/站内合并跳转（HTTP 404/410 与有效的站内 3xx 重定向会安全跳过或跟随合并目标）与非预期上游故障（重试后仍失败或响应异常时中止导出）；接口请求或推送失败时，GitHub Pages 保留之前已发布的内容。

### 瞬时故障处理

详情页和外置媒体遇到连接中断、超时、临时 DNS 故障或 HTTP 500/502/503/504 时，等待 750 毫秒后重试一次。媒体按内容哈希命名，重试从 HEAD 开始，避免 PUT 成功后丢失响应导致重复上传。鉴权错误直接中止。日志中可搜索 `Pages retry once`。

Git 克隆、检出和推送遇到传输中断时，等待 2 秒后最多重试一次。推送中断后先读取远端 main，已是目标提交就记成功，仍为原提交才按原租约重推，其他提交或无法确认时停止。日志中可搜索 `transport interrupted`。已有的容量校验、受控发布的预期提交和定时器超时仍然有效。
