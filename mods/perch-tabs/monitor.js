import { div, svg, PathBuilder, Background } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, checking, exec, focused, hc, panes, run, settings, shared, setShared, spaces, terminals, theme, window } from "herdr";

const views = ["resources", "tests", "conflicts"];
const names = ["Resources", "Tests", "Conflicts"];
const glyph = name => svg("mods/workspace-chrome/" + name + ".svg").size(14).flex_none();
const memory = n => n >= 1073741824 ? (n/1073741824).toFixed(1)+" GB" : Math.round(n/1048576)+" MB";
const sum = (rows, key) => rows.reduce((n,r) => n + r[key], 0);
const time = stamp => new Date(stamp*1000).toTimeString().slice(0,8);
const txt = (s,c,size=12) => div().text_size(size).text_color(c).child(String(s));
const flex = () => h_flex().items_center().gap(6).min_w(0).flex_none();
const fill = s => s.flex_1().min_w(0).truncate();
const title = (s,t) => txt(s,t.foreground,13).font_semibold();
const line = (s,c) => fill(txt(s,c)).tooltip(s);
const detail = (s,t) => txt(s,t.muted,11.8).flex_none();
const section = t => v_flex().p(13).gap(9).flex_none().min_w(0).border_b(1).border_color(t.border);
const provider = s => /claude/i.test(s) ? "claude" : /codex/i.test(s) ? "codex" : "";
const label = s => s.provider === "claude" ? "Claude Code" : s.provider === "codex" ? "Codex" : s.name || "Terminal";

const dot = color => div().size(7).flex_none().rounded(4).bg(color);
const paint = (path,color) => globalThis.window.paint_path(path.build(),color).absolute().top(0).left(0).size_full();

function meter(values,colors,t) {
  const bar=h_flex().h(5).rounded(3).overflow_hidden().bg(t.border);
  const total=values.reduce((a,b)=>a+b,0);
  values.forEach((n,i)=>{
    if (n>0) bar.child(div().h_full().flex_basis(0).flex_grow(100*n/total).bg(colors[i]));
  });
  return bar;
}

function emptyView(icon,heading,caption,t) {
  return v_flex().flex_none().items_center().px(22).py(32).gap(9).text_center()
    .child(glyph(icon).size(23).text_color(t.muted)).child(title(heading,t))
    .child(txt(caption,t.muted));
}

function members(space) {
  if (!space || space.machine) return [];
  const tabs = new Set(space.tabs.map(x=>x.id));
  const attached = new Map(panes().filter(p=>p.terminal && tabs.has(p.tab)).map(p=>[p.terminal,p]));
  const live = terminals().filter(t=>t.state==="live" && /^t[A-Za-z0-9]+$/.test(t.address));
  const known = new Set(attached.keys());
  for (let i=0; i<live.length; i++) {
    const size = known.size;
    for (const t of live) if (known.has(t.parent)) known.add(t.address);
    if (known.size === size) break;
  }
  return live.filter(t=>known.has(t.address)).map(t=>{
    const p=attached.get(t.address), name=t.program?.name || p?.program?.name || t.report?.app;
    return { address:t.address, pid:t.pid, front:t.foreground?.pid, since:(t.created_ms||0)/1000,
      cwd:t.foreground?.cwd || p?.cwd || t.cwd || "", provider:provider(t.report?.app || p?.app || name),
      name, pane:p?.pane };
  });
}

