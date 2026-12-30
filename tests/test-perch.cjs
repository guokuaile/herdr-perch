const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),cp=require('node:child_process');
const root=process.argv[2];
const read=file=>fs.readFileSync(root+'/mods/'+file+'.js','utf8').replace(/^import .*;$/gm,'').replace(/^export (default )?/gm,'');
const shell={window:()=>({platform:process.platform==="win32"?"windows":"linux"}),settings:()=>({}),View:class{},exec:async (f,args,options)=>{const v=cp.spawnSync(f,args,{...options,encoding:"utf8"}); if(v.error)throw v.error;return {code:v.status,stdout:v.stdout,stderr:v.stderr}},
readTextFile:async p=>{if(!fs.existsSync(p))return null;if(fs.statSync(p).size>1048576)throw Error("Text file exceeds 1 MiB");return fs.readFileSync(p,"utf8")}};
const local=new Map();
const api={...shell,props:()=>({}),checking:()=>false,window:()=>({visible:true}),shared:()=>undefined,setShared:()=>{},localStorage:{getItem:k=>local.get(k),setItem:(k,v)=>local.set(k,v),removeItem:k=>local.delete(k)}};
const {Agents,question,RANK,SIGNAL,SECTION,SECTION_STATUS,familyRank,CUT,kidStatus}=vm.runInNewContext(read('perch-agents/main')+'\n;({Agents,question,RANK,SIGNAL,SECTION,SECTION_STATUS,familyRank,CUT,kidStatus})',api);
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
queue(async()=>{
  // Helpers at work inside a session's own program have no terminal: one read-only look at a time finds
  // them, and they are drawn in the same tree as the helper terminals.
  const prior={...api};
  const calls=[],jobs=[],ran=[],said=[],state={t1:'working'};let reply,fail=false,checkingNow=false,notes=0,platform,wsl;
  // The script comes just before the request, whichever launcher runs it.
  const helpers=args=>String(args.at(-2)).endsWith('/session_helpers.py');
  const inside=()=>calls.filter(([,args])=>helpers(args));
  const answer=rows=>({code:0,stdout:JSON.stringify({sessions:rows})});
  const found={t1:[{id:'agent-a',name:'Find the bug',note:'Explore',app:'claude'},{id:'agent-b',name:'reviewer',note:'Check the patch',app:'claude'}]};
  Object.assign(api,{checking:()=>checkingNow,appHome:()=>'/home/app',window:()=>({visible:true,platform}),settings:()=>({wsl}),
    agents:()=>[{address:'t1',status:state.t1,since:5,app:'claude-code'},{address:'t2',status:'idle',since:7,app:'codex'},
      {address:'vps/t3',status:'working',since:1},{address:'t4',status:'working',since:1},{address:'t5',status:'working',since:2,app:'codebuddy'}],
    // Remote, exited, and one whose record names no processes: none of them is asked about.
    terminals:()=>[{address:'t1',state:'live',pid:11,foreground:{pid:12,cwd:'/w/a'},created_ms:3000,report:{app:'claude-code'}},
      {address:'t2',state:'live',pid:21,foreground:{pid:22},created_ms:9000,report:{app:'codex'}},{address:'vps/t3',state:'live',pid:1,foreground:{pid:2}},
      {address:'t4',state:'exited',pid:5,foreground:{pid:6}},{address:'t5',state:'live',report:{app:'codebuddy'}}],
    hc:async()=>assert.fail('the look asks hc nothing'),console:{log:text=>said.push(text)},
    exec:async (cmd,args,options)=>{calls.push([cmd,args,options]);if(fail)throw Error(fail);
      if(cmd==='wslpath')return {code:0,stdout:'/mnt/c/app\n'};
      return helpers(args)?reply:answer({})}});
  const sched={...cx,notify(){notes++},spawn:fn=>jobs.push(fn(sched))};
  const settle=async()=>{while(jobs.length)await jobs.shift()};
  const v=new Agents();v.init({},cx);
  reply=answer(found);
  v.lookInside(sched);v.lookInside(sched);await settle();
  assert.equal(calls.length,1,'one look at a time');
  const [cmd,args,options]=calls[0];
  assert.deepEqual(plain([cmd,args.slice(0,4),options]),['python3',['-IBS','-X','utf8','/home/app/mods/perch-tabs/session_helpers.py'],{on:null,timeout:10000}]);
  assert.deepEqual(JSON.parse(args[4]),{sessions:[{address:'t1',pid:11,front:12,since:3,cwd:'/w/a',provider:'claude'},
    {address:'t2',pid:21,front:22,since:9,cwd:'',provider:'codex'}]});
  assert.deepEqual(plain([...v.inner]),[['t1',found.t1]]);assert.equal(notes,1);
  v.lookInside(sched);await settle();
  assert.equal(notes,1,'the same answer redraws nothing');
  // The same launchers as the other look: py -3 on Windows, python3 inside WSL with the folder as WSL sees it.
  platform='windows';calls.length=0;v.lookInside(sched);await settle();
  assert.deepEqual(plain(calls.map(c=>[c[0],c[1][0]])),[['py','-3']]);
  wsl='Ubuntu';calls.length=0;v.lookInside(sched);await settle();
  assert.deepEqual(plain(calls.map(c=>c[0])),['wslpath','python3']);
  assert.equal(calls[1][1][3],'/mnt/c/app/mods/perch-tabs/session_helpers.py');
  // Listing processes costs a PowerShell start on Windows outside WSL: there the clock is a minute, elsewhere four seconds.
  for(const [system,guest,period] of [['windows',undefined,60000],['windows','Ubuntu',4000],['macos',undefined,4000],['linux',undefined,4000]]){
    platform=system;wsl=guest;const clocks=[];
    new Agents().init({},{...cx,timer:{every:ms=>{clocks.push(ms)},after(){}}});
    assert.deepEqual(clocks.filter(ms=>ms===4000||ms===60000),[60000,period],system+' '+guest);
  }
  platform=undefined;wsl=undefined;
  // Helpers may outlast their session's turn: while any is known the looks go on, and stop once none is.
  state.t1='done';calls.length=0;v.lookInside(sched);await settle();assert.equal(calls.length,1);
  reply=answer({});v.lookInside(sched);await settle();
  assert.equal(v.inner.size,0);assert.equal(notes,2);
  v.lookInside(sched);await settle();
  assert.equal(calls.length,2,'a quiet list is not looked at again right away');
  // A look that fails shows no helpers, so that no row goes on spinning unconfirmed.
  state.t1='working';reply=answer(found);v.lookInside(sched);await settle();assert.equal(v.inner.size,1);
  fail='no python';v.lookInside(sched);await settle();assert.equal(v.inner.size,0,'a failed look');
  fail=false;v.lookInside(sched);await settle();assert.equal(v.inner.size,1);
  reply={code:1,stdout:''};v.lookInside(sched);await settle();assert.equal(v.inner.size,0,'a script that exits with an error');
  reply=answer(found);v.lookInside(sched);await settle();assert.equal(v.inner.size,1);
  reply={code:0,stdout:'not json'};v.lookInside(sched);await settle();assert.equal(v.inner.size,0,'an answer that cannot be read');
  // A look that never returns blocks the next ones for a while only, and changes nothing if it returns late.
  {
    let now=Date.now(),release;const stuck=new Promise(r=>release=r);
    api.Date={now:()=>now};
    const usual=api.exec,before=calls.length;
    api.exec=async (cmd,args,options)=>{calls.push([cmd,args,options]);return calls.length===before+1?stuck:answer({})};
    const u=new Agents();u.init({},cx);
    u.lookInside(sched);const hung=jobs.shift();
    await new Promise(r=>setImmediate(r));
    now+=14000;u.lookInside(sched);assert.equal(jobs.length,0,'a second look waits');
    now+=2000;u.lookInside(sched);await settle();
    assert.equal(calls.length,before+2);
    release(answer(found));await hung;
    assert.equal(u.inner.size,0,'the abandoned look does not overwrite the newer answer');
    delete api.Date;api.exec=usual;
  }
  const count=calls.length;checkingNow=true;v.lookInside(sched);await settle();
  assert.equal(calls.length,count,'herdr-app check starts no helper');checkingNow=false;
  // A session that starts a helper and ends its turn at once: the look at that change of state is the one
  // that finds it, though nothing is at work any more. And a quiet list is still looked at once a minute,
  // which makes up for a look that failed or missed a helper.
  {
    let now=Date.now();api.Date={now:()=>now};
    state.t1='done';reply=answer({});
    const q=new Agents();q.init({},cx);calls.length=0;
    q.lookInside(sched);await settle();
    assert.equal(calls.length,1,'the first look is not held back');
    now+=30000;q.lookInside(sched);await settle();
    assert.equal(calls.length,1,'a quiet list is not looked at every tick');
    reply=answer(found);q.lookInside(sched,true);await settle();
    assert.equal(calls.length,2,'a change of state looks at once');assert.equal(q.inner.size,1);
    fail='ps timed out';now+=4000;q.lookInside(sched);await settle();
    assert.equal(q.inner.size,0);assert.equal(calls.length,3);
    fail=false;now+=4000;q.lookInside(sched);await settle();
    assert.equal(calls.length,3,'after a failed look the list is quiet again');
    now+=57000;q.lookInside(sched);await settle();
    assert.equal(q.inner.size,1,'the helper is found again within a minute of the failed look');
    // A change of state during a look is not lost: one more look follows it.
    let release;const held=new Promise(r=>release=r);const usual=api.exec;calls.length=0;
    api.exec=async (cmd,args,options)=>{calls.push([cmd,args,options]);return calls.length===1?held:answer({})};
    now+=4000;q.lookInside(sched);q.lookInside(sched,true);
    assert.equal(calls.length,1);
    release(answer(found));await settle();
    assert.equal(calls.length,2,'the look asked for meanwhile runs afterwards');assert.equal(q.inner.size,0);
    api.exec=usual;
    // With no session to ask about and no helper known, nothing is started.
    const none=api.agents;api.agents=()=>[];calls.length=0;now+=120000;
    q.lookInside(sched);q.lookInside(sched,true);await settle();
    assert.equal(calls.length,0);api.agents=none;
    delete api.Date;state.t1='working';
  }
  // Why a look failed is said once for each cause: a look that keeps failing looks like no helpers at all.
  {
    said.length=0;const w=new Agents();w.init({},cx);
    fail='cannot run python3: not found';w.lookInside(sched);await settle();w.lookInside(sched);await settle();
    assert.equal(said.length,1);assert.match(said[0],/cannot run python3: not found/);
    fail=false;reply={code:1,stdout:'',stderr:'Traceback (most recent call last):\n  File "x.py"\nsubprocess.TimeoutExpired: ps timed out after 2 seconds\n'};
    w.lookInside(sched);await settle();w.lookInside(sched);await settle();
    assert.equal(said.length,2);assert.match(said[1],/exit 1.*TimeoutExpired: ps timed out/);
    reply={code:0,stdout:'not json'};w.lookInside(sched);await settle();
    assert.equal(said.length,3);
    // Causes that take turns are not said over and over.
    reply=answer({});w.lookInside(sched);await settle();
    fail='cannot run python3: not found';w.lookInside(sched);await settle();
    fail=false;reply={code:0,stdout:'not json'};w.lookInside(sched);await settle();
    assert.equal(said.length,3,'each cause is said once');reply=answer({});
  }
  // On the minute clock of Windows outside WSL every tick looks: holding one back would leave two minutes between looks.
  {
    let now=Date.now();api.Date={now:()=>now};
    platform='windows';state.t1='done';reply=answer({});
    const m=new Agents();m.init({},cx);calls.length=0;
    m.lookInside(sched,true);await settle();now+=54000;m.lookInside(sched);await settle();
    assert.equal(calls.length,2,'a tick of the minute clock is not held back');
    platform=undefined;delete api.Date;state.t1='working';
  }
  // A session that waits for the person starts no helper: alone it leaves the list quiet.
  {
    let now=Date.now();api.Date={now:()=>now};
    state.t1='blocked';reply=answer({});
    const b=new Agents();b.init({},cx);calls.length=0;
    b.lookInside(sched);await settle();now+=4000;b.lookInside(sched);await settle();
    assert.equal(calls.length,1,'a waiting session alone is not looked into every tick');
    delete api.Date;state.t1='working';
  }

  // One tree: helper terminals first, then the helpers inside, each kind under the session that runs it.
  const all=[{address:'t1',state:'live'},{address:'t8',parent:'t1',state:'live',status:'done'},
    {address:'t9',parent:'t8',state:'live',status:'working'},{address:'t7',parent:'t1',state:'finished'}];
  v.inner=new Map([['t1',found.t1],['t8',[{id:'k',name:'Kepler · explore',note:'/root/scope',app:'codex'}]]]);
  const subs=v.tree(all,'t1');
  assert.deepEqual(plain(subs.map(s=>[s.t.address,s.lines.join('')])),[['t8','├'],['t9','│├'],['t8#k','│└'],['t1#agent-a','├'],['t1#agent-b','└']]);
  assert.deepEqual(plain(subs[3].t),{address:'t1#agent-a',parent:'t1',state:'live',status:'working',name:'Find the bug',note:'Explore',inside:true,program:{key:'claude'}});
  assert.deepEqual(plain(subs.map(s=>s.t.program?.key)),[null,null,'codex','claude','claude']);
  assert.deepEqual(plain(v.tree(all,'t9')),[]);
  // A finished session with a helper still at work inside it belongs with what is running.
  for(const [own,place] of [['done','working'],['idle','working'],['working','working'],['blocked','blocked']])
    assert.equal(familyRank(RANK[own],v.tree([{address:'t1',state:'live'}],'t1').map(s=>kidStatus(s.t,new Map()))),RANK[place]);
  // A program without a mark of its own takes the mark of the session it runs in.
  v.inner=new Map([['t1',[{id:'c',name:'fix-parser',note:'',app:'codebuddy'}]]]);
  assert.deepEqual(plain(v.tree([{address:'t1',state:'live',program:{name:'Other',icon:'icons/x.svg'}}],'t1')[0].t.program),{name:'Other',icon:'icons/x.svg'});

  // Its row leads to the session that runs it; a helper terminal's row still goes to that terminal or its preview.
  const marks={},ids=[];
  const el=()=>{let id;const view=new Proxy(function(){},{get:(_,k)=>(...a)=>{
    if(k==='id'){id=a[0];ids.push(id)}
    if(k==='tooltip')marks[id+':tip']=a[0];
    if(k==='on_click')marks[id+':click']=a[0];
    if(k==='when'&&a[0])a[1](view);
    return view}});return view};
  const theme=new Proxy({},{get:()=>'#000000'});
  const {act,begin}=require(require('node:path').resolve(root)+'/mods/perch-agents/act.js');
  Object.assign(api,{act,begin,div:el,h_flex:el,v_flex:el,svg:el,image:el,run:(name,a)=>ran.push([name,a]),theme:()=>theme,
    layout:()=>({id:'root',children:[{id:'sidebar',size:{px:268}}]}),shared:()=>undefined,setShared(){},focused:()=>({agent:null}),
    panes:()=>[],spaces:()=>[],setAgentOrder(){},home:()=>'/home/u'});
  v.listed=new Map([['t8','done']]);
  v.subRow(theme,subs[3],null,true,null);
  assert.equal(marks['sub-t1#agent-a:tip'],'Find the bug\nExplore');
  marks['sub-t1#agent-a:click']();
  v.subRow(theme,subs[2],null,true,null);marks['sub-t8#k:click']();
  v.subRow(theme,subs[0],null,true,null);marks['sub-t8:click']();
  v.listed=new Map();v.subRow(theme,subs[0],null,true,null);marks['sub-t8:click']();
  assert.deepEqual(plain(ran.splice(0)),[['pane.focus',{terminal:'t1'}],['pane.focus',{terminal:'t8'}],['pane.focus',{terminal:'t8'}],['terminal.peek',{terminal:'t8'}]]);

  // The whole list, drawn: the session sits under Working with its helper below it, and under Done once the helper is gone.
  api.agents=()=>[{address:'t1',pane:'p1',space:'s',space_name:'demo',tab:'tab',status:'done',since:5,seq:1,program:{name:'claude'},title:'x'}];
  api.terminals=()=>[{address:'t1',state:'live',pid:11,foreground:{pid:12},created_ms:3000,report:{app:'claude-code'}}];
  const rows=()=>ids.filter(id=>/^(?:sec-|ag-t|sub-|fold-)/.test(id));
  const r=new Agents();r.init({},cx);
  r.inner=new Map([['t1',[found.t1[0]]]]);
  reply=answer({t1:[found.t1[0]]});calls.length=0;ids.length=0;
  r.render(sched);
  assert.deepEqual(rows(),['sec-1','fold-t1','ag-t1','sub-t1#agent-a']);
  assert.equal(inside().length,1,'a change of state looks inside at once');
  await settle();
  ids.length=0;r.render(sched);
  assert.equal(inside().length,1,'drawing again asks nothing');
  r.inner=new Map();ids.length=0;r.render(sched);
  assert.deepEqual(rows(),['sec-3','ag-t1']);
  // The look at a change of state is asked for by the drawing itself, also when nothing is at work and a
  // look has only just been taken: that is the look that finds a helper started as its session's turn ended.
  const fresh=new Agents();fresh.init({},cx);fresh.insideAt=Date.now();calls.length=0;
  fresh.render(sched);
  assert.equal(inside().length,1,'drawing after a change of state looks inside');
  await settle();
  // An accepted Codex question can outlive the host's working and done states.
  {
    const session={address:'t1',pane:'p1',space:'s',space_name:'demo',tab:'tab',status:'working',since:200,seq:1,app:'codex',title:'x'};
    const terminal={address:'t1',state:'live',pid:11,foreground:{pid:12},created_ms:3000,report:{app:'codex'}};
    const notifications=[],sounds=[],sharedStore={};let tick;
    Object.assign(api,{agents:()=>[session],terminals:()=>[terminal],notify:n=>notifications.push(n),
      settings:()=>({sounds:{enabled:true}}),playSound:key=>sounds.push(key),
      shared:key=>sharedStore[key],setShared:(key,value)=>{sharedStore[key]=value},
      hc:async()=>({code:0,stdout:JSON.stringify({text:'Which build?'})})});
    const panel=new Agents();panel.init({},{timer:{every:(ms,fn)=>{if(ms===4000)tick=fn}}});
    const redraw=async()=>{ids.length=0;panel.render(sched);await settle()};
    reply={code:0,stdout:JSON.stringify({sessions:{},waiting:{t1:'call-a'}})};
    await redraw();await redraw();
    assert.deepEqual(rows(),['sec-4','ag-t1'],'pending async question moves a working Codex to Needs input');
    assert.equal(notifications.length,1);
    assert.deepEqual(plain(sharedStore['perch.codexQuestions']),{t1:{pane:'p1',since:200}});
    assert.equal(JSON.stringify(sharedStore).includes('Which build?'),false);
    fail='timeout';panel.lookInside(sched);await settle();await redraw();
    assert.deepEqual(rows(),['sec-4','ag-t1'],'unreadable log is not an answer');
    fail=false;session.status='done';session.since++;await redraw();await redraw();
    assert.deepEqual(rows(),['sec-4','ag-t1'],'completion is not an answer');
    reply=answer({});panel.lookInside(sched);await settle();await redraw();
    assert.deepEqual(rows(),['sec-3','ag-t1'],'matching reply clears the pending question');
    assert.deepEqual(plain(sharedStore['perch.codexQuestions']),{});
    session.status='done';session.since++;api.window=()=>({visible:false});reply={code:0,stdout:JSON.stringify({sessions:{},waiting:{t1:'call-b'}})};
    tick(sched);await settle();assert.equal(notifications.length,2,'first background question discovered after completion, without a redraw');
    assert.deepEqual(sounds,['blocked','blocked']);
    session.status='working';api.agents=()=>[{...session,address:'t2',pane:'p2',app:'claude-code'},session];
    api.terminals=()=>[{...terminal,address:'t2',pid:20,foreground:{pid:21}},{...terminal,parent:'t2'}];
    sharedStore['perch.roles']=[[JSON.stringify(['s','tab','p1','t1']),'pip']];
    await redraw();await redraw();
    assert.equal(panel.stage.seen.get('sub:t1')?.status,'blocked','a nested session also plays the waiting animation');
    terminal.foreground.pid++;fail='timeout';panel.lookInside(sched);await settle();
    assert.equal(panel.questions.size,0,'a new foreground process cannot inherit the prior question');
    fail=false;session.status='blocked';reply={code:0,stdout:JSON.stringify({sessions:{},waiting:{t1:'native'}})};
    panel.lookInside(sched,true);await settle();
    assert.equal(notifications.length,2,'native blocked status owns its notification');
  }
  for(const name of Object.keys(api))if(!(name in prior))delete api[name];
  Object.assign(api,prior);
  console.log('helpers inside: one look, a look at every change of state, quiet lists once a minute, failed look clears and is said once, Windows and WSL launchers, one tree, click to the session, family placement OK');
});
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
