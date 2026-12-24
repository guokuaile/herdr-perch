import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, Scrollbar, v_virtual_list } from "gpui-base";
import { checking, focused, layout, run, settings, shared, spaces, theme, window } from "herdr";
import { scan, patch, RECENT } from "./git.js";
import { parse, display } from "./diff.js";

// What can be compared: the button, then what it means.
const modes = [["work", "Uncommitted", "Everything not committed yet, staged or not"],
  ["recent", "Last " + RECENT + " commits", "The last " + RECENT + " commits as one comparison"],
  ["branch", "Branch", "What this branch added since it left the main branch"]];
function reviewShown(node) {
  if (!node || node.hidden) return false;
  if (node.id === "panel-body") return node.active === "review";
  return node.children?.some(reviewShown);
}
function location() {
  const s = spaces().find(x => x.active);
  const cwd = focused()?.cwd || s?.folder, on = s?.machine ?? null;
  return {cwd, on, id: JSON.stringify([s?.id, on, cwd]), branch:s?.branch};
}
// The footer sets this to the time its Review button opened the panel by hand: take the keyboard then.
const FOCUS = "perch.review.focus";
// How long ago a commit was made, from its Unix time.
function ago(time) {
  const m = Math.max(0, Math.floor((Date.now() / 1000 - time) / 60));
  return m < 60 ? m + "m" : m < 1440 ? Math.floor(m / 60) + "h" : Math.floor(m / 1440) + "d";
}
const glyph = (icon, size = 14) => svg("mods/workspace-chrome/" + icon + ".svg").size(size).flex_none();

export default class Review extends View {
  init(_, cx) {
    this.scope = "work";
    this.pick = null;
    this.keys = cx.focus_handle();
    this.seq = 0;
    this.width = 680;
    if (checking()) return;
    this.load(cx);
    cx.timer.every(2000, cx => {
      if (window()?.active && window()?.visible && !this.loading && Date.now() >= this.next) this.load(cx);
    });
  }

  load(cx, path) {
    const here = location(), scope = this.scope, pick = scope === "recent" ? this.pick : null, seq = ++this.seq;
    const shown = scope + ":" + (pick ?? "");
    const moved = here.id !== this.location, reset = moved || this.previous !== shown;
    this.location = here.id;
    this.previous = shown;
    this.loading = true;
    this.error = null;
    // Another commit of the same list keeps the list on screen while its files load.
    const stay = !moved && this.repo?.scope === scope;
    if (reset) { if (!stay) this.repo = null; this.file = null; }
    if (reset || path) { this.data = null; this.raw = null; }
    const current = () => seq === this.seq && location().id === here.id;
    cx.spawn(async cx => {
      try {
        const repo = !reset && path && this.repo ? this.repo : await scan(here.cwd, here.on, scope, pick);
        if (!current()) return;
        this.repo = repo;
        // The picked commit left the list: this is all of them again, so say so.
        if (scope === "recent" && repo && (repo.pick ?? null) !== pick) { this.pick = repo.pick ?? null; this.previous = scope + ":" + (this.pick ?? ""); }
        const list = repo?.files ?? [];
        this.file = list.find(f => f.path === (path ?? this.file?.path))
          ?? list.reduce((best, f) => !best || best.add + best.del < f.add + f.del ? f : best, null);
        const file = this.file;
        const raw = file && !file.binary ? await patch(repo, file) : "";
        if (!current()) return;
        if (file?.fresh) file.binary = /^Binary files .* differ$/m.test(raw);
        if (raw !== this.raw) { this.data = parse(raw); this.raw = raw; }
      } catch (e) {
        if (current()) { this.error = String(e); this.data = null; this.raw = null; }
      } finally {
        if (seq === this.seq) { this.loading = false; this.next = Date.now() + 12000; cx.notify(); }
      }
    });
  }

  // Hide the panel and hand the keyboard back to the terminal it sat beside.
  dismiss() {
    run("layout.hide", { id: "panel" });
    const pane = focused()?.pane;
    if (pane) run("pane.focus", { pane });
  }

  cell(cell, side, edited, t, gutter) {
    const change = edited && cell, color = side === "-" ? t.ansi1 : t.ansi2;
    return h_flex().flex_1().min_w(0).h_full().items_center().overflow_hidden()
      .when(change, el => el.bg(color + "19"))
      .when(edited && !cell, el => el.bg(t.chrome))
      .child(div().flex_none().w(gutter).text_right().text_color(t.dim).child(cell?.n ? String(cell.n) : ""))
      .child(div().flex_none().w(17).text_center().text_color(color).child(change && cell.n ? side : ""))
      .when(Boolean(cell), el => el.children(cell.runs.map((text, i) => div().flex_none().when(i % 2 === 1 && text, x => x.bg(color + "35").text_color(color)).child(text))));
  }

