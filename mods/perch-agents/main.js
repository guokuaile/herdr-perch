// Modified for Perch from Herdr 0.1.21 (Apache-2.0). See NOTICE.md.
// Agents in grouped or priority views; parents take their most urgent sub-agent's place.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { checking, hc, agents, terminals, panes, focused, spaces, run, theme, shared, setShared, setAgentOrder, openOverlay, closeOverlay, props, window, layout } from "herdr";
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
  }

  close() { this.refresh?.cancel(); this.stageClock?.cancel(); }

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
    const prompt = this.asks.get(address)?.text || "Open terminal to review";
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

  // Live sub-agents of `addr`, depth first, each with the tree lines in front of it.
  tree(all, addr, lead = []) {
    const kids = all.filter((k) => k.parent === addr && k.state === "live");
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
      .tooltip([k.name || k.template || k.address,k.cwd].filter(Boolean).join("\n"))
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
      .on_click(() => (this.listed.has(k.address) ? run("pane.focus", { terminal: k.address }) : this.peek(k.address)))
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
    const byAddress = new Map(list.map(a => [a.address, a]));
    this.listed = new Map(list.map((a) => [a.address, a.status]));
    const all = terminals();
    this.migratePins(all);
    const shown = focused()?.agent;
    const now = Date.now();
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
      const pic = portrait(roles, a, collapsed ? 21 : 28, t, this.stage);
      const more = detail.get(a.address);
      const directory = directories.get(a.address) || folders.get(a.space);
      const tip = [...new Set([a.space_name, directory, a.pane_name, more, a.title, a.program?.name].filter(Boolean))].join("\n");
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
          .child(name + (!stacked && full && more && more !== name ? " · "+more : "")))
        .when(Boolean(machine), el => el.child(div().text_size(10).text_color(t.dim).child(machine)))
        .when(subs.length > 0, el => el.child(fold(a, subs)))
        .when(Boolean(brand), el => el.child(brand))
        .when(this.hovered === a.address, el => el.child(pin))
        .when(this.hovered !== a.address && Boolean(when), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(duration(now - when))))
        .child(this.status(t, a, true));
      caption.child(summary);
      if (stacked) caption.child(div().min_w(0).truncate().text_size(12.5)
        .text_color(idle ? t.muted : t.foreground).child(more));
      return h_flex()
        .id(`ag-${a.address}`)
        .px(7)
        .tooltip(tip)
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
      const id = byPriority ? `sec-${r}` : `sp-${a.space}`;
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
        .child(div().truncate().text_color(t[g.status] ?? t.dim).child(g.label))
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
