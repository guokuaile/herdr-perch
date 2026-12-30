# Perch layout recipe

[Quick start](README.md#install) · [中文操作指南](README.zh-CN.md) · [Artwork and licenses](NOTICE.md)

Perch puts a live session list next to Herdr’s terminal tree. Try it with two sessions in one workspace. When a CLI asks for input, find the question in **Needs input**. Select the row to answer in the original terminal. Open **Activity** to see the same companion waiting in a landscape.

![A running terminal and the Resources view](preview.png)

## Installation and updates

Use Python 3.9 or newer. Open Herdr once so the installer can find the built-in icons and modules. Check `herdr-app --version` from the same shell you will use to install. The compatibility suite targets Herdr App 0.1.21.

| Platform | Installer | Optional features |
| --- | --- | --- |
| macOS Apple Silicon | `python3 -B -X utf8 install.py` | Finder and the system text editor. Merge only unused entries from [keys.json](keys.json) for Fill and Center. These actions require Accessibility access. |
| Windows x64 | `py -3 -B -X utf8 install.py` or `python -B -X utf8 install.py` | Use host PowerShell. Native Windows uses Explorer and Notepad. WSL mode also needs `python3` and `wslpath` inside the selected distribution. |
| Linux | `python3 -B -X utf8 install.py` | Folders use `xdg-open`. For files, install GNOME Text Editor, Kate, gedit, Mousepad, Pluma, Xed, KWrite or VS Code. |

**Where it installs.** The installer uses `HERDR_APP_HOME` when set, then `XDG_CONFIG_HOME/herdr-app`, then `.config/herdr-app` under your home directory. It checks five modules in a temporary profile and refuses to overwrite an existing target. Keep a regular copy in the app home. Symlinks to the checkout can let local changes affect a running layout.

**If installation stops on a conflict**, switch to a different layout. Back up and move these eight targets out of the app home. Run the installer from the new checkout and select **栖木 · Perch**. Bring back any custom wallpaper settings individually. To uninstall, stop after moving the targets and remove only the shortcuts you added.

- `layouts/perch.json`, `themes/perch-day.json`, `themes/perch-night.json`
- `mods/perch`, `mods/perch-agents`, `mods/perch-finder`, `mods/perch-review`, `mods/perch-tabs`

## Reading the monitor

Open **Monitor** from the left end of the footer. The icon stays available at narrow widths. It shares a panel with **Review**. The default desktop widths are 344 and 440 px respectively. Drag the divider to change either width independently for the current window.

### Resources

Select a terminal to inspect its token totals and child processes. Use **定位** to return to the pane. Process RSS includes shared pages, so totals can exceed physical memory in use. Herdr Core is listed separately. The change and peak use up to 30 consecutive snapshots kept in memory. Switching workspaces, replacing terminals or a sampling gap over 20 seconds starts a new sequence. On Windows, CPU is an average since process start.

The public layout reads CodeBuddy usage here without installing hooks. CodeBuddy history, conflict detection and account quotas are outside its scope. The reader takes at most the last 3 MiB of each transcript. Claude Code and Codex share this read with the edit check. It associates local processes with logs and omits the total when ownership is ambiguous. No transcript text is needed in the token result.

| Reading | Interpretation |
| --- | --- |
| Claude Code | Count each main-session assistant message ID once. Input includes cache reads and cache creation. `片段` marks an incomplete subtotal. |
| CodeBuddy CLI | Match the foreground PID and process start time against `~/.codebuddy/sessions/<pid>.json`. Read the only matching session log under `~/.codebuddy/projects`. Count each response ID once across assistant messages and tool calls. Input includes cache hits. A partial log shows `片段`. Missing ownership or cache data leaves the corresponding figure blank (`—`). |
| Codex | Use the latest valid cumulative count from the main CLI thread. When several logs are open, all helpers must trace back to one root by parent thread ID. Never add their totals to the root. Cache hits are part of input. If a later count fails validation, `上次有效` retains the earlier value and its timestamp. |
| `*` or `—` | Select a starred row to see its scope. A dash means no reliable measurement was available. |
| Inbox account usage | Shared quota snapshots from local Codex records or the optional Claude status cache at `$TMPDIR/claude-agent-state/rate-limits.json`. The inbox marks snapshots older than ten minutes as historical and hides reset windows and snapshots older than 24 hours. |

### Tests and Conflicts

**Tests** shows failed assertions first. Counts reflect JUnit XML files written by Surefire, Failsafe or Gradle so far. Only reports matching the active build window count towards it. Concurrent builds in one directory can get grouped together. Check the separate recent list for reports from the last 30 minutes.

**Conflicts** checks successful Claude tool edits and Codex patches from the last 15 minutes. It flags writes by distinct sessions to one file in the same Git worktree within two minutes. Expand the file for a read-only comparison with HEAD or jump to either session. Ignoring the alert stores an identifier for that incident. Ordinary shell writes, missing logs and edits outside the scan range can escape detection. Perch never blocks a write.

## Layout and controls

**Terminal.** The 34 px top strip holds the three views, tabs and the new-tab button. Auto-hide is optional. Move the pointer to the top edge to reveal it. The sidebar starts at 211 px. A sprout marks each workspace. The companion below the list follows the focused session or falls back to the workspace. Splits have thin dividers, 24 px headers and 10 px of horizontal terminal padding.

**Activity.** Click the ground or use the arrow keys to move. Press Enter to find the pane. Each scene shows up to twelve actors per page. Open Collection to preview nine moves per companion. Double-click a card to assign it and return to the previous view. Workspace and session assignments draw from separate shuffled decks. Held assignments survive redraws.

**Collection.** Select a card and click **Remove companion**, then **Confirm remove** after at least 600 ms. Clicking elsewhere cancels. A removed companion leaves both decks and any workspace or session using it draws again. The collection keeps its filters and page, stepping back if the last page empties. One companion must remain. Herdr saves the excluded slugs in `perch.removedRoles` on this machine. **Restore all** clears that list. Neither action edits the bundled files.

**Sessions.** A stopped session shows an orange dot with its uncommitted entries and **↑** with the commits ahead of its upstream branch, as `git status` counts them. A branch without an upstream counts the commits that no remote has. Rest the pointer on the numbers for a card with one line per repository; each line's tooltip gives the folder. Up to eight repositories are listed for a session, unfinished ones first. A **?** marks an incomplete answer: Git did not reply in time, a look reached its limit of thirty-two repositories, a repository sets content filters of its own, a session left more than eight repositories unfinished, or the session's log could not be followed from its start. When only single commands in the log could not be read, the **?** appears beside numbers that are shown, and a row with nothing to show stays empty. A session whose last turn ended on an API error moves to **Interrupted**, below Needs input, with the error text under its row. The check runs when a session changes state and once a minute while the window shows. Working sessions and clean repositories show nothing. The numbers need Git 2.45 or newer, as Review does. With an older Git only Interrupted is shown.

**Codex questions.** A local Codex CLI can accept an asynchronous question and continue working while it waits for your answer. Perch checks the last 8 MiB of the main rollout held open by the foreground process. A new alert shows up in Needs input, on the tab and beside the companion, with a notification that opens that pane. Sound follows Herdr's alert settings. Native blocked alerts take precedence. A normal turn completion can leave an asynchronous question pending. A matching reply, interruption, error or new turn clears it. Other modules receive only the terminal address, pane and status timestamp in `perch.codexQuestions`.

The check runs on state changes and every four seconds during active work or an outstanding question, even with the window covered. Quiet sessions are checked about once a minute. Native Windows outside WSL uses a one-minute timer. If the process has no uniquely identifiable main log, as can happen with a background daemon, Perch relies on Herdr for new alerts. A temporary read failure retains an existing reminder for the same foreground process and pane. A question outside the log window can be missed.

**Sub-agents.** Claude Code, Codex and CodeBuddy can run sub-agents inside their own process, where Herdr has no terminal to list. Each one at work gets a row under its session, after the session's helper terminals, with the same tree lines, fold and count. A Claude Code teammate goes by its name, any other Claude Code sub-agent by what it was asked to do, a Codex one by its nickname and role, a CodeBuddy one by the name it was started with. The tooltip carries the rest of the description, and a click opens the session's pane. A session that has stopped stays under Working while one of them runs. A row goes when its sub-agent ends its turn, is stopped or fails, and nothing is kept of it. Up to twelve are listed for a session, in a fixed order. The check shares the Codex question timer. It also runs every four seconds while the window shows and either a session is working or the last check found a sub-agent, about once a minute otherwise, and at once when a session changes state. On Windows outside WSL it runs once a minute instead, since listing processes there starts PowerShell, so a row can appear or leave up to a minute late. When a check cannot run or ends with an error, all the rows are taken away rather than left spinning, and each reason is written to the console once: no Python 3 on the path and a process listing that timed out are the usual ones. A record that has been silent for fifteen minutes in the middle of a turn is taken as gone, and one last written before the CLI process started is left out: it belongs to an earlier run of a resumed session. Codex rows come from the thread records held open by the pane's Codex process, also when the npm launcher stays in front of it, so a Codex started without `--no-daemon`, whose threads live in a background daemon, shows none. A CodeBuddy session has a row to hang them under only when it reports its state to Herdr. The rules were checked on live Claude Code 2.1 and CodeBuddy 2.191 sessions in the author's own daily layout, which runs the same script, and for Codex against threads recorded by 0.180 only. In this layout the rows are covered by the automated checks, not yet by a session in a live window. An older release may write its records differently, and a row can then be missing or stay up to fifteen minutes after its sub-agent has finished.

**Inbox.** The live list follows Herdr state. History reads local Claude Code and Codex records. Search for a title, project or model. A second click confirms opening a new tab to resume in the recorded directory. Task checkmarks are local. File links open current text files after checking the path again. Missing history can indicate an absent index, missing Python or an unfamiliar CLI log format.

**Review.** Use Git with `--no-lazy-fetch` support. Choose the working changes, the last ten commits together, an individual commit or the branch comparison. At 500 px, changes to both sides can appear side by side. At 620 px the last-ten view can show commits and files together. Press Esc to close.

**Appearance.** The terminal and inbox choose wallpapers independently. Windows and Linux accept PNG or JPEG up to 64 MiB and 100 million pixels. Desktop blur uses a single background behind tabs, sidebar, terminal and footer. Its appearance depends on the OS. The terminal reports a warm gray or charcoal gray via OSC 11 to clients that query the background. If an existing CLI keeps its previous colors, try resuming in a new tab.

## Implementation map

| Region | Building blocks |
| --- | --- |
| `title-strip` | `perch` with `strip` and `perch-tabs`. Draw native tab labels, status, close targets, drag behavior and the host's new menu. |
| `body/sidebar/lists` | `perch` with `companion` and `perch-agents`. Adapt host workspace ordering and grouped sessions. Read `spaces()`, `agents()`, `terminals()`, `panes()`, `machines()` and `focused()`. Keep role bindings in `shared()` and `setShared()` under `perch.*`. |
| `body/work` | Native sheet, terminal panes and `perch` headers. Use `perch-review` for Git diffs with word highlighting. |
| `bottom` | `perch-tabs` with `footer` and `perch` with `toolbar`. Use `perch-tabs` with `monitor` in the right panel. Open `perch-finder` for a local terminal. Use `run()` for tabs, focus, panel selection and layout changes. |
| Overlays | Reuse `perch` with `desk`, `gallery`, `wall` or `quick`. Use `openOverlay()` and `closeOverlay()`. Native `gpui-kit` and `gpui-base` views render the five PNG scenes and animated WebP sequences. See [credits](NOTICE.md). |

`act.js` maps working, waiting and completed states to actions. A waiting companion waves once before it waits. Completion triggers a single jump. The sidebar and scene modules keep identical copies because mods cannot import one another.

## Local data and permissions

Perch reads terminal state with Herdr Core, including waiting output via `hc read`. Recent sessions come from `~/.claude` projects, history and tasks and from `~/.codex/state_5.sqlite` and `~/.codex/sessions`. The list shows 48 sessions a page, and its search runs over every session. Selecting a session reads the last 64 MiB of its log and shows the newest 30 turns. Asking for earlier turns reads the whole log and shows up to 180, so a very large record may still be incomplete. The monitor inspects foreground terminal process trees and JVM arguments using ps and lsof on macOS, ps and /proc on Linux, or PowerShell and CIM on Windows.

**What the timeline shows.** Prompts and replies appear as written, with their line breaks, links and paths. Replies lose their bold and heading markers outside code. A prompt typed while the agent was busy and an answer to one of the agent's own questions are each listed as a turn. A prompt is cut at 3,000 characters and a reply at 6,000, and a cut states the original length. Only credentials are masked as `[hidden]`, by four rules that hide more rather than less:

- After `token`, `password`, `passwd`, `secret`, `api_key`, `access_key`, `secret_key`, `secret_access_key` or `private_key` and a colon or an equals sign, the rest of the line, and the next line when nothing follows the sign. The name may end a longer one (`access_token`, `AWS_SECRET_ACCESS_KEY`) and may be written with a hyphen or without a separator (`apikey`). Any number of spaces (tabs, no-break and full-width spaces count, line breaks do not) and up to twelve punctuation marks or underscores may stand between it and the sign, as in `"password": …`, `TOKEN ?= …`, `__password__: …` or a column of aligned assignments.
- After `Bearer`, the next word of at least eight characters.
- A word that starts with `sk-` and continues for at least twelve letters, digits, hyphens or underscores, and a token that starts with `ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_`, `xapp-` or `xox`, a letter and a hyphen, and continues for at least eight characters.
- A link, meaning anything with `://`, that has an `@`, a `?` or an `=` anywhere before the next whitespace. It is hidden whole, together with whatever follows it without a space, so a link with parameters such as a search or a video address is hidden too. Any other link is shown as written.

Every occurrence of a name, of `Bearer`, of a token prefix and of a link is looked for on the text as written, each hides its own span, and overlapping spans are hidden together. Not masked: a value that continues beyond the lines above, a name in which letters follow the listed one (`tokens`, `password_hash`), a secret that is part of a link's path, an address without `://`, and credentials given in other words. Titles in the session list hide more: every `http` or `https` link, and every path from its first slash up to the first character that is not an ASCII letter, a digit or one of `_ . - /`. A Windows path that starts with a drive letter or `\\` is hidden to the end of its line. A title is shown on one line, so in a title a line break between a name and its sign counts as a space.

If the whole log cannot be read when you ask for earlier turns, because it takes too long or its earlier part belongs to another session, the timeline goes back to the newest turns and says so. A Claude prompt history longer than 64 MiB lists only its newer sessions, and the inbox says so.

The session list reads at most the last 3 MiB of each live Claude Code, Codex or CodeBuddy log, and the last 512 KiB of the sixteen newest helper logs of a Claude Code session. It looks for what a session wrote with its tools, changed through Git, or may have changed with a shell command: a program run in a folder, the files it names, and the files its output is redirected to. Shell lines are read as text and never run. A variable given a plain value earlier on the same line is filled in, and a loop over up to sixteen plain values is followed once for each. Any other variable is unknown: a file named through it is taken to be in the folder the command ran in, and a folder named through it is not counted. A command or a folder that a script computes while it runs cannot be read, nor can a line too long or too involved to follow to its end, and the answer is then marked incomplete. Reading the logs stops after six seconds a look, two for any one session, and what is left then counts as not read. In each repository found it asks Git for its settings, `git status` and `git rev-list --count`, with a four-second limit per question, ten seconds per look and at most thirty-two repositories. No content filter runs for these questions. Filters from your own Git configuration, such as Git LFS, are switched off for the question, and Git has to confirm that before the status is read. A repository whose own settings define filters or Git LFS extensions is not asked at all. A file kept through a filter therefore counts as changed whenever Git cannot tell from its size and time alone. Git may refresh the time stamp of its own shared index file in a repository that uses a split index, and nothing else in a repository is written. Up to eight repository paths per session are remembered in `data/perch-agents/touched-v1.json` for fourteen days. No transcript text is stored.

For the sub-agent rows it reads the end of each live session's sub-agent records, 256 KiB of each one written to in the last fifteen minutes: the records in the session's `subagents` folder for Claude Code and CodeBuddy, and the thread records its process holds open for Codex. For Claude Code it also reads the small `.meta.json` beside a record and the `config.json` of the session's team under `~/.claude/teams`, to tell who is still on the team. A name and a one-line description are shown. Nothing a sub-agent read or said leaves the script, and nothing is stored.

Local tasks live in `data/perch/desk-tasks-v1.json`. The host stores companion choices and appearance preferences. Imported wallpapers are copied to `backgrounds/`. Appearance controls can update `layouts/perch.json` and `layouts.perch` in `settings.json`. Keep a backup before changing them manually.

The CLI helpers use `exec` and `hc`. They inspect local and connected workspaces with Git and Herdr Core, read waiting terminal output, and open local folders through Finder, Explorer or `xdg-open`. macOS uses `sips`, `mkdir`, `cp` and an optional Accessibility menu script. Windows uses PowerShell for directory and lockfile checks. Windows and Linux import local images through the bundled Python helper. A manual reconnect of a replaced machine removes the old registration and adds the replacement. Project actions inspect Swift, JavaScript or Make manifests and launch the selected command only on request. Claude and Codex open through the configured shell. Remote machines, project commands, CLI sessions and user-opened links may use the network.

## Session deletion

**Close the corresponding CLI first.** Clicking **删除会话** and then **确认删除，不能撤销** permanently removes local data. The stages below stop at the first failure. A failed operation can leave part of the data already deleted.

- Deletion lives in `mods/perch/erase.py`, apart from the read-only `desk.py`. It runs in three stages and stops at the first one that fails: data private to the session (Claude sidecar, `file-history`, `debug`, `session-env`, `tasks` and `teams`, or Codex `shell_snapshots` and the `generated_images` folders of the session and its subagents, which `codex delete` leaves behind), then the main record (the Claude transcript, or `codex delete --force`, which also removes the threads of its subagents), then the session's lines in the shared `history.jsonl`. There is no undo.
- Rewrite the prompt history only while holding an OS file lock on `history.jsonl.erase.lock`, through `history.jsonl.erase.tmp`. Never delete the empty lock file. Other tools that delete sessions can share this convention.
- Claude's `paste-cache` and server-side data are not deleted. The lock does not stop the CLIs from appending, so a prompt line added by another session at the moment of the rewrite can be lost. A Codex session counts as open while a process holds its rollout file (`lsof`, or `/proc` on Linux without it) or the file was written in the last 10 seconds. On native Windows only the 10-second rule applies, so an open session that has been silent longer is not recognized. Report the system's own reason when a step fails.
- To delete or retry from a terminal, run `python3 "<module folder>/erase.py" <claude|codex> <session id>`, or `py -3 "<module folder>\erase.py" <claude|codex> <session id>` on native Windows (`python` where the `py` launcher is missing). In WSL mode run it inside the distribution. The command skips confirmation. Verify the ID before you run it. Retrying skips steps already complete.

## Verify a checkout

Use Node.js 24+ and Python 3.9+ with Herdr installed. From the repository root, run `python3 -B -X utf8 tests/check.py` or, in Windows PowerShell, `py -3 -B -X utf8 tests/check.py`. The Unix wrapper is `sh tests/check.sh`. The checks use temporary profiles and synthetic records. They cover installation, five modules, companion actions, navigation, reports, token accounting, diffs, session delivery state and sub-agent rows. They do not start paid model sessions.

[Desktop CI](https://github.com/guokuaile/herdr-perch/actions/workflows/desktop.yml) checks Windows x64, macOS ARM64 and Linux x64. Check native rendering, input methods and desktop blur separately on the target desktop. Use fictional workspaces and scripted sessions for screenshots. Keep personal logs, private artwork, machine paths and credentials outside this package.
