# 栖木 · Perch

A compact Herdr terminal for Windows, macOS and Linux with a session inbox and a living desktop. Each session gets a pixel companion. The same companion follows it through the sidebar, inbox and five landscapes, so a waiting agent is easy to find across many panes.

![栖木 · Perch](preview.png)

## What you see

- A 34 px title strip holds the platform window controls, Terminal, Inbox and Activity, then the active tab and a plus button. The selected tab joins the terminal surface. There is an optional auto-hide mode.
- A 211 px sidebar splits into Workspaces above and AI Sessions below. Show one rounded workspace row per folder or worktree, one larger animated companion near the divider and small companions on session rows. Let the sidebar collapse to a rail. Keep the active row visible when the order changes.
- The center is a native terminal tree. Use 12 pt regular text, 600 weight for bold, the host's terminal typeface, 10 px horizontal padding, zero vertical padding and fine theme-colored dividers. Give split panes compact 24 px headers. Reserve an optional 382 px right stack for Files, Changes and Review.
- The 30 px footer contains settings, machine controls, the current machine, session counts and panel buttons. Group Claude, Codex, the system file manager, appearance and the sidebar toggle on the right.
- Use `perch-night` on dark systems and `perch-day` on light ones. Base paper is `#24283b` or `#f2f2f0`. Pick a faint Lantern Walk wallpaper for the preview. The initial terminal uses a solid background. The inbox has its own wallpaper choice.
- For desktop blur, paint the root once with the theme's glass color. Let both footer sections, the navigation strip, tabs and terminal inherit it. Only the active controls get a light tint. The terminal's transparent background reports a warm gray in light mode and a charcoal gray in dark mode for IME composition and OSC 11 queries, so clients such as Codex can distinguish the input area. Restore the normal terminal palette when blur is off.
- Inbox is a full-window overlay with a searchable list, a center timeline or live-session shortcut, and an inspector for metrics, plans, local tasks and account usage. Activity fills the same window with a scene or a searchable collection and a motion inspector.

## How it behaves

- Use Herdr state for all live rows. Working has a warm spinner and a working animation. Needs input uses an amber prompt, a speech bubble and a waiting pose. Done has a green mark and a jump. Idle has an outlined dot and an idle loop. Expand groups by default. Bring a parent forward when a child needs attention. Enter the correct pane on click or peek a helper without a pane.
- Shuffle workspace and session decks separately. Remember active assignments across renders, avoid overlap when possible and swap roles explicitly from Collection. A terminal without an agent wears its workspace's companion, so the sidebar matches the workspace row; its own draw is kept for the session it starts, and choosing a role for it in Collection changes the workspace's. In the sidebar and the session list a companion acts out its session through `act.js`: Work while it runs, one Wave before Wait when it needs input, one Jump when it finishes, and a change of state lets the running loop finish first. Herdr restarts an image only when its id changes, so each move gets a new id and a 50 ms clock redraws when one is due; `perch-agents` carries an identical copy of `act.js` because mods cannot import each other. Choosing a role returns to where Collection was opened from, the terminal or the scenes. Prioritize the focused pane for the large sidebar companion. Show nearby helpers from the same family and fold excess ones into a count as the rail shrinks.
- Move up to twelve actors per page, with the ground mapped to a 1672 × 941 coordinate space. Keep paths clear of waiting actors. Click the ground or use the arrow keys to steer. Enter jumps to the session. The gallery shows nine motions per companion. Double-click a card to assign it. Esc returns to the terminal.
- Use the title strip to open the three-column inbox. Live data comes from Herdr. Do not infer a transcript from the working directory. Read recent local CLI logs on the history page. A second confirmation resumes a selected session in its original directory. Local task marks are separate from agent-side plans.
- Hover for labels and reveal the auto-hidden strip at the top edge. Use the footer for panel toggles, wallpaper choices and optional desktop blur where supported. Use the command palette for project commands. Control + Fn + F and Control + Fn + C are optional, macOS-only Fill and Center bindings scoped to this layout.

## Built from

Use Herdr App 0.1.21 on Windows x64, macOS Apple Silicon or Linux. Open the app first. From the extracted checkout run `py -3 -B -X utf8 install.py` in Windows PowerShell (or `python -B -X utf8 install.py`), or `python3 -B -X utf8 install.py` on macOS and Linux. The script checks all five modules in an isolated home before installing them with the layout and two themes. Existing targets stop the install. Select Perch in the layout switcher. Only on macOS, optionally merge missing shortcuts from `keys.json`. See [setup](README.md#安装) for dependencies and updates.

| Region | Building blocks |
| --- | --- |
| `title-strip` | `perch` with `strip` and `perch-tabs`. Draw native tab labels, status, close targets, drag behavior and the host's new menu. |
| `body/sidebar/lists` | `perch` with `companion` and `perch-agents`. Adapt host workspace ordering and grouped sessions. Read `spaces()`, `agents()`, `terminals()`, `panes()`, `machines()` and `focused()`. Keep role bindings in `shared()` and `setShared()` under `perch.*`. |
| `body/work` | Native sheet, terminal panes and `perch` headers. Use Herdr's `files` and `changes` mods plus `perch-review` for split or unified Git diffs with word highlighting. |
| `bottom` | `perch-tabs` with `footer` and `perch` with `toolbar`. Open `perch-finder` for a local terminal. Use `run()` for tabs, focus, panel selection and layout changes. |
| Overlays | Reuse `perch` with `desk`, `gallery`, `wall` or `quick`. Use `openOverlay()` and `closeOverlay()`. Native `gpui-kit` and `gpui-base` views render the five PNG scenes and animated WebP sequences. See [credits](NOTICE.md). |

The CLI helpers use `exec` and `hc`. They inspect local and connected workspaces with Git and Herdr Core, read waiting terminal output, and open local folders through Finder, Explorer or `xdg-open`. macOS uses `sips`, `mkdir`, `cp` and an optional Accessibility menu script. Windows uses PowerShell for directory and lockfile checks. Windows and Linux import local images through the bundled Python helper. A manual reconnect of a replaced machine removes the old registration and adds the replacement. Project actions inspect Swift, JavaScript or Make manifests and launch the selected command only on request. Claude and Codex open through the configured shell. Remote machines, project commands, CLI sessions and user-opened links may use the network.

## Watch out

- The package references the host's icons and built-in mods. Use the supplied custom themes so that the sidebar and the terminal share one wallpaper layer. The application can write the installed layout when changing wallpaper or blur. Install a copy, never a symlink into a source checkout.
- The inbox uses Python 3.9+ standard libraries (`py -3` or `python` on native Windows, `python3` on Unix and in WSL). It reads local Claude and Codex indices, logs and available rate-limit snapshots. No hosted service or third-party helper is required. An absent index or a changed log format can leave history unavailable. Never show an absent quota as zero. See [data access](README.md#数据与权限).
- Restrict text-file opens to supported paths in the recorded project or allowed local rules and skills folders. Resolve paths again at click time. Only accept the known article URL format. Keep task edits under `data/perch/` and use compare-before-write for user settings.
- Preserve the scoped shortcuts and skip them if already assigned. Window control needs macOS Accessibility permission and a foreground Herdr window. Manual launch buttons assume the relevant CLI supports the arguments in `launch.js`.
- To reproduce the preview, use fictional workspaces, demo terminal output and simulated Herdr statuses. Keep private conversations, personal wallpapers, role assignments and local tool configuration out of screenshots and distribution.
