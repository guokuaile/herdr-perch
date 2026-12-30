<p align="center">
  <img src="mods/perch/pets/morel/0.webp" width="76" alt="Morel, a pixel mushroom wearing a red cap">
</p>

<h1 align="center">Perch · 栖木</h1>

<p align="center">
  <strong>See which coding agent needs you. Jump straight to its terminal.</strong><br>
  A <a href="https://herdr.dev/">Herdr</a> layout for Claude Code and Codex on macOS, Windows and Linux.
</p>

<p align="center">
  <a href="https://github.com/guokuaile/herdr-perch/archive/refs/heads/main.zip"><strong>Download ZIP</strong></a> &nbsp; · &nbsp;
  <a href="#install">Install</a> &nbsp; · &nbsp;
  <a href="README.zh-CN.md">中文指南</a> &nbsp; · &nbsp;
  <a href="https://github.com/guokuaile/herdr-perch/actions/workflows/desktop.yml">Desktop checks</a>
</p>

![Perch with three workspaces, Codex waiting for a decision, Claude debugging a receipt, and a memory and token breakdown](preview.png)

The receipt says **$99**. The cart says **$89**. Claude is tracing the missing discount, Codex is waiting for a decision, and four tests just failed. In Perch, all three clues are visible before you switch tabs.

## Install

