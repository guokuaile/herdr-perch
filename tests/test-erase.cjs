// The inbox's delete button, with a mocked host: no real Herdr, Python, Codex or session data.
const vm=require("vm"),fs=require("fs"),assert=require("node:assert/strict");
const root=process.argv[2];
const read=name=>fs.readFileSync(root+"/mods/perch/"+name+".js","utf8").replace(/^import .*;$/gm,"").replace(/^export /gm,"");
const plain=value=>JSON.parse(JSON.stringify(value));
const A="aaaaaaaa-1111-4111-8111-111111111111",B="bbbbbbbb-2222-4222-8222-222222222222";
const C="cccccccc-3333-4333-8333-333333333333",D="dddddddd-4444-4444-8444-444444444444";
const E="eeeeeeee-5555-4555-8555-555555555555";
const saved=[
  {key:A,provider:"claude",project:"alpha",title:"first",time:3,resume:"/work/alpha"},
  {key:B,provider:"codex",project:"beta",title:"second",time:2,resume:"/work/beta"},
  // The original folder is gone, so there is nothing to resume into.
  {key:C,provider:"claude",project:"gamma",title:"third",time:1,resume:null},
];
const reply=fields=>({ok:false,done:[],failed:[],prompts:"skipped",children:[],error:null,refused:null,...fields});
const settle=async()=>{for(let i=0;i<12;i++)await new Promise(setImmediate)};

