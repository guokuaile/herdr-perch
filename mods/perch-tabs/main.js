// Modified for Perch from Herdr 0.1.21 (Apache-2.0). See NOTICE.md.
import { SessionMonitor } from "./monitor.js";
import { View, div, svg, image } from "gpui-kit";
import { h_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, agents, shared, focused, run, openOverlay, closeOverlay, props, layoutOptions, theme, window, layout, settings, updates, setShared } from "herdr";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

const stripHeight = 34;

export default class Tabs extends View {
  init(_, cx) {
    if (props()?.monitor || props()?.footer) this.monitor = new SessionMonitor("perch", !!props().monitor, cx, () => {
      const panel = find(layout(), "panel");
      return panel && !panel.hidden && find(panel, "panel-body")?.active === "monitor";
    });
    if (props()?.monitor) return;
    if (props()?.footer) {
      this.panelWidths = {};
      try { this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}"); } catch { this.panels = {}; }
      if (!this.panels || typeof this.panels !== "object" || Array.isArray(this.panels)) this.panels = {};
      return;
    }
    this.pressed = null;
    this.scroll = ScrollHandle.new();
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
  }

  // One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
  // small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
  // most one every 100 ms so each shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause
    // or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // The side panel is remembered per space: switching shows that space's choice
  // (closed if it never had one), and opening or closing it records it.
  syncPanel(space, panel, body, enabled, select) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id; this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const stored = this.panels[space.id] ?? null, want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) select(want);
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[space.id] === now) return;
    this.panels[space.id] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  dismissStrip() {
    this.hideTimer?.cancel();
    this.hideTimer = null;
    if (this.stripId) closeOverlay(this.stripId);
    this.stripId = null;
  }

  close() { this.monitor?.close(); this.dismissStrip(); }

  trackEdge(e, cx, strip, zoom) {
    const y = e.position.y / zoom;
    if (e.pressed_button || (y >= 0 && y <= stripHeight + 4)) {
      this.hideTimer?.cancel();
      this.hideTimer = null;
      if (!e.pressed_button && y <= 6 && !this.stripId) {
        // A window stays above the terminal without changing its rows or taking keyboard focus.
        const children = strip.children.map(({ id, type, size, content }) => ({
          id, type, size, content: { ...content, props: { ...content.props, strip: true } }
        }));
        this.stripId = openOverlay({ kind: "window", frame: "none", at: { x: 0, y: 0 }, width: 1, height: stripHeight,
          layout: { type: "row", children, resizable: false, background: "background" } });
      }
    } else if (this.stripId && !this.hideTimer) {
      this.hideTimer = cx.timer.after(360, () => { this.hideTimer = null; this.dismissStrip(); });
    }
  }

  footer(t, space, glass, cx) {
    const stop = (_e, cx) => cx.stop_propagation();
    const root = layout();
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const enabled = ["review", "monitor"];
    const width = (this.width ?? 960) / (settings().zoom || 1);
    const labels = width >= 720;
    // The host shares a single width. Only remember a drag while the same view is visible.
    const active = panel?.hidden ? null : body?.active, px = panel?.size?.px;
    if (active && active === this.lastPanel && px && px !== this.lastWidth) this.panelWidths[active] = px;
    this.lastPanel = active;
    this.lastWidth = px;
    const select = id => {
      const limit = Math.max(panel?.min ?? 284, Math.round(width * .48));
      const target = this.panelWidths[id] ?? Math.min(id === "review" ? 440 : 344, limit);
      if (panel && px !== target) run("layout.resize", { id: "panel", px: target });
      run("layout.select", { stack: "panel-body", child: id });
      run("layout.show", { id: "panel" });
    };
    this.syncPanel(space, panel, body, enabled, select);
    const button = (id, icon, title, action) => h_flex().id(id).size(28).flex_none().relative()
      .items_center().justify_center().rounded(6).text_color(t.muted)
      .accessibility_label(title).tooltip(title).cursor_pointer()
      .hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(action)
      .child(svg("mods/workspace-chrome/" + icon + ".svg").size(15));
    const { app, mode } = updates();
    const update = app.ready || (app.available && !(mode === "auto" && app.downloading));
    const panelButton = (id, label, icon) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(26).px(labels ? 7 : 6).gap(5).flex_none().items_center().rounded(6)
        .cursor_pointer().accessibility_label(label).tooltip(label).text_size(12.5).bg(on ? t.selected : "#00000000").text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click(() => {
          // Closing hands the keyboard back to the terminal: either panel may be holding it.
          if (on) { run("layout.hide", { id: "panel" }); const pane = focused()?.pane; if (pane) run("pane.focus", { pane }); }
          // Opened by hand: the panel takes the keyboard, so Esc closes it.
          else { select(id); setShared("perch." + id + ".focus", Date.now()); }
        }).child(svg(icon).size(14).when(id === "review", el => el.text_color(t.accent))).when(labels && (id === "review" || !this.monitor.data), el => el.child(label));
    };
    const info = (icon, label) => h_flex().gap(5).items_center().min_w(0).tooltip(label)
      .child(svg("mods/workspace-chrome/" + icon + ".svg").size(13).flex_none())
      .child(div().min_w(0).truncate().child(label));
    return h_flex().size_full().items_center().bg(glass ? "#00000000" : t.chrome).border_t(1).border_color(t.border)
      .px(7).gap(2).text_size(11.8).text_color(t.muted).overflow_hidden()
      .on_size_change(({ width }, cx) => { if (this.width !== width) { this.width = width; cx.notify(); } })
      .child(button("settings", "settings", "Settings", () => run("app.settings"))
        .when(!!update, el => el.child(div().absolute().top(2).right(2).size(6).rounded_full().bg(t.accent))))
      .child(button("machine", "server", "Add machine", () => run("mod.open", { name: "machine-add" })))
      .child(this.monitor.badge(space, cx, width >= 408, t, panelButton))
      .child(h_flex().min_w(0).flex_1().overflow_hidden().gap(13).pl(6).items_center()
        .when(width > 290 && !!space?.machine, el => el.child(info("server", space.machine).max_w(164)))
        .when(width > 570 && !!space?.branch, el => el.child(info("branch", space.branch).max_w(152))))
      .child(panelButton("review", "Review", "mods/workspace-chrome/git-compare.svg"));
  }

  render(cx) {
    if (props()?.monitor) return this.monitor.render(cx);
    const t = theme();
    const space = spaces().find(p => p.active);
    const glass = /^glass(10|20|30)$/.test(layoutOptions().desktop_glass);
    if (props()?.footer) return this.footer(t, space, glass, cx);
    const asks = shared("perch.codexQuestions");
    const waiting = new Set(asks ? agents().filter(a => asks[a.address] && asks[a.address].pane === a.pane &&
      asks[a.address].since === a.since).map(a => a.tab) : []);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, label, action) => div().id(id).size(26).mb(1).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const bar = glass ? "#00000000" : t.chrome?.slice(0, 7) || t.background;
    const paper = glass ? (t.perchGlassActive || t.selected) : t.perchPaper || t.background;
    const foot = side => svg("mods/sheet-tabs/foot-" + side + ".svg").size(7).absolute().bottom(0).text_color(paper);
    const item = (c, i) => {
      const lead = panes().find(p => p.tab === c.id && p.program?.agent) ?? panes().find(p => p.tab === c.id);
      const program = lead?.program;
      const name = label(c, lead);
      const status = waiting.has(c.id) ? "blocked" : c.status;
      return h_flex().id(`tab-${c.id}`).relative().h(27).px(8).gap(5).rounded_t(9).items_center().flex_none().text_size(12.2).tooltip(name)
        // A rename or status dot on this or an earlier tab can push the active one out.
        .when(i <= active, el => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(active); cx.notify(); }))
        .text_color(c.active ? t.foreground : t.muted)
        .when(c.active, el => el.bg(paper).child(foot("left").left(-7)).child(foot("right").right(-7)))
        .when(!c.active, el => el.hover(s => s.bg(t.hover)))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().max_w(128).truncate().child(c.zoomed ? `${name} Z` : name))
        .when(status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(status === "blocked" || status === "done", el => el.child(div().size(6).rounded(3).bg(t[status])))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).text_color(t.dim).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // The fixed navigation strip already reserves the window buttons, even with the sidebar hidden.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom - (find(root, "perch-nav")?.size?.px ?? 0))
      : 10;
    const floating = props()?.strip === true;
    if (!floating) {
      const strip = find(root, "title-strip"), inset = find(root, "mac-inset");
      if (strip && inset) {
        const zoom = settings().zoom || 1;
        const lights = w?.platform === "macos" && !w.fullscreen;
        // At minimum zoom macOS still reserves 83 physical points for the window buttons.
        const nav = find(root, "perch-nav");
        const navWidth = lights ? Math.max(190, Math.ceil(83 / zoom) + 59) : 190;
        if (nav && nav.size?.px !== navWidth) run("layout.resize", { id: nav.id, px: navWidth });
        const compact = layoutOptions().auto_hide_bar === true &&
          (!lights || (!sidebar?.hidden && sidebar?.size?.px * zoom >= 83));
        const reserve = compact && lights;
        const height = compact ? 4 : stripHeight;
        // Only option and window changes affect geometry. Hover never writes layout state.
        if (strip.size?.px !== height) run("layout.resize", { id: strip.id, px: height });
        if (reserve === !!inset.hidden) run(reserve ? "layout.show" : "layout.hide", { id: inset.id });
        if (reserve && inset.size?.px !== Math.ceil(32 / zoom))
          run("layout.resize", { id: inset.id, px: Math.ceil(32 / zoom) });
        if (compact) {
          if (this.wasActive && !w?.active) this.dismissStrip();
          this.wasActive = w?.active;
          return div().size_full().on_window_mouse_move((e, cx) => this.trackEdge(e, cx, strip, zoom));
        }
        if (this.stripId) this.dismissStrip();
      }
    }
    return h_flex().size_full().min_w(0).px(8).pl(lightsPadding).gap(1).items_end().bg(bar)
      .when(floating, el => el.on_mouse_down("left", stop))
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel(e => this.wheel(e))
      .child(div().flex_initial().min_w(0).h_full()
        .child(h_flex().id("tab-scroll").h_full().px(7).items_end().gap(7).overflow_x_scroll().track_scroll(this.scroll)
          .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
          .children(shown.map(item))))
      .child(button("tab-new", svg("mods/workspace-chrome/plus.svg").size(15), () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 })).tooltip("新建标签").accessibility_label("新建标签"))
      .child(div().flex_1())
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/tabs/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/tabs/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/tabs/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close"))));
  }
}
