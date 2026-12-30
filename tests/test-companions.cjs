const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const root = require('node:path').resolve(process.argv[2]);
const appHome = process.env.HERDR_APP_HOME || require('node:os').homedir()+'/.config/herdr-app';
const tree = JSON.parse(fs.readFileSync(root + '/layouts/perch.json'));
const mod = name => fs.readFileSync(root + '/mods/'+name+'/main.js','utf8')
  .replace(/^import .*;$/gm,'').replace(/^export default class /gm,'class ');
const model = require(root + '/mods/perch/model.js');
const {act,begin} = require(root + '/mods/perch/act.js');
const fresh=()=>({seen:new Map(),due:0});
let stage=fresh();
const sidebar = tree.children.find(v=>v.id==='body').children.find(v=>v.id==='sidebar');
assert.equal(sidebar.background,'chrome');
assert.equal(sidebar.children.find(v=>v.id==='mac-inset').background,undefined);
for (const patch of Object.values(tree.options.desktop_glass.set))
  assert.equal(patch.sidebar.background,null,'A glass sidebar inherits window alpha');
const workspaces=fs.readFileSync(root+'/mods/perch/workspaces.js','utf8');
assert(!workspaces.includes('.bg(t.chrome)'));
assert(!mod('perch').split('function companion(')[1].split('export default class')[0].includes('.bg(t.chrome)'));
assert(!mod('perch-agents').split('const rows = collapsed').at(-1).includes('.bg(t.chrome)'));
const block = sidebar.children.find(v=>v.id==='lists').children[0];
assert.equal(block.id,'perch-spaces');
assert.equal(block.type,'block');
assert.equal(block.content.mod,'perch');
assert.equal(block.content.props.companion,true);
assert.equal(sidebar.children.find(v=>v.id==='lists').children[1].content.mod,'perch-agents');
assert.ok(mod('perch').includes('this.workspaces.render(limit=>companion(limit,this.stage))'));
const agent = {address:'t1',pane:'p1',space:'s',tab:'tab',status:'working',program:{icon:'codex.png'}};
const other = {...agent,address:'t2',pane:'p2',status:'blocked',program:{icon:'claude.svg',tint:true}};
const shell = {...agent,address:'t3',pane:'p3',shell:true,status:'idle'};
const rows=[agent,other,shell];
const focus={agent:'t1',pane:'p2'};
const handlers=new Map(), pics=[];
let saved, overlay, remaining, writes=0, deckWrites=0, spaceRoles=[];
const fills=new WeakMap(), labels=[];
function element(){
  let id;
  const view=new Proxy({}, {get(_,key){return (...args)=>{
    if(key==='bg') fills.set(view,args[0]);
    if(key==='child' && typeof args[0]==='string') labels.push(args[0]);
    if(key==='id') id=args[0];
    if(key==='on_click') handlers.set(id,args[0]);
    if(key==='when' && args[0]) args[1](view);
    return view;
  }}});
  return view;
}
const pic = src=>{pics.push(src);return element()};
const host={...model,act,begin,Launcher:class{},View:class{},div:element,h_flex:element,image:pic,svg:pic,
  theme:()=>({}),layout:()=>tree,checking:()=>false,focused:()=>focus,openOverlay:s=>{overlay=s},
  shared:k=>{if(k==='perch.removedRoles')return [];if(k==='perch.roles.remaining')return remaining;if(k==='perch.workspaceRoles')return spaceRoles;
    assert.equal(k,'perch.roles');return saved},
  setShared:(k,v)=>{if(k==='perch.roles.remaining'){deckWrites++;remaining=v;return}
    assert.equal(k,'perch.roles');writes++;saved=v},crew:()=>rows.map(r=>({...r}))};
