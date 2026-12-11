# 安全问题报告

GAMESNEWS 基于 [AIHOT](https://github.com/KKKKhazix/AIHOT) 框架搭建，安全问题按归属走下面两个渠道之一。权限绕过、密钥泄露、注入或其他可能影响部署安全的问题，都不要在公开 Issue、讨论区或 PR 中披露可利用的细节。

## GAMESNEWS 本站的问题

站点的品牌与页面文案（`site/`）、游戏行业配置（`industry/`）、本站模块（`modules/`）、静态快照导出（`scripts/export-pages.ts`、`deploy/pages/`）、本站的发布脚本，以及线上站点（动态站和 GitHub Pages 快照）自身的问题，走本站渠道，两种方式任选其一：

- GitHub 私密漏洞报告：<https://github.com/qwerwanghao/GAMESNEWS/security/advisories/new>
- 邮箱：<qwerwanghao@gmail.com>

## 上游 AIHOT 框架的问题

去掉 GAMESNEWS 自己的配置后，用 AIHOT 搭建的其他站也会受影响的问题（`apps/`、`packages/` 的通用逻辑），走上游渠道：<https://github.com/KKKKhazix/AIHOT/security/advisories/new>。

拿不准归属时先走 GAMESNEWS 渠道，由本站维护者确认后再转给上游。框架的问题正在 GAMESNEWS 线上被利用时，请同时告知本站。

## 报告里写什么

- 受影响的版本：本站问题写线上 `/api/health` 返回的 `release`（提交号）或仓库提交号，上游问题写提交号或版本；
- 部署方式（Docker Compose 或本机直接运行）和必要的环境信息；
- 在你有权测试的环境中复现问题的最少步骤；
- 可能造成的影响，以及已移除敏感信息的日志或截图。

不要上传真实密钥、密码、Cookie、用户数据或完整数据库。普通使用问题和非安全 Bug，本站的用 [GAMESNEWS Issue](https://github.com/qwerwanghao/GAMESNEWS/issues/new/choose)，框架的用上游 [讨论区](https://github.com/KKKKhazix/AIHOT/discussions/categories/q-a) 或 [Issue](https://github.com/KKKKhazix/AIHOT/issues/new/choose)。

安全问题在最新的 `main` 上验证和修复（线上运行的是经 `deploy/release.sh` 发布的提交），没有单独维护的长期支持分支。维护者会确认影响范围、准备修复，并在适当时机发布说明；暂不承诺固定响应时间。
