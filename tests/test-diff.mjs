import assert from "node:assert/strict";
import {pathToFileURL} from "node:url";
import {resolve} from "node:path";
const {parse,display}=await import(pathToFileURL(resolve(process.argv[2],"mods/perch-review/diff.js")));
for(const [left,right,minus,plus] of [
 ["let small = retry(3, true)","let large = retry(5, true)","small3","large5"],
 ["准备构建，运行中","开始构建，运行完","准备中","开始完"],
 ["let count = 1","let counts = 2","count1","counts2"],
 ["left 🤖 text ❤️","right 🤖 text 💬","left❤️","right💬"],
 ["same","same","",""]]){
 const {rows}=parse("@@ -1 +1 @@\n-"+left+"\n+"+right);
 for(const split of [true,false])for(const w of [8,80]){
  const view=display(rows,split,w);
  for(const [side,orig,changed] of [['left',left,minus],['right',right,plus]]){
   const lines=view.filter(r=>r[side]).map(r=>r[side]);
   assert.equal(lines.flatMap(l=>l.runs).join(""),orig);
   assert.equal(lines.flatMap(l=>l.runs.filter((_,i)=>i%2===1)).join(""),changed);
  }
 }
}
const long='x + '.repeat(1020);
assert.equal(parse('@@ -1 +1 @@\n-'+long+'\n+'+long+'y').rows.length,2);
assert.equal(parse('@@ -1 +1 @@\n-'+'x'.repeat(5000)).limited,true);
console.log("diff: separated words, Chinese, emoji, wrapped/split/unified, bounded long lines OK");