1. [Install Herdr](https://github.com/herdrdev/herdr-app#install) and open it once. Check that `herdr-app --version` works and you have Python 3.9 or later. The desktop checks use Herdr **0.1.21**.
2. [Download and extract Perch](https://github.com/guokuaile/herdr-perch/archive/refs/heads/main.zip). Read [what it accesses](#local-data), then open a terminal in the folder containing `install.py`.
3. Run the command for your system and choose **栖木 · Perch** in Herdr’s layout switcher.

| System | Run in the extracted folder |
| --- | --- |
| macOS or Linux | `python3 -B -X utf8 install.py` |
| Windows PowerShell | `py -3 -B -X utf8 install.py` or `python -B -X utf8 install.py` |

The installer checks five modules in a temporary profile and refuses to overwrite existing targets. It leaves your other layouts and key bindings alone. For WSL, install from Windows first. The selected distribution needs `python3` and `wslpath`. [Update, uninstall and platform notes](RECIPE.md#installation-and-updates)

**First run.** Start `claude` or `codex` in a pane using your usual CLI setup. Look for the session under **AI Sessions**. To match the screenshot, open the picture button at bottom right and pick **樱灯参道** (Lantern Walk) and **标准** (normal). Wallpaper and desktop blur start off.

## Find the pane that needs you

**Needs input** moves waiting sessions to the top. Read the question in the sidebar, then select the session to answer in its own pane. A helper that needs attention brings its parent forward. Each session has a companion you can follow across tabs and workspaces.

For local Codex sessions with a [readable main log](RECIPE.md#layout-and-controls), Perch also alerts you to unanswered questions while Codex keeps working or finishes the turn. Click the notification to open the pane. The alert clears when you answer.

**Sub-agents** that Claude Code or Codex runs inside its own process have no terminal of their own, so Perch lists each one at work under its session, with its name or what it was asked to do. A session that has stopped stays under Working while one of them is still running. Rest the pointer on a row for the rest of its description and click it to open the session's pane. The row goes when the sub-agent finishes. Start Codex with `--no-daemon` for this: without it the threads live in a background daemon and the pane shows none. A CodeBuddy session that reports its state to Herdr gets the same rows. [What is read and when](RECIPE.md#layout-and-controls)

**Interrupted** comes next. A session whose last turn ended on an API error, such as a usage limit, a dropped connection or an expired login, shows the error under its row instead of looking finished. Click it to open that pane. Perch never retries and never types for you.

When a session stops, the numbers beside its title say what it left behind: an orange dot with the uncommitted entries, and **↑** with the commits not pushed yet. They cover the repositories the session wrote to, changed through Git or ran a possibly changing command in, plus the pane's own folder, so a workspace folder holding several repositories is covered too. Rest the pointer on the numbers for a card listing each repository. A **?** beside them means part of the answer is missing, and the card says what. Nothing shows once everything is committed and pushed.

![Five companions in Lantern Walk. A speech bubble identifies the session waiting for input.](images/activity.png)

Open **Activity** to see the whole team. Select a companion and press **Enter** to return to its pane. Click the ground or use the arrow keys to move. [Collection](images/collection.png) lets you preview nine moves per companion and double-click to swap. Perch includes **12 original companions and five scenes**.

Select a card, click **Remove companion**, then **Confirm remove**. Perch keeps your filters and page, moving back one page only if the last page empties. At least one companion stays available. **Restore all** brings back the removed companions. The bundled artwork stays on disk.

## Follow the failed test

Click the **monitor icon at bottom left**. When space allows, the footer shows memory, failing tests and possible overlapping edits. Switch between the three tabs in the right panel.

<p>
  <a href="images/resources.png"><img src="images/resources.png" width="32%" alt="Resources ranks terminals by memory and shows Claude using 126k tokens"></a>
  <a href="images/tests.png"><img src="images/tests.png" width="32%" alt="Tests shows the failed price assertion and its source line"></a>
  <a href="images/conflicts.png"><img src="images/conflicts.png" width="32%" alt="Conflicts shows the two writers and a discount change in pricing.ts"></a>
</p>

| Open | What to look for |
| --- | --- |
| **Resources** | Select a terminal to see its processes and token counts for Claude Code, Codex or CodeBuddy CLI. In the example, **92.8k cached** is already part of **114.9k input**. Add **11.1k output** for **126k total**. |
| **Tests** | The failed assertion expected 89 and got 99. Jump to the build or inspect the source line. Counts come from Maven Surefire, Failsafe and Gradle JUnit XML reports received so far. |
| **Conflicts** | Two sessions edited `pricing.ts` 34 seconds apart. Inspect the diff against HEAD and jump to either writer. An alert alone cannot establish that one edit overwrote another. |

`—` means there is no reliable reading. An asterisk marks a partial Claude Code or CodeBuddy log, or the last valid Codex reading. Select the row for its scope and timestamp. For Codex with helpers, the count covers the main thread only. **Account usage** in the inbox shows separate, shared rate-limit snapshots. Neither is a bill.

## Pick up the thread tomorrow

Use the stacked layers button to open the **inbox**. Recent local sessions are listed 48 at a time, with earlier ones one click away. The search covers all of them by project, title, model or program. Each turn shows what you asked and what the agent replied in full, with long text folded, and earlier turns load on request. Check the plan and open referenced files at their current local version. Select **恢复会话** and confirm **确认新建标签** to resume in the recorded directory.

![The same checkout investigation in the inbox, with three turns, a task list and account usage](images/inbox.png)

The interface mixes English labels and Chinese details. These screenshots come from an isolated Herdr window with fictional projects, scripted terminal output and simulated session data.

## Local data

Perch runs locally and sends no telemetry to the author. For CodeBuddy CLI, [Resources](RECIPE.md#resources) reads the local session registry and a matching log only while this view is open. It uses Herdr state, reads waiting panes for questions, and inspects local CLI history, the sub-agent records of live sessions, process information, build reports and Git changes. It saves display choices, companion assignments and local tasks. Connected hosts, CLIs, project commands and links you open may use the network.

The inbox timeline shows your prompts and the replies as written, with their paths and with links that carry no login or parameters. It masks credentials only, and only the forms it recognizes. [See what is masked](RECIPE.md#local-data-and-permissions) before you share your screen.

**Deleting a session is permanent.** Close the CLI first, especially on Windows where an idle Codex session may look closed. Confirming deletion twice can also remove Codex subagent records and generated images. A shared history write can race with the deletion. [Check the exact scope, sequence and recovery limits](RECIPE.md#session-deletion) before using it.

[Layout and troubleshooting](RECIPE.md) · [Artwork and credits](NOTICE.md) · [Report an issue](https://github.com/guokuaile/herdr-perch/issues)

If Perch helped you catch a waiting session, a star helps other Herdr users find it. For a bug report, include the OS, Herdr version and a small example with private paths and transcripts removed.
