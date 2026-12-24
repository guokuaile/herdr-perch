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
    // The comparison names its commits, newest first, and any one of them can be read on its own.
    assert.deepEqual(recent.commits.map(c=>c.subject),Array.from({length:10},(_,i)=>"提交 "+(12-i)));
    assert.ok(recent.commits.every(c=>/^[0-9a-f]{40}$/.test(c.hash)&&Number.isInteger(c.time)&&c.time>0));
    assert.equal(recent.pick,null);
    const third=recent.commits.at(-1);
    const one=await scan(long,null,"recent",third.hash);
    assert.deepEqual([names(one),one.pick,one.title,one.base,one.commits.length],[["f3.txt","kept.conf"],third.hash,third.hash.slice(0,7),"Before "+third.hash.slice(0,7),10]);
    assert.match(await patch(one,one.files.find(f=>f.path==="kept.conf")),/^\+hello$/m);
    // A commit that is no longer among them falls back to all of them.
    const stale=await scan(long,null,"recent","0".repeat(40));
    assert.deepEqual([stale.pick,names(stale).length,stale.base],[null,11,"10 commits back"]);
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
        assert.deepEqual(recent.commits.map(c=>c.subject),depth===3?["提交 12","提交 11"]:[],"depth "+depth);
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
    // The first commit of a history is compared with nothing.
    const first=await scan(short,null,"recent",recent.commits.at(-1).hash);
    assert.deepEqual([recent.commits.map(c=>c.subject),names(first),first.base],[["提交 3","提交 2","提交 1"],["f1.txt"],"Empty tree"]);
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
  const ids=[],handlers=new Map(),named=new Map(),texts=[],keys=new Map(),ran=[],store={},sized=new Map();let focused=0,scanned=scan,pending,cwd="/tmp";
  const element=()=>{
    let id;
    const view=new Proxy({},{get:(_,key)=>(...args)=>{
      if(key==="id"){id=args[0];ids.push(id)}
      if(key==="on_click")handlers.set(id,args[0]);
      if(key==="on_key_down")keys.set(id,args[0]);
      if(key==="h")sized.set(id,args[0]);
      if(key==="accessibility_label")named.set(id,args[0]);
      if(key==="child"&&typeof args[0]==="string")texts.push(args[0]);
      if(key==="when"&&args[0])args[1](view);
      return view;
    }});
    return view;
  };
  const after=[],panel={id:"panel",children:[{id:"panel-body",active:"review"}]};
  globalThis.__ui={layout:()=>({children:[panel]}),View:class{},div:element,svg:element,h_flex:element,v_flex:element,Scrollbar:{vertical:element},v_virtual_list:element,
    checking:()=>true,focused:()=>({cwd,pane:"p1"}),run:(...call)=>ran.push(call),shared:k=>store[k],settings:()=>({zoom:1,font_size:12}),spaces:()=>[{id:"s",active:true}],
    theme:()=>({}),window:()=>({active:true,visible:true}),scan:(...args)=>scanned(...args),patch,RECENT,parse,display};
  const page=readFileSync(resolve(process.argv[2],"mods/perch-review/main.js"),"utf8").replace(/^import .*;$/gm,"");
  const Review=(await import("data:text/javascript,"+encodeURIComponent("const {"+Object.keys(globalThis.__ui).join(",")+"}=globalThis.__ui;\n"+page))).default;
  const cx={timer:{after(ms,fn){after.push(fn)}},spawn(fn){pending=fn(cx)},notify(){},stop_propagation(){},focus_handle:()=>({focus(){focused++}})};
  scanned=async()=>null;
  const ui=new Review();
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
  // The recent comparison lists its commits with their descriptions; picking one narrows the comparison.
  ui.scope="recent";
  ui.repo={files:[],commits:[{hash:"a".repeat(40),subject:"说明一",time:1},{hash:"b".repeat(40),subject:"说明二",time:1}],pick:null,base:"",title:"",args:[]};
  ids.length=0;texts.length=0;ui.render(cx);
  assert.deepEqual(ids.filter(id=>id.startsWith("commit-")),["commit-all","commit-aaaaaaa","commit-bbbbbbb"]);
  assert.ok(texts.includes("说明一")&&texts.includes("说明二")&&texts.includes("All 2 commits"));
  handlers.get("commit-bbbbbbb")({},cx);assert.equal(ui.pick,"b".repeat(40));
  handlers.get("commit-all")({},cx);assert.equal(ui.pick,null);
  // A picked commit that has left the list: the panel goes back to all of them, and shows it.
  const listed=[{hash:"a".repeat(40),subject:"说明一",time:1}];
  let asked;
  scanned=async(_cwd,_on,scope,pick)=>{asked=pick;return {scope,files:[],commits:listed,pick:null,base:"1 commits back",title:"HEAD",args:["diff"]}};
  handlers.get("commit-bbbbbbb")({},cx);await pending;
  assert.deepEqual([asked,ui.pick],["b".repeat(40),null]);
  // Picking another commit keeps the list on screen while its files load.
  scanned=()=>new Promise(()=>{});
  ids.length=0;ui.render(cx);handlers.get("commit-aaaaaaa")({},cx);ids.length=0;ui.render(cx);
  assert.deepEqual(ids.filter(id=>id.startsWith("commit-")),["commit-all","commit-aaaaaaa"]);
  // Another folder is another repository: its list starts empty.
  cwd="/other";ui.load(cx);ids.length=0;ui.render(cx);
  assert.deepEqual(ids.filter(id=>id.startsWith("commit-")),[]);
  cwd="/tmp";scanned=async()=>null;ui.pick=null;ui.load(cx);await pending;
  // A wide panel puts the commits beside their files with every commit in sight; a narrow one stacks
  // them and cuts the list mid-row, so more is plainly below.
  const ten=Array.from({length:10},(_,i)=>({hash:String(i).repeat(40),subject:"commit "+i,time:1}));
  const added={path:"a.txt",add:1,del:0,binary:false,fresh:false};
  ui.repo={scope:"recent",files:[added],commits:ten,pick:null,base:"B",title:"T",args:["diff"]};
  ui.width=680;ids.length=0;sized.clear();ui.render(cx);
  assert.ok(ids.includes("review-lists")&&ids.includes("commit-9999999"));
  assert.equal(sized.get("review-lists"),11*27+12,"All ten commits and the row for all of them fit");
  ui.width=400;ids.length=0;sized.clear();ui.render(cx);
  assert.ok(!ids.includes("review-lists"));
  assert.equal(sized.get("review-commits"),161,"Stacked, the sixth row is cut in half");
  // A change that only adds, or only removes, is drawn in one column: the other half would be empty.
  ui.width=680;ui.file=added;
  ui.data=parse("diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1,2 @@\n line\n+added\n");
  assert.ok(ui.data.rows.length>0);
  texts.length=0;ui.render(cx);assert.ok(texts.includes("B  →  T"));
  ui.file={...added,del:1};texts.length=0;ui.render(cx);
  assert.ok(!texts.includes("B  →  T")&&texts.includes("B")&&texts.includes("T"),"Both sides changed: side by side");
  ui.repo=null;ui.file=null;ui.data=null;
  handlers.get("scope-work")({},cx);ids.length=0;ui.render(cx);
  assert.deepEqual(ids.filter(id=>id.startsWith("commit-")),[],"Only the recent comparison lists commits");
  // Esc closes the panel and hands the keyboard back to the terminal; other keys are left alone.
  ran.length=0;keys.get("review")({keystroke:"a"},cx);assert.deepEqual(ran,[]);
  keys.get("review")({keystroke:"escape"},cx);
  assert.deepEqual(ran,[["layout.hide",{id:"panel"}],["pane.focus",{pane:"p1"}]]);
  ran.length=0;handlers.get("close")({},cx);assert.deepEqual(ran.map(c=>c[0]),["layout.hide","pane.focus"]);
  // Opened from the footer it takes the keyboard once per request, never on its own or for an old request.
  const ask=page.match(/"([a-z]+\.review\.focus)"/)[1];
  assert.equal(focused,0);
  store[ask]=Date.now()-60000;ui.render(cx);assert.equal(focused,0,"A request from a minute ago is not honoured");
  const now=Date.now();
  store[ask]=now-2;ui.render(cx);ui.render(cx);
  assert.equal(focused,0,"The host forbids focusing during render");
  assert.equal(after.length,1);after.shift()();assert.equal(focused,1);
  store[ask]=now-1;ui.render(cx);after.shift()();assert.equal(focused,2);
  // A panel first built after the click, as a hidden block may be, still takes the keyboard.
  const late=new Review();late.init(null,cx);late.render(cx);after.shift()();assert.equal(focused,3);
  store[ask]=now;late.render(cx);panel.children[0].active="monitor";after.shift()();
  assert.equal(focused,3,"Switching views cancels a pending focus request");
  console.log("review panel: three comparisons, commit descriptions, Esc to close, no layout switch OK");
}
