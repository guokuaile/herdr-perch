import {div,image,svg} from "gpui-kit";
import {h_flex,v_flex,Input,InputState} from "gpui-base";
import {focused,checking,props,theme,window,settings,home,panes,layout,layoutOptions,run,nextCommand,appHome,exec,notify,openOverlay,closeOverlay,shared,setShared} from "herdr";
import {Launcher} from "./launch.js";
import {Desk} from "./desk.js";
import {crew,jump,sessionAgents} from "./crew.js";
import roles from "./roles.js";
import Workspaces from "./workspaces.js";
import {scenes,labels,moves,groups,groupName,petName,matches,bindRoles,activeRoles,swap,pose} from "./model.js";
import {pageSize,sync,advance,freeze,steer,at} from "./paths.js";
import {act,begin} from "./act.js";

const landNames={lantern:"Lantern Walk",crown:"Windmill Keep",aurora:"Aurora Fields",neon:"Neon Roof",vale:"Ember Hills"};
const ink=()=>theme().foreground;
const row=(gap=6)=>h_flex().items_center().gap(gap).min_w(0);
const words=(s,n=13,color=ink())=>div().text_size(n).text_color(color).child(String(s));
const fill=()=>div().flex_1().min_w(0);
const place=(x,y,w,h)=>div().absolute().left(x).top(y).w(w).h(h);
const art=(p,frame)=>image("mods/perch/pets/"+p.slug+"/"+frame+".webp");
// Draw pixel bubbles without covering the companion's face.
function bubble(x,y,waiting){
  const edge="#382e37", fill=waiting?"#ffce63":"#91e5b6";
  const box=place(x,y,23,19);
  const rect=(x,y,w,h,color)=>box.child(place(x,y,w,h).bg(color));
  rect(2,0,19,15,edge);rect(0,2,23,11,edge);rect(7,14,5,4,edge);
  rect(3,1.5,17,12,fill);rect(1.5,3,20,9,fill);rect(8.5,13,2,3,fill);
  if(waiting){
    for(const x of [5,10,15])rect(x,6,3,3,edge);
    box.loop("opacity",{from:.76,to:1,period:1750});
  }else{
    for(const [x,y] of [[6,7],[8,9],[10,9],[12,7],[14,5]])rect(x,y,3,2.5,"#17563e");
  }
  return box;
}
const stop=(_e,cx)=>cx.stop_propagation();
const clickable=(id,title,click)=>row().id(id).cursor_pointer().accessibility_label(title)
  .on_mouse_down("left",stop).on_click(click);
function chip(id,title,click,active=false){
  const t=theme();
  return clickable(id,title,click).flex_none().px(8).h(26).rounded(6).justify_center()
    .bg(active?t.selected:"#00000000").text_color(active?t.accent:t.muted).font_medium().text_size(12)
    .hover(s=>s.bg(t.hover).text_color(t.foreground)).child(title);
}
const app=a=>a?.helper?"Subagent":a?.program?.name||a?.app||"Shell";
const title=a=>a.pane_name||a.title||app(a);
const status=a=>a.shell?"Terminal":labels[a.status]||"Idle";
const caption=a=>[a.space_name,app(a),a.address].filter(Boolean).join(" · ");
const artWidth=(w,h)=>Math.max(37,Math.min(105,w*.052,h*.107));
function sky(key,w,h,zoom){
  const fx=div().absolute().left(0).top(0).w(w).h(h).overflow_hidden();
  if(key==="neon"){
    for(const [i,p] of [[.22,.031],[.108,.395],[.89,.395]].entries())
      fx.child(place(p[0]*w,p[1]*h,4,4).id("beacon"+i).rounded(2).bg("#ffaf98")
        .loop("opacity",{from:.06,to:.96,period:1400+i*340}));
    return fx;
  }
  const snow=key==="aurora",petal=key==="lantern",ember=key==="vale";
  for(let i=0;i<(snow?31:petal?16:10);i++){
    const x=(ember ? .804+(i*13%15)*.007:petal ? .015+(i*19%43)*.01:.025+(i*37%90)*.01)*w;
    const y=(ember ? .16:petal ? .12:snow ? .075:.43)*h+(i*13%31)*h*(ember ? .002:.009);
    const d=petal?5+i%3:snow?2+i%3:3;
    const color=petal?"#ffc9ded0":snow?"#faffffe6":ember?"#ffad54e0":"#ffffd6c0";
    fx.child(place(x,y,d,petal?3:d).id("air-"+key+i).rounded(2).bg(color)
       .loop("left",{from:x*zoom,to:(x+(petal?59:snow?8:15))*zoom,period:4330+i*321})
       .loop("top",{from:y*zoom,to:(y+(ember?-42:snow||petal?53:7))*zoom,period:3900+i*277})
       .loop("opacity",{from:0,to:.91,period:2010+i*209}));
  }
  return fx;
}
// The sidebar and the gallery use the same per-pane assignments, even before the first visit.
// A terminal without an agent has no session row to match, so it wears its workspace's
// companion. Its own draw stays saved for the session it may start.
function bindCompanions(rows) {
  const bound=bindRoles(rows,false,shared,checking()?null:setShared);
  const available=activeRoles(shared("perch.removedRoles"));
  const saved=shared("perch.workspaceRoles");
  const spaces=new Map(Array.isArray(saved)?saved.filter(Array.isArray):[]);
  for(const a of rows){
    const pet=a.shell&&available.find(p=>p.slug===spaces.get(a.space));
    if(pet){a.own=a.pet;a.pet=pet}
  }
  return bound;
}

