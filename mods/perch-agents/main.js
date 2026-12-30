// Modified for Perch from Herdr 0.1.21 (Apache-2.0). See NOTICE.md.
// Agents in grouped or priority views; parents take their most urgent sub-agent's place.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, HoverCard } from "gpui-base";
import { appHome, checking, exec, hc, home, notify, playSound, agents, terminals, panes, focused, spaces, run, theme, settings, shared, setShared, setAgentOrder, openOverlay, closeOverlay, props, window, layout } from "herdr";
import { act, begin } from "./act.js";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// To the rail (on macOS wide enough for the traffic lights), or back to the width it had.
function toggleSidebar() {
  const width = find(layout(), "sidebar")?.size?.px;
  if (!narrow()) setShared("perch.sidebar.width", width);
  run("layout.resize", { id: "sidebar", px: narrow() ? (shared("perch.sidebar.width") ?? 211) : window()?.platform === "macos" ? 76 : 44 });
}

// Drops what an agent puts before its title: a status glyph or spinner and the separator
// after it ("✦  Working", "⠋ - Thinking"), and Codex's blinking "[ ! ] " / "[ . ] " mark.
// Stops at an opening bracket or quote, so a title that starts with one ("[web] login") keeps it,
// and at an emoji ("🔴 login", "❤️ deploy"), except for known status marks.
const clean = (s) => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();

function leadPanes(all) {
  const leads = new Map();
  for (const p of all) {
    if (!p.terminal) continue;
    const current = leads.get(p.tab);
    // First agent, else first focused terminal, else first terminal in the tab.
    if (!current || (!current.program?.agent && (p.program?.agent || (!current.focused && p.focused)))) leads.set(p.tab, p);
  }
  return leads;
}