async function sample(ns, list, view) {
  const sessions=[];
  for (const entry of list) {
    let {address,pid,front,since,cwd,provider}=entry;
    if (!pid || (provider && !front)) {
      const result=await hc(["get","--json",address]);
      const info=result.code===0 ? JSON.parse(result.stdout) : null;
      if (info?.address!==address || info.state!=="live" || (pid && pid!==info.pid)) continue;
      pid=info.pid; front=info.foreground?.pid; since=(info.created_ms||0)/1000;
      cwd=info.foreground?.cwd || cwd;
    }
    sessions.push({address,pid,front,since,cwd,provider});
  }
  let core;
  if (view==="resources") {
    const r=await hc(["server","status","--json"]);
    if (r.code===0) core=JSON.parse(r.stdout).pid;
  }
  const win=window()?.platform==="windows", guest=win && settings().wsl;
  let dir=appHome();
  if (guest) {
    const r=await exec("wslpath",["-u",dir],{on:null,timeout:4000});
    if (r.code!==0 || !r.stdout.startsWith("/")) throw new Error("WSL path");
    dir=r.stdout.trimEnd();
  }
  const args=["-IBS","-X","utf8",dir+"/mods/"+ns+"-tabs/monitor.py",JSON.stringify({sessions,core,view})];
  const options={on:null,timeout:10000};
  let out;
  if (!win || guest) out=await exec("python3",args,options);
  else {
    try { out=await exec("py",["-3",...args],options); }
    catch(e) {
      if (!String(e).includes("cannot run py:")) throw e;
      out=await exec("python",args,options);
    }
  }
  if (out.code!==0) throw new Error("collector");
  const result=JSON.parse(out.stdout);
  if (result.sessions.length<list.length) result.warnings.push("部分终端尚未就绪");
  for (const s of result.sessions) s.name=list.find(m=>m.address===s.address)?.name;
  return result;
}

function command(id, text, t, fn, active=false) {
  return flex().id("mon-"+id).h(25).px(6).rounded(5).cursor_pointer()
    .accessibility_label(text).text_color(active?t.foreground:t.accent)
    .when(active,e=>e.bg(t.selected)).hover(e=>e.bg(t.hover).text_color(t.foreground))
    .on_click((_e,cx)=>{fn(cx);cx.notify();}).child(text);
}

function counts(data, ignored) {
  const running=data.jobs.filter(j=>j.running);
  return { rss:sum(data.sessions,"rss"), failures:sum(running,"failed"),
    conflicts:data.conflicts.filter(c=>!ignored.includes(c.key)).length };
}

export class SessionMonitor {
  constructor(ns, panel, cx, shown) {
    this.shown=shown;
    this.ns=ns; this.panel=panel; this.view="resources";
    this.folded=new Set(); this.due=0; this.history=[];
    if (panel) this.keys=cx.focus_handle();
    if (!checking()) this.clock=cx.timer.every(1600,cx=>{
      if (this.panel && !shown()) { this.data=null;this.due=0;return; }
      if (!this.loading && window()?.visible && window()?.active && Date.now()>=this.due) this.load(cx);
    });
  }

  close() { this.clock?.cancel(); this.closed=true; }

  load(cx, force=false) {
    const space=spaces().find(s=>s.active);
    if (this.closed || (this.panel && !this.shown()) || checking() || !space || space.machine || this.loading) return;
    const list=members(space), key=JSON.stringify(list), id=space.id, view=this.panel?this.view:"";
    if (!list.length) {
      this.key=key;this.data=null;this.history=[];this.error=null; this.due=Date.now()+3500; this.empty=true; cx.notify(); return;
    }
    if (!force && Date.now()<this.due && this.key===key) return;
    this.key=key;this.loading=true;this.empty=false;
    cx.spawn(async cx=>{
      const current=()=>!this.closed && spaces().some(s=>s.active && s.id===id && !s.machine)
        && (!this.panel || (view===this.view && this.shown())) && key===JSON.stringify(members(spaces().find(s=>s.active)));
      try {
        const data=await sample(this.ns,list,view);
        if (!current()) return;
        this.error=null;this.data=data;
        if (view==="resources") {
          // Sample on successful collection only. Do not connect gaps or partial process trees.
          const at=Date.now(), rss=sum(data.sessions,"rss"), prev=this.history[this.history.length-1];
          // A new command or directory does not change which terminals we measure.
          const scope=data.sessions.map(s=>s.address+":"+s.pid).sort().join(",");
          if (prev && (scope!==this.scope || at<=prev.at || at-prev.at>20000)) this.history=[];
          this.scope=scope;
          if (data.sessions.length!==list.length) this.history=[];
          else {
            this.history.push({at,rss});
            if (this.history.length>30) this.history.shift();
          }
        }
        this.due=Date.now()+(this.panel?5000:17500);
      } catch (e) {
        if (current()) {
          this.error="采集失败，请检查 Python 3.9+ 和本机进程访问权限。";
          this.data=null;this.history=[];this.due=Date.now()+20000;
        }
      } finally {
        this.loading=false;
        if (!this.closed) cx.notify();
      }
    });
  }

