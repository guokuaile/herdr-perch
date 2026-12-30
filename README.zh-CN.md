# 栖木 · Perch

**让每个 Claude Code 和 Codex 会话都有一张认得出的脸。** 在 Herdr 里同时打开多个项目，左边看谁在等你，右边查资源和失败用例，选中会话就能回到对应分屏。

[下载 ZIP](https://github.com/guokuaile/herdr-perch/archive/refs/heads/main.zip) · [安装](#安装) · [数据与权限](#数据与权限) · [English](README.md)

![Claude 在核对小票金额，Codex 等待确认，右侧列出各终端的内存与 Token](preview.png)

购物车显示 **89 美元**，小票却是 **99 美元**。Claude 正查折扣，Codex 在等你确认，测试又挂了四条。先点左边 **Needs input** 里的问题回到 Codex，再看左下角的监控。下面几张图用同一个示例演示这条排查路径。

## 安装

1. [安装 Herdr](https://github.com/herdrdev/herdr-app#install) 并启动一次。在终端运行 `herdr-app --version`，确认命令可用。准备好 Python 3.9 或更高版本，只用标准库。
2. [下载栖木](https://github.com/guokuaile/herdr-perch/archive/refs/heads/main.zip) 并解压。先看[本机数据范围](#数据与权限)，再在含 `install.py` 的目录里执行下表对应的命令。
3. 在 Herdr 的布局选择器中选 **栖木 · Perch**。在任意分屏运行已配置好的 `claude` 或 `codex`，左侧 **AI Sessions** 会出现相应会话。

| 系统 | 安装命令 | 打开当前目录 |
| --- | --- | --- |
| Windows x64 · PowerShell | `py -3 -B -X utf8 install.py`，没有 py 时用 `python -B -X utf8 install.py` | 资源管理器 |
| macOS · Apple Silicon | `python3 -B -X utf8 install.py` | Finder |
| Linux | `python3 -B -X utf8 install.py` | 文件管理器，需 xdg-open |

使用 WSL 时，在 Windows 宿主的 PowerShell 安装。读取日志和调用本机命令使用所选发行版，里面需有 Python 3 和 `wslpath`。终端壁纸和桌面毛玻璃默认关闭。想得到封面的效果，点右下角图片按钮，选择 **樱灯参道 → 标准**。

<details>
<summary>让编程助手安装、更新到新版或移除布局</summary>

可以把下面这段交给编程助手。

> 请阅读 https://github.com/guokuaile/herdr-perch 的 README.zh-CN.md、RECIPE.md 和 install.py，核对本机数据范围。按系统在解压目录运行安装脚本，保留其他布局、快捷键和设置。遇到同名文件时停止并列出冲突项。

安装器先在临时目录检查五个模块，已有同名目标时停止。配置目录优先取 `HERDR_APP_HOME`，其次是 `XDG_CONFIG_HOME/herdr-app`，最后是主目录下的 `.config/herdr-app`。

**更新**时先切换到其他布局，备份并移出下面八项，再运行新版本安装器。确认工作正常后，按需合并自己的壁纸设置。**移除**时也先切到其他布局，只移走这八项和自己额外添加的按键。

- `layouts/perch.json`、`themes/perch-day.json`、`themes/perch-night.json`
- `mods/` 下的 `perch`、`perch-agents`、`perch-finder`、`perch-review`、`perch-tabs`

仅 macOS 可按需合并 [keys.json](keys.json) 中未占用的快捷键。Control + Fn + F 填充窗口，Control + Fn + C 居中，需要辅助功能权限。其他系统依赖和验证方法见 [RECIPE.md](RECIPE.md#installation-and-updates)。

</details>

## 从四个失败用例查到两次写入

点**左下角的显示器图标**，在右侧 Monitor 切换三个页签。桌面下初始宽度为 344 px。拖动分隔线调整宽度，Review 会单独记住当前窗口里的宽度。

<p>
  <a href="images/resources.png"><img src="images/resources.png" width="32%" alt="内存排行和所选会话的输入、缓存、输出"></a>
  <a href="images/tests.png"><img src="images/tests.png" width="32%" alt="失败用例的期望值、实际值和源码行"></a>
  <a href="images/conflicts.png"><img src="images/conflicts.png" width="32%" alt="两次写入相隔 34 秒，下面是同一文件与 HEAD 的差异"></a>
</p>

- **Resources** 按内存从高到低排列。点一行查看进程与 Token 明细，支持 Claude Code、Codex 和 CodeBuddy CLI。示例里的 Claude 输入 114.9k，已含 92.8k 缓存，再加 11.1k 输出，合计 126k。展开 ForkedBooter 可以看 Maven 测试进程分别占了多少内存。
- **Tests** 先展示断言。`CartTest.java` 第 48 行期望 89，实际是 99。点「查看源码」核对这一行，或回到构建终端。通过、失败和跳过只统计已写出的报告。近 30 分钟的其他报告单独列出。
- **Conflicts** 显示 Claude 和 Codex 相隔 34 秒改过 `pricing.ts`。展开查看工作文件与 HEAD 的差异，再跳到对应分屏。两个会话在两分钟内写过同一文件就可能触发提醒，是否覆盖要看差异。忽略只影响这一条提醒。

**怎么看用量**　`—` 表示缺少可信数据。带星号时点选对应行，查看时间和统计范围。Claude 和 CodeBuddy 的「片段」只统计读取范围内的消息。Codex 的「上次有效」表示较新的计数异常。收件箱右栏显示跨会话的账户限额快照，与这里的单个会话 Token 分开。两处都不能直接换算成费用。

## 从收件箱接着做

![同一笔订单问题的三轮对话、计划与待办、账户用量](images/inbox.png)

左上角点叠层图标。「在线」可查看待处理的问题并返回分屏。「最近会话」一页列 48 个，底部可以翻到更早的；搜索覆盖全部会话，匹配项目、标题、模型或程序名。选中记录，看时间线、引用文件和计划。时间线标出「你」和「AI」，显示完整的提问与回复，长文先折叠，底部可以加载更早的对话。你在助手工作中途插入的消息、对助手提问的回答也各算一轮。点击「恢复会话」后再点「确认新建标签」，在原目录继续。带箭头的文件打开本机当前版本。待办勾选保存在本机。

**删除会永久移除本机记录。** 先退出对应 CLI，尤其在原生 Windows 上。请先阅读下面的[删除范围与限制](#删除范围与限制)。

## 看一眼谁在等你

![樱灯参道上的五个会话，等待确认的伙伴头上有对话气泡](images/activity.png)

Workspaces 用新芽标识项目。尚未启动 AI 时，侧栏展示工作区伙伴。会话启动后，大角色跟随当前分屏。角色按轮次洗牌，已有绑定优先保留。展开会话可以看子助手。

Claude Code 或 Codex 在自己进程里派出的子 agent 没有独立终端。栖木把正在干活的缩进列在所属会话下面，显示它的名字或被派去做的事，转圈表示还在跑。会话自己停了但子 agent 还在跑时，它留在 Working。悬停看补充说明，点击回到所属分屏，干完即消失。Codex 要用 `--no-daemon` 启动：不带时线程放在后台守护进程里，分屏下面不会出子行。CodeBuddy 的会话向 Herdr 上报状态时，同样会列出它的子 agent。

**Needs input** 会把等你回答的会话置顶。栖木能[定位本机 Codex 主日志](RECIPE.md#layout-and-controls)时，即使 Codex 还在工作或已结束这一轮，未答问题也会触发提醒。点通知回到对应分屏，回答后提示消失。

**Interrupted** 排在 Needs input 之后。最后一轮被接口报错结束的会话（额度用完、连接失败、登录过期）会在行下方显示报错原文，不再看起来像正常跑完。点一下跳到那个分屏。栖木不会自动重试，也不会替你输入。

会话停下后，标题右侧的数字说明它还差什么：橙点是未提交的条目数，**↑** 是已提交未推送的提交数。统计范围是这个会话写过文件、执行过 Git 改动命令或运行过可能改文件的命令的仓库，加上分屏当前目录所在的仓库，所以工作区目录下放着多个仓库时也能逐个算到。鼠标停在数字上，右侧卡片按仓库列出。数字旁出现 **?** 表示有一部分没查到，卡片里会说明缺的是什么。全部提交并推送后不显示。

点 **Activity** 切换五个场景。点地面或用方向键移动伙伴，按 Enter 回到对应分屏。打开 [Collection 图鉴](images/collection.png) 预览 **12 个原创伙伴，每个 9 组动作**。双击更换角色后，回到打开图鉴的地方。

单击角色卡片，点 **Remove companion**，再点 **Confirm remove**。移除后保留当前页和筛选条件，末页删空才退一页。至少保留一个伙伴。随包素材保留在本机，点 **Restore all** 可恢复全部已移除的伙伴。

截图取自隔离的 Herdr 窗口，项目、终端输出和用量均为模拟数据。界面保留中英文两种标签。

## 调整日常工作区

**Review** 在右下角。可以查看未提交改动、最近十次提交的合并差异或相对主分支的改动。点提交说明能单看一次。拉宽面板后可左右比较，按 Esc 收起。在命令面板搜索「栖木」可运行项目命令。

**外观** 可分别设置终端和收件箱的壁纸。开启桌面毛玻璃后，顶栏、侧栏、底栏和终端共用背景，模糊程度取决于桌面系统。关闭时恢复原壁纸。Windows 和 Linux 支持最大 64 MiB、1 亿像素的 PNG 或 JPEG。

<details>
<summary>切换毛玻璃后，输入区颜色为什么会变？</summary>

栖木通过 OSC 11 提供背景参考色。浅色用暖灰，深色用炭灰。Herdr 用它绘制正在输入的拼音，Codex 也可能据此调整输入区和已发送消息。旧会话仍沿用原色时，在新标签恢复即可。Claude Code 有独立的消息底色和输入边线，公开版恢复时沿用内置 ANSI 主题，保留全局设置。

</details>

## 数据与权限

- **会话内容**。在线页使用 Herdr 的工作区、窗格和会话状态。等待输入时会用 `hc read` 读取对应终端内容以提取问题，不自动发出回复。最近会话读取本机 `~/.claude` 下的历史、项目与任务，以及 `~/.codex/state_5.sqlite` 和 `~/.codex/sessions`。只有你两次点击确认「删除会话」时，才删除这一个会话的本机记录。选中一个会话时读它日志的末尾 64 MiB，显示其中最近 30 轮；点「加载更早的对话」才把整份日志读完，最多显示 180 轮，更大的日志可能读不全。时间线照原文显示提问和回复，包括其中的路径和不带登录信息、参数的链接；回复里代码以外的加粗和标题记号不显示。只把凭据显示成 `[hidden]`，按四条宁可多遮的规则：`token`、`password`、`passwd`、`secret`、`api_key`、`access_key`、`secret_key`、`secret_access_key`、`private_key` 后面跟冒号（半角全角都算）或等号时，隐藏这一行余下的内容，冒号后面没有内容时连下一行一起隐藏；名字可以是更长名字的结尾（如 `access_token`），和冒号之间可以隔任意多个空格（制表符、不换行空格、全角空格都算，换行不算）和最多 12 个标点或下划线；`Bearer` 后面不少于 8 个字符的那个词；以 `sk-` 开头、后面至少 12 个字母数字的词，以及以 `ghp_`、`gho_`、`ghu_`、`ghs_`、`ghr_`、`github_pat_`、`xapp-` 或 `xox` 加一个字母和连字符开头、后面至少 8 个字符的令牌；带 `://` 的链接只要在下一个空白之前出现 `@`、`?` 或 `=`，整个链接连同后面紧跟着的文字一起隐藏，所以搜索、视频这类带参数的地址也看不到，其余链接原样显示。遮不到的有：再往后几行的值，名字后面还跟着字母的写法（`tokens`、`password_hash`），藏在链接路径里的密钥，不带 `://` 的地址，以及换一种说法给出的凭据，截图或共享屏幕前请留意。列表里的标题另外隐藏所有 `http`、`https` 链接和路径：路径从第一个斜杠遮到第一个不是 ASCII 字母、数字或 `_ . - /` 的字符为止，以盘符或 `\\` 开头的 Windows 路径遮到行尾；标题显示成一行，所以标题里名字和冒号之间的换行也算空格。加载更早的对话时整份日志读不出来（太大读不完，或更早的部分属于别的会话），时间线会退回最近的对话并提示；Claude 的输入历史超过 64 MiB 时只列较新的会话，页面上会注明。在线会话和历史记录不会靠同名目录强行配对。有会话在工作或还查得到子 agent 时，侧栏每 4 秒读一次这些子 agent 记录的末尾 256 KiB，其余时候约每分钟一次（Windows 不走 WSL 时一律每分钟一次，因为那里列进程要启动 PowerShell），Claude Code 另读记录旁的 `.meta.json` 和 `~/.claude/teams` 下该会话团队的 `config.json`，只取名字和一句任务说明，不保存。
- **本机监控**。在前台定期读取当前工作区的本机终端、进程树和 JVM 启动参数。macOS 使用 ps 和 lsof，Linux 使用 ps 和 /proc，Windows 使用 PowerShell 和 CIM，CPU 数值在 Windows 上为进程启动以来的平均值。内存按进程 RSS 相加，可能重复计算共享页，Herdr Core 主进程单列。资源页只在内存中保留当前工作区最近 30 个完整采样。选中终端看进程与用量。峰值和相邻变化来自同一组采样，切换工作区、更换终端或间隔超过 20 秒时重新计数。
- **会话 Token**。打开 Resources 才会统计。每份日志最多读取末尾 3 MiB 的事件。CodeBuddy CLI 用本机前台进程号和启动时间核对 `~/.codebuddy/sessions` 中的登记，只读取 `~/.codebuddy/projects` 下唯一匹配的会话日志。回复与工具调用按消息 ID 去重，输入已含缓存命中。Claude 按主会话的消息 ID 去重，输入包含缓存读取和写入。Codex 取最近有效的累计值，缓存命中已包含在输入里。一个进程同时带多个子助手时，按父会话 ID 核对完整关系，只取唯一主会话的读数。
- **测试与写入提醒**。从构建及终端目录查找 Maven Surefire、Failsafe 与 Gradle test 的 JUnit XML。运行中只统计符合构建开始时间的报告，同目录并行构建可能合并。按会话进程和日志归属核对最近 15 分钟内的 Claude 编辑工具与 Codex 补丁记录，仅计明确成功的写入。普通 shell 写入、进程归属不明、缺失或过大的日志可能漏报。提醒表示同时改过同一文件，是否相互覆盖需看差异。忽略只保存该次提醒的摘要标识。
- **限额与文件**。账户限额来自本机 Codex 日志和可选的 Claude 状态栏缓存 `$TMPDIR/claude-agent-state/rate-limits.json`。显示跨会话的最近有效用量，超过 10 分钟标记为历史，超过 24 小时或已重置的窗口不显示。没有快照时保持空缺。文件链接经路径检查后打开本机现有文本，点击文章链接会打开外部浏览器。
- **本机写入**。角色绑定、切换与显示偏好保存在 Herdr。待办写入应用目录的 `data/perch/desk-tasks-v1.json`。选择本机图片时会复制到 `backgrounds/`。壁纸和毛玻璃设置可能写入 `layouts/perch.json` 以及 `settings.json` 的 `layouts.perch` 区段。保留其他布局的键。
- **程序与网络**。布局本身不向作者发送数据。工作区和 Review 使用 Git 与 Herdr Core，本机和已连接的远端都可能执行 Git 查询。手动重连已重建的远端机器会移除旧登记并重新添加。启动 CLI、打开链接、连接远端或执行项目脚本可能联网。仅在信任的工作区运行项目命令。

### 删除范围与限制

在「最近会话」里点「删除会话」，按钮变为「确认删除，不能撤销」。再次点击才执行。只要检测到会话在运行，栖木就会拒绝删除。原生 Windows 上检测有局限。

- **删除会话**。由 `mods/perch/erase.py` 按下面三步执行，任一步失败后停止。之前删掉的部分无法找回。
  1. 只属于这个会话的数据。Claude 是 `~/.claude` 下的 `projects/<项目目录>/<会话号>/`、`file-history/<会话号>/`、`debug/<会话号>.txt`、`session-env/<会话号>/`、`tasks/<会话号>/`，以及 `tasks/` 和 `teams/` 里的 `session-<会话号前 8 位>/`（另有会话以同样 8 位开头时保留）。Codex 是 `~/.codex/shell_snapshots/<会话号>.*`，以及这个会话和它派出的子 agent 各自的 `generated_images/<会话号>/`（生成的图片，Codex 自己的删除不清它）。
  2. 主记录。Claude 是 `projects/<项目目录>/<会话号>.jsonl`。Codex 交给它自己的 `codex delete --force`，连同它派出的子 agent 的记录，需要本机的 `codex` 带 `delete --force`。
  3. 各会话共用的 `history.jsonl` 里属于这个会话的提示词。重写时对旁边的 `history.jsonl.erase.lock` 加系统文件锁，先写 `history.jsonl.erase.tmp` 再覆盖。锁文件是空文件，用完保留，临时文件用完即删。
- **不删的数据与已知限制**。Claude 的 `paste-cache` 按内容命名，对不上会话，不删。服务端保留的数据不受影响。重写提示词历史的那一瞬间，如果别的会话正好追加了一行，这一行输入历史会丢，对话记录不受影响。Codex 会话是否还开着，macOS 与 Linux 上看有没有进程正打开着它的记录文件（`lsof`，没有时看 `/proc`）。原生 Windows 上查不了，只看最近 10 秒有没有写过记录，所以一个开着但超过 10 秒没动静的 Codex 会话（闲着、在跑不出声的长命令或等审批）认不出来，会被删掉，删之前请先确认它已退出。删除失败时提示里带着系统给的原因。
- **在终端里删除或重试**。运行 `python3 "<模块目录>/erase.py" <工具> <会话号>`，Windows 用 `py -3 "<模块目录>\erase.py" <工具> <会话号>`，没有 py 时把 `py -3` 换成 `python`。模块目录是 Herdr 配置目录下的 `mods/perch`，工具填 `claude` 或 `codex`。WSL 模式在发行版的终端里执行。这条命令没有二次确认，已经删掉的部分会跳过，可以重复运行。输出里 `ok` 为 `true` 且 `failed` 为空就是全部删完。

本仓库只包含公开布局、主题、演示素材和测试。个人版的角色包、私有壁纸、辅助应用、会话数据、登录凭据和 AI 工具配置均不随仓库分发。素材及上游说明见 [NOTICE.md](NOTICE.md)。

## 开发验证

启动过 Herdr 并安装 Node.js 24+ 后，在仓库根目录运行 `python3 -B -X utf8 tests/check.py`，Windows 用 `py -3 -B -X utf8 tests/check.py`。macOS 和 Linux 也可用 `sh tests/check.sh`。[三端检查](https://github.com/guokuaile/herdr-perch/actions/workflows/desktop.yml) 固定使用 Herdr App 0.1.21，覆盖 Windows x64、macOS ARM64 和 Linux x64。图形界面、系统输入法和桌面模糊效果需在具体桌面上验证。脚本在临时副本里检查五个模块，读取 Herdr 自带的图标，使用合成记录测试会话历史和子 agent 子行，并核对动作、移动、分屏、导航和差异比较。测试不启动真实模型会话。
