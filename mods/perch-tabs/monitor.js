import { div, svg, image } from "gpui-kit";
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
const provider = s => /claude/i.test(s) ? "claude" : /codex/i.test(s) ? "codex" :
  /^(?:codebuddy(?:[ -]code)?|cbc)(?:\.exe)?$/i.test(s) ? "codebuddy" : "";
const label = s => s.provider === "claude" ? "Claude Code" : s.provider === "codex" ? "Codex" :
  s.provider === "codebuddy" ? "CodeBuddy" : s.name || "Terminal";

const tokens = n => n == null ? "—" : n >= 1e9 ? +(n/1e9).toFixed(1)+"B" :
  n >= 1e6 ? +(n/1e6).toFixed(1)+"M" : n>=1000 ? +(n/1000).toFixed(1)+"k" : String(n);

function mark(s,t) {
  if (s.provider==="codebuddy") return txt("CB",t.accent,10).w(16).flex_none().font_semibold();
  if (s.provider==="codex") return image("icons/codex.svg").size(16).flex_none();
  if (s.provider==="claude") return div().size(16).flex_none().rounded(4).bg("#d97757")
    .flex().items_center().justify_center().child(svg("icons/claude.svg").size(13).text_color("#ffffff"));
  return glyph("terminal").size(16).text_color(t.muted);
}