function companion(limit=100,stage) {
  const rows=crew(), focus=focused();
  bindCompanions(rows);
  const current=rows.find(a=>a.pane&&a.pane===focus?.pane);
  const t=theme();
  const root=row(1).w_full().flex_none().overflow_hidden().justify_center();
  if(!current)return root.h(0);
  const sidebar=layout()?.children?.find(n=>n.id==="body")?.children?.find(n=>n.id==="sidebar");
  const available=Math.max(36,(sidebar?.size?.px||223)-12);
  const family=new Set([current.address]);
  // Only link terminals that Herdr reports as descendants, never unrelated panes in the same folder.
  const children=new Map();
  for(const a of rows)if(a.parent&&a.space===current.space){
    if(!children.has(a.parent))children.set(a.parent,[]);
    children.get(a.parent).push(a);
  }
  const helpers=[];
  for(const id of family)for(const a of children.get(id)||[]){
    if(family.has(a.address))continue;
    family.add(a.address);helpers.push(a);
  }
  const priority={blocked:0,working:1,done:2,idle:3};
  helpers.sort((a,b)=>(priority[a.status]??3)-(priority[b.status]??3));
  const visible=helpers.slice(0,available>=178?2:available>=112?1:0);
  const width=Math.min(limit,Math.floor((available-visible.length)/(1+.63*visible.length)));
  const h=Math.ceil(width*1.08)+8;
  const show=a=>openOverlay({mod:"perch",kind:"dialog",frame:"none",width:1,height:1,
    props:{gallery:true,selected:a.address}});
  const actor=(a,main=false)=>{
    const size=main?width:Math.floor(width*.63);
    const tip=[petName(a.pet),main?app(a):title(a),status(a),main?"Open collection":a.pane?"Focus pane":"Preview agent"].join(" · ");
    const y=h-size*1.08-4;
    const shown=act(stage,a.address,a.pet.slug,undefined,a.status,undefined,Date.now());
    const cell=clickable(main?"perch-companion":"partner-"+a.address,tip,()=>main?show(a):jump(a))
      .tooltip(tip).relative().w(size).h(h).flex_none()
      .child(place(size*.16,y+size*.96,size*.68,size*.09).rounded(20).bg("#0b12232b"))
      .child(place(0,y,size,size*1.08).child(art(a.pet,shown.clip).id("clip-"+shown.key).size_full()));
    if(a.status==="blocked"||(main&&!visible.length&&helpers.some(k=>k.status==="blocked"))){
      cell.child(bubble(size-23,Math.max(0,y-4),true));
    }else if(a.status==="done")cell.child(bubble(size-23,Math.max(0,y-4),false));
    return cell;
  };
  root.h(h).relative();
  if(visible.length===2)root.child(actor(visible[1]));
  root.child(actor(current,true));
  if(visible.length)root.child(actor(visible[0]));
  const extra=helpers.length-visible.length;
  if(extra>0){
    const next=helpers[visible.length];
    root.child(clickable("more-partners","Show "+extra+" more",()=>show(next))
      .absolute().top(1).left(4).px(4).h(16).rounded(6).bg(t.raised)
      .tooltip("View "+extra+" more in collection").child(words("+"+extra,10.5,t.foreground)));
  }
  return root;
}