// Every element is recorded by id on each draw, the way the host sees the last frame.
async function inbox({platform="macos",wsl=null,appHome="/app home",home="/Users/demo",tasks={}}={}) {
  let frame=new Map(),poll;
  const inputs=[],toasts=[],runs=[],commands=[],writes=[],log=[],copied=[],later=[];
  const host={history:saved,answer:null,file:JSON.stringify(tasks),wslpath:{code:0,stdout:"/mnt/c/app home\n"}};
  const item=()=>{
    const self={labels:[]};
    const element=new Proxy({},{get:(_,name)=>(...args)=>{
      if(name==="id"){self.id=args[0];frame.set(self.id,self)}
      if(name==="child"&&typeof args[0]==="string")self.labels.push(args[0]);
      if(name==="on_click")self.click=args[0];
      if(name==="on_mouse_down_out")self.outside=args[0];
      if(name==="disabled")self.disabled=args[0];
      if(name==="when"&&args[0])args[1](element);
      return element;
    }});
    return element;
  };
  const cx={notify(){},stop_propagation(){},spawn(fn){fn(cx)},write_to_clipboard:text=>copied.push(text),
    timer:{every:(_ms,fn)=>{poll=fn;return {cancel(){}}},after:(_ms,fn)=>{later.push(fn);return {cancel(){}}}}};
  const exec=async(bin,args,options)=>{
    if(bin==="wslpath"){
      if(host.wslpath instanceof Error)throw host.wslpath;
      return host.wslpath;
    }
    if(host.missing?.includes(bin))throw Error("cannot run "+bin+": not found");
    const at=args.findIndex(arg=>arg.endsWith(".py")),request=JSON.parse(args[at+1]);
    if(args[at].endsWith("/desk.py")){
      log.push("list");
      const row=host.history.find(r=>r.key===request.id)||host.history[0];
      return {code:0,stdout:JSON.stringify({issues:[],history:host.history,detail:row&&{key:row.key,timeline:[]}})};
    }
    assert.match(args[at],/\/mods\/perch\/erase\.py$/);
    runs.push({bin,request,timeout:options.timeout});
    return host.answer();
  };
  const api={View:class{},div:item,h_flex:item,v_flex:item,image:item,svg:item,Input:{new:item},
    InputState:{new:()=>{const input={text:"",value:()=>input.text,set_value:v=>{input.text=v},on:(name,fn)=>{input[name]=fn}};inputs.push(input);return input}},
    window:()=>({platform,visible:true}),settings:()=>({wsl,dark:false}),theme:()=>({}),layoutOptions:()=>({desk_wallpaper:"off"}),
    appHome:()=>appHome,home:()=>home,props:()=>({overlay:"desk"}),spaces:()=>[],closeOverlay(){},pose:()=>0,scenes:[],shared:()=>null,setShared(){},
    run:(...args)=>commands.push(args),notify:toast=>{log.push("toast");toasts.push(toast)},exec,
    readTextFile:async()=>host.file,
    writeTextFile:async(_path,text,before)=>{if(before!==host.file)throw Error("changed");host.file=text;writes.push(text)}};
  vm.runInNewContext(read("launch"),api);
  const Desk=vm.runInContext("(()=>{"+read("desk")+"\nreturn Desk})()",api);
  const desk=new Desk(cx,true);
  // A fake clock: every press is a second after the last one unless a case asks for less.
  let clock=0;
  desk.now=()=>clock;
  const refresh=desk.refresh;
  desk.refresh=function(...args){log.push("reload");return refresh.apply(this,args)};
  const draw=()=>{frame=new Map();desk.render(1220,780,item(),item());return frame};
  const ui={host,desk,toasts,runs,commands,writes,log,copied,
    label:id=>draw().get(id)?.labels.join(""),
    has:id=>draw().has(id),
    current:()=>{draw();return desk.current},
    disabled:id=>!!draw().get(id).disabled,
    // Skips the disabled check: the handler has to refuse by itself too.
    force:id=>{clock+=1000;draw().get(id).click({},cx)},
    // A press reaches every "outside" listener first, then the button gets its click.
    async click(id,{outside=true,gap=1000}={}){
      clock+=gap;
      draw();
      if(outside)for(const [other,el] of [...frame])if(other!==id)el.outside?.({},cx);
      const el=draw().get(id);
      assert(el,"no button "+id);
      if(!el.disabled)el.click({},cx);
      await settle();
    },
    async type(text){inputs[0].text=text;inputs[0].change({},cx);await settle()},
    async runLater(){for(const fn of later.splice(0))fn(cx);await settle()},
    async poll(){poll(cx);await settle()},
    forgetLauncher:()=>vm.runInContext("launcher=null",api),
    async remove(){await ui.click("erase");await ui.click("erase")},
    tasks:()=>JSON.parse(host.file),
  };
  await settle();
  await ui.click("list-history");
  assert.equal(ui.current(),A);
  return ui;
}
const answer=(ui,fields)=>{ui.host.answer=async()=>({code:0,stdout:JSON.stringify(reply(fields))})};
const done=ui=>answer(ui,{ok:true,done:["transcript","prompts"],prompts:"removed"});
const armed=ui=>ui.label("erase")==="确认删除，不能撤销";
const notes={[A]:{notes:[{text:"mine",done:false}]},[B]:{notes:[{text:"other",done:true}]}};
const command='python3 "/app home/mods/perch/erase.py" ';