let jumped;
const hero=vm.runInNewContext(mod('perch')+'\ncompanion',{...host,jump:a=>{jumped=a.address}});
const {portrait,icon,SECTION}=vm.runInNewContext(mod('perch-agents')+'\n;({portrait,icon,SECTION})',{...host});
assert.deepEqual(Array.from(Object.values(SECTION)),['Working','Idle','Done','Needs input','Interrupted']);
function draw(){pics.length=0;handlers.clear();stage=fresh();hero(undefined,stage)}
function slug(a){return new Map(saved).get(model.identity(a))}
function check(a,pose){
  draw();assert.deepEqual(pics,['mods/perch/pets/'+slug(a)+'/'+pose+'.webp']);
  assert.ok(fs.existsSync(root+'/'+pics[0]));
  pics.length=0;
  portrait(new Map(saved),a,28,{},fresh());
  assert.ok(pics.includes('mods/perch/pets/'+slug(a)+'/'+pose+'.webp'));
  assert.equal(pics.length,1);
  const logo=a.program.icon.startsWith("codex")?"codex":"claude";
  icon(a.program,18,"#222");
  assert.equal(pics.at(-1),"icons/"+logo+".svg");
  assert(fs.readFileSync(appHome+"/"+pics.at(-1),"utf8").includes("<path"));
  pics.length=0;portrait(new Map(saved),a,21,{},fresh());
  assert.ok(pics.includes("icons/"+logo+".svg"));
}
check(other,6); check(other,6);
assert.equal(writes,1);
assert.equal(deckWrites,1);
assert.equal(remaining.length,model.bySlug.size-3);
handlers.get('perch-companion')();
assert.equal(overlay.mod,'perch');assert.equal(overlay.props.gallery,true);assert.equal(overlay.props.selected,'t2');
const first=slug(agent),second=slug(other);
assert.notEqual(first,second);
rows.reverse();other.title='renamed';focus.pane='p1';check(agent,7);
assert.equal(slug(agent),first);
const live=host.crew();model.assignments(live,saved);
saved=model.swap(live,live.find(a=>a.address==='t1'),model.bySlug.get(second));
check(agent,7);assert.equal(slug(agent),second);assert.equal(slug(other),first);
sidebar.size.px=76;focus.pane='p3';check(shell,0);
// A terminal without an agent wears its workspace's companion; a session keeps its own draw.
const guest=[...model.bySlug.keys()].find(s=>![slug(agent),slug(other),slug(shell)].includes(s));
const kept=JSON.stringify(saved),written=writes;
spaceRoles=[['s',guest]];
draw();assert.deepEqual(pics,['mods/perch/pets/'+guest+'/0.webp'],'The bare terminal shows the workspace companion');
focus.pane='p1';draw();assert.deepEqual(pics,['mods/perch/pets/'+slug(agent)+'/7.webp'],'A session keeps its own companion');
assert.equal(JSON.stringify(saved),kept,'Borrowing must not rewrite saved session roles');assert.equal(writes,written);
spaceRoles=[['s','no-such-role']];focus.pane='p3';check(shell,0);
spaceRoles=[];
focus.pane=null;draw();assert.equal(pics.length,0);assert.equal(handlers.size,0);
for (const unsafe of [null,'../outside','dir/file']){
  pics.length=0;portrait(new Map([[model.identity(agent),unsafe]]),agent,22,{},fresh());
  assert.deepEqual(pics,['icons/codex.svg']);
}
console.log('Sidebar: focused pane over stale agent, gallery target, swap, badges, reorder, shell, missing focus, unsafe slugs and stable renders OK');
const source = file => fs.readFileSync(root+'/mods/perch/'+file+'.js','utf8').replace(/^import .*;$/gm,'').replace(/^export (default )?/gm,'');
const workspaceIds = Array.from({length:12}, (_,i)=>'space-'+i);
const batch=workspaceIds.map(id=>({id,name:'same project'}));
const workspaceState=new Map();
let machineResult;
const {Workspaces,companionLimit} = vm.runInNewContext(source('workspaces')+'\n({Workspaces,companionLimit})',{
  ...host, hc:async()=>machineResult,machines:()=>[{name:null,layout:'ready'}],
  v_flex:element,spaces:()=>batch,
  shared:key=>workspaceState.get(key),setShared:(key,value)=>workspaceState.set(key,value),
  act:()=>assert.fail('Workspace rows must not animate a companion')
});
const sprite = vm.runInNewContext(source('desk')+'\nsprite',{...host});
const list=new Workspaces();
list.ordering={at:0,machines:[null]};
assert(list.orderingDue(1500));
async function checkMachineRefresh(){
  let pending;
  const cx={notify(){},spawn:f=>{pending=f(cx)}};
  for(const answer of [{code:1},{code:0,stdout:'{}'},{code:0,stdout:'invalid'}]){
    list.machines=[{name:'prior'}];
    machineResult=answer;list.refreshMachines(cx);await pending;
    assert.ok(list.machineError,'A failed machine refresh must not look current');
    assert.equal(list.machines[0].name,'prior');
  }
  machineResult={code:0,stdout:'{"machines":[]}'};
  list.refreshMachines(cx);await pending;
  assert(!list.machineError);
  assert.equal(list.machines.length,0);
}
checkMachineRefresh().catch(error=>{console.error(error);process.exitCode=1});
const mapping = model.workspaceAssignments(batch,null);
assert.equal(new Set(mapping.map(([,pet])=>pet)).size,12);
const reordered=workspaceIds.slice().reverse().map(id=>({id,name:'renamed'}));
const after = model.workspaceAssignments(reordered, mapping);
assert.deepEqual([...after].reverse(),mapping);
const catalog=model.workspaceAssignments(Array.from({length:model.bySlug.size+1},(_,id)=>({id})),[]);
assert.equal(new Set(catalog.slice(0,model.bySlug.size).map(e=>e[1])).size,model.bySlug.size);
assert.ok(catalog[model.bySlug.size][1]);
assert.deepEqual(model.workspaceAssignments(Array.from({length:model.bySlug.size+1},(_,id)=>({id})),catalog),catalog);
assert.equal(companionLimit(410,4,false),100);
assert.ok(companionLimit(410,10,false)<companionLimit(410,4,false));
assert.equal(companionLimit(410,12,false),44);
assert.ok(companionLimit(410,12,true)>=companionLimit(410,12,false));
assert.equal(companionLimit(760,12,false),100);
assert.equal(companionLimit(140,50,false),44);
{
 const view=new Workspaces(), workspaceIcon='mods/perch/workspace-sprout.svg';
 Object.assign(view,{pressed:null,machines:[],reconnecting:{},shown:new Set(workspaceIds),scroll:{scroll_to_item(){}}});
 view.ordered=()=>batch.map((w,i)=>({w,i,tree:i===1?'└─':null}));
 const width=sidebar.size.px;
 for(const px of [211,76]){
   sidebar.size.px=px;
   for(const status of ['idle','working','blocked','done']){
     batch.forEach((w,i)=>{w.active=i===0;w.status=status});
     pics.length=0;
     view.render(()=>element());
     assert.equal(pics.filter(p=>p===workspaceIcon).length,batch.length);
     assert.equal(pics.some(p=>p.includes('/pets/')),false);
     assert.equal(pics.includes('mods/workspace-chrome/branch.svg'),px===211);
     assert.deepEqual(workspaceState.get('perch.workspaceRoles').map(([id])=>id),workspaceIds);
   }
 }
 sidebar.size.px=width;
 assert.match(fs.readFileSync(root+'/'+workspaceIcon,'utf8'),/currentColor/);
}
// A change of state is not shown at once: the running loop finishes first, and a redraw is asked for.
{
 const held=fresh(), a={...agent,pet:model.bySlug.get(slug(agent))};
 pics.length=0;portrait(new Map(saved),{...a,status:'working'},21,{},held);
 portrait(new Map(saved),{...a,status:'done'},21,{},held);
 assert.deepEqual(pics.filter(p=>p.startsWith('mods/perch/pets/')),Array(2).fill('mods/perch/pets/'+a.pet.slug+'/7.webp'),'The Work loop finishes before Jump');
 assert.ok(held.due>Date.now()&&held.due<Date.now()+2000);
}
for(const status of ['idle','working','blocked','done']){
 const a={...agent,status,pet:model.bySlug.get(slug(agent))};
 // Sessions show each state's resting move at first sight; the scene keeps its own poses.
 const resting={idle:0,working:7,blocked:6,done:0}[status];
 for(const [draw,key] of [[()=>portrait(new Map(saved),a,21,{},fresh()),resting],[()=>sprite(a),model.pose(a)]]){
   pics.length=0;draw();
   const asset='mods/perch/pets/'+a.pet.slug+'/'+key+'.webp';
   assert.ok(pics.includes(asset),asset);
   assert.ok(fs.readFileSync(root+'/'+asset).includes(Buffer.from('ANMF')));
 }
}
assert.ok(source('workspaces').includes('child("Workspaces")'));
assert.ok(mod('perch-agents').includes('child("AI Sessions")'));
assert.ok(mod('perch').includes('art(pet,0)'));
for(const src of [mod('perch'),mod('perch-agents'),source('desk'),source('workspaces')])assert.doesNotMatch(src,/still\.webp|art\(pet,"still"\)/);
console.log('Static workspace sprouts in wide, worktree and rail rows, bindings, adaptive height and animated session states OK');