  sync(space,cx) {
    if (this.id!==space?.id) {
      this.id=space?.id;this.history=[];this.data=null;this.error=null;this.empty=false;
      this.job=null;this.index=0;this.source=false;this.folded.clear();this.due=0;
    }
    if (checking() || !space || space.machine || !cx || !window()?.visible) return;
    const key=JSON.stringify(members(space));
    if (this.key && this.key!==key) { this.data=null;this.due=0; }
    if (!this.loading && (!this.due || Date.now()>=this.due) && (window()?.active || !this.due)) this.load(cx);
  }

  ignored() {
    const v=shared(this.ns+".monitor.ignored");
    return Array.isArray(v) ? v : [];
  }

  badge(space,cx,wide,t,button) {
    this.sync(space,cx);
    const data=space && !space.machine && this.data;
    const b=button("monitor","Monitor","mods/workspace-chrome/monitor.svg");
    if (this.error && space && !space.machine) return b.child(txt("⚠",t.blocked)).tooltip(this.error);
    if (!wide || !data) return b;
    const c=counts(data,this.ignored());
    const partial=data.warnings.length || data.reports.length || data.notes.length;
    return b.child(txt(memory(c.rss),t.accent,11.6))
      .when(!!partial,e=>e.child(txt("·",t.blocked)))
      .when(c.failures>0,e=>e.child(txt("× "+c.failures,t.ansi1)))
      .when(c.conflicts>0,e=>e.child(txt("⚠ "+c.conflicts,t.blocked)))
      .tooltip("工作区进程 RSS · 运行中测试失败 "+c.failures+" · 同文件写入 "+c.conflicts+(partial?" · 仅部分数据可用":""));
  }

  dismiss() {
    run("layout.hide",{id:"panel"});
    const pane=focused()?.pane;
    if (pane) run("pane.focus",{pane});
  }

  jump(address) {
    const space=spaces().find(s=>s.active && s.id===this.id);
    const to=members(space).find(s=>s.address===address);
    if (!to) {this.error="原终端已关闭，请刷新。"; this.data=null;return;}
    run("layout.hide",{id:"panel"});
    if (to.pane) run("pane.focus",{pane:to.pane});
    else run("terminal.peek",{terminal:address});
  }

  select(view,cx) {
    this.view=view;this.job=null;this.index=0;this.source=false;this.due=0;
    this.data=null;this.error=null;this.load(cx,true);
  }

  fold(key, text, value, t, content, expanded=false, share=null) {
    const open=this.folded.has(key)!==expanded;
    const row=flex().id("fold-"+key).h(26).rounded(4).cursor_pointer().hover(e=>e.bg(t.hover))
      .accessibility_label(text).on_click((_e,cx)=>{
        if (this.folded.has(key)) this.folded.delete(key); else this.folded.add(key);
        cx.notify();
      }).child(glyph(open?"chevron-down":"chevron-right")).child(line(text,t.foreground))
      .when(share!==null,e=>e.child(meter([share,1-share],[t.accent,t.border],t).w(64).flex_none()
        .tooltip("占工作区 RSS 的 "+(share*100).toFixed(1)+"%")))
      .child(txt(value,t.muted).flex_none().when(share!==null,e=>e.w(58).text_right()));
    return v_flex().flex_none().gap(3).child(row).when(open,e=>e.child(content()));
  }

