const vm=require("vm"),fs=require("fs"),assert=require("node:assert/strict");
const source=fs.readFileSync(process.argv[2]+"/mods/perch/launch.js","utf8");
const events=[],handlers=new Map(),presses=new Map(),out=[],wall={wallpaper:"normal",desk_wallpaper:"off"};
const saved={layout:"perch"},root={background:{image:"mods/perch/lands/vale.png"}};
const labels=[],fills=new WeakMap();
function item(){let id; const v=new Proxy({}, {get(_,k){return function(...args){
 if(k==="child"&&typeof args[0]==="string")labels.push(args[0]);
 if(k==="bg") fills.set(v,args[0]);
 if(k==="id") id=args[0];
 if(k==="on_click"&&id) handlers.set(id,args[0]);
 if(k==="on_mouse_down"&&id) presses.set(id,args[1]);
 if(k==="when"&&args[0]) args[1](v);
 return v;
};}});return v;}
let space={id:'here',active:true,machine:null};
let dark=false;
const api={window:()=>({platform:'macos'}),View:class{},v_flex:item,theme:()=>({}),h_flex:item,div:item,svg:item,image:item,checking:()=>false,focused:()=>({terminal:'t2',cwd:'/local'}),
settings:()=>({zoom:1,dark}),openOverlay:o=>events.push(o),
spaces:()=>space?[space]:[],run:(name,args)=>events.push([name,args]),scenes:[["vale","test"]],layoutOptions:()=>wall,
layout:()=>root,appHome:()=>"/home",props:()=>({wall:"desk",overlay:"test"}),shared:key=>saved[key],setShared:(k,v)=>saved[k]=v,
readTextFile:async()=>JSON.stringify({layouts:{perch:wall}}),writeTextFile:async(p,t)=>Object.assign(wall,JSON.parse(t).layouts.perch),
closeOverlay:id=>out.push(id),notify:msg=>out.push(msg),exec:async()=>{throw new Error("Untrusted picker path")}};
const Launcher=vm.runInNewContext(source.replace(/^import .*;$/gm,"").replace(/^export /gm,"")+"\nLauncher",api);
const app=new Launcher();
for(const active of [true,false])for(dark of [true,false]){
 if(!active)space=null;
 app.tools();
 assert.deepEqual([...handlers.keys()].sort(),['perch-claude','perch-codex','perch-folder','toggle-sidebar','wall-terminal']);
 for(const [id,argv] of [
   ['perch-claude',['claude','--settings',JSON.stringify({theme:dark?'dark-ansi':'light-ansi'})]],
   ['perch-codex',['codex','--no-daemon','-c','tui.theme="'+(dark?'nord':'github')+'"']]
 ]){
  handlers.get(id)();
  const [name,args]=events.pop();
  assert.equal(name,active?'tab.new':'space.new');
  assert.deepEqual(JSON.parse(JSON.stringify(args)),{...(active?{space:"here"}:{machine:""}),argv});
 }
 handlers.get("perch-folder")();
 if(active)assert.equal(events.pop()[1].name,"perch-finder");
 assert.equal(events.length,0);
 assert(!handlers.has("quick"));
 for(const id of ["wall-terminal"]){
  presses.get(id)({position:{x:1024,y:842},local_position:{x:14,y:12}},{stop_propagation(){}});
  handlers.get(id)();
  const popup=events.pop();
  assert(popup.at.y+popup.height<830);
 }
 handlers.get("toggle-sidebar")();assert.equal(events.pop()[1].id,"sidebar");
}
console.log("Launcher: Claude, Codex --no-daemon in light and dark, Finder, upward appearance menu, no project button and sidebar toggle OK.");
(async()=>{
 let action;const cx={notify(){},spawn(fn){action=fn(this)}};
 app.wallpaper(cx,"desk","terminal");await action;
 assert.equal(wall.desk_wallpaper,"normal");
 assert.equal(saved["perch.deskImage"].path,root.background.image);
 assert.deepEqual(out,["test"]);
 root.background.image="backgrounds/../../outside.png";
 app.wallpaper(cx,"desk","terminal");await action;
 assert.equal(saved["perch.deskImage"].path,"mods/perch/lands/vale.png");
 assert.deepEqual(out,["test"]);
 app.wallpaper(cx,"desk","clear");await action;
 assert.equal(wall.wallpaper,"normal");assert.equal(wall.desk_wallpaper,"clear");
 console.log("Wallpaper copy, independent settings and invalid relative path verified.");
 const layout=JSON.parse(fs.readFileSync(process.argv[2]+"/layouts/perch.json","utf8"));
 Object.assign(root,layout);
 assert.equal(layout.title,"栖木 · Perch");
 const opts={desktop_glass:layout.options.desktop_glass.default};
 assert.equal(opts.desktop_glass,"glassOff");
 const alpha=({glass10:"e6",glass20:"cc",glass30:"b3"})[opts.desktop_glass];
 if(alpha){
   assert.equal(layout.window_blur,true);assert.equal(layout.colors.background.slice(-2),alpha);
 }else assert.equal(layout.window_blur,undefined);
 assert.deepEqual(layout.options.wallpaper.choices,layout.options.desk_wallpaper.choices);
 assert.equal(layout.preview,"mods/perch/cover.png");
 assert.equal(fs.readFileSync(process.argv[2]+"/"+layout.preview).subarray(1,4).toString(),"PNG");
 for(const amount of [10,20,30]){
   const patch=layout.options.desktop_glass.set["glass"+amount];
   assert.equal(patch.root.background,"perchGlass"+amount);
   for(const name of Object.values(layout.theme)){
     const c=JSON.parse(fs.readFileSync(process.argv[2]+"/themes/"+name+".json","utf8")).colors;
     assert.equal(c[patch.root.background],c.perchPaper+({10:"e6",20:"cc",30:"b3"})[amount]);
   }
   assert.equal(patch.root.terminal_opacity,0);
   assert.equal(patch["title-strip"].background,null,"The strip must share the window's glass");
   assert.equal(patch.bottom.background,null,"The footer must share the window's glass");
   assert.equal(patch.sheet.background,null);
   assert.equal(patch.body.background,null);
   assert.equal(patch.main.content.pane.background,null);
 }
 assert.equal(layout.options.glass,undefined);
 assert.equal(layout.options.auto_hide_bar.kind,"switch");
 assert.equal(layout.options.auto_hide_bar.default,false);
 assert.deepEqual(layout.options.wallpaper.set.faint.body,{background:"chrome"});
 assert.equal(layout.options.wallpaper.set.off.root.terminal_opacity,1);
 assert.equal(layout.options.wallpaper.set.clear.body.background,null);
 assert.equal(layout.children[0].size.px,34);
 assert.deepEqual(layout.children[0].children.map(c=>c.id),["perch-nav","tabs"]);
 assert.deepEqual(layout.children.at(-1).children.map(c=>c.id),["status","perch-tools"]);
 assert.equal(layout.children[0].children[0].size.px,190);
 const before=JSON.stringify(root.background);
 api.theme=()=>({chrome:"#161a2abd",perchPaper:dark?"#24283b":"#f2f2f0"});
 if(alpha){
   wall.desktop_glass="glassOff";app.tools();
   assert.equal(events.pop()[0],"layout.set");assert.equal(root.window_blur,undefined);
 }
 for(const value of ["glass10","glass20","glass30","glassOff"]){
   wall.desktop_glass=value;
   assert.equal(fills.get(app.tools()),value==="glassOff"?"#161a2abd":"#00000000");
   // The native root handles changes in opacity. OSC 11 only changes with appearance.
   if(value==="glass10"||value==="glassOff")assert.equal(events.pop()[0],"layout.set");
   else assert.equal(events.length,0);
   if(value==="glassOff"){assert(!root.window_blur);assert(!root.colors);}
   else{
     assert(root.window_blur);
     assert.equal(root.colors.background,dark?"#30303100":"#e3e0d900");
   }
   app.tools();assert.equal(events.length,0);
   if(value==="glass10"){
     // A competing edit dropped the write. Reconcile on a later render.
     delete root.window_blur;delete root.colors;
     app.materialAt=Date.now()-2000;
     app.tools();assert.equal(events.pop()?.[0],"layout.set");
     assert.equal(root.colors.background,dark?"#30303100":"#e3e0d900");
   }
   if(value==="glass20"){
     dark=!dark;app.tools();assert.equal(events.pop()[0],"layout.set");
     assert.equal(root.colors.background,dark?"#30303100":"#e3e0d900");
     dark=!dark;app.tools();assert.equal(events.pop()[0],"layout.set");
     assert.equal(root.colors.background,dark?"#30303100":"#e3e0d900");
   }
   assert.equal(JSON.stringify(root.background),before);
 }
 api.props=()=>({wall:"terminal",overlay:"test"});
 api.scenes=Array.from({length:5},(_,i)=>[i?"land"+i:"vale","land"]);
 app.wallPicker();
 for(const value of [true,false]){
   handlers.get("pick-auto_hide_bar")({},cx);await action;
   assert.equal(wall.auto_hide_bar,value);
   assert.equal(wall.wallpaper,"normal");assert.equal(wall.desk_wallpaper,"clear");
   assert.equal(JSON.stringify(root.background),before);
 }
 for(const value of ["glass10","glass20","glass30","glassOff"]){
   handlers.get("pick-"+value)({},cx);await action;
   assert.equal(wall.desktop_glass,value);
   assert.equal(wall.wallpaper,"normal");
   assert.equal(wall.desk_wallpaper,"clear");
   assert.equal(JSON.stringify(root.background),before);
 }
 for(const mode of ["wall","native","mixed"])assert.equal(handlers.has("pick-"+mode),false);
 handlers.clear();api.props=()=>({wall:"desk",overlay:"test"});
 app.wallPicker();
 assert.equal(handlers.has("pick-auto_hide_bar"),false);
 assert.equal(handlers.has("pick-glass20"),false);
 wall.desktop_glass="glass20";wall.wallpaper="off";
 app.wallpaper(cx,"desk","terminal");await action;
 assert.equal(wall.desk_wallpaper,"clear");
 app.wallpaper(cx,"terminal","vale");await action;
 const [event,change]=events.pop();
 assert.equal(event,"layout.set");
 assert.equal(change.layout.background.image,"mods/perch/lands/vale.png");
 assert.equal(change.layout.options.glass,undefined);
 assert.equal(wall.wallpaper,"faint");assert.equal(wall.desktop_glass,"glassOff");
 assert.equal(wall.desk_wallpaper,"clear");
 handlers.clear();api.props=()=>({wall:"terminal",overlay:"test"});
 api.scenes[1]=["crown","Windmill"];
 saved["perch.deskImage"]={path:"mods/perch/lands/crown.png",ratio:2};
 wall.desktop_glass="glass30";
 app.wallPicker();
 handlers.get("copy-desk-wall")({},cx);await action;
 const [cmd,change2]=events.pop();
 assert.equal(cmd,"layout.set");
 assert.equal(change2.layout.background.image,"mods/perch/lands/crown.png");
 assert.equal(wall.desktop_glass,"glassOff");
 assert.equal(wall.wallpaper,"clear");
 assert.equal(wall.desk_wallpaper,"clear");
 app.wallpaper(cx,"terminal","normal");await action;
 assert.equal(wall.desk_wallpaper,"clear");
 assert.equal(wall.wallpaper,"normal");
 handlers.clear();wall.desk_wallpaper="off";app.wallPicker();
 assert(!handlers.has("copy-desk-wall"));
 console.log("Full-window wallpaper, top bar, two-way image copy and independent inbox brightness verified.");
 const deskSource=fs.readFileSync(process.argv[2]+"/mods/perch/desk.js","utf8");
 const {codexArgs,claudeArgs}=vm.runInContext("({codexArgs,claudeArgs})",api);
 const requests=[];
 const deskApi={...api,codexArgs,claudeArgs,Input:{new:item},exec:async(...args)=>{requests.push(args);return {code:0}}};
 Object.assign(deskApi,vm.runInNewContext(source.replace(/^import .*;$/gm,"").replace(/^export /gm,"")+"\n;({runPython,localPath,nativeWindows})",deskApi));
 const Desk=vm.runInNewContext(deskSource.replace(/^import .*;$/gm,"").replace(/^export /gm,"")+"\nDesk",deskApi);
 // Recent sessions stay selected across a trip to the terminal or to another page: a reopened
 // Sessions page starts from the list, and the session, that was last shown.
 {
  const kept={},id="12345678-1234-1234-1234-123456789abc",host=[deskApi.shared,deskApi.setShared];
  deskApi.shared=k=>kept[k];deskApi.setShared=(k,v)=>{kept[k]=v};
  const page=Object.assign(Object.create(Desk.prototype),{page:"live",search:{set_value(){}},refresh(){},data:{}});
  page.switchPage("history",cx);
  assert.equal(kept["perch.desk.page"],"history");
  page.go(false,cx);assert.equal(page.page,"history","Leaving for another page keeps the list");
  page.go(true,cx);assert.equal(page.page,"history");
  page.select({key:id},cx);
  const again=Object.create(Desk.prototype);again.recall();
  assert.deepEqual([again.page,again.saved],["history",id],"A reopened page shows the same list and session");
  page.switchPage("live",cx);
  const live=Object.create(Desk.prototype);live.recall();
  assert.deepEqual([live.page,live.saved],["live",id],"The recent session is kept while the live list is shown");
  kept["perch.desk.page"]="history";kept["perch.desk.saved"]="../not-a-session";
  const odd=Object.create(Desk.prototype);odd.recall();
  assert.deepEqual([odd.page,odd.saved],["history",undefined],"Only a session id is restored");
  [deskApi.shared,deskApi.setShared]=host;
 }
 for(const [platform,program,path] of [
   ["windows","py","D:\\Project & notes\\test.png"],["linux","python3","/work/demo 1.png"],["macos","python3","/tmp/demo.png"]
 ]){
   const seen=[];
   deskApi.window=()=>({platform});
   deskApi.exec=async(bin,args)=>{seen.push([bin,...args]);return {code:0,stdout:"{}"}};
   await deskApi.runPython("desk.py","{}");
   assert.equal(seen[0][0],program);
   assert.deepEqual(seen[0].slice(-4),["-X","utf8","/home/mods/perch/desk.py","{}"]);
   if(program==="py"){
     assert.equal(seen[0][1],"-3");
     deskApi.exec=async(bin,args)=>{
       if(bin==="py")throw Error("cannot run py: missing");
       assert.equal(bin,"python");assert.equal(args[0],"-B");return {code:0};
     };
     await deskApi.runPython("desk.py","{}");
     deskApi.exec=async()=>{throw Error("timeout")};
     await assert.rejects(deskApi.runPython("desk.py","{}"),/timeout/);
   }
   if(platform!=="macos"){
     const chosen={path:"backgrounds/perch-123.png",ratio:1.5};
     deskApi.exec=async(bin,args)=>{
       assert.equal(bin,program);assert.equal(args.at(-1),path);
       assert.match(args.at(-2),/wallpaper\.py$/);
       return {code:0,stdout:JSON.stringify(chosen)};
     };
     assert.deepEqual({...await vm.runInContext("selectImage('desk',"+JSON.stringify(path)+")",deskApi)},chosen);
   }
 }
 deskApi.window=api.window;deskApi.exec=async(...args)=>{requests.push(args);return {code:0}};
 const key="12345678-1234-1234-1234-123456789abc";
 const desk=Object.assign(Object.create(Desk.prototype),{key,page:"history",local:{},edit:{}});
 const url="https://mp.weixin.qq.com/s/AbcdeF01GHIJk_lmn-2345";
 const entries=[url,url+"?secret=1",url.replace(".com/",".com.invalid/"),"[hidden]"];
 handlers.clear();
 desk.timeline({timeline:entries.map(ref=>({prompt:"/note-flow "+ref}))});
 assert.equal(requests.length,0);
 assert.deepEqual([...handlers.keys()].filter(k=>k.startsWith("article-")),["article-0"]);
 handlers.get("article-0")({},cx);await action;
 assert.equal(requests[0][0],"/usr/bin/open");assert.deepEqual(Array.from(requests[0][1]),[url]);
 deskApi.exec=async()=>{throw Error("test timeout")};
 handlers.get("article-0")({},cx);await action;assert.equal(out.pop().level,"error");
 handlers.clear();
 const ref={key,timeline:[{prompt:"Read notes",files:["note.md","missing.txt"],links:{"note.md":"ref"}}]};
 const opened=[];
 deskApi.exec=async(binary,args)=>{
   if(binary==="python3"){
     assert.deepEqual(JSON.parse(args.at(-1)),{mode:"reference",id:key,handle:"ref"});
     return {code:0,stdout:JSON.stringify({path:"/tmp/Note 1.md"})};
   }
   opened.push([binary,...args]);return {code:0};
 };
 desk.timeline(ref);
 assert.equal(opened.length,0);assert(!handlers.has("document-0-1"));
 handlers.get("document-0-0")({},cx);await action;
 assert.deepEqual(opened,[["/usr/bin/open","-t","/tmp/Note 1.md"]]);
 deskApi.exec=async()=>({code:0,stdout:'{"path":null}'});
 handlers.get("document-0-0")({},cx);await action;assert.equal(out.pop().level,"warning");
 labels.length=0;handlers.clear();desk.taskPanel([]);
 assert(handlers.has("add"));assert(!labels.includes("0 / 0"));assert(!labels.includes("计划与待办"));
 desk.local[key]={notes:[{text:"local",done:false}]};
 desk.taskPanel(desk.tasks({tasks:[{id:"first",status:"completed",text:"agent"}]}));
 assert(labels.includes("1 / 2")&&labels.includes("计划与待办")&&labels.includes("local")&&labels.includes("agent"));
 for(dark of [true,false]){
   desk.confirm=null;desk.headline({key,resume:"/local",provider:"codex",title:"sample"});
   const resume=handlers.get("resume");
   resume({},cx);assert.equal(events.length,0);resume({},cx);
   const [command,opts]=events.pop();
   assert.equal(command,"space.new");
   assert.deepEqual(Array.from(opts.argv),[...codexArgs(),"resume",key]);
   desk.confirm=null;desk.headline({key,resume:"/local",provider:"claude",title:"sample"});
   const again=handlers.get("resume");
   again({},cx);assert.equal(events.length,0);again({},cx);
   assert.deepEqual(Array.from(events.pop()[1].argv),[...claudeArgs(),"--resume",key]);
 }
 console.log("Inbox: safe explicit article open, failure notification, empty and populated plans, both agents and both resume palettes OK.");
})().catch(e=>{console.error(e);process.exitCode=1});
