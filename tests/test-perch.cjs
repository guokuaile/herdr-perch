const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),cp=require('node:child_process');
const root=process.argv[2];
const read=file=>fs.readFileSync(root+'/mods/'+file+'.js','utf8').replace(/^import .*;$/gm,'').replace(/^export (default )?/gm,'');
const shell={window:()=>({platform:process.platform==="win32"?"windows":"linux"}),settings:()=>({}),View:class{},exec:async (f,args,options)=>{const v=cp.spawnSync(f,args,{...options,encoding:"utf8"}); if(v.error)throw v.error;return {code:v.status,stdout:v.stdout,stderr:v.stderr}},
readTextFile:async p=>{if(!fs.existsSync(p))return null;if(fs.statSync(p).size>1048576)throw Error("Text file exceeds 1 MiB");return fs.readFileSync(p,"utf8")}};
const local=new Map();
const api={...shell,props:()=>({}),checking:()=>false,window:()=>({visible:true}),localStorage:{getItem:k=>local.get(k),setItem:(k,v)=>local.set(k,v),removeItem:k=>local.delete(k)}};
const {Agents,question,RANK,SIGNAL,SECTION,SECTION_STATUS,familyRank,CUT}=vm.runInNewContext(read('perch-agents/main')+'\n;({Agents,question,RANK,SIGNAL,SECTION,SECTION_STATUS,familyRank,CUT})',api);
assert.deepEqual(Object.keys(SIGNAL).sort((a,b)=>SIGNAL[b]-SIGNAL[a]),['blocked','working','idle','done'],
  'A folded group shows running work before idle or finished sessions');
for(const [own,kids,place] of [['done',['working'],'working'],['done',['working','blocked'],'blocked'],['done',['done'],'done'],['done',[],'done'],
  ['idle',['working'],'working'],['idle',['done'],'idle'],['working',['done'],'working'],['working',['blocked'],'blocked'],['blocked',['working'],'blocked']]){
  assert.equal(familyRank(RANK[own],kids),RANK[place],own+' parent with '+(kids.join('+')||'no')+' helpers belongs in '+place);
}
assert.deepEqual(Object.keys(RANK).sort((a,b)=>RANK[b]-RANK[a]).map(s=>[s,SECTION_STATUS[RANK[s]],SECTION[RANK[s]]]),
  [['blocked','blocked','Needs input'],['done','done','Done'],['idle','idle','Idle'],['working','working','Working']],
  'Priority sections run Needs input, Done, Idle, Working');
