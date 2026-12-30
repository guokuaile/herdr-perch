const fs=require('fs'),vm=require('vm'),assert=require('assert/strict');
const source=fs.readFileSync(process.argv[2]+'/mods/perch/main.js','utf8');
const events=[],handlers=new Map(),order=[];
const used=new WeakSet();
function element(){let id;const view=new Proxy({}, {get(_,key){return (...args)=>{
 assert.ok(!used.has(view),'attempted '+String(key)+' after child was attached');
 if(key==='child' && args[0] && typeof args[0]==='object')used.add(args[0]);
 if(key==='id'){id=args[0];order.push(id)}
 if(key==='bg')colors.push(args[0]);
 if(key==='on_click'&&id)handlers.set(id,args[0]);
 if(key==='on_mouse_down_out'&&id)handlers.set(id+'-outside',args[0]);
 if(key==='on_mouse_up'&&id)handlers.set(id+'-up',args[1]);
 if(key==='on_window_mouse_move')handlers.set('edge',args[0]);
 if(key==='when'&&args[0])args[1](view);
 return view;
}}});return view;}
const colors=[];
let glass="glassOff";
const api={layoutOptions:()=>({desktop_glass:glass}),agents:()=>[],Launcher:class{},h_flex:element,div:element,svg:element,v_flex:element,image:element,window:()=>({platform:'macos'}),settings:()=>({zoom:.9}),theme:()=>({}),scenes:[],openOverlay:spec=>events.push(spec),closeOverlay:id=>events.push(id),freeze:()=>{},panes:()=>[{pane:'p1',program:{shell:true,name:'zsh'},cwd:'/Users/test/example',focused:true}],run:(...args)=>events.push(args),home:()=>'/Users/test'};
const Perch=vm.runInNewContext(source.replace(/^import .*;$/gm,'').replace('export default class Perch','class Perch')+'\nPerch',api);
const a=new Perch(),cx={notify(){},stop_propagation(){}};
a.nav(1280,[],'terminal');
assert.deepEqual(order.filter(s=>s.startsWith('nav-')),['nav-terminal','nav-desk','nav-world']);
const tap=id=>handlers.get(id)({},cx);
tap('nav-desk');assert.equal(events.pop().props.desk,true);
tap('nav-world');assert.equal(events.pop().props.desk,false);
a.overlay='qa';a.desk={open:false,go(on){this.open=on}};a.search={set_value(){}};a.mode='world';a.rows=[];a.keyFocus={focus(){}};a.tick=()=>{};
a.nav(1280,[],'world');tap('nav-desk');assert.equal(a.desk.open,true);
a.nav(1280,[],'desk');tap('nav-world');assert.equal(a.desk.open,false);assert.equal(a.mode,'world');
a.controls(1280);assert.ok(order.indexOf('world')>=0&&order.indexOf('world')<order.indexOf('gallery'));assert.equal(handlers.has('pause'),false);
tap('gallery');assert.equal(a.mode,'gallery');tap('world');assert.equal(a.mode,'world');
tap('nav-terminal');assert.equal(events.pop(),'qa');
a.overSplit=true;a.splitHeader('p1');
for(const [icon,cmd,dir] of [['right','split','right'],['down','split','down'],['zoom','zoom'],['close','close']]){
 tap('split-p1-'+(cmd==='split'?'split-':'')+icon);const [action,arg]=events.pop();assert.equal(action,'pane.'+cmd);assert.equal(arg.pane,'p1');assert.equal(arg.direction,dir)
}
console.log('Perch handlers: terminal → inbox → activity, scene ↔ gallery, no pause, 4 split controls target correct pane.');
// Choosing a companion for a terminal without an agent changes its workspace's; a session trades its own draw.
{
  const store={'perch.workspaceRoles':[['s1','pip'],['s2','bolt']]};
  api.shared=k=>store[k];api.setShared=(k,v)=>{store[k]=v};
  api.swap=(rows,current,role)=>{current.pet=role;return rows.map(r=>[r.address,r.pet.slug])};
  const bare={address:'t1',space:'s1',shell:true,pet:{slug:'pip'},own:{slug:'clove'}},session={address:'t2',space:'s1',pet:{slug:'lumi'}};
  // Only a holder in the same list is offered as the one to swap with.
  const peer={address:'t4',space:'s2',space_name:'Second',pet:{slug:'rue'}};
  a.rows=[bare,session,peer];
  assert.ok(a.partner(session,{slug:'rue'}).includes('t4'),'A session trades with the session wearing it');
  assert.equal(a.partner(session,{slug:'pip'}),'','A session does not trade with a companion borrowed from a workspace');
  assert.equal(a.partner(session,{slug:'clove'}),'','A draw nobody is wearing is not a partner');
  assert.equal(a.partner(bare,{slug:'bolt'}),'Second','A bare terminal trades with the workspace holding it');
  assert.equal(a.partner(bare,{slug:'lumi'}),'','A bare terminal does not trade with a session');
  // Opened from the terminal, the collection goes back there once a companion is chosen; reached
  // from the scenes it returns to the scenes. Visiting the scenes on the way counts as the latter.
  a.rows=[bare,session];
  const wasMode=a.mode,wasBack=a.back;
  a.direct=true;a.change("gallery",cx);assert.equal(a.direct,true);
  a.change("world",cx);assert.equal(a.direct,false,'Leaving the collection for the scenes is remembered');
  let left=0;a.back=()=>{left++};a.change=mode=>{a.mode=mode};
  a.direct=true;a.mode="gallery";a.putOn(session,{slug:'ace'},cx);
  assert.deepEqual([left,a.mode],[1,"gallery"],'A choice made from the terminal returns to the terminal');
  a.direct=false;a.putOn(session,{slug:'ace'},cx);
  assert.deepEqual([left,a.mode],[1,"world"],'A choice made from the scenes returns to the scenes');
  a.back=wasBack;a.mode=wasMode;delete store['perch.roles'];
  a.putOn(bare,{slug:'bolt'},cx);
  assert.equal(JSON.stringify(store['perch.workspaceRoles']),'[["s1","bolt"],["s2","pip"]]');
  assert.equal(store['perch.roles'],undefined,'A workspace choice must not touch session roles');
  a.putOn(session,{slug:'rue'},cx);
  assert.equal(JSON.stringify(store['perch.roles']),'[["t1","clove"],["t2","rue"]]','Sessions save their own draws, not a borrowed companion');
  assert.equal(JSON.stringify(store['perch.workspaceRoles']),'[["s1","bolt"],["s2","pip"]]');
  delete api.shared;delete api.setShared;delete api.swap;delete a.change;a.rows=[];
  console.log('Collection: a bare terminal changes its workspace companion, a session trades its own.');
}

