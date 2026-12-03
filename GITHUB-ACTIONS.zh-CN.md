# GitHub Actions 部署
目标仓库：`dsavdai/NeteaseRecommendationSync`。工作流必须位于默认分支。这个项目已有镜像发布工作流，不需要为音乐同步创建 Git 标签。

## 一次性授权
在你自己的电脑上安装 Node.js 24、GitHub CLI（`gh`），进入已应用补丁的仓库目录：

```sh
npm ci
gh auth login --hostname github.com
node scripts/setup.cjs --github dsavdai/NeteaseRecommendationSync
```

打开终端显示的本机地址，在网页输入 Spotify 开发者应用的 **Client ID**。用网易云音乐手机 App 扫码并确认。然后点击页面上的 Spotify 官方授权链接。Spotify Dashboard 需登记以下完全一致的回调：

```text
http://127.0.0.1:3050/oauth/spotify/callback
```

授权工具使用 Spotify PKCE，不索取 Client Secret 或网易云密码。它通过本机已登录的 GitHub CLI 将 `NRS_SPOTIFY_CLIENT_ID`、`NRS_SPOTIFY_REFRESH_TOKEN`、`NRS_NETEASE_COOKIE` 和 `NRS_STATE_KEY` 写进目标仓库的 Actions Secrets，不把值打印出来。Spotify 开发模式应用的所有者需要有效的 Premium；若登录授权的不是应用所有者，还需在 Dashboard 允许该账号。

重新授权时可再次执行同一个命令；它不会覆盖已有加密状态密钥。不要将授权链接、Cookie、令牌或密钥分享给其他人。若使用公开 fork，仓库的工作流程和任务时间可见，但上传的 SQLite/令牌状态经过 AES-256-GCM 加密，不会以明文公开。

## 验证并启用定时同步
1. 打开仓库的 **Actions → Music sync → Run workflow**，选择 **verify**。这个步骤只检查两个账号，不修改歌单或收藏。如果 fork 显示工作流已禁用，先按 GitHub 提示启用 Actions。
2. 确认 verify 成功，可手动运行一次 **daily**，并在 Spotify 中核对当天新建的私密歌单。
3. 进入 **Settings → Secrets and variables → Actions → Variables**，添加 `NRS_SCHEDULE_ENABLED`，值设为 `true`。每天北京时间 06:10 同步每日推荐；03:10、09:10、15:10、21:10 回同步能在历史映射中匹配的 Spotify 收藏。默认不启用私人雷达。
4. 手动运行 **likes** 可验证回同步。公开仓库若闲置 60 天，GitHub 可能自动关闭定时任务；届时从 Actions 重新启用。GitHub 不保证按分准点启动。

GitHub Actions 页面： https://github.com/dsavdai/NeteaseRecommendationSync/actions