  code(t, split, width) {
    const size = Math.min(12.5, Math.max(11, settings().font_size - 1)), height = Math.ceil(size*1.7);
    const gutter = Math.max(30, 6 + Math.ceil(this.data.rows.reduce((n,row) =>
      Math.max(n,String(row.left?.n ?? "").length,String(row.right?.n ?? "").length), 0)*size*.64));
    const cols = Math.max(8, Math.floor((width / (split ? 2 : 1) - gutter - 29) / (size*.64)));
    if (this.source !== this.data || this.columns !== cols || this.split !== split) {
      this.source = this.data; this.columns = cols; this.split = split;
      this.rows = display(this.data.rows, split, cols);
    }
    const id = "review-" + this.scope + "-" + this.file.path;
    const rows = this.rows;
    return div().relative().flex_1().min_h(0).font_family(settings().font_family || "JetBrains Mono").text_size(size)
      .child(v_virtual_list(id, rows.length, height, i => String(i), range => rows.slice(range.start,range.end).map(row => {
        if (row.header) return div().w_full().h(height).px(10).truncate().bg(t.raised).text_color(t.muted).child(row.header);
        const line = h_flex().w_full().h(height);
        if (!split) return line.child(this.cell(row.left ?? row.right, row.left ? "-" : "+", row.edited, t, gutter));
        return line.child(this.cell(row.left, "-", row.edited, t, gutter))
          .child(div().w(1).h_full().flex_none().bg(t.border))
          .child(this.cell(row.right, "+", row.edited, t, gutter));
      })).size_full())
      .child(Scrollbar.vertical(id).viewport_from_layout().absolute().inset_0());
  }

