import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, Scrollbar, v_virtual_list } from "gpui-base";
import { checking, focused, run, settings, spaces, theme, window } from "herdr";
import { scan, patch } from "./git.js";
import { parse, display } from "./diff.js";

const modes = [["work", "Working tree", "Work"], ["staged", "Staged"], ["last", "Last commit", "Last"], ["branch", "Branch"]];
function location() {
  const s = spaces().find(x => x.active);
  const cwd = focused()?.cwd || s?.folder, on = s?.machine ?? null;
  return {cwd, on, id: JSON.stringify([s?.id, on, cwd]), branch:s?.branch};
}
const glyph = (icon, size = 14) => svg("mods/workspace-chrome/" + icon + ".svg").size(size).flex_none();

export default class Review extends View {
  init(_, cx) {
    this.scope = "work";
    this.seq = 0;
    this.width = 680;
    if (checking()) return;
    this.load(cx);
    cx.timer.every(2000, cx => {
      if (window()?.active && window()?.visible && !this.loading && Date.now() >= this.next) this.load(cx);
    });
  }

  load(cx, path) {
    const here = location(), scope = this.scope, seq = ++this.seq;
    const reset = here.id !== this.location || this.previous !== scope;
    this.location = here.id;
    this.previous = scope;
    this.loading = true;
    this.error = null;
    if (reset) { this.repo = null; this.file = null; }
    if (reset || path) { this.data = null; this.raw = null; }
    const current = () => seq === this.seq && location().id === here.id;
    cx.spawn(async cx => {
      try {
        const repo = !reset && path && this.repo ? this.repo : await scan(here.cwd, here.on, scope);
        if (!current()) return;
        this.repo = repo;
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
    const t = theme(), repo = this.repo, files = repo?.files ?? [], file = this.file;
    const width = this.width / settings().zoom, split = width >= 500 && this.preferSplit !== false;
    const btn = (id, label, content, active, fn) => h_flex().id(id).h(25).px(7).rounded(5).items_center().justify_center()
      .flex_none().text_size(12).cursor_pointer().accessibility_label(label).tooltip(label)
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
    return v_flex().id("review").size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(12.5)
      .on_size_change(({width},cx) => { if (width && this.width !== width) {this.width = width; cx.notify();} })
      .child(h_flex().h(39).px(10).gap(6).items_center().flex_none().border_b(1).border_color(t.border)
        .child(div().text_color(t.accent).child(glyph("git-compare",16)))
        .child(div().font_semibold().child("Review"))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(here.branch ?? repo?.root?.split(/[\\/]/).pop() ?? ""))
        .when(Boolean(files.length) && width > 400, el => el.child(div().text_color(t.dim).child(files.length + (files.length === 1 ? " file" : " files") + (fresh ? " · " + fresh + " new" : ""))).when(files.length > fresh, x => x.child(totals(files.filter(f => !f.fresh)).tooltip("Line counts for tracked files"))))
        .child(btn("refresh","Refresh",this.loading ? glyph("spinner").spin(800) : div().text_size(16).child("↻"),false,cx => this.load(cx)))
        .child(btn("close","Close review",glyph("x"),false,() => run("layout.hide",{id:"panel"}))))
      .child(h_flex().h(39).flex_none().items_center().px(7).gap(2).border_b(1).border_color(t.border)
        .children(modes.map(([mode,label,short]) => btn("scope-"+mode, label, (width<500 && short) || label, this.scope===mode, cx => {this.scope=mode;this.load(cx);})))
        .child(div().flex_1())
        .when(width>=500, el => el.child(btn("split","Side by side","Split",split,() => {this.preferSplit=true;}))
          .child(btn("unified","Unified diff","Unified",!split,() => {this.preferSplit=false;}))))
      .when(files.length>0, el => el.child(v_flex().id("review-files").h(Math.min(161,files.length*27+12)).flex_none()
        .overflow_y_scroll().p(6).border_b(1).border_color(t.border)
        .children(files.map(f => h_flex().id("file-"+f.path).h(27).px(8).gap(7).items_center().rounded(5).flex_none().cursor_pointer()
          .when(f===file,x => x.bg(t.selected)).hover(s=>s.bg(t.hover)).tooltip(f.path)
          .on_click((_e,cx)=>{this.load(cx,f.path);cx.notify();})
          .child(div().text_color(f===file?t.accent:t.dim).child(glyph("file-text",13)))
          .child(div().flex_1().min_w(0).truncate().child(f.path))
          .child(f.fresh || f.binary ? div().text_color(t.muted).child(f.binary ? "Binary" : "New") : totals([f]))))))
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