  resources(t,d) {
    const body=v_flex().flex_none();
    const total=sum(d.sessions,"rss");
    const processes=d.sessions.flatMap(s=>s.processes);
    const summary=section(t).gap(7)
      .child(flex().child(dot(t.ansi6)).child(fill(title("工作区内存",t))).child(detail(d.sessions.length+" 个终端   "+processes.length+" 个进程",t)));
    const current=flex().child(txt(memory(total),t.foreground,26).font_semibold()).child(detail("RSS",t));
    const points=this.history, peak=Math.max(0,...points.map(p=>p.rss));
    if (points.length>1) current.child(div().flex_1()).child(detail("峰值 "+memory(peak),t));
    summary.child(current);
    if (points.length>1) {
      const first=points[0].at, last=points[points.length-1].at;
      const chart=v_flex().relative().h(62).flex_none().justify_between().accessibility_label("工作区 RSS 趋势，峰值 "+memory(peak));
      for (let i=0;i<3;i++) chart.child(div().h(1).bg(t.border));
      const edge=PathBuilder.stroke(2), area=PathBuilder.fill().move_to("0%",62);
      points.forEach(({at,rss},i)=>{
        const x=(100*(at-first)/(last-first))+"%", y=60-54*rss/Math.max(peak,1);
        if (i) edge.line_to(x,y); else edge.move_to(x,y);
        area.line_to(x,y);
      });
      chart.child(paint(area.line_to("100%",62).close(),Background.solid(t.ansi6).opacity(.12)))
        .child(paint(edge,t.ansi6));
      summary.child(chart).child(flex().justify_between().child(detail(time(first/1000),t)).child(detail(time(last/1000),t)));
    }
    const maven=sum(processes.filter(p=>p.name==="Maven"),"rss");
    const jvm=sum(processes.filter(p=>p.name==="ForkedBooter"),"rss");
    if (maven || jvm) {
      const parts=[maven,jvm,total-maven-jvm], colors=[t.accent,t.ansi5,t.dim];
      summary.child(meter(parts,colors,t).flex_none());
      parts.forEach((value,i)=>{
        if (value) summary.child(flex().child(dot(colors[i])).child(line(["Maven","测试 JVM","其他"][i],t.muted))
          .child(txt(memory(value),t.foreground)));
      });
    }
    body.child(summary);
    const sessions=section(t).gap(6).child(flex().child(fill(title("终端占用",t))).child(detail("按内存排序",t)));
    for (const [i,s] of [...d.sessions].sort((a,b)=>b.rss-a.rss).entries()) {
      const list=new Map();
      for (const p of s.processes) {
        if (!list.has(p.name)) list.set(p.name,[]);
        list.get(p.name).push(p);
      }
      sessions.child(this.fold(s.address,label(s)+" · "+s.address,memory(s.rss),t,()=>{
        const rows=v_flex().pl(10).flex_none().gap(4);
        for (const [k,ps] of [...list].sort((a,b)=>sum(b[1],"rss")-sum(a[1],"rss"))) {
          rows.child(this.fold(s.address+"-"+k,k+" × "+ps.length,memory(sum(ps,"rss")),t,()=>{
            const items=v_flex().flex_none().pl(9).gap(4);
            if (k==="ForkedBooter") items.child(detail("Maven Surefire / Failsafe 的测试 JVM",t));
            const record=(name,pid,cpu,rss)=>flex().child(line(name,t.muted)).child(txt(pid,t.muted,11).w(52))
              .child(txt(cpu,t.foreground,11).w(55)).child(txt(rss,t.foreground,11).w(65));
            items.child(record("目录","PID","CPU","RSS"));
            for (const p of ps.slice(0,100)) items.child(record(p.folder||"—",p.pid,p.cpu+"%",memory(p.rss)));
            if (ps.length>100) items.child(detail("仅展开前 100 个，合计含全部进程。",t));
            return items;
          }, k==="ForkedBooter"));
        }
        return rows.child(flex().child(detail("CPU "+s.cpu+"%",t)).child(div().flex_1())
          .child(command("focus-"+s.address,"定位 "+label(s)+" ↗",t,()=>this.jump(s.address))));
      },i===0,total?s.rss/total:0));
    }
    body.child(sessions);
    const count=d.jobs.filter(j=>j.running).length;
    body.child(section(t).child(flex().child(line("Herdr Core 主进程",t.foreground)).child(txt(d.core==null?"未取得":memory(d.core),t.foreground)))
      .child(detail("主进程单列。RSS 包含共享页，合计为估算值。",t))
      .child(flex().child(command("see-tests",count?"查看 "+count+" 组构建 →":"查看测试 →",t,cx=>this.select("tests",cx)))));
    return body;
  }


