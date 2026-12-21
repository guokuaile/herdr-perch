const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),cp=require('node:child_process');
const root=process.argv[2];
const read=file=>fs.readFileSync(root+'/mods/'+file+'.js','utf8').replace(/^import .*;$/gm,'').replace(/^export (default )?/gm,'');
const shell={View:class{},exec:async (f,args,options)=>{const v=cp.spawnSync(f,args,{...options,encoding:"utf8"}); if(v.error)throw v.error;return {code:v.status,stdout:v.stdout,stderr:v.stderr}},
readTextFile:async p=>fs.existsSync(p)?fs.readFileSync(p,"utf8"):null};
const local=new Map();
const api={...shell,props:()=>({}),checking:()=>false,window:()=>({visible:true}),localStorage:{getItem:k=>local.get(k),setItem:(k,v)=>local.set(k,v),removeItem:k=>local.delete(k)}};
const {Agents,question}=vm.runInNewContext(read('perch-agents/main')+'\n;({Agents,question})',api);
const view=new Agents(),cx={timer:{every(){},after(){}},notify(){}};
view.init({},cx);
assert.deepEqual([...view.folded],[],'All groups including Done should be expanded by default');
const item={address:'t1',pane:'p1',status:'working',since:1};
for(const [state,t,rank] of [['working',1,3],['done',2,1],['idle',2,1],['working',3,3],['blocked',4,4],['working',5,3],['idle',6,1],['idle',7,2]]){
  item.status=state;item.since=t;view.track([item],t);assert.equal(view.rank(item),rank);
}
assert.equal(view.folded.has('sec-1'),false);
view.folded.add('sec-1');
view.track([{...item,status:'done',since:12}],12);
assert.equal(view.folded.has('sec-1'),true,'A manual collapse must be respected');
assert.equal(question("old?\n是否运行回归测试？\n❯ 1. 是\n2. 取消"),"是否运行回归测试？");
assert.equal(question("allow API_KEY=value?"),"");
assert.equal(question("Would you like to run the following command?\n$ swift build\n❯ 1. Yes"),"Allow swift build?");
assert.equal(question("Would you like to run the following command?\n$ service --token abc\n❯ 1. Yes"),"");
assert.equal(question("status: waiting\n❯ 1. Yes\n2. No"),"");
assert.equal(question(" Do you want to proceed?\n❯ 1. Yes, proceed (y)\n2. No (n)"),"Do you want to proceed?");
console.log('agents: done → viewed → reopened, focus completion, question extraction, redaction OK');
const {projectCommands,projectHere}=vm.runInNewContext(read("perch/launch")+'\n;({projectCommands,projectHere})',{...shell,spaces:()=>[{id:"s",active:true,machine:"remote"}],focused:()=>({cwd:"/tmp/sample"})});
assert.equal(projectHere(),null);
(async()=>{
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