function metric(caption,value,t,color=t.foreground) {
  return v_flex().flex_1().min_w(0).gap(3).child(detail(caption,t))
    .child(txt(value,color,16).font_semibold().truncate().tooltip(String(value)));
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
      this.job=null;this.terminal=null;this.index=0;this.source=false;this.folded.clear();this.due=0;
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

  fold(key, text, value, t, content, expanded=false) {
    const open=this.folded.has(key)!==expanded;
    const row=flex().id("fold-"+key).h(26).rounded(4).cursor_pointer().hover(e=>e.bg(t.hover))
      .accessibility_label(text).on_click((_e,cx)=>{
        if (this.folded.has(key)) this.folded.delete(key); else this.folded.add(key);
        cx.notify();
      }).child(glyph(open?"chevron-down":"chevron-right")).child(line(text,t.foreground))
      .child(txt(value,t.muted).flex_none());
    return v_flex().flex_none().gap(3).child(row).when(open,e=>e.child(content()));
  }

  resources(t,d) {
    const body=v_flex().flex_none();
    const total=sum(d.sessions,"rss");
    const processes=d.sessions.flatMap(s=>s.processes);
    const points=this.history, peak=Math.max(0,...points.map(p=>p.rss));
    const summary=section(t).gap(6);
    const head=flex().child(fill(title("工作区内存",t))).child(detail(d.sessions.length+" 个终端 · "+processes.length+" 个进程",t));
    const current=flex().child(txt(memory(total),t.foreground,21).font_semibold().tooltip("进程 RSS 合计，包含共享页"))
      .child(div().flex_1());
    if (points.length>1) {
      const delta=total-points[points.length-2].rss;
      const change=Math.abs(delta)<524288?"持平":(delta<0?"−":"+")+memory(Math.abs(delta));
      current.child(line("较上次 "+change,t.muted).text_right().text_size(11.5)).child(detail("峰值 "+memory(peak),t)
        .tooltip("最近 "+points.length+" 次完整采样 · "+time(points[0].at/1000)+" 至 "+time(points[points.length-1].at/1000)));
    }
    summary.child(head).child(current);
    const maven=sum(processes.filter(p=>p.name==="Maven"),"rss");
    const jvm=sum(processes.filter(p=>p.name==="ForkedBooter"),"rss");
    if (maven||jvm) summary.child(flex().child(line("Maven "+memory(maven)+"   ·   测试 JVM "+memory(jvm),t.muted)));
    body.child(summary);
    const list=section(t).gap(3);
    const order=[...d.sessions].sort((a,b)=>b.rss-a.rss);
    const s=order.find(row=>row.address===this.terminal) || order[0];
    const columns=(name,token,rss,selected=false)=>flex().h(31).px(7).rounded(5)
      .when(selected,e=>e.bg(t.selected)).child(name)
      .child(token.w(58).flex_none().text_right()).child(rss.w(64).flex_none().text_right());
    list.child(columns(line("终端",t.muted),detail("Tokens",t),detail("内存 ↓",t)).h(22));
    for (const item of order) {
      const u=item.usage, active=item===s, name=item.provider==="claude"?"Claude":label(item);
      const text=u?tokens(u.total)+(u.partial||u.stale?"*":""):"—";
      const identity=flex().flex_1().gap(5).child(mark(item,t)).child(line(name+" · "+item.address,t.foreground));
      list.child(columns(identity,txt(text,u?t.foreground:t.muted).tooltip(u?(u.partial?"日志片段 · ":u.stale?"上次有效 · ":"")+u.total+" tokens":"暂无用量数据"),
        txt(memory(item.rss),t.foreground).tooltip("占工作区 RSS 的 "+(total?100*item.rss/total:0).toFixed(1)+"%"),active)
        .id("mon-terminal-"+item.address).accessibility_label(name+" "+item.address+" · "+text+" tokens · "+memory(item.rss))
        .cursor_pointer().hover(e=>e.bg(t.hover)).on_click((_e,cx)=>{this.terminal=item.address;cx.notify();}));
    }
    if (order.some(row=>row.usage?.partial||row.usage?.stale)) list.child(detail("* 片段或上次有效记录，选中查看",t).pl(7));
    body.child(list);
    if (s) {
      const stats=section(t).gap(8).child(flex().child(mark(s,t)).child(fill(title(label(s)+" · "+s.address,t)))
        .child(command("focus-"+s.address,"定位 ↗",t,()=>this.jump(s.address))));
      const u=s.usage;
      if (u) {
        stats.child(flex().p(9).rounded(6).bg(t.chrome)
          .child(metric("输入",tokens(u.input),t).tooltip(u.input+" tokens，已含缓存"))
          .child(metric("其中缓存",tokens(u.cached),t).tooltip(u.cached==null?"未报告":u.cached+" tokens，已计入输入"))
          .child(metric("输出",tokens(u.output),t).tooltip(u.output+" tokens")));
        stats.child(flex().child(detail(u.partial?"片段":u.stale?"上次有效":"会话累计",t)).child(detail("· "+time(u.at),t))
          .child(div().flex_1()).child(txt(tokens(u.total)+" tokens",t.foreground,12).tooltip(u.total+" tokens")));
      } else if (s.provider) stats.child(detail("暂无可核对的用量",t));
      stats.child(flex().pt(4).child(line("进程",t.muted)).child(detail("CPU "+s.cpu+"%",t)));
      const groups=new Map();
      for (const p of s.processes) {
        if (!groups.has(p.name)) groups.set(p.name,[]);
        groups.get(p.name).push(p);
      }
      for (const [k,ps] of [...groups].sort((a,b)=>sum(b[1],"rss")-sum(a[1],"rss"))) {
        stats.child(this.fold(s.address+"-"+k,k+" × "+ps.length,memory(sum(ps,"rss")),t,()=>{
          const items=v_flex().flex_none().pl(7).gap(4);
          if (k==="ForkedBooter") items.child(detail("Maven Surefire / Failsafe 的测试 JVM",t));
          const record=(name,pid,cpu,rss)=>flex().child(line(name,t.muted)).child(txt(pid,t.muted,11).w(48).text_right())
            .child(txt(cpu,t.foreground,11).w(49).text_right()).child(txt(rss,t.foreground,11).w(56).text_right());
          items.child(record("目录","PID","CPU","RSS"));
          for (const p of ps.slice(0,100)) items.child(record(p.folder||"—",p.pid,p.cpu+"%",memory(p.rss)));
          if (ps.length>100) items.child(detail("仅展开前 100 个，合计含全部进程。",t));
          return items;
        }, k==="ForkedBooter"));
      }
      body.child(stats);
    }
    const count=d.jobs.filter(j=>j.running).length;
    body.child(section(t).child(flex().child(line("Herdr Core 主进程",t.foreground)).child(txt(d.core==null?"未取得":memory(d.core),t.foreground)))
      .child(detail("主进程单列。RSS 包含共享页，合计为估算值。",t))
      .child(flex().child(command("see-tests",count?"查看 "+count+" 组构建 →":"查看测试 →",t,cx=>this.select("tests",cx)))));
    return body;
  }


  tests(t,d) {
    const body=v_flex().flex_none(), running=d.jobs.filter(j=>j.running), recent=d.jobs.filter(j=>!j.running);
    const jobs=running.length?running:recent, good=sum(jobs,"passed"), bad=sum(jobs,"failed"), skipped=sum(jobs,"skipped");
    const total=good+bad+skipped;
    if (!d.jobs.length) return emptyView("file-text","暂无测试报告",
      "这里显示近 30 分钟内 Maven Surefire、Failsafe 和 Gradle test 生成的 JUnit XML 报告。",t);
    const header=section(t).child(flex().child(fill(title(running.length?"构建中 · "+running.length+" 组":"近期测试报告",t)))
      .child(detail("已报告",t)).child(txt(total,t.muted)).child(detail("项",t)));
    if (total) {
      const totals=flex();
      for (const [caption,n,color] of [["失败",bad,t.ansi1],["通过",good,t.ansi2],["跳过",skipped,t.muted]]) {
        const p=100*n/total;
        const pct=p>0&&p<1?"<1%":p>99&&p<100?">99%":Math.round(p)+"%";
        totals.child(metric(caption,n,t,n?color:t.muted).child(detail(pct,t)));
      }
      header.child(totals);
    }
    body.child(header.child(detail(running.length?"仅统计本轮构建已写出的报告。":"近 30 分钟的报告，未关联运行中的会话。",t)));
    const picked=d.jobs.find(j=>j.id===this.job) || jobs.find(j=>j.failed) || jobs[0];
    const detailBox=section(t), errors=picked.errors, idx=(this.index||0)%Math.max(1,errors.length), err=errors[idx];
    const head=flex().child(fill(title(picked.name,t))).child(detail(picked.running?"本轮":"近期",t));
    if (errors.length>1) head.child(command("next","下一条 "+(idx+1)+" / "+errors.length+" ›",t,()=>{
      this.index=(idx+1)%errors.length;this.source=false;
    }));
    detailBox.child(head);
    if (err) {
      detailBox.child(lineText(err.name,t.ansi1).font_semibold());
      if (err.file) detailBox.child(lineText(err.file+" · 第 "+err.line+" 行",t.muted));
      detailBox.child(v_flex().p(8).rounded(5).flex_none().bg(t.chrome).child(lineText(err.message,t.foreground)));
      if (picked.failed>errors.length) detailBox.child(detail("仅展示前 "+errors.length+" 条失败。",t));
      if (this.source && err.source) detailBox.child(codeLines(err.source.map(([n,s])=>[n+"  "+s,n===err.line?t.ansi1:t.foreground]),t));
    } else {
      detailBox.child(detail(picked.failed?"报告未提供失败详情。":picked.updated?"已报告的用例没有失败。":"等待构建写出测试报告。",t));
    }
    const actions=flex();
    if (picked.address) actions.child(command("locate","定位会话 ↗",t,()=>this.jump(picked.address),true));
    if (err?.source) actions.child(command("source",this.source?"收起源码":"查看源码",t,()=>{this.source=!this.source;}));
    if (picked.address || err?.source) detailBox.child(actions);
    body.child(detailBox);
    for (const group of [running,recent]) {
      if (!group.length) continue;
      const list=section(t).gap(4).child(flex().child(fill(title(group===running?"测试分组":"近期报告",t))).child(detail("通过 / 失败 / 跳过",t)));
      for (const j of group) {
        const idx=d.jobs.indexOf(j);
        list.child(flex().id("job-"+idx).h(32).px(7).rounded(5).cursor_pointer().accessibility_label(j.name)
          .when(j===picked,e=>e.bg(t.selected)).hover(e=>e.bg(t.hover))
          .on_click((_e,cx)=>{this.job=j.id;this.index=0;this.source=false;cx.notify();})
          .child(line(j.name,t.foreground))
          .child(detail(j.running?Math.max(0,Math.floor((Date.now()/1000-j.start)/60))+"m · "+(j.address||"并行"):time(j.updated),t))
          .child(txt(j.passed+" / "+j.failed+" / "+j.skipped,j.failed?t.ansi1:t.muted).min_w(75).text_right()));
      }
      body.child(list);
    }
    return body;
  }

  conflicts(t,d) {
    const list=v_flex().flex_none();
    const ignored=this.ignored(), shown=d.conflicts.filter(c=>!ignored.includes(c.key));
    if (!shown.length) list.child(emptyView("git-compare",d.conflicts.length?"已忽略本次提醒":"暂无同文件写入提醒",
      "检查最近 15 分钟内的成功写入。两个会话在 2 分钟内写入同一工作树的同一文件时提醒。",t));
    if (shown.length<d.conflicts.length) list.child(section(t).child(flex().child(command("restore","恢复忽略的提醒",t,()=>{
      setShared(this.ns+".monitor.ignored",ignored.filter(k=>!d.conflicts.some(c=>c.key===k)));
    }))));
    if (shown.length) list.child(section(t).child(title(shown.length+" 个文件被多个会话写入",t))
      .child(txt("2 分钟内先后写入同一文件，未必发生了覆盖。",t.muted,11.8)));
    for (const [index,c] of shown.entries()) {
      const key=c.key, card=section(t).gap(7);
      const delta=Math.round(c.events[c.events.length-1].time-c.events[0].time);
      card.child(flex().child(glyph("file-text")).child(fill(title(c.file.split("/").pop(),t)).tooltip(c.file))
        .child(txt("相隔 "+delta+" 秒",t.blocked,11.8))).child(lineText(c.root+" / "+c.file,t.muted));
      const writers=v_flex().flex_none().gap(2).p(6).rounded(6).bg(t.chrome);
      for (const [i,e] of c.events.entries()) {
        writers.child(flex().h(25).child(mark(e,t)).child(line(label(e)+" · "+e.session,t.foreground))
          .child(detail(time(e.time),t))
          .child(command("jump-"+key+i,"定位 ↗",t,()=>this.jump(e.address))));
      }
      card.child(writers);
      if (c.diff.length) card.child(this.fold(key,"工作文件与 HEAD","最多 25 行",t,()=>{
        const lines=c.diff.map(s=>[s,s.startsWith("+")?t.ansi2:s.startsWith("-")?t.ansi1:t.muted]);
        return codeLines(lines,t);
      },index===0));
      else card.child(detail("当前未取得可预览的文本差异。",t));
      card.child(flex().child(command("to-tests-"+key,"查看测试 →",t,cx=>this.select("tests",cx)))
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