for(const workspace of [false,true]){
  // Recreate the host state from JSON between draws, just like a window restart.
  let state={}, last, draws=0;
  const read=k=>state[k], write=(k,v)=>{state[k]=v;draws++};
  const key=workspace?'perch.workspaceRoles':'perch.roles';
  for(let round=0;round<2;round++){
    const seen=new Set();
    for(let i=0;i<model.bySlug.size;i++){
      const id=String(i+round*model.bySlug.size),row={id,address:'t'+id,tab:'a',space:'s'};
      const pair=model.bindRoles([{...row}],workspace,read,write);
      const slug=pair[0][1];
      assert.ok(model.bySlug.has(slug));
      assert.notEqual(slug,last);last=slug;
      seen.add(slug);
      const count=draws;
      state=JSON.parse(JSON.stringify(state));
      assert.deepEqual(model.bindRoles([{...row}],workspace,read,write),pair);
      assert.equal(draws,count);
    }
    assert.equal(seen.size,model.bySlug.size);
  }
  const [a,b]=[...model.bySlug.keys()];
  state[key+'.remaining']=['invalid',a,a,b];
  state[workspace?'perch.roles':'perch.workspaceRoles']=[['other',a]];
  assert.equal(model.bindRoles([{id:'w',address:'tx'}],workspace,read,write)[0][1],b);
  assert.deepEqual(state[key+'.remaining'],[a]);
}
console.log('Shuffle: two full rounds of distinct serial draws per list, JSON restart after each, no re-draw, cross-list avoidance OK');
{
  const slugs=[...model.bySlug.keys()], removed=slugs.slice(1);
  assert.deepEqual(model.activeRoles(removed).map(role=>role.slug),[slugs[0]]);
  assert.equal(model.activeRoles(slugs).length,slugs.length,'Removing every role keeps a usable catalog');
  assert.equal(model.activeRoles(['unknown',null]).length,slugs.length);
  assert.equal(model.activeRoles(null).length,slugs.length);
  for(const workspace of [false,true]){
    const key=workspace?'perch.workspaceRoles':'perch.roles';
    const makeRow=id=>workspace?{id}:{space:'s',tab:'t',pane:'p'+id,address:id};
    const row=makeRow('old'), extra=makeRow('new');
    const rowKey=workspace?row.id:model.identity(row);
    const state={'perch.removedRoles':removed,[key]:[[rowKey,slugs[1]]],[key+'.remaining']:[slugs[2],slugs[0]]};
    const read=k=>state[k],write=(k,v)=>{state[k]=v};
    const pair=model.bindRoles([row,extra],workspace,read,write);
    assert.deepEqual(pair.map(([,slug])=>slug),[slugs[0],slugs[0]],'Saved and overflow allocations exclude removed roles');
    assert.deepEqual(state[key+'.remaining'],[],'The remaining pool excludes removed roles');
    assert.deepEqual(model.bindRoles([row,extra],workspace,read,write),pair,'Overflow assignments stay stable');
    state[key]=[[rowKey,slugs[3]]];
    assert.equal(model.bindRoles([row],workspace,read,write)[0][1],slugs[0],'A removed swap target rebinds');
  }
}
console.log('Removed companions: catalog fallback, saved bindings, remaining pool, overflow and swap rebind OK');
focus.pane='p1';
sidebar.size.px=223;
const child={...agent,pane:null,address:'child',parent:'t1',helper:true};
rows.push(child,{...child,address:'wait',status:'blocked',parent:'child'},
  {...child,address:'old',status:'done'},{...child,address:'foreign',space:'s2',status:'blocked'});