const tree=JSON.parse(fs.readFileSync(process.argv[2]+'/layouts/perch.json','utf8'));
const [strip,body]=tree.children, sidebar=body.children.find(n=>n.id==='sidebar'), inset=sidebar.children.find(n=>n.id==='mac-inset');
const running={platform:'macos',active:true,fullscreen:false,titlebar:'none'};
let zoom=1,option=false,props={},timer=null;
const overlays=[],closed=[],changes=[];
const host={...api,View:class{},ScrollHandle:{new:()=>({scroll_to_item(){}})},localStorage:{getItem:()=>null,setItem(){}},
 props:()=>props,settings:()=>({zoom}),layoutOptions:()=>({auto_hide_bar:option,desktop_glass:glass}),layout:()=>tree,shared:()=>null,window:()=>running,
 spaces:()=>[{active:true,id:"repo",tabs:[{id:'one',name:'one',active:true},{id:'two',name:'two'}]}],
 run:(cmd,arg)=>{
  changes.push([cmd,arg?.id]);
  if(cmd==='layout.resize') [strip,inset,...strip.children].find(el=>el.id===arg.id).size.px=arg.px;
  if(cmd==='layout.hide'||cmd==='layout.show'){assert.equal(arg.id,inset.id);inset.hidden=cmd==='layout.hide'}
 },openOverlay:spec=>{overlays.push(spec);return "o"+overlays.length},closeOverlay:id=>closed.push(id)};
