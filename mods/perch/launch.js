import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { scenes } from "./model.js";
import { settings, props, closeOverlay, openOverlay, readTextFile, writeTextFile, setShared, appHome, window, checking, exec, focused, layout, layoutOptions, notify, pickFiles, run, shared, spaces, theme } from "herdr";

export const nativeWindows = () => window()?.platform === "windows" && !settings().wsl;
export function localPath(value) {
  if (typeof value !== "string" || /[\0\r\n]/.test(value)) return false;
  return nativeWindows() ? /^[a-z]:[\\/]/i.test(value) : value.startsWith("/") && !value.startsWith("//");
}

// Commands run in the WSL guest when enabled, but appHome() stays on the host.
export async function guestHome() {
  const base = appHome();
  if (window()?.platform !== "windows" || nativeWindows()) return base;
  const path = await exec("wslpath", ["-u", base], {timeout:5000});
  if (path.code !== 0 || !path.stdout.startsWith("/")) throw new Error("WSL 无法访问 Herdr 目录");
  return path.stdout.trimEnd();
}
// 原生 Windows 上最近一次跑通脚本的启动器，给用户的终端命令用同一个。
let launcher = null;
export const pythonLauncher = () => launcher;
export async function runPython(script, arg, timeout = 14000) {
  const argv = ["-B", "-Es", "-X", "utf8", await guestHome() + "/mods/perch/" + script, arg];
  const options = {timeout};
  if (!nativeWindows()) return exec("python3", argv, options);
  const ran = (name, out) => {
    if (out.code === 0) launcher = name;
    return out;
  };
  try {
    return ran("py -3", await exec("py", ["-3", ...argv], options));
  } catch (error) {
    // Only retry a missing launcher. Never repeat a command that started.
    if (!String(error).includes("cannot run py:")) throw error;
    return ran("python", await exec("python", argv, options));
  }
}

export function codexArgs() {
  const palette = settings().dark ? "nord" : "github";
  return ["codex", "--no-daemon", "-c", 'tui.theme="' + palette + '"'];
}

export function claudeArgs() {
  return ["claude", "--settings", JSON.stringify({theme:settings().dark?"dark-ansi":"light-ansi"})];
}

function start(argv) {
  const active = spaces().find(s => s.active);
  const args = { argv };
  if (active) run("tab.new", { space: active.id, ...args });
  else run("space.new", { machine: "", ...args });
}

async function selectImage(page, path) {
  if (!path) path = (await pickFiles({ prompt: page==="desk"?"用作会话管理背景":"用作终端背景", multiple: false }))?.[0];
  if (!path || shared("layout")!=="perch") return;
  if (!localPath(path)) throw new Error("请选择本机图片");
  if (window()?.platform !== "macos") {
    const result = await runPython("wallpaper.py", path);
    if (result.code !== 0) throw new Error("无法导入图片，请检查 PNG、JPEG 文件和背景目录权限");
    const selected = JSON.parse(result.stdout);
    if (!localImage(selected.path) || !(selected.ratio > 0) || !Number.isFinite(selected.ratio))
      throw new Error("图片格式或尺寸无效");
    return shared("layout")==="perch" ? selected : null;
  }
  const info = await exec("/usr/bin/sips", ["-g", "format", "-g", "pixelWidth", "-g", "pixelHeight", path]);
  const format = info.stdout.match(/^\s+format: (png|jpeg)$/m)?.[1];
  if (info.code !== 0 || !format || !/pixelWidth: [1-9]/.test(info.stdout) || !/pixelHeight: [1-9]/.test(info.stdout)) {
    notify({ title: "请选择有效的 PNG 或 JPEG 图片", level: "warning" });
    return;
  }
  const base = appHome() + "/backgrounds/";
  let filename = path.slice(base.length);
  if (!path.startsWith(base) || !/^[\w.-]+\.(png|jpe?g)$/i.test(filename)) {
    filename = "perch-" + Date.now() + (format === "png" ? ".png" : ".jpg");
    const dir = await exec("/bin/mkdir", ["-p", base]);
    if (dir.code !== 0) throw new Error("无法创建背景目录");
    const copy = await exec("/bin/cp", ["-n", path, base + filename]);
    if (copy.code !== 0) throw new Error("无法复制图片，原背景已保留");
  }
  if (shared("layout")!=="perch") return;
  const width=Number(info.stdout.match(/pixelWidth: (\d+)/)[1]);
  const height=Number(info.stdout.match(/pixelHeight: (\d+)/)[1]);
  return {path:"backgrounds/"+filename,ratio:width/height};
}

