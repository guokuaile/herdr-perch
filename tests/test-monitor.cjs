const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const root=process.argv[2],ns="perch";
const source=fs.readFileSync(root+'/mods/'+ns+'-tabs/monitor.js','utf8').replace(/^import .*;$/gm,'').replace(/^export /gm,'');
let space={active:true,id:"a",machine:null,tabs:[{id:"one"}]},visible=true,active=true;
const terminals=[
  {address:"t1",pid:120,state:"live",foreground:{pid:121},report:{app:"claude-code"}},
  {address:"t2",pid:220,state:"live",foreground:{pid:221},report:{app:"codex"}},
  {address:"t3",pid:320,state:"live",parent:"t1"},
  {address:"t4",pid:420,state:"live"},
  {address:"remote:t1",pid:120,state:"live",parent:"t1"}
];
const panes=[{terminal:"t1",pane:"p1",tab:"one"},{terminal:"t2",pane:"p2",tab:"one"},{terminal:"t4",pane:"p4",tab:"two"}];
const data={jobs:[{id:"build1",address:"t1",name:"mod",running:true,start:1,passed:10,skipped:1,failed:2,updated:1,
  errors:[{name:"failureA",message:"expected 403",source:[[7,"check access"]],line:7,file:"One.java"},
    {name:"failureB",message:"expected 401"}]},
  {id:"past",name:"previous",running:false,failed:12,passed:0,updated:12,skipped:0,errors:[]}],
  conflicts:[{file:"src/One.java",root:"demo",key:"first",events:[{provider:"claude",address:"t1",time:105,session:"sid1"},
             {provider:"codex",address:"t2",time:123,session:"sid2"}],diff:["-old","+new"]}],
  sessions:[{address:"t1",pid:120,provider:"claude",rss:3000,processes:[{name:"ForkedBooter",pid:133,cpu:2,rss:2100}]},
            {address:"t2",pid:220,provider:"codex",rss:2800,processes:[]},{address:"t3",pid:320,rss:2,processes:[]}],
  core:12345,notes:[],warnings:[],reports:[]};
const persisted=new Map(),labels=[],clicks=new Map(),events=[],calls=[];
let keydown,task,timer,network=null,fail=false,platform='linux',wsl=false;
function el(){
 let id;
 const e=new Proxy({}, {get:(_,k)=>(...args)=>{
   if(k==="id") id=args[0];
   if(k==="on_click")clicks.set(id,args[0]);
   if(k==="on_key_down")keydown=args[0];
   if(k==="child"&&typeof args[0]==="string")labels.push(args[0]);
   if(k==="when"&&args[0])args[1](e);
   return e;
 }});
 return e;
}
const after=[];
let showing=true;
const ctx={timer:{after(ms,fn){after.push(fn)},every(ms,fn){timer=fn;return{cancel(){timer=null}}}},spawn:(fn)=>{task=fn(ctx)},
  focus_handle:()=>({focus:()=>events.push('focus')}),notify(){},stop_propagation(){}};
const host={svg:el,div:el,h_flex:el,v_flex:el,checking:()=>false,appHome:()=>'/demo',theme:()=>({}),
 settings:()=>({wsl}),window:()=>({platform,visible,active}),spaces:()=>[space],focused:()=>({pane:"p1"}),
 shared:k=>persisted.get(k),setShared:(k,v)=>persisted.set(k,v),run:(key,args)=>events.push([key,{...args}]),
 terminals:()=>terminals,panes:()=>panes,hc:async()=>({code:0,stdout:'{"pid":12}'}),
 exec:async(exe,argv,opt)=>{
   calls.push(exe);assert.equal(opt.on,null);
   if(exe==='wslpath')return {code:0,stdout:'/guest/home\n'};
   if(exe==='py')throw Error("cannot run py: absent");
   const req=JSON.parse(argv.at(-1));
   assert.deepEqual(req.sessions.map(m=>m.address),["t1","t2","t3"]);
   if(network)await network;
   return {code:fail?2:0,stdout:JSON.stringify(data)};
 }};