  tests(t,d) {
    const body=v_flex().flex_none(), running=d.jobs.filter(j=>j.running), recent=d.jobs.filter(j=>!j.running);
    const jobs=running.length?running:recent, good=sum(jobs,"passed"), bad=sum(jobs,"failed"), skipped=sum(jobs,"skipped");
    const total=good+bad+skipped, colors=[t.ansi2,t.ansi1,t.dim];
    if (!d.jobs.length) return emptyView("file-text","暂无测试报告",
      "这里显示近 30 分钟内 Maven Surefire、Failsafe 和 Gradle test 生成的 JUnit XML 报告。",t);
    const header=section(t).child(title(running.length?"构建中 · "+running.length+" 组":"近期测试报告",t));
    if (total) {
      const ring=v_flex().relative().size(86).flex_none().items_center().justify_center()
        .accessibility_label("已报告 "+total+" 个用例");
      const legend=v_flex().min_w(0).flex_1().gap(8);
      let start=-Math.PI/2;
      [good,bad,skipped].forEach((value,i)=>{
        const text=["通过","失败","跳过"][i];
        const share=value/total;
        const percent=share>0 && share<.01?"<1%":share<1 && share>.99?">99%":Math.round(share*100)+"%";
        legend.child(flex().child(dot(colors[i])).child(line(text,t.muted))
          .child(txt(value,t.foreground,13).font_semibold()).child(txt(percent,t.muted,11.5).w(38).text_right()));
        if (!value) return;
        const arc=PathBuilder.stroke(8), steps=Math.ceil(share*80);
        for (let k=0;k<=steps;k++) {
          const a=start+2*Math.PI*share*k/steps;
          const x=43+37*Math.cos(a), y=43+37*Math.sin(a);
          if (k) arc.line_to(x,y); else arc.move_to(x,y);
        }
        ring.child(paint(arc,colors[i]));
        start+=2*Math.PI*share;
      });
      ring.child(txt(total,t.foreground,total>9999?12:18).font_semibold()).child(detail("用例",t));
      header.child(flex().gap(18).child(ring).child(legend));
    }
    body.child(header.child(detail(running.length?"仅统计本轮构建已写出的报告。":"近 30 分钟的报告，未关联运行中的会话。",t)));
    const picked=d.jobs.find(j=>j.id===this.job) || jobs.find(j=>j.failed) || jobs[0];
    for (const group of [running,recent]) {
      if (!group.length) continue;
      const list=section(t).child(flex().child(fill(title(group===running?"测试分组":"近期报告",t))).child(detail("通过 / 失败",t)));
      for (const j of group) {
        const idx=d.jobs.indexOf(j);
        list.child(v_flex().id("job-"+idx).flex_none().gap(5).p(7).rounded(6).cursor_pointer().accessibility_label(j.name)
          .when(j===picked,e=>e.bg(t.selected)).hover(e=>e.bg(t.hover))
          .on_click((_e,cx)=>{this.job=j.id;this.index=0;this.source=false;cx.notify();})
          .child(flex().child(line(j.name,t.foreground))
          .child(detail(j.running?Math.max(0,Math.floor((Date.now()/1000-j.start)/60))+"m · "+(j.address||"并行"):time(j.updated),t))
          .child(txt(j.passed+" / "+j.failed,j.failed?t.ansi1:t.muted).min_w(56).text_right()))
          .child(meter([j.passed,j.failed,j.skipped],colors,t).h(4).flex_none()));
      }
      body.child(list);
    }
    const detailBox=section(t), errors=picked.errors, idx=(this.index||0)%Math.max(1,errors.length), err=errors[idx];
    const head=flex().child(fill(title(picked.name,t)));
    if (errors.length>1) head.child(command("next","下一条 "+(idx+1)+" / "+errors.length+" ›",t,()=>{
      this.index=(idx+1)%errors.length;this.source=false;
    }));
    detailBox.child(head);
    if (err) {
      detailBox.child(lineText(err.name,t.ansi1));
      if (err.file) detailBox.child(lineText(err.file+" · 第 "+err.line+" 行",t.muted));
      detailBox.child(v_flex().p(8).rounded(5).flex_none().bg(t.chrome).child(lineText(err.message,t.foreground)));
      if (picked.failed>errors.length) detailBox.child(detail("仅展示前 "+errors.length+" 条失败。",t));
      if (this.source && err.source) detailBox.child(codeLines(err.source.map(([n,s])=>[n+"  "+s,n===err.line?t.ansi1:t.foreground]),t));
    } else {
      detailBox.child(detail(picked.updated?"已报告的用例没有失败。":"等待构建写出测试报告。",t));
    }
    const actions=flex();
    if (picked.address) actions.child(command("locate","定位会话 ↗",t,()=>this.jump(picked.address),true));
    if (err?.source) actions.child(command("source",this.source?"收起源码":"查看源码",t,()=>{this.source=!this.source;}));
    if (picked.address || err?.source) detailBox.child(actions);
    return body.child(detailBox);
  }