const landPath = id => "mods/perch/lands/" + id + ".png";
const deskDefault = {path:landPath("aurora"),ratio:2};
const localImage = path => /^backgrounds\/[\w.-]+\.(png|jpe?g)$/i.test(path);
export function deskImage(){
  const selected=shared("perch.deskImage");
  if(!selected||!Number.isFinite(selected.ratio)||selected.ratio<=0||typeof selected.path!=="string")return deskDefault;
  const valid=scenes.some(([key])=>landPath(key)===selected.path)||localImage(selected.path);
  return valid?selected:deskDefault;
}
const glassOn = ()=>Boolean(layoutOptions().desktop_glass&&layoutOptions().desktop_glass!=="glassOff");
const usesImage = value=>["faint","normal","clear"].includes(value);
function optionKey(page){return page==="desk"?"desk_wallpaper":"wallpaper"}

// Use the same per-layout choice as Settings → Look. Compare before writing
// so a concurrent settings change cannot be lost.
async function setOption(key,value){
  const restore=key==="wallpaper"&&glassOn();
  if(shared("layout")!=="perch"||(!restore&&layoutOptions()[key]===value))return;
  const file=appHome()+"/settings.json";
  const before=await readTextFile(file);
  const config=JSON.parse(before??"{}");
  config.layouts??={};
  config.layouts.perch??={};
  if(restore)config.layouts.perch.desktop_glass="glassOff";
  config.layouts.perch[key]=value;
  if(shared("layout")==="perch")await writeTextFile(file,JSON.stringify(config,null,2)+"\n",before);
}
async function applyImage(page,selection,level=layoutOptions()[optionKey(page)]){
  if(shared("layout")!=="perch"||!selection)return;
  if(page==="desk")setShared("perch.deskImage",selection);
  else{
    const tree=layout();
    tree.background={image:selection.path,fit:"cover"};
    run("layout.set",{layout:tree});
  }
  await setOption(optionKey(page),usesImage(level)?level:"faint");
}
function tool(id,icon,label,action,press){
  const t=theme();
  return h_flex().id(id).size(29).flex_none().rounded(6).items_center().justify_center()
    .accessibility_label(label).tooltip(label).text_color(t.muted).cursor_pointer()
    .on_mouse_down("left",(e,cx)=>{cx.stop_propagation();press?.(e)}).on_click(action)
    .hover(s=>s.bg(t.hover).text_color(t.foreground)).child(svg("mods/"+icon+".svg").size(16));
}
function projectHere() {
  const space=spaces().find(s=>s.active), cwd=focused()?.cwd || space?.folder;
  if (space?.machine!==null || !localPath(cwd)) return null;
  return {space:space.id,cwd};
}