draw();assert.equal(pics.length,3);
assert(!handlers.has('partner-foreign'));assert(!handlers.has('partner-t2'));
assert(handlers.has('partner-child'));handlers.get('partner-wait')();assert.equal(jumped,'wait');
handlers.get('more-partners')();assert.equal(overlay.props.selected,'old');
sidebar.size.px=140;draw();assert.equal(pics.length,2);assert(handlers.has('partner-wait'));
sidebar.size.px=76;draw();assert.equal(pics.length,1);
handlers.get('more-partners')();assert.equal(overlay.props.selected,'wait');
rows.splice(-4);draw();assert.equal(pics.length,1);assert(!handlers.has('more-partners'));
assert.equal(slug(agent),second);
console.log('Linked companions: nested, blocked priority, jump, overflow, rail, unrelated space, exit and manual selection OK');
assert.equal(sidebar.children.some(v=>v.id==='sidebar-footer'),false);
const bottom=tree.children.find(v=>v.id==='bottom');
const footer=bottom.children.find(v=>v.id==='status');
assert.equal(bottom.size.px,30);assert.equal(footer.content.mod,'perch-tabs');assert(footer.content.props.footer);
const invoked=[],asked=[];
const footerSpace={id:'s',active:true,machine:null,branch:'feature/compact'};
const nodes=[tree.root??tree];let panel;
while(nodes.length){const n=nodes.pop();if(n.id==='panel')panel=n;nodes.push(...(n.children??[]))}
const stack=panel.children.find(v=>v.id==='panel-body');
assert.deepEqual([stack.children.map(c=>c.id),stack.active],[['review','monitor'],'review']);
assert.equal(stack.children[1].content.mod,footer.content.mod);assert.equal(stack.children[1].content.props.monitor,true);
panel.hidden=true;
panel.size.px=820; // Simulate an older wide Review saved by the host.
let glass="glassOff";
const monitorSource=fs.readFileSync(root+'/mods/perch-tabs/monitor.js','utf8').replace(/^import .*;$/gm,'').replace(/^export /gm,'');
const Footer=vm.runInNewContext('const SessionMonitor=(()=>{'+monitorSource+'\nreturn SessionMonitor})();\n'+mod('perch-tabs')+'\nTabs',{...host,props:()=>footer.content.props,layoutOptions:()=>({desktop_glass:glass}),theme:()=>({chrome:"#161a2abd"}),
  spaces:()=>[footerSpace],agents:()=>rows,settings:()=>({zoom:1}),
  localStorage:{getItem:()=>null,setItem(){}},shared:()=>null,setShared:k=>asked.push(k),
  updates:()=>({app:{ready:true}}),run:(cmd,args)=>invoked.push([cmd,args?.px??args?.name??args?.child??args?.id])});