  conflicts(t,d) {
    const list=v_flex().flex_none();
    const ignored=this.ignored(), shown=d.conflicts.filter(c=>!ignored.includes(c.key));
    if (!shown.length) list.child(emptyView("git-compare",d.conflicts.length?"已忽略本次提醒":"暂无同文件写入提醒",
      "检查最近 15 分钟内的成功写入。两个会话在 2 分钟内写入同一工作树的同一文件时提醒。",t));
    if (shown.length<d.conflicts.length) list.child(section(t).child(flex().child(command("restore","恢复忽略的提醒",t,()=>{
      setShared(this.ns+".monitor.ignored",ignored.filter(k=>!d.conflicts.some(c=>c.key===k)));
    }))));
    for (const c of shown) {
      const key=c.key, card=section(t);
      const delta=Math.round(c.events[c.events.length-1].time-c.events[0].time);
      card.child(flex().child(glyph("file-text")).child(fill(title(c.file.split("/").pop(),t)).tooltip(c.file))
        .child(detail("相隔 "+delta+" 秒",t))).child(lineText(c.root+" / "+c.file,t.muted));
      const timeline=v_flex().flex_none().relative();
      timeline.child(div().absolute().top(15).bottom(15).left(5).w(1).bg(t.dim));
      for (const [i,e] of c.events.entries()) {
        const color=e.provider==="claude"?t.blocked:t.accent;
        const marker=div().size(11).flex_none().rounded(6).bg(color).border(2).border_color(t.background);
        timeline.child(flex().h(30).child(marker).child(line(label(e)+" · "+e.session,t.foreground))
          .child(detail(time(e.time),t))
          .child(command("jump-"+key+i,"定位 ↗",t,()=>this.jump(e.address))));
      }
      card.child(timeline);
      if (c.diff.length) card.child(this.fold(key,"工作文件与 HEAD","最多 25 行",t,()=>{
        const lines=c.diff.map(s=>[s,s.startsWith("+")?t.ansi2:s.startsWith("-")?t.ansi1:t.muted]);
        return codeLines(lines,t);
      },true));
      else card.child(detail("当前未取得可预览的文本差异。",t));
      card.child(detail("同文件写入不代表已发生覆盖。",t))
        .child(flex().child(command("to-tests-"+key,"查看测试 →",t,cx=>this.select("tests",cx)))
          .child(div().flex_1()).child(command("ignore-"+key,"忽略本次",t,()=>{
            setShared(this.ns+".monitor.ignored",[...this.ignored(),key].slice(-64));
          })));
      list.child(card);
    }
    return list;
  }