const cases={
  async "one click only arms the button"(){
    const ui=await inbox();done(ui);
    assert.equal(ui.label("erase"),"删除会话");
    await ui.click("erase");
    assert(armed(ui));assert.equal(ui.desk.confirm,"delete:"+A);
    assert.equal(ui.runs.length,0);
  },
  async "a double click does not confirm"(){
    const ui=await inbox();done(ui);
    await ui.click("erase");await ui.click("erase",{gap:200});
    assert.equal(ui.runs.length,0);assert(armed(ui));
    await ui.click("erase");
    assert.equal(ui.runs.length,1);
  },
  async "two clicks run once, for the clicked row, with a 200 s deadline"(){
    for(const row of [saved[1],saved[2]]){
      const ui=await inbox();done(ui);
      await ui.click("choose-"+row.key);
      await ui.remove();
      assert.deepEqual(plain(ui.runs),[{bin:"python3",request:{provider:row.provider,id:row.key},timeout:200000}]);
    }
  },
  async "a session without its original folder can be deleted but not resumed"(){
    const ui=await inbox();
    await ui.click("choose-"+C);
    assert(ui.has("erase"));assert(!ui.has("resume"));
  },
  async "delete then resume runs nothing and drops the pending delete"(){
    // With and without the outside press: the resume handler replaces the pending action by itself.
    for(const outside of [true,false]){
      const ui=await inbox();done(ui);
      await ui.click("erase");await ui.click("resume",{outside});
      assert.equal(ui.desk.confirm,"resume:"+A);assert(!armed(ui));
      assert.equal(ui.runs.length,0);assert.equal(ui.commands.length,0);
      await ui.click("erase",{outside});
      assert(armed(ui));assert.equal(ui.runs.length,0);assert.equal(ui.commands.length,0);
      await ui.click("resume",{outside});await ui.click("resume",{outside});
      assert.equal(ui.commands.length,1);assert.equal(ui.runs.length,0);
    }
  },
  async "any other button drops the pending delete"(){
    const ui=await inbox();done(ui);
    await ui.click("erase");await ui.click("refresh");
    assert.equal(ui.desk.confirm,null);assert(!armed(ui));
    await ui.click("erase");assert.equal(ui.runs.length,0);
  },
  async "switching page, selecting a session and changing the filter each drop it"(){
    const steps={
      page:async ui=>{await ui.click("list-live",{outside:false});await ui.click("list-history",{outside:false})},
      select:ui=>ui.click("choose-"+A,{outside:false}),
      other:async ui=>{await ui.click("choose-"+B,{outside:false});assert(!armed(ui));await ui.click("choose-"+A,{outside:false})},
      text:ui=>ui.type("first"),
    };
    for(const [name,step] of Object.entries(steps)){
      const ui=await inbox();done(ui);
      await ui.click("erase");assert(armed(ui));
      await step(ui);
      assert.equal(ui.desk.confirm,null,name);
      assert.equal(ui.current(),A,name);assert(!armed(ui),name);
      await ui.click("erase");assert.equal(ui.runs.length,0,name);
    }
    const ui=await inbox();
    await ui.click("list-live");ui.desk.confirm="delete:"+A;
    await ui.click("state-done",{outside:false});assert.equal(ui.desk.confirm,null);
  },
  async "a poll keeps the pending delete on its own session"(){
    const ui=await inbox();done(ui);
    await ui.click("erase");
    ui.host.history=[{...saved[1],time:9},saved[0],saved[2]];
    await ui.poll();
    assert.equal(ui.current(),A);assert.equal(ui.desk.confirm,"delete:"+A);assert(armed(ui));
    await ui.click("erase");
    assert.equal(ui.runs[0].request.id,A);
  },
  async "the pending delete goes when its row leaves the list"(){
    const ui=await inbox();done(ui);
    await ui.click("erase");
    ui.host.history=saved.slice(1);await ui.poll();
    assert.equal(ui.desk.confirm,null);assert.equal(ui.current(),B);assert(!armed(ui));
    await ui.click("erase");assert.equal(ui.runs.length,0);
    ui.host.history=saved;await ui.poll();
    await ui.click("choose-"+A);assert(!armed(ui));
  },
  async "one deletion at a time"(){
    const ui=await inbox();
    let finish;ui.host.answer=()=>new Promise(resolve=>{finish=resolve});
    await ui.remove();
    assert.equal(ui.runs.length,1);
    assert(ui.disabled("erase"));assert(ui.disabled("resume"));
    for(const id of ["erase","erase","resume","resume"])ui.force(id);
    await settle();
    assert.equal(ui.runs.length,1);assert.equal(ui.commands.length,0);assert.equal(ui.desk.confirm,null);
    await ui.click("choose-"+B);
    assert(ui.disabled("erase"));assert(!ui.disabled("resume"));
    ui.force("erase");ui.force("erase");await settle();
    assert.equal(ui.runs.length,1);
    finish({code:0,stdout:JSON.stringify(reply({ok:true,prompts:"none"}))});await settle();
    assert(!ui.disabled("erase"));assert.equal(ui.current(),B);
    done(ui);await ui.remove();
    assert.equal(ui.runs.length,2);assert.equal(ui.runs[1].request.id,B);
  },
  async "each refusal has its own words and changes nothing"(){
    for(const [refused,title] of [["live","会话还开着，先退出再删"],["no-codex","没有找到带 delete 的 Codex 命令"],
      ["invalid","这个会话的记录位置不对，没有删除"],["outside","这个会话的记录位置不对，没有删除"]]){
      const ui=await inbox({tasks:notes});answer(ui,{refused});
      await ui.remove();
      assert.deepEqual(plain(ui.toasts),[{title,level:"warning"}]);
      assert.deepEqual(ui.tasks(),notes);assert(!ui.has("copy-command"));
    }
  },
  async "a full deletion drops the session's todos, reloads, then says so"(){
    const ui=await inbox({tasks:notes});done(ui);
    ui.log.length=0;
    await ui.remove();
    assert.deepEqual(ui.log,["reload","toast","list"]);
    assert.deepEqual(plain(ui.toasts),[{title:"已删除会话",level:"success"}]);
    assert.deepEqual(ui.tasks(),{[B]:notes[B]});
  },
  async "no todo file is written for a session without todos"(){
    const ui=await inbox({tasks:{[B]:notes[B]}});done(ui);
    await ui.remove();assert.equal(ui.writes.length,0);
  },
  async "prompt history left behind: todos go, the reason and the command are shown"(){
    for(const [prompts,reason] of [["not-regular","历史文件不是普通文件"],["busy","别的删除正在进行"],["changing","历史文件一直在变"],["error","写入失败"]]){
      const ui=await inbox({tasks:notes});answer(ui,{ok:true,done:["transcript"],failed:["prompts"],prompts});
      await ui.remove();
      assert.deepEqual(plain(ui.toasts),[{title:"会话已删除，输入过的提示词没有清掉："+reason,
        body:"在终端里执行：\n"+command+"claude "+A,level:"warning"}]);
      assert.deepEqual(ui.tasks(),{[B]:notes[B]});
      await ui.click("copy-command");assert.deepEqual(ui.copied,[command+"claude "+A]);
    }
  },
  async "a failed deletion keeps the todos and names the items"(){
    const ui=await inbox({tasks:notes});answer(ui,{failed:["sidecar","debug"]});
    ui.log.length=0;
    await ui.remove();
    assert.deepEqual(ui.log,["reload","toast","list"]);
    assert.deepEqual(plain(ui.toasts),[{title:"没删掉：sidecar、debug",level:"error"}]);
    assert.deepEqual(ui.tasks(),notes);
  },
  async "a failed Codex deletion gives the id and the command"(){
    const ui=await inbox({tasks:notes});answer(ui,{failed:["thread"]});
    await ui.click("choose-"+B);await ui.remove();
    assert.deepEqual(plain(ui.toasts),[{title:"没删掉：thread",body:"会话号 "+B+"\n在终端里执行：\n"+command+"codex "+B,level:"error"}]);
    assert.deepEqual(ui.tasks(),notes);
  },
  async "the script's own error is shown in the toast body"(){
    const error="PermissionError: [Errno 13] Permission denied: '/Users/demo/.claude/debug'",run="在终端里执行：\n"+command+"claude "+A;
    for(const [fields,body] of [[{failed:["debug"]},"原因："+error],[{failed:["thread"]},"原因："+error+"\n会话号 "+A+"\n"+run],
      [{ok:true,failed:["prompts"],prompts:"error"},"原因："+error+"\n"+run]]){
      const ui=await inbox();answer(ui,{...fields,error});
      await ui.remove();
      assert.equal(ui.toasts.length,1);assert.equal(ui.toasts[0].body,body);
    }
  },
  async "the copy button outlives page switches and other deletions, until its session is deleted"(){
    const ui=await inbox();
    assert(!ui.has("copy-command"));
    const copy=async()=>{await ui.click("copy-command");return ui.copied.pop()};
    answer(ui,{failed:["thread"]});await ui.remove();
    assert.equal(await copy(),command+"claude "+A);
    await ui.click("list-live");assert.equal(await copy(),command+"claude "+A);
    await ui.click("list-history");assert.equal(await copy(),command+"claude "+A);
    // Another session: neither a full deletion nor a refusal takes the button away.
    done(ui);await ui.click("choose-"+B);await ui.remove();
    assert.equal(ui.toasts.at(-1).title,"已删除会话");assert.equal(await copy(),command+"claude "+A);
    answer(ui,{refused:"live"});await ui.remove();assert.equal(await copy(),command+"claude "+A);
    // The same session: a refusal keeps it, a newer command replaces it, a full deletion removes it.
    await ui.click("choose-"+A);await ui.remove();assert.equal(await copy(),command+"claude "+A);
    answer(ui,{ok:true,failed:["prompts"],prompts:"busy"});await ui.click("choose-"+C);await ui.remove();
    assert.equal(await copy(),command+"claude "+C);
    done(ui);await ui.click("choose-"+A);await ui.remove();assert.equal(await copy(),command+"claude "+C);
    await ui.click("choose-"+C);await ui.remove();assert(!ui.has("copy-command"));
  },
  async "no usable answer gives the id and the command"(){
    const odd="unexpected erase response";
    for(const [run,error] of [[async()=>{throw Error("timed out")},"timed out"],
      [async()=>({code:1,stdout:"",stderr:"Traceback:\nSyntaxError: invalid syntax\n"}),"SyntaxError: invalid syntax"],
      [async()=>({code:2,stdout:"",stderr:""}),"erase.py exit 2"],[async()=>({code:0,stdout:"null"}),odd],
      [async()=>({code:0,stdout:JSON.stringify(reply({}))}),odd],[async()=>({code:0,stdout:JSON.stringify(reply({refused:"other"}))}),odd]]){
      const ui=await inbox({tasks:notes});ui.host.answer=run;
      ui.log.length=0;
      await ui.remove();
      assert.deepEqual(ui.log,["reload","toast","list"]);
      assert.deepEqual(plain(ui.toasts),[{title:"删除没有运行成功，会话号 "+A,body:"原因："+error+"\n在终端里执行：\n"+command+"claude "+A,level:"error"}]);
      assert.deepEqual(ui.tasks(),notes);assert(!ui.disabled("erase"));
    }
  },
  async "leftover subagents are listed one by one, on each platform"(){
    const title="Codex 没有删干净，还剩 2 条子 agent 记录";
    for(const [options,where,lines] of [
      [{},"在终端里执行：",['CODEX_HOME="/Users/demo/.codex" codex delete --force '+C,'CODEX_HOME="/Users/demo/.codex" codex delete --force '+D,command+"codex "+B]],
      [{platform:"windows",appHome:"C:\\app home",home:"C:\\Users\\demo"},"在命令提示符（cmd）里依次执行：",
        ["set CODEX_HOME=C:\\Users\\demo\\.codex","codex delete --force "+C,"codex delete --force "+D,'py -3 "C:\\app home\\mods\\perch\\erase.py" codex '+B]],
      [{platform:"windows",wsl:"Ubuntu",appHome:"C:\\app home",home:"C:\\Users\\demo"},"在发行版的终端里执行：",
        ['CODEX_HOME="$HOME/.codex" codex delete --force '+C,'CODEX_HOME="$HOME/.codex" codex delete --force '+D,'python3 "/mnt/c/app home/mods/perch/erase.py" codex '+B]],
    ]){
      const ui=await inbox(options);answer(ui,{failed:["thread"],children:[C,D]});
      await ui.click("choose-"+B);await ui.remove();
      assert.deepEqual(plain(ui.toasts),[{title,body:"会话号 "+B+"\n"+where+"\n"+lines.join("\n"),level:"error"}]);
    }
    // A name read from disk never reaches a command line unless it is a session id.
    const ui=await inbox();answer(ui,{failed:["thread"],children:["x; touch /tmp/demo #"]});
    await ui.click("choose-"+B);await ui.remove();
    assert.equal(ui.desk.command.text,command+"codex "+B);
  },
  async "an unreachable WSL guest still gets a command"(){
    const ui=await inbox({platform:"windows",wsl:"Ubuntu",appHome:"C:\\app home"});
    ui.host.wslpath=Error("cannot run wslpath");
    await ui.remove();
    assert.equal(ui.runs.length,0);
    assert.deepEqual(plain(ui.toasts),[{title:"删除没有运行成功，会话号 "+A,
      body:'原因：cannot run wslpath\n在发行版的终端里执行：\npython3 "/mnt/c/app home/mods/perch/erase.py" claude '+A,level:"error"}]);
  },
  async "on native Windows the command uses `python` when the script ran through `python`"(){
    const windows={platform:"windows",appHome:"C:\\app home",home:"C:\\Users\\demo"};
    const line=bin=>bin+' "C:\\app home\\mods\\perch\\erase.py" claude '+A;
    for(const [missing,bin,shown] of [[[],"py","py -3"],[["py"],"python","python"]]){
      const ui=await inbox(windows);ui.host.missing=missing;answer(ui,{failed:["thread"]});
      await ui.remove();
      assert.equal(ui.runs[0].bin,bin);
      assert.equal(ui.desk.command.text,line(shown));
    }
    // Neither launcher ever ran the script: nobody knows which one works.
    const ui=await inbox(windows);ui.forgetLauncher();ui.host.missing=["py","python"];
    await ui.remove();
    assert.equal(ui.runs.length,0);
    assert.equal(ui.desk.command.text,line("py -3")+"\n"+line("python"));
    assert.match(ui.toasts[0].body,/两种写法/);
  },
  async "deleting a row selects the one after it, or the one before it at the end"(){
    for(const [key,next] of [[A,B],[B,C],[C,B]]){
      const ui=await inbox();
      ui.host.answer=async()=>{ui.host.history=saved.filter(r=>r.key!==key);return {code:0,stdout:JSON.stringify(reply({ok:true,prompts:"removed"}))}};
      await ui.click("choose-"+key);await ui.remove();
      assert.equal(ui.current(),next);assert.equal(ui.desk.data.detail.key,next);
    }
  },
  async "a poll during the delete does not disturb the selection"(){
    const rows=[saved[0],saved[1],saved[2],{key:E,provider:"claude",project:"epsilon",title:"fifth",time:0,resume:null}];
    for(const [filter,key,next] of [["",B,C],["",E,C],["claude",A,C],["claude",C,E],["claude",E,C]]){
      const ui=await inbox();ui.host.history=rows;await ui.poll();
      if(filter){await ui.type(filter);await ui.runLater()}
      let finish;ui.host.answer=()=>new Promise(resolve=>{finish=resolve});
      await ui.click("choose-"+key);await ui.remove();
      ui.host.history=rows.filter(r=>r.key!==key);
      await ui.poll();ui.current();await ui.poll();ui.current();
      finish({code:0,stdout:JSON.stringify(reply({ok:true,prompts:"removed"}))});await settle();
      assert.equal(ui.current(),next,filter+key);assert.equal(ui.desk.data.detail.key,next,filter+key);
    }
  },
  async "a session picked during the delete stays selected"(){
    const ui=await inbox();
    let finish;ui.host.answer=()=>new Promise(resolve=>{finish=resolve});
    await ui.click("choose-"+B);await ui.remove();
    await ui.click("choose-"+A);
    ui.host.history=[saved[0],saved[2]];await ui.poll();
    finish({code:0,stdout:JSON.stringify(reply({ok:true,prompts:"removed"}))});await settle();
    assert.equal(ui.current(),A);assert.equal(ui.desk.data.detail.key,A);
  },
  async "deleting inside a filter moves on to the next match"(){
    const ui=await inbox();done(ui);
    await ui.type("claude");await ui.runLater();
    const run=ui.host.answer;
    ui.host.answer=()=>{ui.host.history=[saved[1],saved[2]];return run()};
    await ui.remove();
    assert.equal(ui.current(),C);assert.equal(ui.desk.data.detail.key,C);
  },
};
(async()=>{
  for(const [name,test] of Object.entries(cases)){await test();console.log("ok "+name)}
  console.log("Delete session: "+Object.keys(cases).length+" cases OK.");
})().catch(e=>{console.error(e);process.exitCode=1});