for(glass of ["glass10","glass20","glass30","glassOff"])for(const px of [948,256]){
  handlers.clear();pics.length=0;
  labels.length=0;
  const ui=new Footer();ui.init(null,{timer:{every:()=>{}}});ui.width=px;
  assert.equal(fills.get(ui.render()),glass==="glassOff"?"#161a2abd":"#00000000");
  assert.deepEqual(pics.slice(0,2),['mods/workspace-chrome/settings.svg','mods/workspace-chrome/server.svg']);
  assert(!labels.some(v=>/This computer|\d+ agents?|\d+ waiting/.test(v)));
  assert.equal(labels.includes(footerSpace.branch),px>570);
  assert.deepEqual(pics.slice(2),['monitor',...(px>570?['branch']:[]),'git-compare'].map(n=>'mods/workspace-chrome/'+n+'.svg'));
  handlers.get('settings')();handlers.get('machine')();
  assert.deepEqual(invoked.splice(0),[['app.settings',undefined],['mod.open','machine-add']]);
  // Monitor shares the stack with Review. No Files or Changes buttons.
  assert.deepEqual([...handlers.keys()].filter(k=>k.startsWith('panel-')),['panel-monitor','panel-review']);
  handlers.get('panel-monitor')();
  assert.deepEqual(invoked.splice(0),[['layout.resize',px===948?344:284],['layout.select','monitor'],['layout.show','panel']]);
  assert.deepEqual(asked.splice(0),['perch.monitor.focus']);
  handlers.get('panel-review')();
  assert.deepEqual(invoked.splice(0),[['layout.resize',px===948?440:284],['layout.select','review'],['layout.show','panel']]);
  // Opened by hand, Review is asked to take the keyboard, so Esc closes it.
  const key=fs.readFileSync(root+'/mods/'+fs.readdirSync(root+'/mods').find(n=>n.endsWith('-review'))+'/main.js','utf8').match(/"([a-z]+\.review\.focus)"/)[1];
  assert.deepEqual(asked.splice(0),[key],'The footer and the panel use the same key');
  // Closed from the same button while it is open, the keyboard goes back to the terminal.
  panel.hidden=false;stack.active='review';panel.size.px=px===948?440:284;
  handlers.clear();ui.render();handlers.get('panel-review')();
  assert.deepEqual(invoked.splice(0),[['layout.hide','panel'],['pane.focus',undefined]]);
  assert.deepEqual(asked.splice(0),[]);
  panel.hidden=true;panel.size.px=820;
}