function title(tab, l) {
  const prog = l?.program?.name;
  const live = clean(l?.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((l?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== (l?.terminal ?? l?.address) && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== l?.program?.key;
  return (tab.name === prog || !tab.named) && telling ? live : tab.name;
}
// Section order in the priority view, top first: what waits on you, then what's still running.
const RANK = { blocked: 4, done: 3, idle: 2, working: 1 };
// The one state a folded group or helper count shows.
const SIGNAL = { blocked: 4, working: 3, idle: 2, done: 1 };
// A sub-agent without a pane isn't in agents(): its raw word, error counting as
// blocked. It's never done: it reports to its parent, and the parent's done is the news.
// A kept sub-agent (one with a pane) is in agents() too: it keeps its own status, done included.
const kidStatus = (k, listed) => {
  if (listed.has(k.address)) return listed.get(k.address);
  const s = k.status;
  return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};
const SORTS = [
  { id: "priority", label: "Priority", icon: "clock" },
  { id: "grouped", label: "Workspace", icon: "layers" },
];
const sortOf = () => SORTS.find((s) => s.id === shared("perch.agents.sort")) ?? SORTS[0];
const SECTION = { 4: "Needs input", 3: "Done", 2: "Idle", 1: "Working" };
const SECTION_STATUS = { 4: "blocked", 3: "done", 2: "idle", 1: "working" };
// A turn that died on an API error (a usage limit, a dropped connection) is not done:
// it sits under what needs input and above what finished.
const CUT = 3.5;
SECTION[CUT] = "Interrupted";
SECTION_STATUS[CUT] = "interrupted";
// The terminal's own font, for names and numbers.
const MONO = () => settings().font_family || "JetBrains Mono";
// Herdr isolates mods: the same tests as the monitor's.
const sessionMark = list => list.map((a) => [a.address, a.status, a.since].join(":")).join("|");
const provider = (s) => /claude/i.test(s) ? "claude" : /codex/i.test(s) ? "codex" :
  /^(?:codebuddy(?:[ -]code)?|cbc)(?:\.exe)?$/i.test(s) ? "codebuddy" : "";
const localTerminal = (id) => typeof id === "string" && /^t[0-9A-Za-z]+$/.test(id);
// What the read-only scripts are told about a session.
const described = (a, k) => ({ address: a.address, pid: k.pid, front: k.foreground?.pid, since: (k.created_ms || 0) / 1000,
  cwd: k.foreground?.cwd || k.cwd || "", provider: provider(k.report?.app || a.app || k.program?.name || "") });
// A helper inside a program has no terminal to take a program from: its row shows the mark of the program that runs it.
const MARKS = { claude: { key: "claude" }, codex: { key: "codex" } };
// The same launcher as the monitor's: python3, or the Windows launcher, or inside WSL.
// `request` is told the app's folder as the script will see it.
async function python(script, request, timeout) {
  const win = window()?.platform === "windows", guest = win && settings().wsl;
  let dir = appHome();
  if (guest) {
    const r = await exec("wslpath", ["-u", dir], { on: null, timeout: 4000 });
    if (r.code !== 0 || !r.stdout.startsWith("/")) throw new Error("WSL path");
    dir = r.stdout.trimEnd();
  }
  const args = ["-IBS", "-X", "utf8", dir + "/mods/perch-tabs/" + script, JSON.stringify(request(dir))];
  const options = { on: null, timeout };
  if (!win || guest) return exec("python3", args, options);
  try { return await exec("py", ["-3", ...args], options); }
  catch (e) {
    if (!String(e).includes("cannot run py:")) throw e;
    return exec("python", args, options);
  }
}
// Where a family sits. A helper still working or needing input places its parent, unless the
// parent needs input itself: a parent's done isn't the end of the turn while a helper works.
// A helper's done is its own row's news and moves nothing.
const familyRank = (own, kids) => {
  const active = Math.max(0, ...kids.map((s) => (s === "working" || s === "blocked" ? RANK[s] : 0)));
  return active && own !== RANK.blocked ? active : own;
};

// Extract only a prompt near the bottom. Never persist the screen or send a reply.
function question(text) {
  const lines = text.trimEnd().split("\n").slice(-18);
  for (let i=lines.length-1; i>=0; i--) {
    const line = lines[i].trim().replace(/^[│┃\s]+|[│┃\s]+$/gu, "").trim();
    if (!line || /^(?:[❯›>]\s*)?\d+[.)]|^(?:esc|enter|tab|press |[?？] for )/i.test(line)) continue;
    if (!/[?？]$|^(?:allow |approve |do you |would you |permission |是否|允许|请确认|需要你)/i.test(line)) continue;
    const command = /^would you like to run the following command\?/i.test(line)
      ? lines.slice(i+1).map(x=>x.trim()).find(x=>/^\$\s+\S/.test(x)) : null;
    const prompt = command ? "Allow "+command.slice(2).trim()+"?" : line;
    if (/(?:password|secret|api[_ -]?key|bearer |token\b|密码|密钥|sk-[\w-]{10,}|https?:\/\/\S+@)/i.test(prompt)) return "";
    return [...prompt].slice(0,180).join("");
  }
  return "";
}

function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// The agent's icon from the app's program table: a one-color glyph or a picture.
function icon(p, size, color) {
  const key = (p?.key || p?.name || p?.icon?.split("/").pop()?.split(".")[0] || "").toLowerCase();
  const claude = key === "claude" || key === "claude-code" || key === "claude code";
  if (claude || key === "codex" || key === "openai") {
    if (!claude) return image("icons/codex.svg").size(size).flex_none();
    return h_flex().size(size).flex_none().rounded(Math.round(size*.26)).items_center().justify_center()
      .bg("#d97757").child(svg("icons/claude.svg").size(Math.round(size*.78)).text_color("#ffffff"));
  }
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

// Match the full Perch identity. A renamed tab or a re-sorted list must not move the portrait.
function portrait(roles, agent, size, t, stage, id = agent.address) {
  const slug = roles.get(JSON.stringify([agent.space, agent.tab, agent.pane || "", agent.address]));
  if (typeof slug !== "string" || !/^[a-zA-Z0-9_-]+$/.test(slug)) return icon(agent.program, 16, t.foreground);
  const badge = size <= 22 ? icon(agent.program, 11, t.foreground) : null;
  // Herdr isolates mods. Match the Perch status clips without a redraw timer.
  const shown = act(stage, id, slug, undefined, agent.status, undefined, Date.now());
  const width = Math.round(size * 12 / 13);
  return div().relative().w(width + 3).h(size).flex_none()
    .child(image("mods/perch/pets/" + slug + "/" + shown.clip + ".webp").id("clip-" + shown.key).w(width).h(size))
    .when(Boolean(badge), el => el.child(h_flex().absolute().right(0).bottom(0).size(12).rounded(6)
      .items_center().justify_center().bg(t.chrome).child(badge)));
}

export default class Agents extends View {
  init(_props, cx) {
    if (props()?.sortMenu) return;
    // Each portrait's current move; redraw only when one is due to change.
    this.stage = { seen: new Map(), due: 0 };
    if (!checking()) this.stageClock = cx.timer.every(50, (cx) => {
      const due = this.stage.due;
      if (due && Date.now() >= due && window()?.visible) { this.stage.due = 0; cx.notify(); }
    });
    this.folded = new Set();
    this.asks = new Map();
    // Each agent's last state and when it changed (ms), kept across restarts.
    try { this.changed = JSON.parse(localStorage.getItem("changed") ?? "{}"); } catch { this.changed = {}; }
    if (!this.changed || typeof this.changed !== "object" || Array.isArray(this.changed)) this.changed = {};
    try { this.pendingPins = JSON.parse(localStorage.getItem("pins") ?? "[]"); } catch { this.pendingPins = []; }
    if (!Array.isArray(this.pendingPins)) this.pendingPins = [];
    if (!this.pendingPins.length) localStorage.removeItem("pins");
    this.migratingPins = new Set();
    if (!checking()) this.refresh = cx.timer.every(30000, (cx) => cx.notify());
    // Per session: the repositories it changed and how they stand, and an API error that ended its last turn.
    this.extra = new Map();
    this.polled = "";
    // Someone else may commit or push in between: look again while the window shows.
    if (!checking()) this.stateClock = cx.timer.every(60000, (cx) => { if (window()?.visible) this.poll(cx); });
    // Helpers at work inside each session's own program: the sub-agents in its process.
    // Herdr has no terminal for these, so a look reads them off this computer.
    this.inner = new Map();
    this.innerMark = "{}";
    this.insideSaid = new Set();
    this.questions = new Map();
    // shortcut: on Windows outside WSL the script starts PowerShell to list processes, too much for every four
    // seconds: helpers are looked for once a minute there, and whenever a session changes state. List processes
    // without PowerShell to look as often as elsewhere.
    const slow = window()?.platform === "windows" && !settings().wsl;
    // On that clock every tick looks: holding one back would leave two minutes between looks.
    this.quietGap = slow ? 0 : 55000;
    if (!checking()) this.innerClock = cx.timer.every(slow ? 60000 : 4000, (cx) => {
      if (window()?.visible || this.questions.size || agents().some(a => localTerminal(a.address) && provider(a.app || a.program?.name || "") === "codex")) this.lookInside(cx);
    });
  }

  close() { this.refresh?.cancel(); this.stageClock?.cancel(); this.stateClock?.cancel(); this.innerClock?.cancel(); }

  // One look at every local session, one at a time; a change during a look earns another.
  // Read-only: the script reads session logs and asks git for status.
  poll(cx) {
    if (checking()) return;
    // A look that never returns must not block every later one: after a minute the next may start.
    if (this.polling && Date.now() - this.looked < 60000) { this.again = true; return; }
    const live = new Map(terminals().filter((k) => k.state === "live" && localTerminal(k.address)).map((k) => [k.address, k]));
    const list = agents().filter((a) => live.has(a.address));
    if (!list.length) return;
    this.polling = true;
    this.looked = Date.now();
    this.again = false;
    const look = this.looks = (this.looks ?? 0) + 1;
    cx.spawn(async (cx) => {
      try {
        const sessions = [], unseen = [];
        for (const a of list) {
          let k = live.get(a.address);
          if (!k.pid || !k.foreground?.pid) {
            const got = await hc(["get", "--json", a.address]);
            const info = got.code === 0 ? JSON.parse(got.stdout) : null;
            // No answer about a terminal does not say it is gone: what was known about it stays.
            if (!info) unseen.push(a.address);
            if (info?.address !== a.address || info.state !== "live") continue;
            k = info;
          }
          sessions.push(described(a, k));
        }
        const out = await python("session_state.py", (dir) => ({ sessions, cache: dir + "/data/perch-agents/touched-v1.json" }), 20000);
        if (out.code === 0 && look === this.looks) {
          const found = JSON.parse(out.stdout).sessions, last = this.extra;
          this.extra = new Map(list.flatMap((a) => found[a.address] ? [[a.address, { ...found[a.address], stamp: a.since }]]
            : unseen.includes(a.address) && last.has(a.address) ? [[a.address, last.get(a.address)]] : []));
        }
      } catch {
        // A failed look says nothing new: keep what the last one found.
      }
      // An abandoned look that returns after all changes nothing.
      if (look !== this.looks) return;
      this.polling = false;
      cx.notify();
      if (this.again) this.poll(cx);
    });
  }

  // Which helpers are at work inside each local session's own program, one look at a time.
  // Read-only: the script reads the sessions' own records and lists processes.
  // `changed`: a session has just changed state. That look is never held back: a session that starts a helper
  // and ends its turn at once is quiet by the time the helper can be seen.
  lookInside(cx, changed = false) {
    if (checking()) return;
    // A look that never returns must not block every later one. A change of state meanwhile earns one more.
    if (this.insideBusy && Date.now() - this.insideAt < 15000) { this.insideAgain ||= changed; return; }
    // shortcut: a terminal whose record does not name its processes is left out. Ask hc for them, as poll()
    // does, if sessions on such terminals turn out to run helpers that never show.
    const live = new Map(terminals().filter((k) => k.state === "live" && localTerminal(k.address) && k.pid && k.foreground?.pid).map((k) => [k.address, k]));
    const list = agents().filter((a) => live.has(a.address)).map(a => ({ ...a }));
    if (!list.length && !this.inner.size && !this.questions.size) return;
    // Only a session at work starts a helper. With none at work and no helper known there is little to find:
    // such a list is looked at about once a minute, which makes up for a look that failed or one that came
    // before a helper's record did.
    const quiet = !this.inner.size && !this.questions.size && !list.some((a) => a.status === "working");
    // A hidden window may not render the change from working to done between two looks.
    const markAtStart = sessionMark(list);
    if (quiet && !changed && markAtStart === this.insideMark && Date.now() - (this.insideAt ?? 0) < this.quietGap) return;
    this.insideMark = markAtStart;
    this.insideBusy = true;
    this.insideAt = Date.now();
    this.insideAgain = false;
    const look = this.insideLooks = (this.insideLooks ?? 0) + 1;
    const sessions = list.map((a) => described(a, live.get(a.address)));
    cx.spawn(async (cx) => {
      let found = {}, waiting = {}, unavailable = [], trouble = "";
      try {
        const out = await python("session_helpers.py", () => ({ sessions }), 10000);
        if (out.code === 0) {
          const data = JSON.parse(out.stdout);
          found = data.sessions;
          waiting = data.waiting ?? {};
          unavailable = data.unavailable ?? [];
          const lost = unavailable.filter(address => this.questions.has(address));
          if (lost.length) trouble = "Codex log unavailable: " + lost.join(", ");
        }
        else trouble = "exit " + out.code + " " + String(out.stderr ?? "").trim().split("\n").pop();
      } catch (e) {
        // A look that failed shows no helpers: a row that cannot be confirmed must not go on spinning.
        trouble = String(e);
      }
      // An abandoned look that returns after all changes nothing.
      if (look !== this.insideLooks) return;
      this.insideBusy = false;
      // Said once for each cause: a look that keeps failing would otherwise look like no helpers at all.
      if (trouble && !this.insideSaid.has(trouble)) {
        this.insideSaid.add(trouble);
        console.log("perch-agents: could not look for helpers inside sessions: " + trouble.slice(0, 300));
      }
      // The question ID stays local; other modules only need the pane and status stamp.
      const current = new Map(agents().map(a => [a.address, a]));
      const fronts = new Map(terminals().filter(k => k.state === "live").map(k => [k.address, k.foreground?.pid]));
      const questions = new Map(), stamps = {};
      for (const [i, a] of list.entries()) {
        const now = current.get(a.address), old = this.questions.get(a.address), front = sessions[i].front;
        if (!now || now.pane !== a.pane || sessions[i].provider !== "codex" || front !== fronts.get(a.address)) continue;
        const failed = unavailable.length ? unavailable.includes(a.address) : !!trouble;
        const stale = now.status !== a.status || now.since !== a.since;
        const same = old?.front === front && old.pane === now.pane;
        const id = failed || stale ? same && old.id : waiting[a.address];
        if (!id) continue;
        const stamp = { pane: now.pane, since: now.since };
        questions.set(a.address, { ...stamp, id, front });
        stamps[a.address] = stamp;
        if (old?.id !== id && now.status !== "blocked") {
          if (settings().sounds?.enabled) playSound("blocked");
          notify({ title: "Codex 等你回答", body: a.space_name, action: { name: "pane.focus", args: { terminal: a.address } } });
        }
      }
      const updated = JSON.stringify([...questions]) !== JSON.stringify([...this.questions]);
      this.questions = questions;
      if ((updated || changed) && JSON.stringify(shared("perch.codexQuestions") ?? {}) !== JSON.stringify(stamps))
        setShared("perch.codexQuestions", stamps);
      const mark = JSON.stringify(found);
      if (updated || mark !== this.innerMark) {
        this.innerMark = mark;
        this.inner = new Map(Object.entries(found));
        cx.notify();
      }
      if (this.insideAgain) this.lookInside(cx, true);
    });
  }

  // The error belongs to the turn it was read in: any later state change outdates it until the next look.
  cutOf(a) {
    const info = this.extra.get(a.address);
    return info?.cut && info.stamp === a.since && a.status !== "working" && a.status !== "blocked" ? info.cut : null;
  }

  // Which repositories a stopped session left unfinished: a title, then one line each, name left and
  // state right, as in the design preview. The folder is on each line's tooltip.
  deliveryCard(t, title, repos, partial) {
    const base = home();
    const place = (path) => typeof path !== "string" ? "" : base && path.startsWith(base + "/") ? "~" + path.slice(base.length) : path;
    const state = (text, color) => div().flex_none().text_size(12.5).text_color(color).child(text);
    const standing = (r) => {
      if (r.dirty == null) return [state("not checked", t.dim)];
      const parts = [];
      if (r.dirty) parts.push(state("● " + r.dirty + " uncommitted", t.blocked));
      if (r.ahead) parts.push(state("↑ " + r.ahead + " unpushed", t.accent));
      return parts.length ? parts : [state(r.ahead === null ? "no upstream" : "✓ pushed", t.dim)];
    };
    const card = v_flex().id("delivery-card").min_w(300).pt(11).px(13).pb(12).rounded(10).border(1).border_color(t.dim + "30")
      .bg(t.surface).shadow_lg().text_color(t.foreground)
      .child(div().mb(8).whitespace_nowrap().text_size(11.5).font_medium().text_color(t.muted).child("Delivery · " + title))
      .children(repos.map((r, i) => h_flex().id("delivery-repo-" + i).h(23).items_center().gap(14).whitespace_nowrap()
        .when(Boolean(place(r.path)), (el) => el.tooltip(place(r.path)))
        .child(div().flex_1().font_family(MONO()).text_size(12).child(r.name))
        .children(standing(r))))
      .when(partial, (el) => el.child(div().mt(6).whitespace_nowrap().text_size(11).text_color(t.dim)
        .child("Not everything could be read: other repositories may be missing")));
    // The card sits right of the sidebar. The clear strip before it keeps the pointer inside on the way over.
    return div().pl(24).child(card);
  }

  // What stopped it, under its row like a waiting session's question. A click goes there; nothing is sent.
  cutRow(t, a, cut) {
    const text = cut.text || "API error";
    return div().id("cut-" + a.address).ml(28).mr(9).mb(5).px(7).py(4).flex_none().min_w(0)
      .rounded(5).bg(t.ansi1 + "15").text_color(t.ansi1).text_size(12).cursor_pointer()
      .hover((x) => x.bg(t.ansi1 + "2b")).tooltip(text).accessibility_label(text)
      .on_click(() => run("pane.focus", { pane: a.pane }))
      .child(div().truncate().child(text));
  }


  // A viewed result can become idle without a new timestamp. Keep its Done grouping.
  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const last = this.changed[a.address];
      const finished = a.status === "done" || (a.status === "idle" && last?.pane === a.pane &&
        (last.s === "working" || (last.finished && last.since === a.since)));
      const s = finished ? "done" : a.status;
      if (last?.s === s && last.pane === a.pane && last.since === a.since) continue;
      this.changed[a.address] = {s, at:a.since ?? now, since:a.since, pane:a.pane, finished};
      if (s === "blocked" || s === "working") this.folded.delete("sec-"+RANK[s]);
      dirty = true;
    }
    if (!dirty) return;
    // Gone and old: the list alone is empty right after a start.
    const listed = new Set(list.map((a) => a.address));
    for (const [k, c] of Object.entries(this.changed)) if (!listed.has(k) && now - c.at > 30 * 86400000) delete this.changed[k];
    localStorage.setItem("changed", JSON.stringify(this.changed));
  }

  // Keep offline pins until their terminal returns, and keep each pending until
  // core echoes the label so a failed write doesn't erase the old pin.
  migratePins(all) {
    const listed = new Map(all.filter((t) => t.state === "live").map((t) => [t.address, t]));
    const pending = this.pendingPins.filter((address) => {
      const terminal = listed.get(address);
      if (!terminal) return true;
      if (terminal.labels?.["herdr.pinned"]) return false;
      if (!this.migratingPins.has(address)) {
        this.migratingPins.add(address);
        run("terminal.pin", { terminal: address, pinned: true });
      }
      return true;
    });
    if (pending.length === this.pendingPins.length) return;
    this.pendingPins = pending;
    if (pending.length) localStorage.setItem("pins", JSON.stringify(pending));
    else localStorage.removeItem("pins");
  }

  since(a) {
    return this.changed[a.address]?.at ?? 0;
  }

  rank(a) {
    if (this.cutOf(a)) return CUT;
    return this.changed[a.address]?.finished ? RANK.done : RANK[a.status] ?? 0;
  }

  readAsks(list, cx) {
    const waiting = new Set(list.map(a => a.address));
    for (const key of this.asks.keys()) if (!waiting.has(key)) this.asks.delete(key);
    if (checking() || !window()?.visible) return;
    for (const a of list) {
      const address = a.address, stamp = [a.since,a.seq,a.pane].join("/");
      const previous = this.asks.get(address);
      if (!/^t[a-z0-9]{1,23}$/i.test(address) || (previous && previous.stamp === stamp)) continue;
      const item = { stamp, text:"" };
      this.asks.set(address, item);
      // Status can precede the prompt frame. Retry only while the same request is waiting.
      const read = (cx, retries) => cx.spawn(async cx => {
        if (this.asks.get(address) !== item) return;
        try {
          const result = await hc(["read", address, "--json"]);
          if (this.asks.get(address) !== item) return;
          if (result.code === 0) item.text = question(JSON.parse(result.stdout).text);
        } catch {
          item.text = "";
        }
        if (!item.text && retries && this.asks.get(address) === item)
          cx.timer.after(1200, cx => read(cx, retries-1));
        cx.notify();
      });
      read(cx, 2);
    }
  }

  askRow(t, address) {
    const prompt = this.asks.get(address)?.text || (this.questions.has(address) ? "Codex 等你回答" : "Open terminal to review");
    return div().id("ask-"+address).ml(28).mr(9).mb(5).px(7).py(4).flex_none().min_w(0)
      .rounded(5).bg(t.blocked+"15").text_color(t.blocked).text_size(12).cursor_pointer()
      .hover(x => x.bg(t.blocked+"2b")).tooltip(prompt).accessibility_label(prompt)
      .on_click(() => this.listed.has(address) ? run("pane.focus", {terminal:address}) : this.peek(address))
      .child(div().truncate().child(prompt));
  }

  sortMenu(t) {
    const on = sortOf().id;
    return v_flex()
      .w_full()
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Sort sessions"))
      .children(SORTS.map((s) => h_flex()
        .id(`sort-${s.id}`)
        .h(31)
        .px(8)
        .gap(9)
        .rounded(7)
        .items_center()
        .text_color(t.foreground)
        .hover((el) => el.bg(t.hover))
        .on_click(() => {
          setShared("perch.agents.sort", s.id);
          closeOverlay(props().overlay);
        })
        .child(svg(`mods/workspace-chrome/${s.icon}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().child(s.label))
        .when(s.id === on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(14).flex_none().text_color(t.foreground)))));
  }

  peek(addr) {
    run("terminal.peek", { terminal: addr });
  }

  // Live sub-agents of `addr`, depth first, each with the tree lines in front of it: its helper terminals,
  // then the helpers inside its own program, shaped like terminals so that both are drawn, counted and ranked alike.
  tree(all, addr, lead = []) {
    const inside = this.inner.get(addr) ?? [];
    // A program without a mark here takes the one of the session it runs in.
    const own = inside.length ? all.find((k) => k.address === addr)?.program : undefined;
    const kids = [...all.filter((k) => k.parent === addr && k.state === "live"),
      ...inside.map((h) => ({ address: addr + "#" + h.id, parent: addr, state: "live", status: "working",
        name: h.name, note: h.note, inside: true, program: MARKS[h.app] ?? own }))];
    return kids.flatMap((k, i) => {
      const last = i === kids.length - 1;
      return [
        { t: k, lines: [...lead, last ? "└" : "├"] },
        ...this.tree(all, k.address, [...lead, last ? "" : "│"]),
      ];
    });
  }

  subRow(t, s, shown, compact, pic) {
    const k = s.t;
    const st = kidStatus(k, this.listed);
    const on = k.address === shown;
    return h_flex()
      .id(`sub-${k.address}`)
      .tooltip([k.name || k.template || k.address, k.note, k.cwd].filter(Boolean).join("\n"))
      .pl(39)
      .pr(8)
      .rounded(8)
      .h(26)
      .flex_none()
      .gap(0)
      .items_center()
      .text_size(12.5)
      .when(on, (el) => el.bg(t.raised))
      .hover((s) => s.bg(t.hover))
      // A helper inside a program has no terminal of its own to show: its row leads to the session that runs it.
      .on_click(() => (k.inside ? run("pane.focus", { terminal: k.parent })
        : this.listed.has(k.address) ? run("pane.focus", { terminal: k.address }) : this.peek(k.address)))
      .children(s.lines.map(l => div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
        .when(Boolean(l), el => el.border_l(1.5).border_color(t.input))
        .when(l === "└" || l === "├", el => el.border_b(1.5).rounded_bl(6))))
      .when(Boolean(pic), el => el.child(div().mr(8).child(pic)))
      .child(div().flex_1().truncate().text_color(on ? t.foreground : t.muted).child(k.name || k.template || k.program?.name || k.address))
      .child(this.status(t, { status: st }, compact));
  }

  // In the rail, keep the waiting mark visible without a text label.
  status(t, a, compact = false) {
    const color = t[a.status] ?? t.dim;
    if (a.status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900);
    if (a.status === "blocked" && compact) return h_flex().w(14).h(11).rounded(4).flex_none().gap(1.5)
      .items_center().justify_center().bg("#ffce63").tooltip("Needs input")
      .children([0,1,2].map(() => div().size(2).rounded(1).bg("#382e37")));
    if (a.status === "blocked") return div().flex_none().px(6).h(18).rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).flex().items_center().child("Ask");
    // Idle: a ring; done: a dot.
    if (a.status === "idle") return div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
    return div().size(7).mx(3).flex_none().rounded(4).bg(a.status === "done" ? color : t.dim + "00");
  }

  render(cx) {
    const t = theme();
    if (props()?.sortMenu) return this.sortMenu(t);
    begin(this.stage);
    const collapsed = narrow();
    const sort = sortOf();
    let list = agents();
    const saved = shared("perch.roles");
    const roles = new Map(Array.isArray(saved) ? saved.filter(e => Array.isArray(e) && e.length === 2) : []);
    const all = terminals();
    this.migratePins(all);
    const shown = focused()?.agent;
    const now = Date.now();
    const mark = sessionMark(list);
    if (mark !== this.polled) { this.polled = mark; this.poll(cx); this.lookInside(cx, true); }
    list = list.map(a => {
      const ask = this.questions.get(a.address);
      return ask && a.status !== "blocked" && a.pane === ask.pane && a.since === ask.since
        ? { ...a, status: "blocked", question: ask.id } : a;
    });
    const byAddress = new Map(list.map(a => [a.address, a]));
    this.listed = new Map(list.map((a) => [a.address, a.status]));
    this.track(list, now);
    const pending = list.filter(a => a.status === "blocked");
    const helpers = all.filter(k => k.parent && k.state === "live" && !this.listed.has(k.address) && kidStatus(k, this.listed) === "blocked");
    this.readAsks(collapsed ? [] : [...pending,...helpers], cx);
    // A kept sub-agent (one with a pane) is in agents() too: where a tree shows
    // it, it gets no row of its own, unless it's pinned.
    const nested = new Set(collapsed ? [] : list.flatMap((a) => this.tree(all, a.address).map((s) => s.t.address)));
    list = list.filter((a) => a.pinned || !nested.has(a.address));
    const tabCounts = new Map();
    for (const a of list) tabCounts.set(a.tab, (tabCounts.get(a.tab) ?? 0) + 1);
    const byPriority = sort.id === "priority";
    const urgency = new Map(list.map((a) => [a.address, familyRank(this.rank(a), this.tree(all, a.address).map((s) => kidStatus(s.t, this.listed)))]));
    const rankOf = (a) => urgency.get(a.address);
    if (byPriority) list = [...list].sort((x, y) => rankOf(y) - rankOf(x) || this.since(y) - this.since(x) || y.seq - x.seq);
    const pinned = list.filter((a) => a.pinned);
    const rest = list.filter((a) => !a.pinned);
    list = [...pinned, ...rest];
    setAgentOrder(list.map((a) => a.address));

    const withKids = (a, i) => {
      const subs = collapsed ? [] : this.tree(all, a.address);
      const r = row(a, i, subs);
      const entries = [r];
      if (!collapsed && a.status === "blocked") entries.push(this.askRow(t, a.address));
      const cut = this.cutOf(a);
      if (!collapsed && cut) entries.push(this.cutRow(t, a, cut));
      for (const sub of subs) {
        const status = kidStatus(sub.t, this.listed);
        const blocked = status === "blocked";
        if (this.folded.has(a.address) && !blocked) continue;
        const agent = byAddress.get(sub.t.address) || { ...sub.t, status, space: a.space, tab: a.tab };
        // A helper that failed plays Fail once; its row still sits with the ones needing input.
        // Its own stage entry: the same terminal may also have a row of its own in another state.
        const pictured = sub.t.status === "error" ? { ...agent, status: "error" } : agent;
        entries.push(this.subRow(t, sub, shown, byPriority, portrait(roles, pictured, 22, t, this.stage, "sub:" + agent.address)));
        if (blocked) entries.push(this.askRow(t, sub.t.address));
      }
      return entries;
    };

    // The fold chevron; folded, the count too, colored by the most urgent one.
    const fold = (a, subs) => {
      const sts = subs.map((s) => kidStatus(s.t, this.listed));
      const top = sts.reduce((m, s) => ((SIGNAL[s] ?? 0) > (SIGNAL[m] ?? 0) ? s : m), null);
      const open = !this.folded.has(a.address);
      return div()
        .id(`fold-${a.address}`)
        .h(18)
        .px(3)
        .gap(3)
        .flex()
        .items_center()
        .rounded(4)
        .text_size(11)
        .text_color(open ? t.dim : (t[top] ?? t.dim))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          open ? this.folded.add(a.address) : this.folded.delete(a.address);
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none())
        .when(!open, (el) => el.child(String(subs.length)));
    };

    const snapshot = panes(), hosts = spaces();
    const leads = leadPanes(snapshot);
    const folders = new Map(hosts.map(s => [s.id,s.folder]));
    const directories = new Map(snapshot.map(p => [p.terminal,p.cwd]));
    const tabs = new Map(hosts.flatMap(s => s.tabs).map(tab => [tab.id, tab]));
    const labels = new Map(list.map(a => {
      const tab = tabs.get(a.tab);
      const many = tabCounts.get(a.tab) > 1;
      return [a.address, tab ? title(many ? { ...tab, named: false } : tab, many ? a : leads.get(a.tab)) : (a.title || a.program?.name || "")];
    }));
    const label = (a) => labels.get(a.address);
    const detail = new Map(list.map(a => [a.address, /^\d+$/.test(label(a)) ? null : label(a)]));
    const seen = {};
    for (const a of list) { const k = `${a.space_name}\u0000${detail.get(a.address) ?? ""}`; seen[k] = (seen[k] ?? 0) + 1; }
    for (const a of list) {
      if (detail.get(a.address) == null && seen[`${a.space_name}\u0000`] > 1) detail.set(a.address, label(a));
    }

    const row = (a, i, subs = []) => {
      // An interrupted turn plays Fail, as a helper's error does.
      const pic = portrait(roles, this.cutOf(a) ? { ...a, status: "error" } : a, collapsed ? 21 : 28, t, this.stage);
      const more = detail.get(a.address);
      const directory = directories.get(a.address) || folders.get(a.space);
      // What it left to commit or push, once it stops: the numbers move while it works.
      const left = a.status === "working" ? null : this.extra.get(a.address);
      const repos = left?.repos ?? [];
      const dirty = repos.reduce((n, r) => n + (r.dirty || 0), 0), ahead = repos.reduce((n, r) => n + (r.ahead || 0), 0);
      // A question mark says the answer is not whole: git gave none for a repository, or the session's own
      // record could not be followed. Single commands that could not be read only qualify numbers that are shown.
      const unchecked = repos.some((r) => r.dirty == null);
      const unsure = unchecked || Boolean(left?.partial) || Boolean(left?.gaps && (dirty || ahead));
      const tip = [...new Set([a.space_name, directory, a.pane_name, more, a.title, a.program?.name].filter(Boolean))].join("\n");
      // The numbers are a hover target: resting on them opens the card beside the row, without taking the keyboard.
      const chips = dirty || ahead || unsure ? HoverCard.new("delivery-" + a.address).anchor("left_center").open_delay(250).close_delay(200)
        .trigger(h_flex().id("chips-" + a.address).flex_none().items_center().gap(7).h(18).px(4).mx(-4).rounded(5)
          .font_family(MONO()).text_size(11.5).font_medium()
          .hover((s) => s.bg(t.hover))
          .when(dirty > 0, (el) => el.child(h_flex().items_center().gap(3).text_color(t.blocked)
            .child(div().size(6).rounded(3).bg(t.blocked)).child(String(dirty))))
          .when(ahead > 0, (el) => el.child(div().text_color(t.accent).child("↑" + ahead)))
          .when(unsure, (el) => el.child(div().text_color(t.dim).child("?"))))
        .content(this.deliveryCard(t, a.space_name || label(a), repos, Boolean(left?.partial || left?.gaps))) : null;
      // An agent on another machine (`vps/t7`) says which.
      const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
      if (collapsed) {
        return h_flex()
          .id(`ag-${a.address}`)
          .tooltip(tip).h(26)
          .mx(6)
          .px(2)
          .rounded(6)
          .flex_none()
          .items_center()
          .gap(4)
          .when(a.focused, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.hover))
          .on_click(() => run("pane.focus", { pane: a.pane }))
          .when(Boolean(pic), el => el.child(pic))
          .child(div().flex_1().min_w(0).whitespace_nowrap().text_right().text_color(a.focused ? t.foreground : t.muted).child(String(i + 1)))
          .child(h_flex().w(14).flex_none().items_center().justify_center().child(this.status(t, a, true)));
      }
      const when = this.since(a);
      const idle = a.status === "idle" && !a.focused;
      const isPinned = a.pinned;
      const pin = div()
        .id(`pin-${a.address}`)
        .flex_none()
        .p(2)
        .rounded(4)
        .text_color(t.dim)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(isPinned ? "Unpin" : "Pin to the top")
        .on_click((_e, cx) => {
          cx.stop_propagation();
          run("terminal.pin", { terminal: a.address, pinned: !isPinned });
          // The row moves away from under the pointer, and no hover-out comes.
          this.hovered = null;
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/${isPinned ? "pin-off" : "pin"}.svg`).size(13));
      // Under a space header the space goes without saying; an automatic tab number says nothing.
      // Keep the full path available without changing row height on hover.
      const full = byPriority || isPinned;
      const name = full ? a.space_name || label(a) : more ?? (/^\d+$/.test(label(a)) ? a.program?.name || label(a) : label(a));
      const stacked = full && more && more !== name && !/^\d+$/.test(more);
      const brand = roles.has(JSON.stringify([a.space, a.tab, a.pane || "", a.address])) && icon(a.program, 18, t.foreground);
      const caption = v_flex().flex_1().min_w(0).gap(1);
      const summary = h_flex().items_center().min_w(0).gap(5)
        .child(div().flex_1().min_w(0).truncate().text_size(stacked ? 11 : 12.5)
          .text_color(stacked ? t.dim : idle ? t.muted : t.foreground)
          .when(Boolean(chips), (el) => el.tooltip(tip))
          .child(name + (!stacked && full && more && more !== name ? " · "+more : "")))
        .when(Boolean(machine), el => el.child(div().text_size(10).text_color(t.dim).child(machine)))
        .when(subs.length > 0, el => el.child(fold(a, subs)))
        .when(!stacked && Boolean(chips), el => el.child(chips))
        .when(Boolean(brand), el => el.child(brand))
        .when(this.hovered === a.address, el => el.child(pin))
        .when(this.hovered !== a.address && Boolean(when), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(duration(now - when))))
        .child(this.status(t, a, true));
      caption.child(summary);
      if (stacked) caption.child(h_flex().items_center().min_w(0).gap(6)
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(idle ? t.muted : t.foreground)
          .when(Boolean(chips), (el) => el.tooltip(tip)).child(more))
        .when(Boolean(chips), el => el.child(chips)));
      return h_flex()
        .id(`ag-${a.address}`)
        .px(7)
        .when(!chips, (el) => el.tooltip(tip))
        .h(stacked ? 45 : 34)
        .flex_none()
        .rounded(8)
        .items_center()
        .gap(7)
        .when(a.focused, (el) => el.bg(t.selected))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_hover((on, cx) => {
          if (on) this.hovered = a.address;
          else if (this.hovered === a.address) this.hovered = null;
          cx.notify();
        })
        .on_click(() => run("pane.focus", { pane: a.pane }))
        .when(Boolean(pic), el => el.child(div().id(`agent-fold-${a.address}`)
          .when(subs.length > 0, el => el.on_click((_e, cx) => {
            cx.stop_propagation();
            this.folded.has(a.address) ? this.folded.delete(a.address) : this.folded.add(a.address);
            cx.notify();
          })).child(pic)))
        .child(caption);
    };

    // Groups in list order: spaces (grouped) or priority sections. Agents of a
    // space are next to each other in agents(), so neighbours make a group.
    const groups = pinned.length ? [{ id: "pinned", label: "Pinned", status: null, members: pinned }] : [];
    for (const a of rest) {
      const r = rankOf(a) || RANK.idle;
      const id = byPriority ? `sec-${r === CUT ? "cut" : r}` : `sp-${a.space}`;
      if (groups.at(-1)?.id === id) groups.at(-1).members.push(a);
      else groups.push({ id, label: byPriority ? SECTION[r] : a.space_name || "", status: byPriority ? SECTION_STATUS[r] : null, members: [a] });
    }

    // A group's header; it folds the group. Folded, it says how many and the most urgent state.
    const header = (g) => {
      const open = !this.folded.has(g.id);
      const top = g.members.reduce((m, a) => ((SIGNAL[a.status] ?? 0) > (SIGNAL[m] ?? 0) ? a.status : m), null);
      return h_flex()
        .id(g.id)
        .px(8)
        .pt(8)
        .h(30)
        .flex_none()
        .gap(6)
        .items_center()
        .text_size(11)
        .font_medium()
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => {
          open ? this.folded.add(g.id) : this.folded.delete(g.id);
          cx.notify();
        })
        .tooltip(g.label)
        .child(div().truncate().text_color(g.status === "interrupted" ? t.ansi1 : t[g.status] ?? t.dim).child(g.label))
        .when(byPriority || !open, (el) => el.child(div().text_color(t.dim).child(String(g.members.length))))
        .child(div().flex_1())
        .when(!open, (el) => el
          .when(!byPriority && top && top !== "idle", (el) => el.child(this.status(t, { status: top }, true)))
          .child(svg("mods/workspace-chrome/chevron-right.svg").size(11).flex_none().text_color(t.dim)));
    };
    const rows = collapsed
      ? list.flatMap(withKids)
      : groups.flatMap((g) => [header(g), ...(this.folded.has(g.id) ? [] : g.members.flatMap(withKids))]);

    return v_flex()
      .size_full()
      .min_h(0)
      .text_size(13)
      .when(!collapsed, (el) =>
        el.child(
          h_flex()
            .px(16)
            .h(41)
            .pt(14)
            .pb(5)
            .flex_none()
            .items_center()
            .justify_between()
            .child(div().text_size(11.5).font_medium().text_color(t.dim).child("AI Sessions"))
            .child(
              div()
                .id("ag-sort")
                .text_size(11)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(() => openOverlay({ mod: "perch-agents", kind: "popup", width: 200, height: 140, props: { sortMenu: true } }))
                .tooltip(`Sort sessions · ${sort.label}`)
                .child(svg(`mods/workspace-chrome/${sort.icon}.svg`).size(14)),
            ),
        ),
      )
      .when(list.length === 0 && !collapsed, (el) =>
        el.child(div().px(12).text_size(12).text_color(t.dim).child("Waiting for Claude or Codex…")),
      )
      .child(v_flex().id("ag-list").flex_1().min_h(0).px(collapsed ? 0 : 8).overflow_y_scrollbar().mode("always").children(rows))
      .when(collapsed, (el) =>
        el.child(
          h_flex()
            .h(28)
            .items_center()
            .justify_center()
            .child(
              div()
                .id("collapse")
                .text_size(13)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(toggleSidebar)
                .child("»"),
            ),
        ),
      );
  }
}
