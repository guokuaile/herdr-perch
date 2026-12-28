import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { appHome, home, exec, readTextFile, writeTextFile, props, closeOverlay, run, spaces, window, settings, theme, layoutOptions, notify, shared, setShared } from "herdr";

import { claudeArgs, codexArgs, deskImage, guestHome, pythonLauncher, runPython, localPath, nativeWindows } from "./launch.js";
import { pose } from "./model.js";
const light={
  canvas:"#fcfcfc", paper:"#ffffff", rail:"#f5f5f7", field:"#ffffff",
  ink:"#21242b", dim:"#565d69", line:"#dedfdd", hover:"#ebedea",
  track:"#dedfe2", selected:"#dfebfb", accent:"#285fb0", active:"#245aba",
  activeHover:"#1d4e9f", onActive:"#ffffff", mutedBlue:"#e6eefb",
  working:"#265fac", blocked:"#974807", warning:"#fff0d6", done:"#226f52", idle:"#595f6b",
  claude:"#b4592b",codex:"#315fb0"
};
const dark={
  canvas:"#101013", paper:"#141418", rail:"#17171b", field:"#232329",
  ink:"#f1f1f4", dim:"#abaeb9", line:"#303137", hover:"#292a30",
  track:"#373842", selected:"#2b303e", accent:"#aac7fa", active:"#adc9f6",
  activeHover:"#c3dbff", onActive:"#122139", mutedBlue:"#28364c",
  working:"#a9cbff", blocked:"#ffc078", warning:"#443222", done:"#83d6ac", idle:"#abadb8",
  claude:"#e89e72",codex:"#95baff"
};
let c=dark;
const states={working:"工作中",blocked:"等你处理",done:"已完成",idle:"空闲"};
const source = a => a.remote?"":/claude/i.test(a.app||a.program?.key)?"claude":/codex/i.test(a.app||a.program?.key)?"codex":"";
const appName = k => k==="claude"?"Claude":k==="codex"?"Codex":"Shell";
const titleOf = a => a.pane_name || a.title || a.program?.name || a.address;
const text = (s,size=14,color=c.ink) => div().text_size(size).text_color(color).child(String(s??""));
const fill = () => div().flex_1().min_w(0);
const row = (gap=8) => h_flex().items_center().gap(gap).min_w(0);
const dot = color => div().size(6).flex_none().rounded(5).bg(color);
const section = () => v_flex().min_w(0).min_h(0).overflow_hidden();
const glyph = (name,size=15,color=c.dim) => svg("mods/workspace-chrome/"+name+".svg").size(size).flex_none().text_color(color);
const heading = (icon,label) => row(8).flex_none().child(glyph(icon)).child(text(label,13).font_semibold());
const scroll = id => v_flex().id(id).min_h(0).flex_1().overflow_y_scrollbar();
const press = (id,label,action) => row(5).id(id).cursor_pointer().accessibility_label(label).on_mouse_down("left",(_e,cx)=>cx.stop_propagation()).on_click(action);
const chip = (id,label,action,on=false) => press(id,label,action).justify_center().px(12).h(29).flex_none().rounded(6)
  .text_size(13).font_medium().bg(on?c.active:c.field).text_color(on?c.onActive:c.ink)
  .border(1).border_color(on?c.active:c.line)
  .hover(s=>s.bg(on?c.activeHover:c.hover)).child(label);
const tab = (id,label,action,on) => press(id,label,action).justify_center().h(30).flex_1()
  .text_color(on?c.ink:c.dim).text_size(12.5).font_medium().border_b(2).border_color(on?c.accent:"#00000000")
  .hover(s=>s.text_color(c.ink)).child(label);
const field = input => Input.new(input).min_w(0).bg(c.field).border(1).border_color(c.line)
  .px(11).rounded(8).text_size(12.5).text_color(c.ink);
