# 云端运行与实时进度

仓库包含同步程序、匹配算法、本地进度页以及私密云端进度页源码。运行数据与账号授权保存在各部署环境中，不随源码上传。

## 安装与验证

使用 Node.js 24，在项目根目录执行：

```sh
npm ci
npm test
npx tsc --noEmit
```

安装脚本会配置网易云 API 代理，并初始化或同步本地 SQLite schema。升级已有部署前备份 `prisma/db.sqlite`、`state/` 与 `.env`，保留网易云歌曲 ID 的 `BigInt` 字段。已有账号授权继续沿用，不需要重新导入账号数据。

中文匹配支持简繁体、网易云官方歌手别名、拼音歌手名以及歌曲标题附注。拼音与双语标题匹配额外校验时长或专辑。现场、混音、翻唱和重录等版本仍单独校验，缺少可信对应时继续跳过。

## 云端单次运行

先在受信任环境完成账号授权，配置 `.env` 中的 Spotify Client ID，并保留有效的 `state/store.json`。以下命令从现有账号状态启动一次运行：

```sh
node scripts/run-cloud.cjs verify
node scripts/run-cloud.cjs daily
node scripts/run-cloud.cjs radar
node scripts/run-cloud.cjs likes
```

`verify` 验证账号，不改动歌单。`daily`、`radar` 和 `likes` 会执行相应同步。进度文件写入 `state/monitor/`。普通同步会创建歌单，修复既有歌单时应针对原始记录补写，并分页读取已有曲目、按 ID 去重及读回确认。

这些命令不创建定时任务。使用部署环境中已有的调度，每天香港时间 06:10 运行每日推荐。一次部署只保留一个活动调度来源，已迁移的 Windows 任务保持停用。仓库现有 GitHub Actions 调度仍由 `NRS_SCHEDULE_ENABLED` 变量控制，上传源码不会自动启用它。

## 本地进度网页

```sh
npm run monitor
```

默认地址为 `http://127.0.0.1:3060`，读取正在运行的进度与 SQLite 历史。可通过 `MONITOR_PORT` 修改端口。同步程序需要使用上面的 cloud runner 才会记录完整实时进度。界面分别展示每日推荐、音乐雷达、喜欢同步与账号验证。

## 私密上报

`scripts/publish-monitor.cjs` 将筛选后的进度发送到其 `siteOrigin` 指定的私密站点。上传不包含账号 Cookie、OAuth Token 或数据库原文件。移植到自己的站点时修改 `siteOrigin`，并为站点配置所有者访问保护。

服务凭据通过运行环境的 `NRS_MONITOR_SITE_TOKEN` 注入。也可以执行下面的启动器，通过隐藏的标准输入传入一行 `{"token":"<service credential>"}`，不要把真实凭据写进脚本或提交到 Git：

```sh
node scripts/run-cloud-private.cjs verify
```

支持 `verify`、`daily`、`radar`、`likes` 和仅上报的 `publish`。未配置凭据时，普通 cloud runner 仍能同步歌曲及记录本地进度。

## 私密云端进度页源码

`progress-site/` 包含网页资源、R2 存储 Worker、构建脚本与独立测试，不包含个人进度快照。

```sh
cd progress-site
node --test worker/handler.test.mjs
```

构建前复制 `.openai/hosting.example.json` 为 `.openai/hosting.json`，填入自己的站点项目 ID，再运行：

```sh
node scripts/build.mjs
```

产物在 `dist/`，使用 `BUCKET` R2 绑定保存最新进度。`POST /api/progress` 接收经过筛选的快照，`GET /api/runs` 提供网页数据。所有者登录保护与服务凭据认证由部署平台提供，Worker 应部署在该保护后面。本仓库不包含可独立替代平台认证的登录系统。

现有线上站点不会因为 GitHub 源码提交而自动发布。需要在部署环境加载更新，并沿用现有私密访问设置。