const tabJs=fs.readFileSync(process.argv[2]+'/mods/perch-tabs/main.js','utf8');
const Tabs=vm.runInNewContext(tabJs.replace(/^import .*;$/gm,'').replace('export default class Tabs','class Tabs')+'\nTabs',host);
const tabs=new Tabs();tabs.init();
const render=()=>{handlers.delete('edge');tabs.render()};
const edge=(y,pressed_button)=>handlers.get('edge')({position:{x:380,y},pressed_button},cx);
cx.timer={after(ms,fn){assert.equal(ms,360);assert.equal(timer,null);timer=()=>{timer=null;fn()};return {cancel(){timer=null}}}};
render();assert(!handlers.has('edge'));assert.equal(changes.length,0);
option=true;render();assert.equal(strip.size.px,4);assert.equal(inset.hidden,false);
changes.length=0;
edge(12);edge(2,'left');assert.equal(overlays.length,0);
edge(4);edge(5);edge(37);assert.equal(overlays.length,1);assert.equal(timer,null);
const preview=overlays[0];
assert.equal(preview.kind,'window');assert.equal(preview.width,1);assert.equal(preview.height,34);
assert.deepEqual(Array.from(preview.layout.children,c=>c.id),['perch-nav','tabs']);
assert(preview.layout.children.every(c=>c.content.props.strip&&!c.window_drag));
assert(strip.children.every(c=>!c.content.props?.strip));
assert.equal(strip.children.length,2);
assert(handlers.has('tab-new'));
edge(75);assert.ok(timer);edge(33);assert.equal(timer,null);edge(90,'left');assert.equal(timer,null);
edge(90);edge(110);timer();assert.deepEqual(closed,['o1']);assert.equal(changes.length,0);
props={strip:true,overlay:'preview'};const floating=new Tabs();floating.init();floating.render();
handlers.get('tab-two-up')();assert.deepEqual(changes.pop(),['tab.select','two']);
props={};zoom=1.5;render();edge(8);edge(52);assert.equal(overlays.length,2);assert.equal(timer,null);
running.active=false;render();assert.deepEqual(closed,['o1','o2']);running.active=true;
sidebar.hidden=true;render();assert(!handlers.has('edge'));assert.equal(strip.size.px,34);assert.equal(inset.hidden,true);
running.fullscreen=true;render();assert(handlers.has('edge'));assert.equal(inset.hidden,true);edge(4);
option=false;render();assert.equal(strip.size.px,34);assert(!handlers.has('edge'));assert.equal(closed.at(-1),'o3');
console.log('Top bar checked: default, hover, drag, cancellation, unpin, focus loss, tab selection, zoom, macOS buttons and full screen.');
running.fullscreen=false;zoom=.5;render();
const nav=strip.children.find(n=>n.id==='perch-nav');
assert(nav.size.px>=83/zoom+59);
zoom=1;render();assert.equal(nav.size.px,190);
for (const platform of ["windows","linux"]) {
 running.platform=platform; running.buttons=true;render();
 assert.equal(inset.hidden,true);
 for(const [id,command] of [["minimize","window.minimize"],["maximize","window.maximize"],["close-window","window.close"]]){
   handlers.get(id)();assert.equal(changes.pop()[0],command);
 }
}
running.platform="macos";running.buttons=false;
const root=process.argv[2],model=require(root+'/mods/perch/model.js');
const pets=require(root+'/mods/perch/roles.js').default;
assert.equal(pets.length,12);
for(const pet of pets){
 const name=model.petName(pet);
 assert(name&&!/\p{Script=Han}/u.test(name),name);
 assert(model.matches(pet,name,'全部'));
 assert(model.matches(pet,pet.name,'全部'));
}
const keys=JSON.parse(fs.readFileSync(root+'/keys.json','utf8'));
for(const [key,cmd] of [['c','center'],['f','fill']]){
 assert.equal(keys['layout:perch']['ctrl-fn-'+key],'perch.'+cmd);
 assert.equal(keys['layout:perch']['ctrl-'+key],undefined);
}
const bridge=fs.readFileSync(root+'/mods/perch/window-menu.jxa','utf8');
function runMenu(name,bundle,front,trusted){
 const host={$:{getppid:()=>17, NSRunningApplication:{runningApplicationWithProcessIdentifier:()=>({
  executableURL:{lastPathComponent:{js:name}},bundleIdentifier:{js:bundle}
 })}, NSWorkspace:{sharedWorkspace:{frontmostApplication:{processIdentifier:front}}},
 AXIsProcessTrusted:()=>trusted,AXUIElementCreateApplication:pid=>{assert.equal(pid,17);return {}},
 AXUIElementCopyAttributeValue:()=>1},ObjC:{import(){},bindFunction(){}},Ref:()=>({})};
 host.$=Object.assign(x=>x,host.$);
 return vm.runInNewContext(bridge+'\nrun(["center"])',host);
}
assert.equal(runMenu('Herdr','dev.herdr.app',18,true),'inactive');
assert.equal(runMenu('Herdr','org.other',17,true),'inactive');
assert.equal(runMenu('Herdr','dev.herdr.app',17,false),'permission');
assert.equal(runMenu('herdr-app','',17,false),'permission');
assert.equal(runMenu('Herdr','dev.herdr.app',17,true),'unavailable');
console.log('Navigation size, 12 localized names, scoped Fn shortcuts, parent process and focus guards checked.');

