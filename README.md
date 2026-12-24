# 栖木 · Perch

A [Herdr](https://herdr.dev/) layout for Windows, macOS and Linux. Follow a session from its terminal to the inbox or find its pixel companion walking through a moonlit shrine.

同时跑几个项目时，先看左侧哪个会话在等你。点会话回到对应分屏，也可以从动态场景里找到它。这个公开版带 **12 个原创像素伙伴、每个 9 组动作和 5 个场景**，沿用 Herdr 的终端和工作区。

![栖木双分屏终端，左侧为工作区、当前伙伴和会话状态](preview.png)

截图在独立 Herdr 窗口用模拟会话拍摄。封面选择了「樱灯参道」和「淡」，初装时终端壁纸与桌面毛玻璃默认关闭。点击底栏图片图标即可调整。

[会话收件箱](images/inbox.png) · [角色图鉴](images/collection.png) · [布局构成与交互说明](RECIPE.md)

## 安装

先[安装 Herdr](https://github.com/herdrdev/herdr-app#install)，启动一次。下载 [Perch ZIP](https://github.com/guokuaile/herdr-perch/archive/refs/heads/main.zip) 并解压，在仓库根目录打开终端。检查下方的数据与权限说明，确认能运行 `herdr-app --version`。安装、本机历史和监控使用 Python 3.9+ 标准库。

| 系统 | 安装命令 | 打开当前目录 |
| --- | --- | --- |
| Windows x64 · PowerShell | `py -3 -B -X utf8 install.py`，没有 py 时用 `python -B -X utf8 install.py` | 资源管理器 |
| macOS · Apple Silicon | `python3 -B -X utf8 install.py` | Finder |
| Linux · x64 / ARM64 | `python3 -B -X utf8 install.py` | 文件管理器，需要 xdg-open |

安装完成后在 Herdr 的布局选择器中选 **栖木 · Perch**。安装器根据 `HERDR_APP_HOME`、`XDG_CONFIG_HOME/herdr-app`、用户主目录下的 `.config/herdr-app` 依次定位。Windows 请在宿主 PowerShell 中安装。打开 WSL 模式时，本机命令和日志读取在所选发行版中执行，需要发行版里的 Python 3 和 wslpath。

**交给编程助手安装**时可复制以下内容。

> 请检查 https://github.com/guokuaile/herdr-perch 的 RECIPE.md、install.py 和数据访问范围，按本机系统运行安装脚本。在 Herdr 选用 perch，保留其他布局、快捷键和设置。遇到同名文件时停止并列出冲突项。

- **安装与更新**。脚本预检八个目标并在临时目录检查五个模块。已有同名文件时停止。更新前先切到其他布局，备份并移走 `layouts/perch.json`、`themes/perch-day.json`、`themes/perch-night.json` 及 `install.py` 中列出的五个模块目录。可从备份恢复自定义壁纸等改动。
- **快捷键与移除**。仅 macOS 可按需合并 [keys.json](keys.json) 里未占用的按键。Control + Fn + F 填充，Control + Fn + C 居中，需要辅助功能权限。移除时切回原布局，只删除上述八个目标和自己添加的按键。
- **可选功能**。对应机器装好 Claude Code 或 Codex 才能启动和恢复会话。Git 面板需要支持 `--no-lazy-fetch` 的 Git。Windows 用记事本打开受支持的文本文件，Linux 会寻找 GNOME Text Editor、Kate、gedit、Mousepad、Pluma、Xed、KWrite 或 VS Code。Windows 和 Linux 本机壁纸支持 PNG 或 JPEG，最大 64 MiB、1 亿像素。

## 日常使用

| 位置 | 用法 |
| --- | --- |
| Workspaces / AI Sessions | 工作区列表统一显示 18 px 新芽图标，选中时与标题同色。工作区和会话的伙伴分别洗牌分配，优先保留现有绑定。没开 AI 时，列表下方显示工作区伙伴，启动会话后换成会话伙伴。展开会话看子助手，点待确认的问题回终端回答。 |
| 会话收件箱 | 在线页展示 Herdr 状态和跳转。最近会话页可搜索本机 Claude、Codex 记录，查看时间线、计划与待办，二次确认后在原目录恢复会话。不想留的会话点「删除会话」，按钮变成「确认删除，不能撤销」后再点一次才执行。还开着的会话不删，先退出再点。 |
| Activity | 在五个场景间切换，点地面或用方向键移动伙伴，回车返回对应终端。Collection 可搜索、预览动作和更换伙伴，选定后回到打开它的地方：从终端点侧栏伙伴进来的回终端，从场景进来的回场景。侧栏和会话列表里的伙伴跟着会话做动作：工作时 Work，等你确认时先挥手再等待，完成时跳一下再回到待机，状态变化时等当前这遍动作播完再换。 |
| Monitor · Resources | 点左下角的显示器图标或内存数字。看工作区内存趋势和终端占比，按终端展开子进程，查看 Maven 和 ForkedBooter 的 PID、CPU 和常驻内存。点「定位」回到对应终端。 |
| Monitor · Tests | 环图显示已报告的用例总数及通过、失败和跳过的占比。下方横条按构建目录对比结果。选择一组可切换失败用例，查看断言和能匹配到的本地源码。没有活动构建时，单列近 30 分钟的报告。 |
| Monitor · Conflicts | 时间线按顺序显示不同会话在 2 分钟内写入同一 Git 工作树同一文件的记录和时间间隔。可定位会话、查看工作文件相对 HEAD 的差异或忽略这次提醒。它不会暂停终端或阻止写入。 |
| 底栏 | 打开 Review、系统文件管理器，或分别调整终端和收件箱的背景。Review 对比当前目录所在 Git 仓库的改动，有三种比较：Uncommitted 是还没提交的全部改动，Last 10 commits 把最近 10 次提交合起来看，并列出每次提交的说明，点其中一条只看那一次，Branch 是当前分支离开主分支后的改动；面板够宽时提交和文件两个列表并排，两边都有改动的文件左右对比，只有新增或删除的用单栏。从底栏打开后按 Esc 关闭。项目命令可从命令面板搜索「栖木」。 |

桌面宽度下，Monitor 默认宽 344 px，Review 默认宽 440 px。窄窗口会缩小面板。拖动分隔线可以调整宽度，两个面板在当前窗口分别记住调整值。

在底栏点击图片图标，进入「终端外观」选择桌面毛玻璃。顶栏、侧栏、终端和底栏共用同一层背景。实际模糊效果由系统与桌面环境决定。关闭毛玻璃会恢复先前的壁纸设置。

开启毛玻璃后，栖木通过终端背景查询（OSC 11）向程序提供参考色，浅色模式用暖灰，深色模式用炭灰。Herdr 也用这层颜色绘制尚未上屏的拼音，并保留下划线。Codex 会据此绘制输入区和已发送消息，其他读取终端底色的程序也可能调整配色。切换后如果旧会话仍沿用原色，在新标签恢复会话即可。Claude Code 有独立的消息底色和输入边线，公开版恢复会话时沿用内置 ANSI 主题，不改全局配置。

![樱灯参道场景，四位像素伙伴分别对应四个演示会话](images/activity.png)

## 数据与权限

- **会话内容**。在线页使用 Herdr 的工作区、窗格和会话状态。等待输入时会用 `hc read` 读取对应终端内容以提取问题，不自动发出回复。最近会话读取本机 `~/.claude` 下的历史、项目与任务，以及 `~/.codex/state_5.sqlite` 和 `~/.codex/sessions`。只有你两次点击确认「删除会话」时，才删除这一个会话的本机记录。大文件按片段读取，记录可能不完整。在线会话和历史记录不会靠同名目录强行配对。
- **本机监控**。在前台定期读取当前工作区的本机终端、进程树和 JVM 启动参数。macOS 使用 ps 和 lsof，Linux 使用 ps 和 /proc，Windows 使用 PowerShell 和 CIM，CPU 数值在 Windows 上为进程启动以来的平均值。内存按进程 RSS 相加，可能重复计算共享页，Herdr Core 主进程单列。资源页只在内存中保留当前工作区最近 30 个完整采样。第二个点到来后显示折线，切换工作区、终端增减或被替换、采样间隔超过 20 秒会重新计数。
- **测试与写入提醒**。从构建及终端目录查找 Maven Surefire、Failsafe 与 Gradle test 的 JUnit XML。运行中只统计符合构建开始时间的报告，同目录并行构建可能合并。按会话进程和日志归属核对最近 15 分钟内的 Claude 编辑工具与 Codex 补丁记录，仅计明确成功的写入。普通 shell 写入、进程归属不明、缺失或过大的日志可能漏报。提醒表示同时改过同一文件，是否相互覆盖需看差异。忽略只保存该次提醒的摘要标识。
- **用量与文件**。用量来自本机 Codex 日志和可选的 Claude 状态栏缓存 `$TMPDIR/claude-agent-state/rate-limits.json`。显示跨会话的最近有效用量，超过 10 分钟标记为历史，超过 24 小时或已重置的窗口不显示。没有快照时保持空缺。文件链接经路径检查后打开本机现有文本，点击文章链接会打开外部浏览器。
- **本机写入**。角色绑定、切换与显示偏好保存在 Herdr。待办写入应用目录的 `data/perch/desk-tasks-v1.json`。选择本机图片时会复制到 `backgrounds/`。壁纸和毛玻璃设置可能写入 `layouts/perch.json` 以及 `settings.json` 的 `layouts.perch` 区段。保留其他布局的键。
- **删除会话**。由 `mods/perch/erase.py` 按下面三段执行，前一段没成功就不做后一段。没有回收站，不能撤销。
  1. 只属于这个会话的数据。Claude 是 `~/.claude` 下的 `projects/<项目目录>/<会话号>/`、`file-history/<会话号>/`、`debug/<会话号>.txt`、`session-env/<会话号>/`、`tasks/<会话号>/`，以及 `tasks/` 和 `teams/` 里的 `session-<会话号前 8 位>/`（另有会话以同样 8 位开头时保留）。Codex 是 `~/.codex/shell_snapshots/<会话号>.*`，以及这个会话和它派出的子 agent 各自的 `generated_images/<会话号>/`（生成的图片，Codex 自己的删除不清它）。
  2. 主记录。Claude 是 `projects/<项目目录>/<会话号>.jsonl`。Codex 交给它自己的 `codex delete --force`，连同它派出的子 agent 的记录，需要本机的 `codex` 带 `delete --force`。
  3. 各会话共用的 `history.jsonl` 里属于这个会话的提示词。重写时对旁边的 `history.jsonl.erase.lock` 加系统文件锁，先写 `history.jsonl.erase.tmp` 再覆盖。锁文件是空文件，用完保留，临时文件用完即删。
- **不删的数据与已知限制**。Claude 的 `paste-cache` 按内容命名，对不上会话，不删。服务端保留的数据不受影响。重写提示词历史的那一瞬间，如果别的会话正好追加了一行，这一行输入历史会丢，对话记录不受影响。Codex 会话是否还开着，macOS 与 Linux 上看有没有进程正打开着它的记录文件（`lsof`，没有时看 `/proc`），认得准；原生 Windows 上查不了，只看最近 10 秒有没有写过记录，所以一个开着但超过 10 秒没动静的 Codex 会话（闲着、在跑不出声的长命令或等审批）认不出来，会被删掉，删之前请先确认它已退出。删除失败时提示里带着系统给的原因。
- **在终端里删除或重试**。运行 `python3 "<模块目录>/erase.py" <工具> <会话号>`，Windows 用 `py -3 "<模块目录>\erase.py" <工具> <会话号>`，没有 py 时把 `py -3` 换成 `python`。模块目录是 Herdr 配置目录下的 `mods/perch`，工具填 `claude` 或 `codex`。WSL 模式在发行版的终端里执行。这条命令没有二次确认，已经删掉的部分会跳过，可以重复运行。输出里 `ok` 为 `true` 且 `failed` 为空就是全部删完。
- **程序与网络**。布局本身不向作者发送数据。工作区和 Review 使用 Git 与 Herdr Core，本机和已连接的远端都可能执行 Git 查询。手动重连已重建的远端机器会移除旧登记并重新添加。启动 CLI、打开链接、连接远端或执行项目脚本可能联网。仅在信任的工作区运行项目命令。

本仓库只包含公开布局、主题、演示素材和测试。个人版的角色包、私有壁纸、辅助应用、会话数据、登录凭据和 AI 工具配置均不随仓库分发。素材及上游说明见 [NOTICE.md](NOTICE.md)。

## 开发验证

启动过 Herdr 并安装 Node.js 24+ 后，在仓库根目录运行 `python3 -B -X utf8 tests/check.py`，Windows 用 `py -3 -B -X utf8 tests/check.py`。macOS 和 Linux 也可用 `sh tests/check.sh`。[三端检查](https://github.com/guokuaile/herdr-perch/actions/workflows/desktop.yml) 固定使用 Herdr App 0.1.21，覆盖 Windows x64、macOS ARM64 和 Linux x64。图形界面、系统输入法和桌面模糊效果需在具体桌面上验证。脚本在临时副本里检查五个模块，读取 Herdr 自带的图标，使用合成记录测试会话历史，并核对动作、移动、分屏、导航和差异比较。测试不启动真实模型会话。