{
  const ui=new Footer();ui.init(null,{timer:{every:()=>{}}});ui.width=1220;
  footerSpace.machine='remote-dev';labels.length=0;ui.render();
  assert(labels.includes('remote-dev'));
  footerSpace.machine=null;
  panel.hidden=false;stack.active='review';panel.size.px=440;ui.render();
  panel.size.px=650;ui.render(); // Drag Review wide for a split diff.
  handlers.get('panel-monitor')();
  assert.deepEqual(invoked.splice(0),[['layout.resize',344],['layout.select','monitor'],['layout.show','panel']]);
  stack.active='monitor';panel.size.px=344;ui.render();
  panel.size.px=378;ui.render();
  handlers.get('panel-review')();
  assert.deepEqual(invoked.splice(0),[['layout.resize',650],['layout.select','review'],['layout.show','panel']]);
  stack.active='review';panel.size.px=650;ui.render();
  handlers.get('panel-monitor')();
  assert.deepEqual(invoked.splice(0),[['layout.resize',378],['layout.select','monitor'],['layout.show','panel']]);
}
console.log('Footer: local and remote labels, Monitor left of the branch, Review on the right, compact defaults, independent resizing and focus OK');
for(const src of [source('workspaces'),mod('perch-agents')]){
  assert.doesNotMatch(src,/setShared\("(?!perch\.)/);
}