const paletteFiles=JSON.parse(fs.readFileSync(process.argv[2]+"/layouts/perch.json","utf8")).theme;
for(const [mode,file] of Object.entries(paletteFiles)){
 const palette=JSON.parse(fs.readFileSync(process.argv[2]+"/themes/"+file+".json","utf8")).colors;
 api.theme=host.theme=()=>palette;
 const tint=mode==="dark"?palette.accent+"26":"#625b4d1c";
 for(glass of ["glass10","glass20","glass30","glassOff"]){
  const chrome=glass==="glassOff"?palette.chrome.slice(0,7):"#00000000";
  const active=glass==="glassOff"?palette.perchPaper:tint;
  for(const draw of [()=>a.nav(1280,[],"terminal"),render]){
    colors.length=0;draw();
    assert(colors.includes(chrome),glass+" bar "+colors);
    assert(colors.includes(active),glass+" selection "+colors);
    if(glass!=="glassOff")assert(!colors.includes(palette.chrome.slice(0,7))&&!colors.includes(palette.perchPaper));
  }
 }
}
console.log("Top strip, navigation, active tab tint and solid restore checked");
{
  const store={},key='perch.removedRoles';
  let now=1000;
  Object.assign(api,{...model,roles:pets,Input:{new:element},shared:k=>store[k],setShared:(k,v)=>{store[k]=v},Date:{now:()=>now}});
  Object.assign(a,{query:'Perch',group:'全部',offset:2,rows:[],sample:null});
  const draw=()=>{handlers.clear();a.gallery(null,500,320);return order.filter(id=>id.startsWith('gallery-')).at(-1)};
  const select=i=>{tap('card-'+pets[i].slug);draw()};
  const remove=()=>{tap('delete-role');draw();now+=800;tap('delete-role')};
  assert.equal(draw(),'gallery-2');
  select(4);
  assert.ok(handlers.has('delete-role'),'a companion can be removed');
  tap('delete-role');draw();tap('delete-role');assert.equal(store[key],undefined,'ignore double clicks');
  tap('delete-role-outside');draw();now+=800;tap('delete-role');assert.equal(store[key],undefined,'outside cancels');
  select(5);now+=800;tap('delete-role');assert.equal(store[key],undefined,'selection change cancels');
  select(4);remove();
  assert.deepEqual([...store[key]],[pets[4].slug]);
  assert.equal(draw(),'gallery-2');assert.equal(a.query,'Perch');assert.equal(a.sample.slug,pets[5].slug);
  assert.ok(!handlers.has('card-'+pets[4].slug));
  tap('restore-roles');draw();assert.ok(handlers.has('card-'+pets[4].slug));
  store[key]=pets.slice(5).map(p=>p.slug);draw();select(4);remove();
  assert.equal(draw(),'gallery-1','only an emptied last page moves back');assert.equal(a.sample.slug,pets[3].slug);
  store[key]=pets.slice(1).map(p=>p.slug);draw();assert.ok(!handlers.has('delete-role'));
  tap('restore-roles');draw();assert.equal(model.activeRoles(store[key]).length,pets.length);
  console.log('Companion removal, confirmation, page, filters, neighbor, last role and restore checked.');
}
{
  const agent={app:'codex',address:'t1',pane:'p1',tab:'one',since:100,status:'working'};
  const stamp={pane:'p1',since:100};
  const shared=k=>k==='perch.codexQuestions'?{t1:stamp}:null;
  const js=fs.readFileSync(root+'/mods/perch/crew.js','utf8').replace(/^import .*;$/gm,'').replace(/^export /gm,'');
  const env={shared,agents:()=>[agent],terminals:()=>[],panes:()=>[],spaces:()=>[]};
  const team=vm.runInNewContext(js+'\ncrew',env);
  Object.assign(host,env,{spaces:host.spaces,theme:()=>({blocked:'ask-dot'})});
  for(const [pane,since,waiting] of [['p1',100,true],['p1',101,false],['p2',100,false]]){
    Object.assign(stamp,{pane,since});
    assert.equal(team()[0].status,waiting?'blocked':'working');
    colors.length=0;render();assert.equal(colors.includes('ask-dot'),waiting);
  }
  assert.equal(agent.status,'working');
  console.log('Only a matching Codex pane and status timestamp mark the tab and companion as waiting.');
}
