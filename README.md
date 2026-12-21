# 栖木 · Perch

A macOS layout for [Herdr](https://herdr.dev/). Follow a session from its terminal to the inbox or find its pixel companion walking through a moonlit shrine.

同时跑几个项目时，先看左侧哪个会话在等你。点会话回到对应分屏，也可以从动态场景里找到它。这个公开版带 **12 个原创像素伙伴、每个 9 组动作和 5 个场景**，沿用 Herdr 的终端和工作区。

![栖木双分屏终端，左侧为工作区、当前伙伴和会话状态](preview.png)

截图在独立 Herdr 窗口用模拟会话拍摄。封面选择了「樱灯参道」和「淡」，初装时终端壁纸与桌面毛玻璃默认关闭。点击底栏图片图标即可调整。

[会话收件箱](images/inbox.png) · [角色图鉴](images/collection.png) · [布局构成与交互说明](RECIPE.md)

## 安装

在 macOS 上启动过一次 Herdr，确保终端能运行 `herdr-app`。验证环境为 Herdr App 0.1.21 和 hc 0.1.23。其他版本的接口可能有差异。

**交给你的编程助手安装**，复制下面这段即可。

> 请按 Herdr 安装说明检查 https://github.com/guokuaile/herdr-perch 的 RECIPE.md 和文件。说明本机读取、程序执行及远程访问范围。把 perch 布局、五个同名系列模块和两份主题并列安装，保留已有布局与个人配置。不要覆盖同名文件，快捷键有冲突时先保留原键。逐个运行 herdr-app check，最后切到 perch。

**手动安装**，先下载 [ZIP](https://github.com/guokuaile/herdr-perch/archive/refs/heads/main.zip) 并解压，或运行 `git clone https://github.com/guokuaile/herdr-perch.git`。在解压或克隆出的仓库根目录核对下方权限说明后运行。安装会先检查全部目标，遇到重名即停止。

```sh
(
  set -eu
  dest="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
  test -d "$dest/layouts" || { echo "Open Herdr first."; exit 1; }
  command -v herdr-app >/dev/null
  set -- layouts/perch.json themes/perch-day.json themes/perch-night.json \
    mods/perch mods/perch-agents mods/perch-tabs mods/perch-review mods/perch-finder
  for file do
    test -e "$file" || { echo "Missing $file"; exit 1; }
    if test -e "$dest/$file" || test -L "$dest/$file"; then
      echo "Already exists: $dest/$file"
      exit 1
    fi
  done
  mkdir -p "$dest/mods" "$dest/themes"
  for file do cp -Rn "$file" "$dest/$file"; done
  for file do
    case "$file" in mods/*) herdr-app check "$dest/$file" ;; esac
  done
  herdr-app do layout.switch '{"name":"perch"}'
)
```

- **可选快捷键**。将 [keys.json](keys.json) 中 `layout:perch` 下缺少的键合并到本机同名区段。保留原文件和现有绑定。Control + Fn + F 填充，Control + Fn + C 居中。调用 macOS 窗口菜单需要辅助功能权限。
- **切回或移除**。按 Control + Shift + L 切回原布局。移除时只处理安装清单里的八个目标和自己添加的键。保留个人设置、待办和其他布局。更新前备份本机自定义的布局文件和角色。
- **不需要额外账号**。只有要从按钮启动或恢复对应会话时，才需要在相应机器的交互式 Shell 中装好并配置 `claude` 或 `codex`。本机历史读取使用 `/usr/bin/python3` 标准库，Git 面板需要支持 `--no-lazy-fetch` 的 Git。

## 日常使用

| 位置 | 用法 |
| --- | --- |
| Workspaces / AI Sessions | 工作区和会话分别洗牌分配，优先保留现有绑定。展开会话看子助手，点待确认的问题回终端回答。 |
| 会话收件箱 | 在线页展示 Herdr 状态和跳转。最近会话页可搜索本机 Claude、Codex 记录，查看时间线、计划与待办，二次确认后在原目录恢复会话。 |
| Activity | 在五个场景间切换，点地面或用方向键移动伙伴，回车返回对应终端。Collection 可搜索、预览动作和更换伙伴。 |
| 底栏 | 打开 Files、Changes、Review、Claude、Codex、Finder，或分别调整终端和收件箱的背景。项目命令可从命令面板搜索「栖木」。 |

在底栏点击图片图标，进入「终端外观」选择桌面毛玻璃。顶栏、侧栏、终端和底栏共用同一层背景。关闭毛玻璃会恢复先前的壁纸设置。

开启毛玻璃后，栖木通过终端背景查询（OSC 11）向程序提供参考色，浅色模式用暖灰，深色模式用蓝色。Codex 会据此绘制输入区和已发送消息，其他读取终端底色的程序也可能调整配色。切换后如果旧会话仍沿用原色，在新标签恢复会话即可。Claude Code 有独立的消息底色和输入边线，公开版启动按钮沿用内置 ANSI 主题，不改全局配置。

![樱灯参道场景，四位像素伙伴分别对应四个演示会话](images/activity.png)

## 数据与权限

- **会话内容**。在线页使用 Herdr 的工作区、窗格和会话状态。等待输入时会用 `hc read` 读取对应终端内容以提取问题，不自动发出回复。最近会话读取本机 `~/.claude` 下的历史、项目与任务，以及 `~/.codex/state_5.sqlite` 和 `~/.codex/sessions`。大文件按片段读取，记录可能不完整。在线会话和历史记录不会靠同名目录强行配对。
- **用量与文件**。用量来自本机 Codex 日志和可选的 Claude 状态栏缓存 `$TMPDIR/claude-agent-state/rate-limits.json`。显示跨会话的最近有效用量，超过 10 分钟标记为历史，超过 24 小时或已重置的窗口不显示。没有快照时保持空缺。文件链接经路径检查后打开本机现有文本，点击文章链接会打开外部浏览器。
- **本机写入**。角色绑定、切换与显示偏好保存在 Herdr。待办写入应用目录的 `data/perch/desk-tasks-v1.json`。选择本机图片时会复制到 `backgrounds/`。壁纸和毛玻璃设置可能写入 `layouts/perch.json` 以及 `settings.json` 的 `layouts.perch` 区段。保留其他布局的键。
- **程序与网络**。布局本身不向作者发送数据。工作区和 Review 使用 Git 与 Herdr Core，本机和已连接的远端都可能执行 Git 查询。手动重连已重建的远端机器会移除旧登记并重新添加。启动 CLI、打开链接、连接远端或执行项目脚本可能联网。仅在信任的工作区运行项目命令。

本仓库只包含公开布局、主题、演示素材和测试。个人版的角色包、私有壁纸、辅助应用、会话数据、登录凭据和 AI 工具配置均不随仓库分发。素材及上游说明见 [NOTICE.md](NOTICE.md)。

## 开发验证

在运行过 Herdr 的 macOS 上，安装 Node.js 24 或更新版本后，从仓库根目录执行 `sh tests/check.sh`。脚本在临时副本里检查五个模块，读取 Herdr 自带的图标，使用合成记录测试会话历史，并核对动作、移动、分屏、导航和差异比较。测试不启动真实模型会话。