// Inspect manifests as text. Never evaluate a project or interpolate its scripts into a shell.
async function projectCommands(cwd) {
  const git=await exec("git",["--no-optional-locks","-c","core.fsmonitor=false","rev-parse","--show-toplevel"],{cwd,timeout:4000});
  const root=git.code===0?git.stdout.replace(/\r?\n$/,""):null;
  const folders=root && root!==cwd?[cwd,root]:[cwd];
  for (const folder of folders) {
    const items=[];
    const swift=await readTextFile(folder+"/Package.swift");
    if (swift!=null) {
      items.push(["测试",["swift","test"]],["构建",["swift","build"]]);
      const targets=[...swift.matchAll(/\.executableTarget\s*\(\s*name\s*:\s*"([A-Za-z0-9_][\w-]*)"/g)].map(m=>m[1]);
      const target=targets.length===1?targets[0]:targets.find(k=>k.toLowerCase()===folder.split(/[\\/]/).at(-1).toLowerCase());
      if(target) items.push(["运行",["swift","run",target]]);
      return {folder,items};
    }
    const pkg=await readTextFile(folder+"/package.json");
    if (pkg!=null) {
      const doc=JSON.parse(pkg), scripts=doc?.scripts??{};
      let runner=String(doc?.packageManager??"").split("@")[0];
      if (!["npm","pnpm","yarn","bun"].includes(runner)) {
        runner="npm";
        // Test filenames only. Lockfiles routinely exceed Herdr's text read limit.
        const locks=[["pnpm-lock.yaml","pnpm"],["yarn.lock","yarn"],["bun.lock","bun"]];
        if(nativeWindows()){
          const probe=await exec("powershell.exe",["-NoProfile","-NonInteractive","-Command",
            "'pnpm-lock.yaml','yarn.lock','bun.lock' | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1"],{cwd:folder,timeout:5000});
          if(probe.code!==0)throw new Error("无法检查项目锁文件");
          runner=locks.find(([file])=>file===probe.stdout.trim())?.[1]??"npm";
        }else for(const [file,name] of locks) {
          if((await exec("test",["-f",folder+"/"+file])).code===0){runner=name;break}
        }
      }
      for (const [title,key] of [["测试","test"],["构建","build"],["启动服务",scripts.dev?"dev":"start"]])
        if (typeof scripts[key]==="string" && scripts[key].trim()) items.push([title,[runner,"run",key]]);
    }
    if (!items.length) {
      const make=await readTextFile(folder+"/Makefile");
      const targets=new Set([...(make||"").matchAll(/^(test|build|dev|run|start)\s*:/gm)].map(m=>m[1]));
      for (const [title,key] of [["测试","test"],["构建","build"],["启动",["dev","start","run"].find(k=>targets.has(k))]])
        if (key && targets.has(key)) items.push([title,["make",key]]);
    }
    if (items.length) return {folder,items};
  }
  return {folder:cwd,items:root?[["仓库状态",["git","status","-sb"]],["变更统计",["git","diff","--stat"]]]:[]};
}

export class Launcher extends View {
  wallpaper(cx,page="terminal",choice="file"){
    if(checking()||this.choosing)return;
    this.choosing=true;
    cx.spawn(async cx=>{
      try{
        if(page==="terminal"&&choice==="auto_hide_bar"){
          await setOption(choice,!layoutOptions().auto_hide_bar);
        }else if(page==="terminal"&&choice.startsWith("glass")){
          await setOption("desktop_glass",choice);
        }else if(page==="terminal"&&choice==="desk"){
          const level=layoutOptions().desk_wallpaper;
          if(!usesImage(level))return;
          const selected=deskImage();
          const image=localImage(selected.path)?await selectImage(page,appHome()+"/"+selected.path):selected;
          if(!image)return;
          await applyImage(page,image,level);
        }else if(page==="desk"&&choice==="terminal"){
          const path=layout()?.background?.image,level=layoutOptions().wallpaper;
          if(glassOn()||!usesImage(level)||!path)return;
          const selection=scenes.some(([key])=>landPath(key)===path)?{path,ratio:2}:
            localImage(path)?await selectImage(page,appHome()+"/"+path):null;
          if(!selection||shared("layout")!=="perch")return;
          await setOption(optionKey(page),level);
          if(shared("layout")==="perch")setShared("perch.deskImage",selection);
        }else if(choice==="file"){
          const selection=await selectImage(page);
          if(!selection)return;
          await applyImage(page,selection);
        }else if(scenes.some(([key])=>key===choice)){
          await applyImage(page,{path:landPath(choice),ratio:2});
        }else await setOption(optionKey(page),choice);
        if(props()?.wall)closeOverlay(props().overlay);
      }catch(error){
        notify({title:"外观设置未保存",body:String(error),level:"error"});
      }finally{this.choosing=false;cx.notify();}
    });
  }
  wallButton(page){
    const label=page==="desk"?"会话管理背景":"终端外观";
    const zoom=settings().zoom||1;
    return tool("wall-"+page,"perch/photo",label,()=>{
      if(shared("layout")!=="perch")return;
      openOverlay({mod:"perch",kind:"popup",frame:"none",at:this.wallAnchor||"pointer",
        width:336,height:page==="desk"?286:396,props:{wall:page}});
      this.wallAnchor=null;
    },e=>{
      const x=e.position.x-(e.local_position?.x??14*zoom);
      const y=e.position.y-(e.local_position?.y??14*zoom);
      this.wallAnchor={x:Math.max(4,x-307*zoom),y:page==="desk"?34*zoom:Math.max(4,y-403*zoom)};
    });
  }
  loadProject(cx) {
    this.project=projectHere();
    if (!this.project) {this.message="请先选中本机项目终端";return}
    cx.spawn(async cx=>{
      try {
        this.presets=await projectCommands(this.project.cwd);
        if (!this.presets.items.length) this.message="未发现可运行的项目命令";
      } catch {
        this.message="项目读取失败，请检查路径或清单格式";
      }
      cx.notify();
    });
  }
  projectMenu(){
    const t=theme(), folder=this.presets?.folder || this.project?.cwd || "";
    const panel=v_flex().size_full().rounded(12).bg(t.popover).p(13).gap(6).border(1).border_color(t.border)
      .child(h_flex().items_center().gap(8).child(div().text_size(14).font_semibold().text_color(t.foreground).child("项目命令"))
        .child(div().flex_1()).child(div().text_size(11).text_color(t.dim).child("在新标签页运行"))
        .child(tool("dismiss","workspace-chrome/x","关闭",()=>closeOverlay(props().overlay))))
      .child(div().truncate().text_color(t.muted).text_size(11.5).tooltip(folder).child(folder.length>45?"…/"+folder.split(/[\\/]/).slice(-2).join("/"):folder));
    if (this.message || !this.presets) panel.child(div().pt(12).text_size(13).text_color(t.muted).child(this.message||"读取项目中…"));
    for (const [label,argv] of this.presets?.items||[]) {
      const command=argv.join(" ");
      panel.child(h_flex().id("quick-"+command).h(33).flex_none().px(10).gap(10).items_center().rounded(6).bg(t.raised)
        .hover(x=>x.bg(t.hover)).cursor_pointer().accessibility_label(label+" "+command).tooltip(command)
        .on_click(()=>{
          const now=projectHere();
          if (!now || now.space!==this.project.space || now.cwd!==this.project.cwd || shared("layout")!=="perch") {
            notify({title:"工作目录已变化，请重新选择命令",level:"warning"});return;
          }
          closeOverlay(props().overlay);
          run("tab.new",{space:now.space,folder,name:label+" · "+folder.split(/[\\/]/).at(-1),argv});
        })
        .child(div().text_color(t.foreground).text_size(13).child(label))
        .child(div().flex_1().truncate().text_right().text_color(t.accent).text_size(12).child(command)));
    }
    return panel;
  }
  wallPicker(){
    const page=props().wall,t=theme();
    const other=page==="desk"?"terminal":"desk";
    const copy=other==="desk"?usesImage(layoutOptions().desk_wallpaper):
      !glassOn()&&usesImage(layoutOptions().wallpaper)&&!!layout()?.background?.image;
    const source=other==="desk"?"会话":"终端";
    const current=page==="desk"?deskImage().path:layout()?.background?.image;
    const panel=v_flex().size_full().rounded(12).bg(t.popover).p(14).gap(10).border(1).border_color(t.border)
      .child(h_flex().items_center().h(25).flex_none().child(div().font_semibold().text_size(14).text_color(t.foreground)
        .child(page==="desk"?"会话管理背景":"终端外观")).child(div().flex_1())
        .when(copy,el=>el.child(
          h_flex().id("copy-"+other+"-wall").items_center().h(24).px(8).mr(5).rounded(5).cursor_pointer()
            .accessibility_label("使用"+source+"背景图和亮度").tooltip("复制当前图片和亮度，之后仍可单独更换")
            .hover(s=>s.bg(t.hover)).text_size(12).text_color(t.accent).child("用"+source+"同款")
            .on_mouse_down("left",(_e,cx)=>cx.stop_propagation()).on_click((_e,cx)=>this.wallpaper(cx,page,other))))
        .child(tool("dismiss","workspace-chrome/x","关闭",()=>closeOverlay(props().overlay))));
    const pick=(key,label)=>h_flex().id("pick-"+key).cursor_pointer().accessibility_label(label)
      .on_mouse_down("left",(_e,cx)=>cx.stop_propagation()).on_click((_e,cx)=>this.wallpaper(cx,page,key))
      .justify_center().items_center().min_w(0).flex_1().flex_basis(0).rounded(7).hover(s=>s.bg(t.hover));
    const segments=key=>{
      const row=h_flex().h(33).flex_none().rounded(8).p(3).gap(2).bg(t.background);
      const selected=key==="wallpaper"&&glassOn()?null:layoutOptions()[key];
      for(const {value,label} of layout().options[key].choices){
        const active=selected===value;
        row.child(pick(value,label).bg(active?t.raised:"#00000000")
          .child(div().text_size(12.5).text_color(active?t.accent:t.muted).child(label)));
      }
      return row;
    };
    const choices=[...scenes,["file","本地图片…"]];
    for(let i=0;i<6;i+=3){
      const row=h_flex().gap(6).h(76).flex_none();
      for(const [key,label] of choices.slice(i,i+3)){
        const local=key==="file";
        const on=(page==="desk"||!glassOn())&&usesImage(layoutOptions()[optionKey(page)])&&(local?current?.startsWith("backgrounds/"):landPath(key)===current);
        const thumb=div().w(86).h(43).rounded(4).overflow_hidden().flex().justify_center().items_center().bg(t.surface);
        if(local)thumb.child(svg("mods/perch/photo.svg").size(21).text_color(t.muted));
        else thumb.child(image(landPath(key)).size_full());
        row.child(pick(key,label).flex_col().gap(4).border(1).border_color(on?t.accent:"#00000000")
          .child(thumb).child(div().text_size(12).text_color(on?t.accent:t.foreground).child(label)));
      }
      panel.child(row);
    }
    panel.child(segments(optionKey(page)));
    if(page==="terminal"){
      panel.child(h_flex().h(15).flex_none().items_center()
        .child(div().text_size(12.5).font_medium().child("桌面毛玻璃"))
        .child(div().flex_1())
        .child(div().text_size(11.5).text_color(t.muted).child(window()?.platform==="macos"?"侧栏与终端 · 关闭后恢复壁纸":"模糊效果取决于桌面环境")));
      panel.child(segments("desktop_glass"));
      const on=layoutOptions().auto_hide_bar===true;
      const label="自动隐藏顶栏";
      panel.child(h_flex().h(33).flex_none().child(
        pick("auto_hide_bar",label+(on?"，已开启":"，已关闭")).h_full().px(5).gap(8)
          .tooltip("移到窗口上沿显示，移开后收起")
          .child(div().text_size(13).text_color(t.foreground).child(label))
          .child(div().flex_1().text_size(11.5).text_color(t.muted).child("移到上沿显示"))
          .child(h_flex().w(32).h(19).p(2).rounded(10).bg(on?t.accent:t.dim)
            .when(on,el=>el.justify_end()).child(div().size(15).rounded(8).bg("#ffffff")))));
    }
    return panel;
  }

  tools() {
    const t = theme();
    // Herdr paints IME preedit with the opaque RGB and reports it via OSC 11.
    // Keep both neutral while the root alone paints the desktop.
    const choice=layoutOptions().desktop_glass;
    const glass=/^glass(10|20|30)$/.test(choice);
    const key=glass?(settings().dark?"#30303100":"#e3e0d900"):"off";
    // A layout write can lose a concurrent edit. Check the saved value again after the echo settles.
    if(choice && !checking() && shared("layout")==="perch" &&
       (this.material!==key || Date.now()-this.materialAt>=1000)){
      this.material=key;
      this.materialAt=Date.now();
      const tree=layout();
      if(glass && (!tree.window_blur || tree.colors?.background!==key)){
        tree.window_blur=true;
        tree.colors={...tree.colors,background:key};
        run("layout.set",{layout:tree});
      }else if(!glass && tree.window_blur){
        delete tree.window_blur;
        if(tree.colors){
          delete tree.colors.background;
          if(!Object.keys(tree.colors).length)delete tree.colors;
        }
        run("layout.set",{layout:tree});
      }
    }
    const active = spaces().find(s => s.active);
    const canOpen = active?.machine === null && focused()?.terminal && localPath(focused()?.cwd);
    const divider=()=>div().mx(2).w(1).h(13).flex_none().bg(t.border);
    const finder=tool("perch-folder","files/folder",canOpen?(window()?.platform==="macos"?"在 Finder 中打开当前目录":"在文件管理器中打开当前目录"):"需要本机终端",
      ()=>{if(canOpen)run("mod.open",{name:"perch-finder"})})
      .when(!canOpen,el=>el.text_color(t.dim).opacity(.5));
    const agent = (key, name, argv) => h_flex().id("perch-" + key).h(24).px(6).flex_none()
      .items_center().justify_center().gap(5).rounded(5).cursor_pointer().text_color(t.muted)
      .hover(s => s.bg(t.hover).text_color(t.foreground)).accessibility_label(name).tooltip(argv.join(" "))
      .on_click(() => start(argv))
      .child(key === "codex" ? image("icons/codex.svg").size(14) : svg("icons/claude.svg").size(14).text_color("#ef9169"))
      .child(div().text_size(11.8).font_medium().child(name));
    return h_flex().size_full().items_center().justify_end().pr(6).gap(1).bg(glass?"#00000000":t.chrome).border_t(1).border_color(t.border)
      .child(divider()).child(agent("claude", "Claude", claudeArgs()))
      .child(agent("codex", "Codex", codexArgs()))
      .child(divider()).child(finder)
      .child(this.wallButton("terminal"))
      .child(tool("toggle-sidebar","workspace-chrome/sidebar","显示或隐藏侧栏",()=>run("layout.toggle",{id:"sidebar"})));
  }
}