  render(cx) {
    const here = location();
    if (!checking() && here.id !== this.location) this.load(cx);
    // A fresh request only: this copy may be built after the click, and an old request must not steal the keyboard.
    const ask = shared(FOCUS);
    if (ask !== this.asked) {
      this.asked = ask;
      // Herdr permits focus changes only outside render and layout.
      if (Date.now() - ask < 2000) cx.timer.after(0, () => {
        if (this.asked === ask && Date.now() - ask < 2000 && window()?.active && reviewShown(layout())) this.keys.focus();
      });
    }
    const t = theme(), repo = this.repo, files = repo?.files ?? [], file = this.file;
    const commits = this.scope === "recent" ? repo?.commits ?? [] : [];
    const width = this.width / settings().zoom;
    // Side by side when there is room and both sides changed: a change that only adds or only removes would leave half the panel empty.
    const split = width >= 500 && !(file && !(file.add > 0 && file.del > 0));
    const btn = (id, label, content, active, fn, tip = label) => h_flex().id(id).h(25).px(7).rounded(5).items_center().justify_center()
      .flex_none().text_size(12).cursor_pointer().accessibility_label(label).tooltip(tip)
      .text_color(active ? t.foreground : t.muted).when(active, el => el.bg(t.selected).font_medium())
      .hover(s => s.bg(t.hover).text_color(t.foreground)).on_click((_e,cx) => { fn(cx); cx.notify(); }).child(content);
    const fresh = files.filter(f => f.fresh).length;
    const totals = (list) => h_flex().gap(7).text_size(11.5).font_medium().flex_none()
      .child(div().text_color(t.ansi2).child("+" + list.reduce((n,x) => n+x.add,0)))
      .child(div().text_color(t.ansi1).child("−" + list.reduce((n,x) => n+x.del,0)));
    const hint = this.error || (this.loading && !this.data ? "Reading changes…" : !repo ? "Open a terminal in a Git repository to compare code."
      : !file ? (!repo.args ? repo.title : "No changes in this comparison.") : file.binary ? "Binary file · no text preview"
      : file.path.endsWith("/") ? "Nested repository · open it in its own workspace." : "No text changes to display.");
    const showCode = file && this.data?.rows.length > 0;
    const rowsHigh = n => n*27+12;
    // Wide enough, the commits sit beside their files and every one of them is in sight. Stacked, each
    // list is cut mid-row so it is plain that more lies below.
    const beside = commits.length>0 && width >= 620;
    // Room for every commit row, and for six files when there are few commits.
    const band = Math.min(Math.max(rowsHigh(commits.length+1), rowsHigh(Math.min(files.length,6))), 309);
    const commitList = () => v_flex().id("review-commits").flex_none().overflow_y_scroll().p(6)
      .children([null,...commits].map(c => h_flex().id("commit-"+(c ? c.hash.slice(0,7) : "all")).h(27).px(8).gap(7).items_center().rounded(5).flex_none().cursor_pointer()
        .when((c?.hash ?? null)===this.pick, x => x.bg(t.selected)).hover(s=>s.bg(t.hover))
        .tooltip(c ? c.subject+" · "+c.hash.slice(0,7) : "All of them as one comparison")
        .on_click((_e,cx)=>{this.pick=c?.hash ?? null;this.load(cx);cx.notify();})
        .child(div().flex_1().min_w(0).truncate().child(c ? c.subject : "All "+commits.length+" commits"))
        .when(Boolean(c), x => x.child(div().flex_none().text_color(t.muted).child(ago(c.time))))));
    const fileList = () => v_flex().id("review-files").flex_none().overflow_y_scroll().p(6)
      .children(files.map(f => h_flex().id("file-"+f.path).h(27).px(8).gap(7).items_center().rounded(5).flex_none().cursor_pointer()
        .when(f===file,x => x.bg(t.selected)).hover(s=>s.bg(t.hover)).tooltip(f.path)
        .on_click((_e,cx)=>{this.load(cx,f.path);cx.notify();})
        .child(div().text_color(f===file?t.accent:t.dim).child(glyph("file-text",13)))
        .child(div().flex_1().min_w(0).truncate().child(f.path))
        .child(f.fresh || f.binary ? div().text_color(t.muted).child(f.binary ? "Binary" : "New") : totals([f]))));
    return v_flex().id("review").size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(12.5)
      .track_focus(this.keys).on_mouse_down("left", () => this.keys.focus())
      .on_key_down((e, cx) => { if (e.keystroke === "escape") { cx.stop_propagation(); this.dismiss(); } })
      .on_size_change(({width},cx) => { if (width && this.width !== width) {this.width = width; cx.notify();} })
      .child(h_flex().h(39).px(10).gap(6).items_center().flex_none().border_b(1).border_color(t.border)
        .child(div().text_color(t.accent).child(glyph("git-compare",16)))
        .child(div().font_semibold().child("Review"))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(here.branch ?? repo?.root?.split(/[\\/]/).pop() ?? ""))
        .when(Boolean(files.length) && width > 400, el => el.child(div().text_color(t.dim).child(files.length + (files.length === 1 ? " file" : " files") + (fresh ? " · " + fresh + " new" : ""))).when(files.length > fresh, x => x.child(totals(files.filter(f => !f.fresh)).tooltip("Line counts for tracked files"))))
        .child(btn("refresh","Refresh",this.loading ? glyph("spinner").spin(800) : div().text_size(16).child("↻"),false,cx => this.load(cx)))
        .child(btn("close","Close review · Esc",glyph("x"),false,() => this.dismiss())))
      .child(h_flex().h(39).flex_none().items_center().px(7).gap(2).border_b(1).border_color(t.border)
        .children(modes.map(([mode,label,about]) => btn("scope-"+mode, label, label, this.scope===mode, cx => {this.scope=mode;this.pick=null;this.load(cx);}, about))))
      .when(beside, el => el.child(h_flex().id("review-lists").h(band).flex_none().items_stretch().border_b(1).border_color(t.border)
        .child(commitList().w(Math.round(width*.42)).h_full().border_r(1).border_color(t.border))
        .child(fileList().flex_1().min_w(0).h(rowsHigh(files.length)>band ? band-14 : band))))
      .when(!beside && commits.length>0, el => el.child(commitList().h(Math.min(rowsHigh(commits.length+1),161)).border_b(1).border_color(t.border)))
      .when(!beside && files.length>0, el => el.child(fileList().h(Math.min(rowsHigh(files.length),161)).border_b(1).border_color(t.border)))
      .when(Boolean(repo?.limited || this.data?.limited), el => el.child(div().px(12).py(4).text_color(t.blocked)
        .child([repo?.limited && "First 1,000 files",this.data?.limited && "Preview shortened · 3,000 rows / 400k characters / 4,096 per line"].filter(Boolean).join(" · "))))
      .when(Boolean(showCode), el => el.child(h_flex().h(32).items_center().flex_none().bg(t.chrome).text_size(11.5).text_color(t.muted)
        .when(split, x => x.child(div().px(12).flex_1().truncate().child(repo.base)).child(div().px(12).flex_1().truncate().child(repo.title)))
        .when(!split, x=>x.child(div().px(12).truncate().child(repo.base+"  →  "+repo.title))))
        .child(this.code(t,split,width)))
      .when(!showCode, el => el.child(v_flex().flex_1().p(20).gap(11).text_color(this.error?t.ansi1:t.muted)
        .child(div().child(hint.slice(0,450)))
        .when(Boolean(repo && !file && repo.base), x=>x.child(div().text_color(t.dim).child(repo.base+"  →  "+repo.title)))));
  }
}