export default class Perch extends Launcher {
  init(_props,cx){
    if(props()?.toolbar){
      if(!checking())cx.spawn(async()=>{
        for(;;){
          const cmd=await nextCommand();
          if(shared("layout")!=="perch")continue;
          if(cmd==="project")openOverlay({mod:"perch",kind:"dialog",frame:"none",width:334,height:204,props:{quick:true}});
          if((cmd==="fill"||cmd==="center")&&window()?.platform==="macos"){
            try{
              const out=await exec("/usr/bin/osascript",["-l","JavaScript",appHome()+"/mods/perch/window-menu.jxa",cmd],{on:null,timeout:3000});
              const result=out.stdout.trim();
              if(out.code!==0||result!=="ok"){
                if(result==="inactive")continue;
                throw new Error(result==="permission"?"请在系统设置的辅助功能中允许 Herdr。":"请检查窗口是否处于全屏，或使用 Window 菜单。");
              }
            }catch(error){
              notify({title:"窗口快捷键未执行",body:String(error),level:"warning"});
            }
          }
        }
      });
      return;
    }
    if(props()?.companion){
      this.workspaces=new Workspaces();
      this.workspaces.init(_props,cx);
      this.stage={seen:new Map(),due:0};
      if(!checking())this.stageClock=cx.timer.every(50,cx=>{
        const due=this.stage.due;
        if(due&&Date.now()>=due&&window()?.visible){this.stage.due=0;cx.notify()}
      });
      return;
    }
    this.overlay=props()?.strip?null:props()?.overlay;
    if (props()?.quick) {
      if (!checking()) this.loadProject(cx);
      return;
    }
    if (props()?.pane) {
      if (!checking()) {
        this.headerClock=cx.timer.every(4000,cx=>{if(window()?.visible)cx.notify()});
      }
      return;
    }
    // The native callback reports window pixels and does not fire for zoom alone.
    this.width=1220;this.height=780;this.w=1220;this.h=620;
    this.mode=props()?.gallery?"gallery":"world";this.selected=props()?.selected;
    // Opened straight into the collection from the terminal: a choice goes back there, not to the scenes.
    this.direct=Boolean(props()?.gallery);
    this.actors=[];this.rows=[];this.page=0;
    this.schema=shared("perch.roles")||[];
    const key=shared("perch.scene");
    this.land=scenes.some(s=>s[0]===key)?key:"lantern";
    this.group="全部";this.offset=0;this.query="";
    if(checking()||!this.overlay||props()?.wall)return;
    this.desk=new Desk(cx,props()?.desk);
    this.keyFocus=cx.focus_handle();
    this.search=InputState.new({placeholder:"Search companions or collections"});
    this.search.on("change",(_e,cx)=>{this.query=this.search.value();this.offset=0;cx.notify()});
    this.schema=bindCompanions(crew());
    if(!this.desk.open&&this.mode==="world")this.tick(cx,1650);
  }
  tick(cx,ms){
    this.wakeup?.cancel();
    this.wakeup=cx.timer.after(ms,cx=>{
      this.wakeup=null;
      if(this.mode!=="world"||this.desk.open)return;
      if(!window()?.visible){this.tick(cx,3500);return}
      const wait=advance(this.actors,Date.now());
      this.tick(cx,wait);cx.notify();
    });
  }
  reset(cx){
    this.wakeup?.cancel();this.wakeup=null;
    freeze(this.actors,Date.now());
    if(this.mode==="world"&&!this.desk.open)this.tick(cx,1600);
    cx.notify();
  }
  close(){
    this.headerClock?.cancel();
    this.stageClock?.cancel();
    this.wakeup?.cancel();
    this.desk?.close();
  }
  back(){closeOverlay(this.overlay)}
  select(a,cx){
    this.selected=a.address;
    this.page=Math.floor(this.rows.indexOf(a)/pageSize);
    this.keyFocus.focus();cx.notify();
  }
  change(mode,cx){
    this.confirmRole=null;
    if(mode==="terminal"){this.back();return}
    if(mode!=="gallery")this.direct=false;
    if(mode==="desk"){
      this.desk.selected=this.selected;
      this.desk.go(true,cx);
    }else{
      if(this.desk.open){
        this.selected=this.desk.current;
        this.desk.go(false,cx);
      }
      this.mode=mode;
      this.sample=null;this.manual=null;
      if(mode==="gallery"){
        this.query="";this.offset=0;this.group="全部";
        this.search.set_value("");
      }else this.keyFocus.focus();
    }
    this.reset(cx);
  }
  splitHeader(pane){
    const p=panes().find(item=>item.pane===pane);
    if(!p)return div();
    const cleanPath=s=>s.replace(/^([a-z]:[\\/].*)$/i, win=>win.replace(/\\/g,"/"));
    const t=theme(),program=p.program,dir=cleanPath(p.cwd||""),base=cleanPath(home());
    const folder=dir===base?"~":dir.startsWith(base+"/")?"~"+dir.slice(base.length):dir;
    const name=p.name||(!program?.shell&&p.title!==p.terminal&&p.title!==program?.name?p.title:"");
    const path=folder.length>34?"…/"+folder.split("/").slice(-2).join("/"):folder;
    const label=[name,path].filter(Boolean).join("   ")||program?.name||p.mod||"";
    const head=row(7).id("split-"+pane).size_full().px(10).overflow_hidden()
      .on_hover((on,cx)=>{this.overSplit=on;cx.notify()})
      .on_click(()=>run("pane.focus",{pane})).text_color(p.focused||this.overSplit?t.foreground:t.muted);
    if(program?.icon)head.child(program.tint?svg(program.icon).size(14).flex_none().text_color(p.focused?t.accent:t.dim):image(program.icon).w(14).h(14).flex_none());
    const caption=div().flex_1().min_w(0).text_size(12.5).truncate().child(label);
    let hint=folder||label;
    let metrics;
    const a=p.status && sessionAgents().find(a=>a.pane===pane && a.address===p.terminal);
    if (a) {
      head.on_size_change((dim,cx)=>{
        const compact=dim.width/(settings().zoom||1)<365;
        if (this.compactHeader!==compact){this.compactHeader=compact;cx.notify()}
      });
      const seconds=a.since?Math.max(0,Math.floor((Date.now()-a.since)/1000)):null;
      const elapsed=seconds==null?"":seconds<60?seconds+"s":seconds<3600?Math.floor(seconds/60)+"m":Math.floor(seconds/3600)+"h "+Math.floor(seconds%3600/60)+"m";
      const model=program?.name||a.app;
      const state=({working:"运行",blocked:"等待",idle:"空闲",done:"完成于"})[a.status];
      const clock=elapsed?state+" "+elapsed+(a.status==="done"?"前":""):"";
      const tip=[model,clock].filter(Boolean).join(" · ");
      const detail=this.compactHeader?elapsed:tip;
      hint=hint+"\n"+tip;
      if (!this.overSplit && detail) metrics=div().min_w(0).max_w(240).truncate().text_size(11.5).text_color(a.status==="blocked"?t.blocked:t.muted).tooltip(tip).child(detail);
    }
    head.child(caption.tooltip(hint));
    if (metrics) head.child(metrics);
    const state=a?.status||p.status;
    if(state==="working")head.child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900));
    if(state==="blocked"||state==="done")head.child(div().size(7).rounded(4).bg(t[state]).tooltip(labels[state]));
    if(this.overSplit)for(const [icon,tip,action,direction] of [
      ["split-right","向右分屏","pane.split","right"],["split-down","向下分屏","pane.split","down"],
      [p.zoomed?"unzoom":"zoom",p.zoomed?"还原分屏":"放大分屏","pane.zoom"],["close","关闭分屏","pane.close"]
    ]){
      head.child(clickable("split-"+pane+"-"+icon,tip,(_e,cx)=>{
        cx.stop_propagation();run(action,direction?{pane,direction}:{pane});
      }).size(20).flex_none().rounded(4).justify_center().tooltip(tip).hover(s=>s.bg(t.hover))
        .child(svg("mods/pane/"+icon+".svg").size(14)));
    }
    return head;
  }
  nav(w,all,show){
    const t=theme(),n=all.filter(a=>a.status==="blocked").length;
    const gap=window()?.platform==="macos"&&!window()?.fullscreen?Math.ceil(83/(settings().zoom||1)):10;
    const terminal=show==="terminal";
    const glass=terminal&&/^glass(10|20|30)$/.test(layoutOptions().desktop_glass);
    const selected=glass?(t.perchGlassActive || t.selected):terminal?(t.perchPaper||t.background):t.raised;
    const r=row(0).h(34).w_full().flex_none().bg(glass?"#00000000":terminal?(t.chrome?.slice(0,7)||t.background):t.background)
      .when(!terminal,el=>el.border_b(1).border_color(t.border));
    const inset=gap>10?gap+2:14;
    const nav=row(2).w(Math.max(190,inset+57)).h_full().flex_none().pl(inset);
    const iconW=Math.max(17,Math.min(27,Math.floor((190-inset-6)/3)));
    for(const [key,label,icon] of [["terminal","终端","workspace-chrome/terminal"],["desk","会话管理","workspace-chrome/layers"],["world","动态","perch/pulse"]]){
      const name=show==="world"?({terminal:"Terminal",desk:"Sessions",world:"Activity"})[key]:label;
      const on=key===show,tip=key==="desk"&&n?name+" · "+n+(show==="world"?" pending":" 个待确认"):name;
      const button=clickable("nav-"+key,tip,(_e,cx)=>{
        if(on)return;
        if(this.overlay)this.change(key,cx);
        else openOverlay({mod:"perch",props:{desk:key==="desk"},kind:"dialog",frame:"none",width:1,height:1});
      }).tooltip(tip).relative().flex_none().w(iconW).h(22).rounded(5).justify_center()
        .bg(on?selected:"#00000000").text_color(on?t.foreground:t.muted)
        .hover(s=>s.bg(on?selected:t.hover).text_color(t.foreground))
        .child(svg("mods/"+icon+".svg").size(14));
      if(key==="desk"&&n)button.child(div().absolute().right(-2).top(-2).flex().items_center().justify_center()
        .rounded(6).h(12).min_w(12).px(2).bg(t.blocked).child(words(n>99?"99+":n,9,settings().dark?"#251a0f":"#ffffff").font_bold()));
      nav.child(button);
    }
    r.child(nav);
    if(show==="terminal")return r;
    if(w>570)r.child(words(show==="desk"?"会话收件箱":"Activity",13.5).font_semibold().ml(17));
    if(w>700)r.child(words(all.length+(show==="desk"?" 个会话":all.length===1?" session":" sessions"),12,t.muted).ml(10));
    if(show==="desk")return r;
    return r.child(fill()).pr(12).child(chip("close","Esc",()=>this.back()).tooltip("Back to terminal"));
  }
  controls(w){
    const t=theme(),n=this.rows.filter(a=>a.status==="blocked").length;
    const modes=row(2).flex_none().rounded(7).p(2).bg(t.surface);
    for(const [id,name] of [["world","Scenes"],["gallery","Collection"]])
      modes.child(chip(id,name,(_e,cx)=>this.change(id,cx),this.mode===id));
    const bar=row(7).w_full().px(w<690?8:12).flex_none().h(39).bg(t.perchPaper||t.background).child(modes);
    const lands=row(w<780?1:4);
    for(const [id] of scenes)lands.child(chip("scene-"+id,landNames[id],(_e,cx)=>{
      this.land=id;setShared("perch.scene",id);cx.notify();
    },this.land===id).px(w<890?5:8));
    if(this.mode==="world"&&w>=805)bar.child(lands);
    if(this.mode==="gallery"&&w>630)bar.child(words("Choose a companion to preview its moves",12,t.muted).ml(9));
    bar.child(fill());
    if(n)bar.child(chip("next-wait","Needs input · "+n+"  ›",(_e,cx)=>{
      const pending=this.rows.filter(r=>r.status==="blocked");
      if(!pending.length)return;
      const next=pending[(pending.findIndex(r=>r.address===this.selected)+1)%pending.length];
      this.select(next,cx);
      if(this.mode!=="world")this.change("world",cx);
    }).bg(t.surface).text_color(t.blocked));
    const box=v_flex().w_full().flex_none().bg(t.perchPaper||t.background).child(bar);
    if(this.mode==="world"&&w<805)
      box.child(lands.id("scene-tabs").h(33).px(8).w_full().overflow_x_scrollbar().when(w>=510,el=>el.justify_center()));
    return box;
  }
  aim(point,cx){
    const now=Date.now();
    if(!steer(this.actors,this.selected,point,now,false))return;
    this.keyFocus.focus();
    this.tick(cx,advance(this.actors,now));
    cx.notify();
  }
  drawActor(a,actor,w,h){
    const chosen=this.selected===a.address;
    const target=actor.to||actor;
    const size=artWidth(w,h)*(.84+(target.y-475)/1670);
    const x=target.x*w/1672,y=target.y*h/941;
    const moving=!!actor.to;
    const clip=moving?(actor.to.x>actor.x?1:2):pose(a);
    const tip=[caption(a),title(a),petName(a.pet),status(a)].join("  /  ");
    const tile=place(x-size/2,y-size*1.08,size,size*1.08).id("pet-"+a.address).cursor_pointer()
      .on_mouse_down("left",stop).on_click((e,cx)=>{if(e.click_count>=2)jump(a);else this.select(a,cx)})
      .accessibility_label(tip).tooltip(tip);
    const motion={duration:moving?actor.duration:1,easing:"linear"};
    tile.transition("left",motion).transition("top",motion);
    tile.child(place(size*.09,size*.945,size*.82,size*.155).rounded(30).bg(chosen?"#ffe1a96b":"#14112062")
      .when(chosen,el=>el.border(1.5).border_color("#fff1bc")));
    tile.child(place(0,0,size,size*1.08).child(art(a.pet,clip).size_full()));
    if(chosen){
      const tag=caption(a);
      const width=Math.min(178,Math.max(85,tag.length*6.7+29),w-18);
      const labelX=Math.max(6,Math.min(w-width-6,x-width/2));
      tile.child(place(labelX-x+size/2,-28,width,23).rounded(7).bg("#141724e8")
        .flex().items_center().justify_center().px(8).child(words(tag,11.6,"#fffaf0").font_semibold().truncate()));
    }
    if(a.status==="blocked"||a.status==="done"){
      const wait=a.status==="blocked";
      tile.child(bubble(Math.round(size*.81),0,wait));
    }
    return tile;
  }
  world(current,visible){
    const t=theme(),zoom=settings().zoom||1,w=Math.round(this.w/zoom),h=Math.round(this.h/zoom);
    const view=div().id("field").relative().overflow_hidden().flex_1().min_h(0).w_full().bg("#17263a")
      .track_focus(this.keyFocus)
      .on_size_change((dim,cx)=>{
        const width=Math.round(dim.width),height=Math.round(dim.height);
        if(width&&height&&(width!==this.w||height!==this.h)){this.w=width;this.h=height;cx.notify()}
      }).on_mouse_down("left",(e,cx)=>{
        if(!current||!e.local_position||!e.bounds)return;
        const p=e.local_position;
        this.aim({x:1672*p.x/e.bounds.width,y:941*p.y/e.bounds.height},cx);
      }).on_key_down((e,cx)=>{
        const delta={left:[-132,0],right:[132,0],up:[0,-120],down:[0,120]}[e.keystroke];
        if(!current)return;
        if(e.keystroke==="enter"){cx.stop_propagation();jump(current);return}
        if(!delta)return;
        const a=this.actors.find(x=>x.id===current.address);
        if(!a)return;
        const p=at(a,Date.now());cx.stop_propagation();
        this.aim({x:p.x+delta[0],y:p.y+delta[1]},cx);
      });
    const ratio=2;
    const iw=Math.max(w,h*ratio),ih=iw/ratio;
    view.child(place((w-iw)/2,(h-ih)/2,iw,ih).child(image("mods/perch/lands/"+this.land+".png").size_full()));
    view.child(sky(this.land,w,h,zoom));
    for(const [i,a] of visible.entries()){
      const actor=this.actors[i];
      if(actor.goal)view.child(place(actor.goal.x*w/1672-9,actor.goal.y*h/941-4,18,8).rounded(6).border(2).border_color("#fff9ce"));
      view.child(this.drawActor(a,actor,w,h));
    }
    const bottom=row(6).flex_none().w_full().px(12).h(54).bg(t.perchPaper||t.background).border_t(1).border_color(t.border);
    if(!current){
      view.child(place(w*.5-43,h*.64,86,93).child(art(activeRoles(shared("perch.removedRoles"))[0],0).size_full()));
      bottom.child(words("Open a terminal to meet your companion",13,t.muted)).child(fill())
        .child(chip("empty-party","Collection",(_e,cx)=>this.change("gallery",cx)))
        .child(chip("empty-end","Back to terminal",()=>this.back(),true));
      return [view,bottom];
    }
    const captionLine=[petName(current.pet),current.address,current.helper?"Subagent":app(current),status(current)].filter(Boolean).join("  ·  ");
    const primary=[current.space_name,title(current)].filter(Boolean).join("  /  ");
    const n=Math.ceil(this.rows.length/pageSize);
    if(n>1)for(const dir of [-1,1]){
      view.child(chip("step"+dir,dir===1?"›":"‹",(_e,cx)=>{
        this.select(this.rows[(this.page+n+dir)%n*pageSize],cx);
      }).absolute().left(dir===1?w-47:11).top(h*.49).w(36).h(42).bg("#17213aba").text_color("#ffffff").text_size(21)
        .tooltip((dir===1?"Next group":"Previous group")+" · "+(this.page+1)+" / "+n));
    }
    bottom.child(v_flex().gap(3).flex_1().min_w(0)
      .child(row(8).child(words(primary,13).font_semibold().truncate().tooltip(primary).min_w(0))
        .child(words(status(current),12,t[current.status]||t.muted).flex_none()))
      .child(words(captionLine,12,t.muted).truncate()));
    bottom.child(chip("swap","Swap",(_e,cx)=>this.change("gallery",cx)).bg(t.surface));
    if(w>=790)bottom.child(chip("inspect","Moves",(_e,cx)=>{
      this.change("gallery",cx);this.sample=current.pet;this.manual=pose(current);
    }).bg(t.surface));
    bottom.child(chip("enter",current.pane?"Terminal":"Preview agent",()=>jump(current),true).tooltip(primary));
    return [view,bottom];
  }
  gallery(current,w,h){
    const t=theme(),narrow=w<800,detailW=narrow?201:Math.min(320,w*.29);
    const available=activeRoles(shared("perch.removedRoles"));
    const list=available.filter(p=>matches(p,this.query,this.group));
    const cols=Math.max(2,Math.min(7,Math.floor((w-detailW-48)/116)));
    const per=cols*Math.max(1,Math.min(5,Math.floor((h-220)/111)));
    const pages=Math.max(1,Math.ceil(list.length/per));
    const page=Math.min(this.offset,pages-1);
    const selected=available.find(p=>p.slug===this.sample?.slug)||current?.pet||available[0];
    if(this.confirmRole?.slug!==selected.slug)this.confirmRole=null;
    const holder=v_flex().flex_1().min_h(0).min_w(0).gap(7);
    const search=Input.new(this.search).flex_1().min_w(0).bg(t.surface).text_color(t.foreground)
      .text_size(12.5).h(30).px(9).border(1).border_color(t.border).rounded(6);
    holder.child(row(8).h(32).flex_none().child(search).child(words(list.length+" / "+available.length,12,t.muted))
      .child(chip("clear","Reset",(_e,cx)=>{this.query="";this.offset=0;this.group="全部";this.search.set_value("");cx.notify()}))
      .when(available.length<roles.length,el=>el.child(chip("restore-roles","Restore all ("+(roles.length-available.length)+")",(_e,cx)=>{
        this.confirmRole=null;setShared("perch.removedRoles",[]);cx.notify();
      }).tooltip("Return all removed companions to the collection"))));
    const filters=row(4).id("series").h(31).flex_none().w_full().overflow_x_scrollbar();
    for(const tag of groups)filters.child(chip("tag-"+tag,groupName(tag),(_e,cx)=>{this.group=tag;this.offset=0;cx.notify()},this.group===tag).px(8));
    holder.child(filters);
    const cells=v_flex().id("gallery-"+page).gap(8).flex_1().min_h(0).overflow_y_scrollbar();
    if(!list.length)cells.child(words("No matches. Try another name or collection.",14,t.muted).mt(14));
    for(let i=page*per;i<Math.min((page+1)*per,list.length);i+=cols){
      const line=row(8).h(103).flex_none().w_full();
      for(let j=i;j<i+cols;j++){
        if(j>=list.length){line.child(fill().flex_basis(0));continue}
        const pet=list[j],owner=this.rows.find(a=>a.pet.slug===pet.slug);
        const info=owner?caption(owner):groupName(pet.tags.at(-1));
        const active=selected.slug===pet.slug;
        line.child(v_flex().id("card-"+pet.slug).h(103).flex_1().flex_basis(0).min_w(0).gap(2).rounded(10)
          .bg(active?t.selected:t.surface).border(1).border_color(active?t.accent:t.border).px(5).items_center().justify_center()
          .cursor_pointer().hover(s=>s.bg(t.hover)).accessibility_label(petName(pet)+" · "+info)
          .tooltip(petName(pet)+" · "+pet.slug+" · "+pet.creator).on_click((e,cx)=>{
            this.confirmRole=null;this.sample=pet;this.manual=0;cx.notify();
            if(e.click_count>=2&&current)this.putOn(current,pet,cx);
          }).child(art(pet,0).w(59).h(64))
          .child(words(petName(pet),12,active?t.accent:t.foreground).font_semibold().truncate())
          .child(words(info,11,t.muted).truncate()));
      }
      cells.child(line);
    }
    holder.child(cells).child(row(6).flex_none().justify_center().child(chip("prev","‹ Previous",(_e,cx)=>{this.offset=(page+pages-1)%pages;cx.notify()}))
      .child(words((page+1)+" / "+pages,12,t.muted))
      .child(chip("next","Next ›",(_e,cx)=>{this.offset=(page+1)%pages;cx.notify()})));
    const identity=selected.slug===current?.pet.slug;
    const partner=current&&!identity?this.partner(current,selected):"";
    const action=this.manual??(identity?pose(current):0);
    const size=Math.min(200,Math.max(90,(h-400)*.58));
    const panel=v_flex().id("preview").overflow_y_scrollbar().flex_none().w(detailW).rounded(13)
      .border(1).border_color(t.border).bg(t.surface).p(narrow?9:14).gap(8);
    panel.child(words(petName(selected),15).font_semibold().truncate()).child(words(selected.tags.map(groupName).join(" / ")+"  ·  "+selected.creator,12,t.muted).truncate())
      .child(row().justify_center().flex_none().h(size*1.08).child(art(selected,action).w(size).h(size*1.08)));
    for(let i=0;i<9;i+=3)panel.child(row(4).flex_none().children(moves.slice(i,i+3).map((name,j)=>
      chip("motion-"+(i+j),name,(_e,cx)=>{this.manual=i+j;cx.notify()},action===i+j).px(3).flex_1())));
    if(current){
      panel.child(words(caption(current),12,t.muted).truncate());
      panel.child(chip("apply",identity?(this.direct?"Back to terminal":"Back to scene"):partner?"Swap companions":"Choose companion",(_e,cx)=>this.putOn(current,selected,cx),true).h(29));
      if(partner)panel.child(words("Paired with "+partner,12,t.muted).truncate());
    }
    if(available.length>1&&list.includes(selected)){
      const armed=this.confirmRole?.slug===selected.slug;
      const label=armed?"Confirm remove":"Remove companion";
      panel.child(chip("delete-role",label,(_e,cx)=>{
        if(this.confirmRole?.slug!==selected.slug){
          this.confirmRole={slug:selected.slug,at:Date.now()};cx.notify();return;
        }
        if(Date.now()-this.confirmRole.at<600)return;
        this.confirmRole=null;
        const i=list.indexOf(selected);
        this.sample=list[i+1]||list[i-1];this.manual=0;
        this.offset=Math.min(page,Math.max(0,Math.ceil((list.length-1)/per)-1));
        setShared("perch.removedRoles",roles.filter(p=>p===selected||!available.includes(p)).map(p=>p.slug));
        cx.notify();
      }).text_color(t.ansi1).accessibility_label(label+" · "+petName(selected))
        .tooltip("Remove "+petName(selected)+" from this collection. Restore all brings it back.")
        .when(armed,el=>el.bg(t.ansi1+"1a").on_mouse_down_out((_e,cx)=>{this.confirmRole=null;cx.notify()})));
    }
    return h_flex().flex_1().w_full().min_h(0).items_stretch().p(narrow?8:12).gap(narrow?8:12).bg(t.perchPaper||t.background).child(holder).child(panel);
  }
  // Who trades places when `current` takes `pet`: only a holder in the same list, a session for a
  // session and a workspace for a terminal without an agent. Anyone else keeps wearing it.
  partner(current,pet){
    if(!current.own){
      const other=this.rows.find(a=>a!==current&&!a.own&&a.pet.slug===pet.slug);
      return other?caption(other):"";
    }
    const held=shared("perch.workspaceRoles").filter(Array.isArray).find(e=>e[1]===pet.slug&&e[0]!==current.space);
    return held?this.rows.find(a=>a.space===held[0])?.space_name||"another workspace":"";
  }
  putOn(current,pet,cx){
    if(current.own){
      // A terminal without an agent wears its workspace's companion: choosing one changes the workspace's.
      const spaces=shared("perch.workspaceRoles").filter(Array.isArray).map(e=>[...e]);
      const mine=spaces.find(e=>e[0]===current.space),other=spaces.find(e=>e[1]===pet.slug);
      if(other)other[1]=mine[1];
      mine[1]=pet.slug;
      setShared("perch.workspaceRoles",spaces);
    }else{
      // Sessions trade their own draws, not a companion borrowed from a workspace.
      for(const a of this.rows)if(a.own)a.pet=a.own;
      this.schema=swap(this.rows,current,pet);setShared("perch.roles",this.schema);
    }
    if(this.direct)this.back();else this.change("world",cx);
  }
  render(){
    if(this.workspaces){
      begin(this.stage);
      return this.workspaces.render(limit=>companion(limit,this.stage));
    }
    if(props()?.pane)return this.splitHeader(props().pane);
    if(props()?.quick)return this.projectMenu();
    if(props()?.wall)return this.wallPicker();
    if(props()?.toolbar)return this.tools();
    // The collapsed row is only a target for the pointer. The preview reuses the same controls.
    if(!this.overlay&&!props()?.strip&&layout()?.children?.find(n=>n.id==="title-strip")?.size?.px===4)return div().size_full();
    const zoom=settings().zoom||1,w=Math.round(this.width/zoom),h=Math.round(this.height/zoom);
    const resize=(dim,cx)=>{
      const width=Math.round(dim.width),height=Math.round(dim.height);
      if(!width||!height)return;
      if(this.desk&&!this.desk.ready)this.desk.refresh(cx);
      if(this.width!==width||this.height!==height){this.width=width;this.height=height;cx.notify()}
    };
    const all=crew();
    if(!this.overlay||!this.desk)return this.nav(w,all,"terminal").on_size_change(resize)
      .when(!!props()?.strip,el=>el.on_mouse_down("left",stop));
    this.rows=all;
    this.schema=bindCompanions(all);
    this.desk.rows=all;
    if(this.desk.open)return this.desk.render(w,h,this.nav(w,all,"desk"),this.wallButton("desk")).on_size_change(resize);
    const current=all.find(r=>r.address===this.selected)||all.find(r=>r.focused)||all[0];
    this.selected=current?.address;
    this.page=current?Math.floor(all.indexOf(current)/pageSize):0;
    const visible=all.slice(this.page*pageSize,(this.page+1)*pageSize);
    this.actors=sync(this.actors,visible,Date.now());
    const root=v_flex().size_full().overflow_hidden().bg(theme().perchPaper||theme().background).on_size_change(resize)
      .child(this.nav(w,all,"world")).child(this.controls(w));
    if(this.mode==="gallery")root.child(this.gallery(current,w,h));
    else root.children(this.world(current,visible));
    return root;
  }
}