  render(cx) {
    const t=theme(), space=spaces().find(s=>s.active);
    const ask=shared(this.ns+".monitor.focus");
    if (ask!==this.asked) {
      this.asked=ask;
      // Herdr permits focus changes only outside render and layout.
      if (Date.now()-ask<2000) cx.timer.after(0,()=>{
        if (!this.closed && this.asked===ask && Date.now()-ask<2000 && window()?.active && this.shown()) this.keys.focus();
      });
    }
    this.sync(space,cx);
    const data=this.data, count=data && counts(data,this.ignored());
    const box=v_flex().id("monitor-root").size_full().min_h(0).overflow_hidden().bg(t.background)
      .text_color(t.foreground).text_size(12.5).track_focus(this.keys)
      .on_mouse_down("left",()=>this.keys.focus()).on_key_down((e,cx)=>{
        if (e.keystroke==="escape") { cx.stop_propagation();this.dismiss(); }
        if (["left","right"].includes(e.keystroke)) {
          cx.stop_propagation();
          this.select(views[(views.indexOf(this.view)+(e.keystroke==="right"?1:2))%3],cx);cx.notify();
        }
      });
    box.child(flex().h(38).px(10).border_b(1).border_color(t.border).child(glyph("monitor"))
      .child(title("Monitor",t)).child(line(space?.name||"",t.muted))
      .child(command("refresh",this.loading?"…":"刷新",t,cx=>this.load(cx,true)))
      .child(command("close","关闭",t,()=>this.dismiss())));
    box.child(flex().h(34).px(8).border_b(1).border_color(t.border).gap(3)
      .children(views.map((key,i)=>{
        const n=i===1?count?.failures:i===2?count?.conflicts:0;
        const active=this.view===key;
        const tab=flex().id("mon-"+key).flex_1().h_full().justify_center().gap(3).text_size(12).cursor_pointer()
          .accessibility_label(names[i]).text_color(active?t.foreground:t.muted).border_b(2)
          .border_color(active?t.accent:"#00000000").hover(e=>e.bg(t.hover))
          .on_click((_e,cx)=>{this.select(key,cx);cx.notify();}).child(names[i]);
        if (n) tab.child(txt(String(n),i===1?t.ansi1:t.blocked,11));
        return tab;
      })));
    const scroll=v_flex().id("monitor-"+this.view).flex_1().min_h(0).overflow_y_scrollbar();
    const message=!space?"先打开工作区。":space.machine?"监控仅适用于本机工作区。":this.error ||
      (this.empty?"当前工作区没有本机终端。":!data?"正在读取本机状态…":null);
    if (message) scroll.child(section(t).child(detail(message,t)));
    else {
      const warnings=[...data.warnings,...(this.view==="tests"?data.reports:this.view==="conflicts"?data.notes:[])];
      if (warnings.length) scroll.child(section(t).child(txt(warnings.join(" · "),t.blocked,11.6)));
      scroll.child(this[this.view](t,data));
    }
    return box.child(scroll);
  }
}

function lineText(text,color) {
  return txt(text,color).flex_none().min_w(0).tooltip(text);
}

function codeLines(lines,t) {
  return v_flex().p(8).gap(4).rounded(5).flex_none().bg(t.chrome)
    .children(lines.map(([s,color])=>lineText(s || " ",color)));
}