const {SessionMonitor,counts,members}=vm.runInNewContext(source+'\n;({SessionMonitor,counts,members})',host);
const panel=new SessionMonitor(ns,true,ctx,()=>showing);
const render=()=>{clicks.clear();labels.length=0;panel.render(ctx)};
const click=async id=>{assert(clicks.has(id),id);clicks.get(id)({},ctx);await task;render()};
(async()=>{
 const now=Date.now();
 persisted.set(ns+'.monitor.focus',now-1);
 render();await task;render();
 assert.deepEqual(events,[],"The host forbids focusing during render");
 assert.equal(after.length,1);
 showing=false;after.shift()();assert.deepEqual(events,[],"A closed panel must not take focus");
 showing=true;persisted.set(ns+'.monitor.focus',now);render();
 after.shift()();assert.equal(events.shift(),"focus");
 assert(labels.includes("ForkedBooter × 1"));assert(labels.includes("133"));
 await click('fold-t1-ForkedBooter');assert(!labels.includes("133"));
 assert.equal(counts(data,[]).failures,2);
 await click('mon-see-tests');assert(labels.includes('failureA'));
 await click('mon-source');assert(labels.some(s=>s.includes('check access')));
 await click('mon-next');assert(labels.includes('failureB'));assert(!labels.includes('failureA'));
 await click('job-1');assert(!clicks.has("mon-locate"));
 await click('job-0');await click('mon-locate');
 assert.deepEqual(events.splice(0),[['layout.hide',{id:'panel'}],['pane.focus',{pane:'p1'}]]);
 keydown({keystroke:'right'},ctx);await task;render();
 assert(labels.includes('+new'));
 await click('fold-first');assert(!labels.includes('+new'));
 await click('mon-ignore-first');assert(!labels.includes('One.java'));
 assert.equal(counts(data,panel.ignored()).conflicts,0);
 assert.equal(counts({...data,conflicts:[{key:"later"}]},panel.ignored()).conflicts,1);
 assert.deepEqual(Array.from(persisted.get(ns+'.monitor.ignored')),['first']);
 await click('mon-restore');assert(labels.includes('One.java'));
 await click('mon-jump-first1');assert.deepEqual(events.splice(0),[['layout.hide',{id:'panel'}],['pane.focus',{pane:'p2'}]]);
 keydown({keystroke:'escape'},ctx);assert.deepEqual(events.splice(0),[['layout.hide',{id:'panel'}],['pane.focus',{pane:'p1'}]]);
 platform='windows';await click('mon-refresh');assert.deepEqual(calls.slice(-2),['py','python']);
 wsl=true;await click('mon-refresh');assert.deepEqual(calls.slice(-2),['wslpath','python3']);
 fail=true;await click('mon-refresh');assert(labels.some(s=>s.includes('采集失败')));assert(!labels.includes('One.java'));
 fail=false;
 let resolve;network=new Promise(fn=>resolve=fn);
 clicks.get("mon-refresh")({},ctx);space={...space,id:"new",machine:"ssh"};resolve();await task;
 render();assert(labels.some(s=>s.includes("本机工作区")));assert(!labels.includes("One.java"));
 const n=calls.length;timer(ctx);assert.equal(calls.length,n);
 panel.close();assert.equal(timer,null);
 space={...space,id:"here",machine:null};network=null;fail=true;
 const footer=new SessionMonitor(ns,false,ctx,()=>true);
 const badge=()=>footer.badge(space,ctx,true,{},()=>el());
 badge();await task;labels.length=0;badge();
 assert(labels.includes("⚠"),"footer must show an unavailable sample");
 assert.equal(members({...space,machine:""}).length,3,"empty local machine ID must work");
 footer.close();
 console.log('Monitor: scope, totals, failures, source, diff, ignore/restore, both jumps, keyboard, remote isolation, launcher and errors OK');
})().catch(e=>{console.error(e);process.exitCode=1});