const view=new Agents(),cx={timer:{every(){},after(){}},notify(){}};
let chain=Promise.resolve();const queue=fn=>{chain=chain.then(fn)};
// Values built inside the vm belong to another realm: compare plain copies.
const plain=x=>JSON.parse(JSON.stringify(x));
view.init({},cx);
assert.deepEqual([...view.folded],[],'All groups including Done should be expanded by default');
const item={address:'t1',pane:'p1',status:'working',since:1};
for(const [state,t,rank] of [['working',1,1],['done',2,3],['idle',2,3],['working',3,1],['blocked',4,4],['working',5,1],['idle',6,3],['idle',7,2]]){
  item.status=state;item.since=t;view.track([item],t);assert.equal(view.rank(item),rank);
}
assert.equal(view.folded.has('sec-3'),false);
view.folded.add('sec-3');
view.track([{...item,status:'done',since:12}],12);
assert.equal(view.folded.has('sec-3'),true,'A manual collapse must be respected');
assert.equal(question("old?\n是否运行回归测试？\n❯ 1. 是\n2. 取消"),"是否运行回归测试？");
assert.equal(question("allow API_KEY=value?"),"");
assert.equal(question("Would you like to run the following command?\n$ swift build\n❯ 1. Yes"),"Allow swift build?");
assert.equal(question("Would you like to run the following command?\n$ service --token abc\n❯ 1. Yes"),"");
assert.equal(question("status: waiting\n❯ 1. Yes\n2. No"),"");
assert.equal(question(" Do you want to proceed?\n❯ 1. Yes, proceed (y)\n2. No (n)"),"Do you want to proceed?");
console.log('agents: done → viewed → reopened, focus completion, question extraction, redaction OK');
{
  // An interrupted turn sits between what needs input and what finished, for the turn it was read in only.
  assert.ok(RANK.blocked>CUT&&CUT>RANK.done);
  assert.deepEqual([SECTION[CUT],SECTION_STATUS[CUT]],['Interrupted','interrupted']);
  const v=new Agents();v.init({},cx);
  const a={address:'t1',pane:'p1',status:'done',since:5};
  const cut={text:"You've hit your limit · resets 3pm"};
  assert.equal(v.cutOf(a),null);
  v.extra.set('t1',{cut,stamp:5,repos:[]});
  assert.equal(v.cutOf(a),cut);assert.equal(v.rank(a),CUT);
  assert.equal(v.rank({...a,status:'idle'}),CUT);
  for(const later of [{status:'working'},{status:'blocked'},{since:6}])
    assert.equal(v.cutOf({...a,...later}),null,'outdated by '+JSON.stringify(later));
  assert.equal(v.rank({...a,since:6}),RANK.done);
  v.extra.set('t1',{cut:null,stamp:5,repos:[{name:'r',dirty:2,ahead:1}]});
  assert.equal(v.rank(a),RANK.done,'uncommitted work alone does not move a session');

  // One read-only look for all local sessions: single flight, remote and exited terminals left out.
  const prior={...api};
  const calls=[],gets=[],jobs=[];let reply,fail=false,checkingNow=false,platform,wsl,noPy=false,hcDown=false;
  Object.assign(api,{checking:()=>checkingNow,appHome:()=>'/home/app',window:()=>({visible:true,platform}),settings:()=>({wsl}),
    agents:()=>[{address:'t1',status:'done',since:5,app:'claude-code'},{address:'t2',status:'idle',since:7,app:'codex'},
      {address:'vps/t3',status:'done',since:1},{address:'t4',status:'done',since:1},{address:'t5',status:'done',since:2,app:'codebuddy'}],
    terminals:()=>[{address:'t1',state:'live',pid:11,foreground:{pid:12,cwd:'/w/a'},created_ms:3000,cwd:'/w',report:{app:'claude-code'}},
      {address:'t2',state:'live',cwd:'/w/b',report:{app:'codex'}},{address:'vps/t3',state:'live',pid:1,foreground:{pid:2}},
      {address:'t4',state:'exited',pid:5,foreground:{pid:6}},{address:'t5',state:'live',pid:51,foreground:{pid:52},report:{app:'codebuddy'}}],
    hc:async args=>{gets.push(args);return args[2]==='t2'&&!hcDown?{code:0,stdout:JSON.stringify({address:'t2',state:'live',pid:21,foreground:{pid:22,cwd:'/w/c'},created_ms:9000})}:{code:1,stdout:''}},
    exec:async (cmd,args,options)=>{calls.push([cmd,args,options]);if(fail)throw Error('no python');
      if(cmd==='py'&&noPy)throw Error('cannot run py: not found');
      if(cmd==='wslpath')return {code:0,stdout:'/mnt/c/app\n'};return reply}});
  const sched={...cx,spawn:fn=>jobs.push(fn(sched))};
  const settle=async()=>{while(jobs.length)await jobs.shift()};
  reply={code:0,stdout:JSON.stringify({sessions:{t1:{cut,repos:[{name:'a',path:'/w/a',dirty:3,ahead:1}]},t2:{cut:null,repos:[]}}})};
  const w=new Agents();w.init({},cx);
  w.poll(sched);w.poll(sched);
  assert.equal(w.again,true);
  queue(async()=>{
    await settle();
    assert.equal(calls.length,2,'a change during a look earns exactly one more');
    const [cmd,args,options]=calls[0];
    assert.deepEqual(plain([cmd,args.slice(0,4),options]),['python3',['-IBS','-X','utf8','/home/app/mods/perch-tabs/session_state.py'],{on:null,timeout:20000}]);
    assert.deepEqual(JSON.parse(args[4]),{cache:'/home/app/data/perch-agents/touched-v1.json',sessions:[
      {address:'t1',pid:11,front:12,since:3,cwd:'/w/a',provider:'claude'},
      {address:'t2',pid:21,front:22,since:9,cwd:'/w/c',provider:'codex'},
      {address:'t5',pid:51,front:52,since:0,cwd:'',provider:'codebuddy'}]});
    assert.deepEqual(plain(gets[0]),['get','--json','t2']);
    assert.deepEqual([...w.extra.keys()],['t1','t2']);
    assert.deepEqual(plain(w.extra.get('t1')),{cut,repos:[{name:'a',path:'/w/a',dirty:3,ahead:1}],stamp:5});
    assert.equal(w.polling,false);
    fail=true;w.poll(sched);await settle();
    assert.equal(w.extra.get('t1').stamp,5,'a failed look keeps the last answer');
    fail=false;reply={code:1,stdout:''};w.poll(sched);await settle();
    assert.equal(w.extra.size,2);
    // No answer about one terminal keeps what was known about it, while the others are refreshed.
    w.extra.get('t2').kept=true;hcDown=true;
    reply={code:0,stdout:JSON.stringify({sessions:{t1:{cut:null,partial:false,repos:[]}}})};w.poll(sched);await settle();
    assert.equal(w.extra.get('t2').kept,true);assert.equal(w.extra.get('t1').cut,null);
    hcDown=false;w.poll(sched);await settle();
    assert.deepEqual([...w.extra.keys()],['t1'],'a terminal the look did answer for and found nothing is dropped');
    // The same launchers as the monitor: py -3 on Windows, python when py is missing, python3 inside WSL.
    reply={code:0,stdout:JSON.stringify({sessions:{}})};
    platform='windows';calls.length=0;w.poll(sched);await settle();
    assert.deepEqual(plain(calls.map(c=>[c[0],c[1][0]])),[['py','-3']]);
    noPy=true;calls.length=0;w.poll(sched);await settle();
    assert.deepEqual(plain(calls.map(c=>c[0])),['py','python']);
    wsl='Ubuntu';calls.length=0;w.poll(sched);await settle();
    assert.deepEqual(plain(calls.map(c=>c[0])),['wslpath','python3']);
    assert.equal(calls[1][1][3],'/mnt/c/app/mods/perch-tabs/session_state.py');
    // A look that never returns blocks the next ones for a minute at most, and changes nothing if it returns late.
    {
      let now=Date.now(),release;const stuck=new Promise(r=>release=r);
      api.Date={now:()=>now};
      platform=undefined;wsl=undefined;noPy=false;calls.length=0;
      api.exec=async (cmd,args,options)=>{calls.push([cmd,args,options]);return calls.length===1?stuck:reply};
      reply={code:0,stdout:JSON.stringify({sessions:{t1:{cut:null,partial:false,repos:[]}}})};
      const u=new Agents();u.init({},cx);
      u.poll(sched);const hung=jobs.shift();
      await new Promise(r=>setImmediate(r));
      assert.equal(calls.length,1);
      now+=59000;u.poll(sched);assert.equal(jobs.length,0,'within a minute a second look waits');
      now+=2000;u.poll(sched);await settle();
      assert.equal(calls.length,2);assert.equal(u.polling,false);assert.deepEqual([...u.extra.keys()],['t1']);
      release({code:0,stdout:JSON.stringify({sessions:{t1:{cut,repos:[]},t2:{cut:null,repos:[]}}})});await hung;
      assert.deepEqual([...u.extra.keys()],['t1'],'the abandoned look does not overwrite the newer answer');
      assert.equal(u.extra.get('t1').cut,null);assert.equal(u.polling,false);
      delete api.Date;
    }
    // The card says what each repository still needs, and says so when it could not find out.
    {
      const said=[];
      const el=()=>new Proxy(function(){},{get:(_,k)=>k==='child'?c=>{if(typeof c==='string')said.push(c);return el()}
        :k==='when'?(on,f)=>{if(on)f(el());return el()}:()=>el()});
      Object.assign(api,{div:el,v_flex:el,h_flex:el,home:()=>'/home/u',settings:()=>({})});
      const theme=new Proxy({},{get:()=>'#000000'});
      w.deliveryCard(theme,'space',[{name:'a',path:'/home/u/w/a',dirty:3,ahead:1},{name:'b',path:'/w/b',dirty:0,ahead:0},
        {name:'c',path:'/w/c',dirty:0,ahead:null},{name:'d',path:'/w/d',dirty:null,ahead:null}],true);
      assert.deepEqual(said,['Delivery · space','a','● 3 uncommitted','↑ 1 unpushed','b','✓ pushed','c','no upstream','d','not checked',
        'Not everything could be read: other repositories may be missing']);
      said.length=0;w.deliveryCard(theme,'space',[{name:'a',path:'/w/a',dirty:0,ahead:2}],false);
      assert.deepEqual(said,['Delivery · space','a','↑ 2 unpushed']);
    }
    const before=calls.length;checkingNow=true;w.poll(sched);await settle();
    assert.equal(calls.length,before,'herdr-app check starts no helper');
    for(const name of Object.keys(api))if(!(name in prior))delete api[name];
    Object.assign(api,prior);
    console.log('delivery: one look, single flight, stale errors dropped, stuck look abandoned, card states, Windows and WSL launchers OK');
  });
}
const {projectCommands,projectHere}=vm.runInNewContext(read("perch/launch")+'\n;({projectCommands,projectHere})',{...shell,spaces:()=>[{id:"s",active:true,machine:"remote"}],focused:()=>({cwd:"/tmp/sample"})});
assert.equal(projectHere(),null);
for(const [platform,wsl,cwd,ok] of [
 ["windows",null,"C:\\新目录\\Example",true],["windows",null,"D:/Example",true],
 ["windows",null,"C:relative",false],["windows",null,"\\\\server\\share",false],
 ["windows",null,"/etc",false],["linux",null,"/work space",true],
 ["windows","Ubuntu","/home/demo",true],["macos",null,"folder",false],
]){
 const host={...shell,window:()=>({platform}),settings:()=>({wsl}),spaces:()=>[{id:"s",active:true,machine:null}],focused:()=>({terminal:"t",space:"s",cwd})};
 const here=vm.runInNewContext(read("perch/launch")+"\nprojectHere()",host);
 assert.equal(here?.cwd??null,ok?cwd:null,platform+" "+cwd);
}
(async()=>{
 await chain;
 for(const [platform,cwd,program] of [
   ["windows","D:\\Work & Test","powershell.exe"],["macos","/demo folder","/usr/bin/open"],
   ["linux","/demo","xdg-open"],["windows","\\\\server\\share",null],["windows","D:relative",null]
 ]){
   for(const machine of [null,"remote"]){
     const seen=[],failures=[];
     const host={View:class{},window:()=>({platform}),settings:()=>({}),props:()=>({overlay:"demo"}),
       focused:()=>({terminal:"t",cwd,space:"s"}),spaces:()=>[{id:"s",machine}],checking:()=>false,notify:n=>failures.push(n.level),
       exec:async(bin,args,options)=>{seen.push([bin,options.cwd]);return {code:1}},closeOverlay:id=>seen.push(id)};
     const view=vm.runInNewContext(read("perch-finder/main")+"\nnew Finder()",host);
     let job;view.init(null,{spawn:fn=>{job=fn()}});await job;
     assert.deepEqual(failures,[program&&!machine?"error":"warning"]);
     assert.deepEqual(seen,program&&!machine?[[program,cwd],"demo"]:["demo"]);
   }
 }
 const fsTemp=require('node:fs/promises'),path=require('node:path');
 const dir=await fsTemp.mkdtemp(path.join(require('node:os').tmpdir(),'perch-project-'));
 try {
   const manifest=path.join(dir,'Package.swift');
   await fsTemp.writeFile(manifest, '.executableTarget(name: "Demo")');
   const info=await projectCommands(dir);
   assert.deepEqual(Array.from(info.items,([,cmd])=>cmd.join(" ")),['swift test','swift build','swift run Demo']);
   await fsTemp.unlink(manifest);
   await fsTemp.writeFile(path.join(dir,'package.json'),JSON.stringify({scripts:{test:'echo test',build:'echo build',dev:'echo dev'}}));
   cp.execFileSync('git',['init','-q',dir]);
   const child=path.join(dir,'nested');
   await fsTemp.mkdir(child);
   const nodeProject=await projectCommands(child);
   assert.deepEqual(Array.from(nodeProject.items,([,cmd])=>cmd.join(" ")),["npm run test","npm run build","npm run dev"]);
   await fsTemp.writeFile(path.join(dir,"pnpm-lock.yaml"),"x".repeat(1048577));
   assert.equal((await projectCommands(child)).items[0][1][0],"pnpm");
 } finally {await fsTemp.rm(dir,{recursive:true,force:true});}
 let resolve;const delayed=new Promise(r=>resolve=r);
 const v=new Agents();v.init({},cx);const jobs=[];
 api.hc=()=>delayed;
 const scheduler={...cx,spawn:fn=>jobs.push(fn(scheduler))};
 v.readAsks([{address:'t2',since:7}],scheduler);v.readAsks([],scheduler);
 resolve({code:0,stdout:'{"text":"allow?"}'});await Promise.all(jobs);
 assert.equal(v.asks.size,0); assert.equal(JSON.stringify([...local]).includes('allow?'),false);
 console.log("questions: discarded late read, no prompt written to local state OK");
})().catch(e=>{console.error(e);process.exitCode=1});
