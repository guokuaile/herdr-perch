const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),cp=require('node:child_process');
const root=process.argv[2];
const read=file=>fs.readFileSync(root+'/mods/'+file+'.js','utf8').replace(/^import .*;$/gm,'').replace(/^export (default )?/gm,'');
const shell={window:()=>({platform:process.platform==="win32"?"windows":"linux"}),settings:()=>({}),View:class{},exec:async (f,args,options)=>{const v=cp.spawnSync(f,args,{...options,encoding:"utf8"}); if(v.error)throw v.error;return {code:v.status,stdout:v.stdout,stderr:v.stderr}},
readTextFile:async p=>{if(!fs.existsSync(p))return null;if(fs.statSync(p).size>1048576)throw Error("Text file exceeds 1 MiB");return fs.readFileSync(p,"utf8")}};
const local=new Map();
const api={...shell,props:()=>({}),checking:()=>false,window:()=>({visible:true}),localStorage:{getItem:k=>local.get(k),setItem:(k,v)=>local.set(k,v),removeItem:k=>local.delete(k)}};
const {Agents,question,RANK,SIGNAL,SECTION,SECTION_STATUS,familyRank}=vm.runInNewContext(read('perch-agents/main')+'\n;({Agents,question,RANK,SIGNAL,SECTION,SECTION_STATUS,familyRank})',api);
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