const hot = d => d?.window>0 && d.context/d.window>=.8;
const pad = n => String(n).padStart(2,"0");
function when(ms,day=false) {
  if (!ms) return "—";
  const d=new Date(ms);
  return (day?pad(d.getMonth()+1)+"/"+pad(d.getDate())+"  ":"")+pad(d.getHours())+":"+pad(d.getMinutes());
}
export function age(ms) {
  if (!ms) return "";
  const m = Math.max(0,Math.floor((Date.now()-ms)/60000));
  return m<1?"刚刚":m<60?m+" 分钟":Math.floor(m/60)+"h "+(m%60)+"m";
}
const qty = n => !Number.isFinite(n)?"—":n>=1e6?(n/1e6).toFixed(2)+"M":n>=1000?(n/1000).toFixed(1)+"k":String(n);
// 时间线先要最近 30 轮，列表先要 48 个会话；点「更早」各多要一页，读多深由 desk.py 决定。
const TURNS=30, PAGE=48;
// 长文先显示开头：超过这些字数或行数就折叠，点一下展开。
const FOLD={ask:[220,4],reply:[420,8]};
const words = (id,s,size,color) => div().id(id).text_size(size).text_color(color).child(String(s??""));
// 回复里的加粗和标题记号不显示。代码原样保留：行内和围栏里的不动，夹在字母、斜杠或星号之间的 ** 也不动。
const plainer = s => s.split(/(```[\s\S]*?```|`[^`\n]*`)/).map((part,i)=>i%2?part
  :part.replace(/(^|[^\w/*])\*\*(\S|\S.*?\S)\*\*(?![\w/*])/gm,"$1$2").replace(/^#{2,6}\s+/gm,"")).join("");
async function sessionSnapshot(req) {
  const out=await runPython("desk.py",req);
  if (out.code!==0) throw new Error("local reader exit "+out.code);
  return JSON.parse(out.stdout);
}
// 长于 erase.py 里两条 Codex 命令的期限之和（120 + 30 秒）。
const ERASE_TIMEOUT=200000;
const REFUSED={live:"会话还开着，先退出再删","no-codex":"没有找到带 delete 的 Codex 命令",
  invalid:"这个会话的记录位置不对，没有删除",outside:"这个会话的记录位置不对，没有删除"};
const PROMPTS={"not-regular":"历史文件不是普通文件",busy:"别的删除正在进行",changing:"历史文件一直在变",error:"写入失败"};
async function eraseSession(provider,id) {
  const run=await runPython("erase.py",JSON.stringify({provider,id}),ERASE_TIMEOUT);
  // 脚本自己的失败写在应答里，退出码总是 0。非 0 就是没跑起来，原因在标准错误的最后一行。
  if(run.code!==0)throw new Error(run.stderr?.trim().split("\n").pop()||"erase.py exit "+run.code);
  const out=JSON.parse(run.stdout);
  // 形状不对的应答不能当成删掉了，按没有运行成功处理。
  if(typeof out?.ok!=="boolean"||!Array.isArray(out.failed)||!Array.isArray(out.children)
      ||(out.refused?!REFUSED[out.refused]:!out.ok&&!out.failed.length))throw new Error("unexpected erase response");
  return out;
}
// 给用户复制到终端里的命令：先逐条清子 agent，最后再运行一次 erase.py。
async function eraseCommand(provider,id,children=[]) {
  const native=nativeWindows(),wsl=window()?.platform==="windows"&&!native;
  // WSL 起不来时也要给出命令，按默认的盘符挂载点推算。
  const base=await guestHome().catch(()=>appHome().replace(/\\/g,"/").replace(/^([a-z]):/i,(_,d)=>"/mnt/"+d.toLowerCase()));
  const script=base+"/mods/perch/erase.py";
  // 子会话号可能取自文件名，不是会话号的不拼进命令。
  const ids=children.filter(child=>/^[a-f0-9-]{36}$/i.test(child));
  const lines=native?ids.map(child=>"codex delete --force "+child)
    :ids.map(child=>'CODEX_HOME="'+(wsl?"$HOME":home())+'/.codex" codex delete --force '+child);
  if(native&&ids.length)lines.unshift("set CODEX_HOME="+home().replace(/\//g,"\\")+"\\.codex");
  const known=pythonLauncher();
  // 一次都没跑通过就不知道哪个启动器可用。两种都给，重复执行是安全的。
  const bins=!native?["python3"]:known?[known]:["py -3","python"];
  for(const bin of bins)lines.push(bin+' "'+(native?script.replace(/\//g,"\\"):script)+'" '+provider+" "+id);
  const where=(wsl?"在发行版的终端里执行":native&&ids.length?"在命令提示符（cmd）里依次执行":"在终端里执行")
    +(bins.length>1?"（最后两行是同一条命令的两种写法，能运行一条就行）：":"：");
  return {where,text:lines.join("\n")};
}
function contextLabel(d) {
  if (!d || d.context==null) return "";
  return d.window>0 ? Math.round(100*d.context/d.window)+"%" : qty(d.context)+" tokens";
}
const meter = (value,color) => {
  const track=row(0).w_full().rounded(3).bg(c.track).h(5).overflow_hidden();
  if (value>0) track.child(div().h_full().bg(color).flex_grow(Math.min(100,value)).flex_basis(0));
  if (value<100) track.child(div().h_full().flex_grow(Math.max(0,100-value)).flex_basis(0));
  return track;
};
function sprite(a) {
  if(a.pet)return image("mods/perch/pets/"+a.pet.slug+"/"+pose(a)+".webp").w(30).h(32).flex_none();
  const k=a.provider==="claude"?"claude":a.provider==="codex"?"codex":"shell";
  return image("icons/"+k+".svg").w(24).h(24).flex_none();
}
function enter(a) {
  closeOverlay(props().overlay);
  if (a.pane) run("pane.focus",{pane:a.pane});
  else run("terminal.peek",{terminal:a.address});
}

export class Desk {
  constructor(cx,open) {
    this.open=!!open; this.hash=0; this.data={}; this.recall(); this.state="all";
    this.query=""; this.part="timeline"; this.listing=true;
    this.turns=TURNS; this.count=PAGE; this.unfolded=new Set(); this.pending=null;
    this.search=InputState.new({placeholder:"搜索项目、会话或模型"});
    this.search.on("change",(_e,cx)=>{this.query=this.search.value().trim().toLowerCase().slice(0,80);this.confirm=null;this.count=PAGE;cx.notify();
      const query=this.query;
      this.debounce?.cancel();this.debounce=cx.timer.after(350,cx=>{if(query===this.query && this.open){if(this.page==="history")this.saved=this.current;this.refresh(cx,true);}});});
    this.edit=InputState.new({placeholder:"添加本地待办"});
    this.edit.on("submit",(_e,cx)=>this.add(cx));
    this.drafts=new Map();
    this.local={};
    // Herdr gives each new overlay a fresh localStorage namespace.
    this.taskFile=appHome()+"/data/perch/desk-tasks-v1.json";
    this.loadingTasks=true;
    cx.spawn(async cx=>{
      try {
        this.rawTasks=await readTextFile(this.taskFile);
        const parsed=this.rawTasks==null?{}:JSON.parse(this.rawTasks);
        if(!parsed || typeof parsed!=="object" || Array.isArray(parsed))throw Error("invalid task store");
        for(const [key,value] of Object.entries(parsed)){
          if(!/^[a-f0-9-]{36}$/i.test(key) || !value || typeof value!=="object" || Array.isArray(value)
              || (value.check!=null && (typeof value.check!=="object" || Array.isArray(value.check)))
              || (value.notes!=null && (!Array.isArray(value.notes) || value.notes.some(n=>!n || typeof n.text!=="string" || typeof n.done!=="boolean"))))
            throw Error("invalid task list");
        }
        this.local=parsed;
      } catch(e) {
        this.readOnly="本地待办文件无法读取，已保留原文件，暂时只读。";
      } finally {this.loadingTasks=false;cx.notify();}
    });
    this.rows=[];
    // Wait for the first measured frame before requesting the live terminal list.
    this.ready=false;
    this.poll=cx.timer.every(12000,cx=>{if(window()?.visible) this.refresh(cx);});
  }

  close() {
    this.poll.cancel();
    this.debounce?.cancel();
    this.defer?.cancel();
  }
  refresh(cx,force=false) {
    this.ready=true;
    if (!this.open || (this.busy && !force)) return;
    const mode=this.page;
    const req=JSON.stringify({mode,id:this.saved,previous:this.data.detail?.stamp,
      turns:this.turns,count:this.count,query:mode==="history"?this.query:""});
    const sequence=++this.hash;
    this.busy=true;
    cx.spawn(async cx=>{
      let shallow=false;
      try {
        const parsed=await sessionSnapshot(req);
        if (sequence!==this.hash) return;
        // 读得更深反而读不出这个会话（更早的部分对不上身份等）：和读取失败一样，退回最近一页。
        if(this.turns>TURNS&&parsed.detail?.issue)throw new Error(parsed.detail.issue);
        if(parsed.detail?.unchanged && parsed.detail.stamp===this.data.detail?.stamp)parsed.detail=this.data.detail;
        this.data=parsed;
        this.stamp=Date.now();
        this.error=(parsed.issues||[]).join(" · ");
        // 正在删的那一行先不改选别的：删完由 erase 选它的邻居。
        if(mode==="history" && !this.query && !(this.erasing&&this.saved===this.erasing))this.saved=parsed.detail?.key;
      } catch(e) {
        if (sequence!==this.hash) return;
        // 更早的对话要把整份日志读完。读不出来就退回最近一页，免得之后每次刷新都把它重读一遍。
        shallow=this.turns>TURNS;
        if(shallow){
          this.turns=TURNS;
          notify({title:"更早的对话没有读出来",body:"日志太大或读取超时，已回到最近的对话。",level:"warning"});
        }
        else {this.data={}; this.error="本地会话读取失败，点刷新重试";}
      } finally {
        if (sequence===this.hash){
          // 待确认只认原来的会话号，那一行不在了就作废。
          if(this.confirm&&!this.data.history?.some(r=>this.confirm.endsWith(":"+r.key)))this.confirm=null;
          this.busy=false;this.pending=null;cx.notify();
          if(shallow)this.refresh(cx,true);
        }
      }
    });
  }
  // Each visit is a new overlay: start from the list, and the recent session, that was last shown.
  recall() {
    this.page=shared("perch.desk.page")==="history"?"history":"live";
    const key=shared("perch.desk.saved");
    if(/^[a-f0-9-]{36}$/i.test(key||""))this.saved=key;
  }
  go(open,cx) {
    this.open=open; this.confirm=null;
    this.refresh(cx,true);cx.notify();
  }
  switchPage(page,cx) {
    this.page=page; this.state="all"; this.confirm=null; this.listing=true;
    this.turns=TURNS; this.count=PAGE;
    setShared("perch.desk.page",page);
    this.search.set_value(""); this.query="";
    this.refresh(cx,true);cx.notify();
  }
  now() {return Date.now();}
  // 点两次才执行的按钮：第一次记下「动作:会话号」，按在它以外的任何地方都作废。
  twice(id,action,a,label,sure,act,on) {
    const mark=action+":"+a.key;
    // 同一时间只跑一个删除，正在删的那一行也不能恢复。
    const off=()=>action==="delete"?!!this.erasing:this.erasing===a.key;
    return chip(id,this.confirm===mark?sure:label,(_e,cx)=>{
      if(off())return;
      if(this.confirm!==mark){this.confirm=mark;this.armedAt=this.now();cx.notify();return;}
      // 删除不能撤销：连击的第二下不算确认。
      if(action==="delete"&&this.now()-this.armedAt<600)return;
      act(cx);
    },on).when(this.confirm===mark,el=>el.on_mouse_down_out((_e,cx)=>{
      if(this.confirm===mark){this.confirm=null;cx.notify();}
    })).when(off(),el=>el.disabled(true).opacity(.5));
  }
  erase(a,cx) {
    if(!/^[a-f0-9-]{36}$/i.test(a.key))return;
    const {provider,key}=a;
    this.confirm=null;this.erasing=this.saved=key;
    // 先记下邻居：删除期间列表可能被轮询刷新，那时已经看不出它原来在哪。
    const at=this.shown.indexOf(key),near=[...this.shown.slice(at+1),...this.shown.slice(0,at).reverse()];
    cx.notify();
    cx.spawn(async cx=>{
      let out=null,command=null,error=null;
      try {
        // 没有可用的应答时，下面按没有运行成功提示。
        try {out=await eraseSession(provider,key);error=out.error;} catch(e) {error=e?.message||String(e);}
        if(!out||(!out.refused&&(out.failed.includes("prompts")||out.failed.includes("thread"))))
          command=await eraseCommand(provider,key,out?.children);
      } finally {this.erasing=null;}
      if(out?.ok){
        // 期间用户选了别的会话就不动。筛选也可能改过，优先取现在还看得到的邻居。
        if(this.saved===key)this.saved=near.find(id=>this.shown.includes(id))??this.shown.find(id=>id!==key)??near[0];
        if(this.local[key]&&!this.readOnly&&!this.loadingTasks){delete this.local[key];this.store(cx);}
      }
      // 行不在了以后，这条命令是界面上唯一还带着会话号的地方：只有新命令或同一会话删成功才换掉它。
      if(command)this.command={id:key,text:command.text};
      else if(out.ok&&this.command?.id===key)this.command=null;
      this.refresh(cx,true);cx.notify();
      const reason=error&&"原因："+error,steps=command&&command.where+"\n"+command.text;
      const lines=(...parts)=>parts.filter(Boolean).join("\n")||undefined;
      const body=lines(reason,steps);
      if(!out)notify({title:"删除没有运行成功，会话号 "+key,body,level:"error"});
      else if(out.refused)notify({title:REFUSED[out.refused],level:"warning"});
      else if(out.ok&&!out.failed.length)notify({title:"已删除会话",level:"success"});
      else if(out.ok)notify({title:"会话已删除，输入过的提示词没有清掉："+(PROMPTS[out.prompts]||PROMPTS.error),body,level:"warning"});
      else notify({title:out.children.length?"Codex 没有删干净，还剩 "+out.children.length+" 条子 agent 记录":"没删掉："+out.failed.join("、"),
        body:lines(reason,steps&&"会话号 "+key,steps),level:"error"});
    });
  }
  store(cx) {
    cx.notify();
    if(this.saving)return;
    this.saving=true;
    cx.spawn(async cx=>{
      try {
        for(;;){
          const next=JSON.stringify(this.local);
          if(next===this.rawTasks)break;
          if(next.length>330000)throw Error("task store exceeds safe read size");
          await writeTextFile(this.taskFile,next,this.rawTasks);
          this.rawTasks=next;
        }
      } catch(e) {
        this.readOnly="待办未保存，文件可能已在其他窗口更新。请保留新内容并重新打开会话管理。";
      } finally {this.saving=false;cx.notify();}
    });
  }
  add(cx,value) {
    const label=(value??this.edit.value()).replace(/\s+/g," ").trim().slice(0,260);
    if(!label||!this.key||this.readOnly||this.loadingTasks)return;
    const saved=this.local[this.key]??={};
    saved.notes??=[];
    if (!saved.notes.some(a=>a.text===label&&!a.done))saved.notes.push({text:label,done:false});
    if(value==null)this.edit.set_value("");
    this.part="tasks";this.store(cx);
  }
  tasks(d,a) {
    const native=(d?.tasks||[]).map(t=>({...t}));
    // 「当前请求」取最近一次提问；对助手提问的回答不算一个请求。
    const head=!native.length&&!d?.prompts_only&&a?.status==="working"&&d?.timeline?.find(t=>t.prompt&&!t.asked);
    if (head) native.push({id:"turn-"+head.time,text:head.prompt.replace(/\s+/g," ").slice(0,140),status:"in_progress",draft:true});
    const saved=this.local[this.key]||{};
    return native.map(t=>{
      const id=t.id+"-"+t.status;
      return {...t,id,done:saved.check?.[id]??(t.status==="completed")};
    }).concat((saved.notes||[]).map((n,i)=>({...n,manual:true,id:i})));
  }
  taskPanel(tasks,compact=false) {
    const count=tasks.filter(t=>t.done).length;
    const root=section().when(!compact,el=>el.px(14).py(12)).gap(8);
    if(tasks.length)root.flex_1()
      .child(heading("circle-check",this.saving?"计划与待办 · 保存中":"计划与待办")
        .tooltip("会话计划与本地待办，勾选只保存在本机")
        .child(fill()).child(text(count+" / "+tasks.length,12,c.dim).font_medium()))
      .child(meter(100*count/tasks.length,c.done));
    else root.flex_none();
    const list=scroll("tasks-"+this.key).gap(2);
    for(const t of tasks) {
      const running=!t.done&&t.status==="in_progress";
      const color=t.done?c.done:running?c.working:c.dim;
      const tag=t.manual?"本地":t.draft?"当前请求":running?"进行中":"";
      list.child(press("todo-"+(t.manual?"m":"a")+t.id,t.text,(_e,cx)=>{
        if(this.readOnly||this.loadingTasks)return;
        const saved=this.local[this.key]??={};
        if(t.manual)saved.notes[t.id].done=!t.done;
        else { saved.check??={};saved.check[t.id]=!t.done; }
        this.store(cx);
      }).py(8).px(2).rounded(6).hover(s=>s.bg(c.hover)).flex_none().gap(11)
        .tooltip("只修改本地勾选 · "+t.text)
        .child(row(0).size(18).flex_none().rounded(5).justify_center().border(1).border_color(color)
          .when(t.done,el=>el.bg(color).child(text("✓",13,c.paper).font_bold()))
          .when(running,el=>el.child(dot(color))))
        .child(text(t.text,13,t.done?c.dim:c.ink).min_w(0).flex_1())
        .when(!!tag,el=>el.child(text(tag,11.5,color).flex_none())));
    }
    if(tasks.length)root.child(list);
    else if(!this.key)root.child(text(this.busy?"读取中…":"在最近会话中添加本地待办",12,c.dim));
    if(this.key&&!this.readOnly&&!this.loadingTasks)root.child(row().h(30).flex_none()
      .child(field(this.edit).flex_1().h_full())
      .child(chip("add","＋",(_e,cx)=>this.add(cx)).h(29).tooltip("添加到本地清单")));
    return root;
  }
  quotaPanel() {
    const card=section().px(14).py(12).gap(6).flex_none()
      .child(heading("monitor","账户用量").child(fill()).child(text("跨会话 · 已用",12,c.dim).tooltip("本机最近一次有效记录，不随所选会话变化。超过 10 分钟标为历史。")));
    for(const name of ["claude","codex"]){
      const quota=this.data.quota?.[name];
      card.child(row().pt(2).child(sprite({provider:name}).w(22).h(21))
        .child(text(appName(name),13).font_semibold()).child(fill())
        .child(text(quota?.time?((name==="claude"?"状态栏":"会话日志")+(quota.stale?" · 历史 ":" · ")+when(quota.time,quota.stale)):"近 24 小时无有效记录",12,c.dim)));
      if(!quota?.time)continue;
      for (const k of ["five","week"]){
        const value=quota?.[k],ok=value && value.reset>Date.now();
        if(!ok)continue;
        const pct=value.used;
        const usage=row(6).child(text(k==="five"?"5 小时":"每周",12.5,c.dim).w(43));
        usage.child(div().flex_1().child(meter(pct,pct>=85?c.blocked:c[name])))
          .child(text(Math.round(pct)+"%",13,pct>=85?c.blocked:c.ink).w(36))
          .child(text(when(value.reset,true)+" 重置",11.5,c.dim).w(104))
          .tooltip("重置时间 · "+when(value.reset,true)+" · "+quota.source);
        card.child(usage);
      }
    }
    return card;
  }
  // 一段话：左边标出是谁说的。长文先显示开头，展开状态只留在这次打开的页面里。
  said(kind,i,turn,body,size,color) {
    const [max,lines]=FOLD[kind], rows=body.split("\n"), long=body.length>max||rows.length>lines;
    const id=this.key+":"+kind+":"+(turn.time||i), open=this.unfolded.has(id);
    const shown=long&&!open?rows.slice(0,lines).join("\n").slice(0,max).trimEnd()+" …":body;
    const block=v_flex().flex_1().min_w(0).gap(4)
      .child(words("said-"+kind+"-"+i,shown,size,color).when(kind==="ask",el=>el.font_semibold()));
    if(long)block.child(press("fold-"+kind+"-"+i,open?"收起":"展开全文",(_e,cx)=>{
      if(open)this.unfolded.delete(id);else this.unfolded.add(id);
      cx.notify();
    }).flex_none().text_size(12).text_color(c.accent).child(open?"收起":"展开全文 · "+body.length+" 字"));
    return h_flex().items_start().gap(9)
      .child(words("who-"+kind+"-"+i,kind==="ask"?"你":"AI",11.5,kind==="ask"?c.accent:c.dim).w(18).flex_none().pt(2).font_semibold())
      .child(block);
  }
  timeline(d,compact=false) {
    const turns=d?.timeline||[];
    const scope=d?.prompts_only?"仅提问 · 最近 "+turns.length+" 条":(d?.more||d?.capped?"最近 ":"共 ")+turns.length+" 轮 · 新到旧";
    const root=v_flex().flex_1().min_h(0).overflow_hidden().gap(7)
      .when(!compact||d?.prompts_only,root=>root.child(heading("clock","时间线").child(fill())
        .child(words("timeline-scope",scope,12,c.dim))));
    const list=scroll("timeline-"+this.key);
    if(!turns.length){
      const hint=d?.issue||(this.busy?"正在读取对话…":d?"这段日志里还没有可展示的提问。":"打开终端查看实时对话，或在最近会话中查看历史记录。");
      list.child(row(12).pt(20).pl(4).child(dot(c.track)).child(text(hint,13.5,c.dim).flex_1()));
    }
    turns.forEach((turn,i)=>{
      const meta=[when(turn.time,true),turn.tools?turn.tools+" 次工具调用":"",turn.tokens?qty(turn.tokens)+" tokens":""].filter(Boolean);
      const article=turn.prompt.match(/^(\/[A-Za-z][\w.:-]{0,79}) (https:\/\/mp\.weixin\.qq\.com\/s\/[A-Za-z0-9_-]{22})$/);
      const prompt=article?press("article-"+i,"打开微信原文",(_event,cx)=>cx.spawn(async()=>{
        try {
          const url=article[2];
          const result=nativeWindows()
            ? await exec("rundll32.exe",["url.dll,FileProtocolHandler",url],{timeout:5000})
            : await exec(window()?.platform==="macos"?"/usr/bin/open":"xdg-open",[url],{timeout:5000});
          if(result.code!==0)throw new Error("open exited "+result.code);
        } catch(error) {
          notify({title:"无法打开微信原文",body:String(error),level:"error"});
        }
      })).tooltip(article[2]).gap(8)
        .child(text(article[1],13.5).font_semibold().flex_none())
        .child(text("微信原文 ↗",12.5,c.accent).flex_none())
        .child(text(article[2],11.5,c.dim).min_w(0).truncate())
        :this.said("ask",i,turn,turn.prompt,13.5,c.ink);
      const entry=v_flex().flex_1().min_w(0).gap(6).pt(8).pb(13)
        .child(row(6).child(text(meta.join("   ·   "),12.5,c.dim).truncate().flex_1())
          .when(!this.readOnly&&!this.loadingTasks,el=>el.child(press("to-task-"+i,"添加到待办",(_e,cx)=>this.add(cx,turn.prompt))
            .h(26).px(7).rounded(5).hover(s=>s.bg(c.mutedBlue)).child(text("＋ 待办",12.5,c.accent)))))
        .when(!!turn.asked,el=>el.child(words("asked-"+i,"回答提问 · "+turn.asked,12,c.dim)))
        .child(prompt)
        .when(!!turn.reply,el=>el.child(this.said("reply",i,turn,plainer(turn.reply),13,c.secondary)))
        .when(!!turn.files?.length,el=>{
          const files=row(12).flex_wrap();
          for(const [n,name] of turn.files.slice(0,5).entries()){
            const handle=turn.links?.[name];
            if(!handle){
              files.child(text(name,12,c.dim).tooltip("原文件缺失、同名或不在允许的目录中"));
              continue;
            }
            files.child(press("document-"+i+"-"+n,"打开 "+name,(_event,cx)=>cx.spawn(async()=>{
              try{
                const mac=window()?.platform==="macos";
                // 要和页面上同样多的轮次：更早一页里的文件，只有读到那一页才认得。
                const {path,error}=await sessionSnapshot(JSON.stringify({mode:mac?"reference":"open",id:d.key,handle,turns:this.turns}));
                if(error || !localPath(path))throw new Error(error || "原文件已移动、删除或不可访问");
                if(mac && (await exec("/usr/bin/open",["-t",path],{timeout:5000})).code!==0)
                  throw new Error("文本编辑器无法打开文件");
              }catch(error){
                notify({title:"无法打开 "+name,body:String(error),level:"warning"});
              }
            })).h(21).max_w(205).tooltip("用文本编辑器打开本机当前版本 · "+name)
              .child(text(name+" ↗",12,c.accent).truncate()));
          }
          return el.child(files);
        });
      list.child(h_flex().items_stretch().gap(12).flex_none().child(v_flex().items_center().w(14).gap(5)
        .child(div().w(1).h(20).bg(i?c.line:"#00000000"))
        .child(div().size(9).rounded(5).bg(i?c.track:c.accent))
        .when(i+1<turns.length,el=>el.child(div().w(1).flex_1().bg(c.line)))).child(entry));
    });
    // 更早的轮次不在这次读到的范围里：再要一页，desk.py 会把整份日志读完。
    // 只认这个按钮自己发出的请求：后台的定时刷新不占用它，也不改它的文字。
    if(d?.more)list.child(press("more-turns","加载更早的对话",(_e,cx)=>{
      if(this.pending)return;
      this.pending="turns";this.turns+=TURNS;this.refresh(cx,true);cx.notify();
    }).flex_none().h(30).ml(26).px(9).rounded(6).text_size(12.5).text_color(c.accent).hover(s=>s.bg(c.mutedBlue))
      .child(this.pending==="turns"?"读取中…":"加载更早的对话"));
    else if(d?.capped)list.child(words("turns-capped","只显示最近 "+turns.length+" 轮，更早的恢复会话后在终端里看。",12,c.dim).flex_none().pl(26).py(8));
    return root.child(list);
  }
  select(a,cx) {
    this.listing=false;this.confirm=null;this.turns=TURNS;
    if(this.page==="history"){this.saved=a.key;setShared("perch.desk.saved",a.key)}
    else {this.selected=a.address;}
    this.refresh(cx,true);
    cx.notify();
  }
  listingPanel(rows,active,compact) {
    const saved=this.page==="history";
    const panel=section().bg(c.rail).px(10).pt(4).pb(9).gap(7).when(compact,el=>el.flex_1())
      .when(!compact,el=>el.border_r(1).border_color(c.line));
    panel.child(row(0).flex_none().border_b(1).border_color(c.line).children([["live","在线  "+this.rows.length],["history","最近会话"]].map(([k,label])=>
      tab("list-"+k,label,(_e,cx)=>this.switchPage(k,cx),this.page===k))))
      .child(field(this.search).h(29).flex_none());
    if(!saved)panel.child(row(3).flex_none().children([["all","全部"],["working","工作"],["blocked","等待"],["done","完成"]].map(([k,label])=>{
      const on=this.state===k;
      const n=this.rows.filter(a=>a.status===k).length;
      return press("state-"+k,label,(_e,cx)=>{
        this.state=k; this.confirm=null;
        cx.notify();this.defer?.cancel();this.defer=cx.timer.after(70,cx=>this.refresh(cx,true));
      }).flex_1().justify_center().h(26).rounded(6)
        .when(on,el=>el.bg(c.selected)).hover(s=>s.bg(on?c.selected:c.hover))
        .child(text(label,13,on?c.accent:c.dim).font_medium())
        .when(k!=="all"&&n>0,el=>el.child(text(n,12,k==="blocked"?c.blocked:on?c.accent:c.dim)));
    })));
    const list=scroll(saved?"history-list":"live-list").gap(3);
    if(!rows.length)list.child(text(this.busy?"读取中…":saved?"没有匹配的最近会话":this.rows.length?"没有符合条件的会话":"当前没有在线 Agent",13,c.dim).p(10));
    let last="";
    for(const a of rows) {
      const group=saved?when(a.time,true).slice(0,5):a.pinned?"置顶":[a.space_name||"后台任务",a.machine,a.branch].filter(Boolean).join("   ·   ");
      if(group!==last)list.child(text(group,12,c.dim).pt(9).pb(4).px(7).truncate().flex_none().font_semibold());
      last=group;
      const d=saved?a:null;
      const id=saved?a.key:a.address, on=active===id;
      const label=saved?(a.title||a.project||appName(a.provider)):titleOf(a);
      const info=[d?.model||(a.remote?a.program?.name:appName(a.provider)),contextLabel(d)].filter(Boolean).join(" · ");
      const color=!saved&&a.status==="blocked"?c.blocked:c.dim;
      const foot=saved?a.project:[states[a.status],a.helper?"↳ "+a.parent:a.address].filter(Boolean).join(" · ");
      const stamp=saved?when(a.time):a.since?age(a.since):"";
      const meta=[info,foot].filter(Boolean).join("  ·  ");
      const choose=press("choose-"+id,label,(_e,cx)=>this.select(a,cx)).flex_1().min_w(0).gap(9)
        .tooltip([label,meta,stamp].filter(Boolean).join(" / "))
        .child(sprite(a)).child(v_flex().gap(3).min_w(0).flex_1()
          .child(row(6).child(text((a.pinned?"★  ":"")+label,13).min_w(0).flex_1().truncate().font_semibold())
            .child(text(stamp,11.5,c.dim).flex_none()))
          .child(row(6).when(!saved,el=>el.child(dot(c[a.status]||c.idle)))
            .child(text(info,11.5,hot(d)?c.blocked:on?c.accent:c.dim).min_w(0).truncate())
            .when(!!foot,el=>el.child(text(foot,11.5,color).when(!saved,v=>v.flex_none()).truncate()))));
      list.child(row(4).pl(a.helper?20:8).pr(4).h(50).flex_none().rounded(7)
        .when(on,el=>el.bg(c.selected)).hover(s=>s.bg(on?c.selected:c.hover))
        .child(choose)
        .when(!saved,el=>el.child(press("focus-"+id,"进入 "+label,()=>enter(a))
          .w(21).h(45).justify_center().tooltip(a.pane?"进入终端":"预览子助手")
          .child(text("↗",15,on?c.accent:c.dim)))));
    }
    // 这一页以外还有会话：再要一页。搜索时 desk.py 在全部会话里找，这里是还没列出的匹配数。
    if(saved&&this.data.more>0)list.child(press("more-sessions","显示更早的会话",(_e,cx)=>{
      if(this.pending)return;
      this.pending="sessions";this.count+=PAGE;this.refresh(cx,true);cx.notify();
    }).flex_none().h(34).justify_center().rounded(7).text_size(12.5).text_color(c.accent).hover(s=>s.bg(c.hover))
      .child(this.pending==="sessions"?"读取中…":(this.query?"更多匹配的会话 · 还有 ":"更早的会话 · 还有 ")+this.data.more+" 个"));
    panel.child(list);
    if(!saved&&!spaces().find(s=>s.active)?.machine){
      const start=k=>{
        const space=spaces().find(s=>s.active),argv=k==="codex"?codexArgs():claudeArgs();
        closeOverlay(props().overlay);
        if(space)run("tab.new",{space:space.id,argv});
        else run("space.new",{machine:"",argv});
      };
      panel.child(row().child(chip("start-claude","＋ Claude",()=>start("claude")).flex_1())
        .child(chip("start-codex","＋ Codex",()=>start("codex")).flex_1()));
    }
    return panel;
  }
  headline(a) {
    const saved=this.page==="history", title=saved?(a.title||a.project):titleOf(a);
    const headline=row(9).flex_none().child(v_flex().min_w(0).flex_1().gap(4)
      .child(text(title||"会话详情",16).font_semibold().truncate().tooltip(title||"会话详情"))
      .child(row(7).when(!saved,el=>el.child(dot(c[a.status]||c.idle)).child(text(states[a.status]||"在线",13,c[a.status]||c.dim)))
        .child(text([a.project||a.space_name,a.address||when(a.time,true),a.helper?"来自 "+a.parent:""].filter(Boolean).join("  ·  "),13,c.dim).truncate())));
    if(!saved){
      if(a.pane)headline.child(chip("pin",a.pinned?"取消置顶":"置顶",()=>run("terminal.pin",{terminal:a.address,pinned:!a.pinned})));
      headline.child(chip("enter",a.pane?"进入终端 ↗":"预览助手",()=>enter(a),true));
    }
    // 删除放在恢复左边，恢复定宽：待确认作废时文字变短，两个按钮都不会从指针下面移走。
    if(saved)headline.child(this.twice("erase","delete",a,"删除会话","确认删除，不能撤销",cx=>this.erase(a,cx))
      .tooltip("只删本机记录（Codex 连同它派出的子 agent 的记录），服务端保留的数据不受影响，不能撤销")
      .when(this.confirm==="delete:"+a.key,el=>el.bg(c.warning).text_color(c.blocked).border_color(c.blocked)));
    if(saved&&a.resume)headline.child(this.twice("resume","resume",a,"恢复会话","确认新建标签",()=>{
      if(!/^[a-f0-9-]{36}$/i.test(a.key))return;
      const argv=a.provider==="claude"?[...claudeArgs(),"--resume",a.key]:[...codexArgs(),"resume",a.key];
      const existing=spaces().find(s=>!s.machine && s.folder===a.resume);
      closeOverlay(props().overlay);
      if(existing)run("tab.new",{space:existing.id,folder:a.resume,argv});
      else run("space.new",{machine:"",folder:a.resume,argv});
    },true).min_w(104).tooltip("在本机原目录恢复会话，不自动发送消息"));
    return headline;
  }
  overview(a,d,narrow) {
    if (this.page==="live") {
      return v_flex().gap(6)
        .child(text([a.program?.name || a.app || appName(a.provider), states[a.status] || "在线"].join("  ·  "),13).font_semibold())
        .child(text([a.space_name,a.tab_name,a.address].filter(Boolean).join("  /  "),12,c.dim).truncate());
    }
    const metric=(name,value,tip,color=c.ink)=>v_flex().min_w(0).flex_1().gap(3).tooltip(tip||String(value))
      .child(text(name,11.5,c.dim)).child(text(value,13.5,color).font_semibold().truncate());
    const context=metric(hot(d)?"上下文 · 偏高":"上下文占用",contextLabel(d)||"—",d?.context!=null?qty(d.context)+" / "+(d.window?qty(d.window):"未报告上限"):"未提供上下文",hot(d)?c.blocked:c.ink);
    if(d?.window&&d.context!=null)context.child(meter(100*d.context/d.window,hot(d)?c.blocked:c.accent));
    const model=metric("模型",d?.model||a.model||"—");
    const total=metric(d?.partial&&a.provider==="claude"?"片段 tokens":"会话 tokens",qty(d?.tokens));
    const io=metric("输入 / 输出",qty(d?.input)+" / "+qty(d?.output),"缓存 tokens · "+qty(d?.cached));
    const stats=v_flex().gap(9);
    if(narrow)stats.child(row(16).child(model).child(context)).child(row(16).child(total).child(io));
    else stats.child(h_flex().items_start().gap(19).child(model).child(context).child(total).child(io));
    const card=v_flex().flex_none().gap(11).child(stats);
    if(d?.issue||d?.partial||d?.prompts_only)card.child(text(d.issue||(d.prompts_only?"仅显示本机输入历史，日志中没有找到完整轮次。":"大日志仅展示最近片段，早期计划和轮次可能缺失。"),12,c.dim));
    return card;
  }
  render(w,h,top,wallButton) {
    const small=w<754,wide=w>=1130&&h>=676,short=h<610;
    const night=settings().dark,base=night?dark:light,t=theme();
    const strength=layoutOptions().desk_wallpaper||"faint";
    const wall=strength==="off"?null:deskImage();
    c={...base,secondary:night?"#ced1da":"#404651"};
    if(wall){
      c.rail=t.chrome;
      c.line=t.border;
      c.dim=night?"#bdc3d2":"#495363";
    }
    const saved=this.page==="history";
    const list=saved?this.data.history||[]:this.rows.map(a=>({...a,provider:source(a)}));
    // 最近会话由 desk.py 在全部会话里搜；这里按同样的四个字段先筛已经拿到的行，结果回来之前列表就跟着变。
    const hay=a=>saved?[a.title,a.project,a.model,appName(a.provider)]
      :[a.title,a.project,a.address,a.space_name,a.branch,a.machine,a.pane_name,a.model,appName(a.provider)];
    const rows=list.filter(a=>(saved||this.state==="all"||a.status===this.state)
      &&(!this.query||hay(a).join(" ").toLowerCase().includes(this.query)));
    if(!saved){
      const spaceOrder=new Map(spaces().map((space,i)=>[space.id,i]));
      const pos=new Map(rows.map((a,i)=>[a.address,i]));
      const rank=a=>pos.get(a.parent)??pos.get(a.address);
      rows.sort((a,b)=>Number(!!b.pinned)-Number(!!a.pinned)||(spaceOrder.get(a.space)??Infinity)-(spaceOrder.get(b.space)??Infinity)||rank(a)-rank(b));
    }
    const selected=rows.find(a=>saved?a.key===this.saved:a.address===this.selected)||(!saved&&rows.find(a=>a.focused))||rows[0];
    const id=saved?selected?.key:selected?.address;
    const d=saved?(this.data.detail?.key===id?this.data.detail:null):null;
    const key=d?.key||null;
    this.current=id;
    this.shown=saved?rows.map(a=>a.key):[];
    if(this.key!==key){
      if(this.key)this.drafts.set(this.key,this.edit.value());
      this.key=key;
      // 换了一个会话，不管是点的还是搜索、删除带出来的：从最近一页看起，不把上一个会话读过的深度带过来。
      this.turns=TURNS;
      this.edit.set_value(this.drafts.get(key)||"");
    }
    const tasks=this.tasks(d,selected);
    const waiting=this.rows.filter(a=>a.status==="blocked");
    top.pr(10).gap(8).child(fill())
      .when(w>840&&waiting.length>0,el=>el.child(press("next-wait","定位等待中的会话",(_e,cx)=>{
        const at=waiting.findIndex(a=>a.address===this.current);
        this.state="all";this.page="live";setShared("perch.desk.page","live");this.query="";this.search.set_value("");
        this.select(waiting[(at+1)%waiting.length],cx);
      }).h(27).px(8).gap(7).rounded(6).hover(s=>s.bg(c.warning)).child(dot(c.blocked))
        .child(text(waiting.length+" 个等你处理  ›",12.5,c.blocked).font_medium())))
      .when(w>1030,el=>el.child(text(this.busy?"正在读取…":when(this.stamp)+" 更新",12,c.dim).mx(4)))
      .when(w>390,el=>el.child(press("refresh","刷新",(_e,cx)=>{this.refresh(cx,true);cx.notify();})
        .h(27).px(7).rounded(5).hover(s=>s.bg(c.hover)).child(text("刷新",12.5,c.dim))))
      .child(wallButton)
      .when(w>467,el=>el.child(press("desk-close","返回终端",()=>closeOverlay(props().overlay)).h(27)
        .px(8).rounded(5).hover(s=>s.bg(c.hover)).tooltip("返回终端").child(text("Esc",12.5,c.dim))));
    const body=h_flex().items_stretch().min_h(0).flex_1();
    if(!small||this.listing)body.child(this.listingPanel(rows,id,small)
      .when(!small,el=>el.w(wide?Math.min(292,Math.round(w*.235)):256).flex_none()));
    if(!small||!this.listing){
      const main=section().flex_1().when(!!wall,el=>el.bg(t.chrome)).px(short?12:wide?18:14).py(short?10:14).gap(short?8:11);
      if(small)main.child(press("back-list","返回会话列表",(_e,cx)=>{this.listing=true;cx.notify();})
        .h(25).flex_none().child(glyph("chevron-left")).child(text("会话列表",13,c.accent)));
      if(this.readOnly)main.child(text(this.readOnly,13,c.blocked));
      if(this.error)main.child(text(this.error,13,c.blocked));
      // 通知里的文字选不中，点一下就消失，所以命令在这里再给一个复制入口。
      if(this.command)main.child(row().flex_none().child(chip("copy-command","复制终端命令",(_e,cx)=>cx.write_to_clipboard(this.command.text)).tooltip(this.command.text)));
      if(selected)main.child(this.headline(selected));
      if(wide)main.child(div().w_full().h(1).flex_none().bg(c.line));
      const part=this.part==="metrics"&&!selected?"timeline":this.part;
      if(!wide){
        const parts=[["timeline","时间线"],["tasks","待办 "+tasks.length],["quota","用量"]];
        if(selected)parts.push(["metrics","概览"]);
        main.child(row(2).border_b(1).border_color(c.line).flex_none().children(parts
          .map(([k,label])=>tab("part-"+k,label,(_e,cx)=>{this.part=k;cx.notify();},part===k))));
      }
      if(!wide&&part==="metrics")main.child(scroll("summary-wrap").child(this.overview(selected,d,small?w<610:w<947)));
      else if(!wide&&part==="quota")main.child(scroll("quota-wrap").child(this.quotaPanel()));
      else if(!selected)main.child(v_flex().flex_1().justify_center().items_center().gap(14)
        .child(image("mods/perch/pets/pip/0.webp").w(69).h(75))
        .child(text(this.busy?"正在读取会话…":saved?"没有匹配的最近会话":this.rows.length?"没有符合条件的会话":"暂时没有在线 Agent",17).font_semibold())
        .when(!this.busy,el=>el.child(chip("empty-open",!saved&&!this.rows.length?"查看最近会话":"显示全部会话",(_e,cx)=>this.switchPage(!saved&&!this.rows.length?"history":this.page,cx),true))));
      else if(!saved && (wide||part==="timeline")) {
        const live=v_flex().gap(12).min_w(0).px(4).py(18);
        live.child(heading("terminal","实时终端"));
        live.child(text("点击上方按钮进入当前终端。历史记录和计划可在「最近会话」中查看。",13,c.dim));
        live.child(row().child(chip("recent-from-live","查看最近会话",(_e,cx)=>this.switchPage("history",cx))));
        main.child(live);
      }
      else if(wide||part==="timeline")main.child(this.timeline(d,!wide));
      else main.child(this.taskPanel(tasks,true));
      body.child(main);
      if(wide){
        const inspector=section().w(Math.max(300,Math.min(332,Math.round(w*.226)))).bg(wall?t.chrome:c.paper)
          .border_l(1).border_color(c.line).flex_none();
        if(selected)inspector.child(v_flex().px(14).py(12).gap(9).flex_none().border_b(1).border_color(c.line)
          .child(heading("layers","会话概览")).child(this.overview(selected,d,true)));
        inspector.child(this.quotaPanel().border_b(1).border_color(c.line));
        if(selected)inspector.child(this.taskPanel(tasks));
        body.child(inspector);
      }
    }
    const root=div().size_full().relative().overflow_hidden().bg(c.canvas);
    if(wall){
      const width=Math.max(w,h*wall.ratio),height=width/wall.ratio;
      // Match the terminal body and sheet without coupling the picture choices.
      const tint={faint:t.chrome,normal:t.canvas,clear:"#00000000"}[strength];
      root.child(div().absolute().left((w-width)/2).top((h-height)/2).w(width).h(height).child(image(wall.path).size_full()));
      root.child(div().absolute().left(0).top(0).size_full().bg(tint));
    }
    return root.child(v_flex().size_full().text_color(c.ink).child(top).child(body));
  }
}