// Which files each Review comparison lists, against real Git in scratch repositories.
{
  const {readFileSync,mkdtempSync,writeFileSync,rmSync}=await import("node:fs");
  const {spawnSync}=await import("node:child_process");
  const {tmpdir}=await import("node:os");
  // Fixture commits must not depend on this machine's Git settings or hooks.
  const blank=mkdtempSync(resolve(tmpdir(),"perch-review-"));
  writeFileSync(resolve(blank,"gitconfig"),"");
  const env={...process.env,GIT_CONFIG_GLOBAL:resolve(blank,"gitconfig"),GIT_CONFIG_NOSYSTEM:"1",XDG_CONFIG_HOME:blank,GIT_AUTHOR_NAME:"t",
    GIT_AUTHOR_EMAIL:"t@example.invalid",GIT_COMMITTER_NAME:"t",GIT_COMMITTER_EMAIL:"t@example.invalid"};
  const drop=dir=>rmSync(dir,{recursive:true,force:true,maxRetries:3});
  // Run from a Git hook these would point every fixture command at the real repository.
  for(const name of ["GIT_DIR","GIT_WORK_TREE","GIT_INDEX_FILE","GIT_PREFIX"])delete env[name];
  const git=(cwd,...args)=>{const r=spawnSync("git",args,{cwd,env,encoding:"utf8"});assert.equal(r.status,0,r.stderr);return r.stdout};
  globalThis.__exec=async(cmd,args,{cwd})=>{const r=spawnSync(cmd,args,{cwd,env,encoding:"utf8"});return {code:r.status,stdout:r.stdout,stderr:r.stderr}};
  const source=readFileSync(resolve(process.argv[2],"mods/perch-review/git.js"),"utf8").replace(/^import .*;$/m,"const exec=globalThis.__exec;");
  const {scan,patch,RECENT}=await import("data:text/javascript,"+encodeURIComponent(source));
  // The module passes Git options that need 2.45 or later. An older Git cannot run it at all.
  const probe=spawnSync("git",["--no-lazy-fetch","version"],{env,encoding:"utf8"});
  if(probe.status===0){
  const repo=count=>{
    const dir=mkdtempSync(resolve(tmpdir(),"perch-review-"));
    git(dir,"init","-q","-b","main");
    for(let i=1;i<=count;i++){
      writeFileSync(resolve(dir,"f"+i+".txt"),"line "+i+"\n");
      if(i===3)writeFileSync(resolve(dir,"kept.conf"),"hello\n");
      git(dir,"add","-A");git(dir,"commit","-q","-m","提交 "+i);
    }
    return dir;
  };
  const names=r=>r.files.map(f=>f.path).sort();
  assert.equal(RECENT,10);
  // Twelve commits: the last ten are 3..12, so a file committed nine commits ago is listed, 1 and 2 are not.
  const long=repo(12);
  try{
    const recent=await scan(long,null,"recent");
    assert.deepEqual(names(recent),[...Array.from({length:10},(_,i)=>"f"+(i+3)+".txt"),"kept.conf"].sort());
    assert.deepEqual([recent.base,recent.title,recent.limited],["10 commits back","HEAD",false]);
    const kept=recent.files.find(f=>f.path==="kept.conf");
    assert.deepEqual([kept.add,kept.del,kept.fresh],[1,0,false]);
    assert.match(await patch(recent,kept),/^\+hello$/m);
    // Uncommitted work is one comparison, staged or not, and is not part of the commits.
    assert.deepEqual(names(await scan(long,null,"work")),[]);
    writeFileSync(resolve(long,"draft.txt"),"x\n");
    writeFileSync(resolve(long,"f1.txt"),"line 1\nstaged\n");git(long,"add","f1.txt");
    writeFileSync(resolve(long,"f2.txt"),"line 2\nedited\n");
    assert.deepEqual(names(await scan(long,null,"work")),["draft.txt","f1.txt","f2.txt"]);
    assert.ok(!names(await scan(long,null,"recent")).includes("draft.txt"));
    git(long,"checkout","-q","--","f2.txt");git(long,"reset","-q","--hard");rmSync(resolve(long,"draft.txt"));
    // Only the three comparisons the panel offers exist.
    for(const gone of ["staged","last","everything"])await assert.rejects(scan(long,null,gone),/Unknown comparison/);
    // A shallow clone ends at a commit whose own changes are not there. Compare from it, and say so:
    // its files must not all be listed as new.
    for(const [depth,files,base,title] of [[3,["f11.txt","f12.txt"],"2 commits back · shallow clone","HEAD"],
        [1,[],"","Shallow clone · no earlier commit to compare"]]){
      const clone=mkdtempSync(resolve(tmpdir(),"perch-review-"));
      try{
        git(clone,"clone","-q","--depth",String(depth),pathToFileURL(long).href,"copy");
        const recent=await scan(resolve(clone,"copy"),null,"recent");
        assert.deepEqual([names(recent),recent.base,recent.title],[files,base,title],"depth "+depth);
      }finally{drop(clone)}
    }
    // A branch lists what it added since it left main, however many commits that took.
    git(long,"checkout","-q","-b","feature");
    for(const name of ["feat-a.txt","feat-b.txt"]){writeFileSync(resolve(long,name),"x\n");git(long,"add","-A");git(long,"commit","-q","-m","分支提交 "+name)}
    const branch=await scan(long,null,"branch");
    assert.deepEqual([names(branch),branch.base,branch.title],[["feat-a.txt","feat-b.txt"],"heads/main (merge base)","HEAD"]);
  }finally{drop(long)}
  // Exactly ten commits are all recent; with eleven the first one is the base.
  for(const [count,first,base] of [[10,1,"Empty tree"],[11,2,"10 commits back"]]){
    const dir=repo(count);
    try{
      const recent=await scan(dir,null,"recent");
      assert.deepEqual([names(recent),recent.base],
        [[...Array.from({length:count-first+1},(_,i)=>"f"+(i+first)+".txt"),"kept.conf"].sort(),base],count+" commits");
    }finally{drop(dir)}
  }
  // A history no longer than ten commits is all recent: compared with nothing.
  const short=repo(3);
  try{
    const recent=await scan(short,null,"recent");
    assert.deepEqual([names(recent),recent.base],[["f1.txt","f2.txt","f3.txt","kept.conf"],"Empty tree"]);
    assert.match(await patch(recent,recent.files.find(f=>f.path==="f1.txt")),/^\+line 1$/m);
  }finally{drop(short)}
  // No commits yet: nothing to compare, and nothing thrown.
  const empty=mkdtempSync(resolve(tmpdir(),"perch-review-"));
  try{
    git(empty,"init","-q","-b","main");
    const recent=await scan(empty,null,"recent");
    assert.deepEqual([recent.files,recent.title,recent.args],[[],"No commits",null]);
  }finally{drop(empty);drop(blank)}
  console.log("review: uncommitted, recent and branch comparisons, short, shallow and empty histories OK");
  }else console.log("review: comparisons not checked, they need Git 2.45 or later (found: "+String(probe.stdout||probe.error?.code||"none").trim()+")");

  // The panel offers those three and nothing else to choose: no staged, last-commit, split or unified buttons.
  const ids=[],handlers=new Map(),named=new Map(),texts=[];
  const element=()=>{
    let id;
    const view=new Proxy({},{get:(_,key)=>(...args)=>{
      if(key==="id"){id=args[0];ids.push(id)}
      if(key==="on_click")handlers.set(id,args[0]);
      if(key==="accessibility_label")named.set(id,args[0]);
      if(key==="child"&&typeof args[0]==="string")texts.push(args[0]);
      if(key==="when"&&args[0])args[1](view);
      return view;
    }});
    return view;
  };
  globalThis.__ui={View:class{},div:element,svg:element,h_flex:element,v_flex:element,Scrollbar:{vertical:element},v_virtual_list:element,
    checking:()=>true,focused:()=>({cwd:"/tmp"}),run(){},settings:()=>({zoom:1,font_size:12}),spaces:()=>[{id:"s",active:true}],
    theme:()=>({}),window:()=>({active:true,visible:true}),scan,patch,RECENT,parse,display};
  const page=readFileSync(resolve(process.argv[2],"mods/perch-review/main.js"),"utf8").replace(/^import .*;$/gm,"");
  const Review=(await import("data:text/javascript,"+encodeURIComponent("const {"+Object.keys(globalThis.__ui).join(",")+"}=globalThis.__ui;\n"+page))).default;
  const ui=new Review(),cx={spawn(){},notify(){}};
  ui.init(null,cx);ui.render(cx);
  assert.equal(ui.scope,"work");
  assert.deepEqual(ids.filter(id=>id.startsWith("scope-")),["scope-work","scope-recent","scope-branch"]);
  assert.deepEqual(ids.filter(id=>["split","unified"].includes(id)),[]);
  // Each button is announced by the words it shows.
  const captions=["Uncommitted","Last 10 commits","Branch"];
  assert.deepEqual(texts.filter(t=>captions.includes(t)),captions);
  assert.deepEqual(["work","recent","branch"].map(m=>named.get("scope-"+m)),captions);
  assert.ok(ids.includes("refresh")&&ids.includes("close"));
  handlers.get("scope-recent")({},cx);assert.equal(ui.scope,"recent");
  handlers.get("scope-branch")({},cx);assert.equal(ui.scope,"branch");
  console.log("review panel: three comparisons, no layout switch OK");
}
