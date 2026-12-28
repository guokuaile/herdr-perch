// The inbox's timeline and session list, with a mocked host: no real Herdr, Python or session data.
const vm=require("vm"),fs=require("fs"),assert=require("node:assert/strict");
const root=process.argv[2];
const read=name=>fs.readFileSync(root+"/mods/perch/"+name+".js","utf8").replace(/^import .*;$/gm,"").replace(/^export /gm,"");
const plain=value=>JSON.parse(JSON.stringify(value));
const A="aaaaaaaa-1111-4111-8111-111111111111",B="bbbbbbbb-2222-4222-8222-222222222222",C="cccccccc-3333-4333-8333-333333333333";
const saved=[
  {key:A,provider:"claude",project:"alpha",title:"first",model:"opus",time:3,resume:"/work/alpha"},
  {key:B,provider:"codex",project:"beta",title:"second",model:"gpt",time:2,resume:"/work/beta"},
  {key:C,provider:"claude",project:"gamma",title:"third",model:"sonnet",time:1,resume:"/work/gamma"},
];
const turn=(prompt,reply,more={})=>({time:1000+prompt.length,prompt,reply,tools:0,files:[],tokens:null,...more});
const settle=async()=>{for(let i=0;i<12;i++)await new Promise(setImmediate)};

// Every element is recorded by id on each draw, the way the host sees the last frame.
async function inbox(detail={timeline:[]},extra={}) {
  let frame=new Map(),poll;
  const inputs=[],requests=[],opened=[],later=[],toasts=[],kept={};
  const host={history:saved,detail,extra,hold:null,fail:null};
  const item=()=>{
    const self={labels:[]};
    const element=new Proxy({},{get:(_,name)=>(...args)=>{
      if(name==="id"){self.id=args[0];frame.set(self.id,self)}
      if(name==="child"&&typeof args[0]==="string")self.labels.push(args[0]);
      if(name==="on_click")self.click=args[0];
      if(name==="when"&&args[0])args[1](element);
      return element;
    }});
    return element;
  };
  const cx={notify(){},stop_propagation(){},spawn(fn){fn(cx)},write_to_clipboard(){},
    timer:{every:(_ms,fn)=>{poll=fn;return {cancel(){}}},after:(_ms,fn)=>{later.push(fn);return {cancel(){}}}}};
  const exec=async(bin,args)=>{
    if(bin==="/usr/bin/open"){opened.push(plain(args));return {code:0,stdout:""}}
    const at=args.findIndex(arg=>arg.endsWith(".py"));
    assert.match(args[at],/\/mods\/perch\/desk\.py$/);
    const request=JSON.parse(args[at+1]);
    requests.push(request);
    const wait=typeof host.hold==="function"?host.hold(request):host.hold;
    if(wait)await wait;
    if(host.fail?.(request))throw Error("timed out");
    if(request.mode==="reference")return {code:0,stdout:JSON.stringify({path:"/work/alpha/a.md"})};
    const row=host.history.find(r=>r.key===request.id)||host.history[0];
    const detail=host.refuse?.(request)?{issue:"记录不完整或身份不匹配",timeline:[]}:host.detail;
    return {code:0,stdout:JSON.stringify({issues:[],...(request.mode==="history"?
      {history:host.history,detail:row&&{key:row.key,...detail},...host.extra}:{})})};
  };
  const api={View:class{},div:item,h_flex:item,v_flex:item,image:item,svg:item,Input:{new:item},
    InputState:{new:()=>{const input={text:"",value:()=>input.text,set_value:v=>{input.text=v},on:(name,fn)=>{input[name]=fn}};inputs.push(input);return input}},
    window:()=>({platform:"macos",visible:true}),settings:()=>({wsl:null,dark:false}),theme:()=>({}),layoutOptions:()=>({desk_wallpaper:"off"}),
    appHome:()=>"/app",home:()=>"/Users/demo",props:()=>({overlay:"desk"}),spaces:()=>[],closeOverlay(){},pose:()=>0,scenes:[],
    shared:key=>kept[key],setShared:(key,value)=>{kept[key]=value},run(){},notify:toast=>toasts.push(toast),exec,
    readTextFile:async()=>"{}",writeTextFile:async()=>{}};
  vm.runInNewContext(read("launch"),api);
  const Desk=vm.runInContext("(()=>{"+read("desk")+"\nreturn Desk})()",api);
  const desk=new Desk(cx,true);
  const draw=()=>{frame=new Map();desk.render(1220,780,item(),item());return frame};
  const ui={host,desk,cx,requests,opened,toasts,
    label:id=>draw().get(id)?.labels.join(""),
    has:id=>draw().has(id),
    last:()=>requests.at(-1),
    async click(id){const el=draw().get(id);assert(el,"no element "+id);el.click({},cx);await settle()},
    async type(text){inputs[0].text=text;inputs[0].change({},cx);await settle()},
    async runLater(){for(const fn of later.splice(0))fn(cx);await settle()},
    async poll(){poll(cx);await settle()},
  };
  await settle();
  await ui.click("list-history");
  return ui;
}
const long="第一行\n第二行\n第三行\n第四行\n第五行\n第六行\n第七行\n第八行\n第九行\n第十行";
const wide="长".repeat(500);

const cases={
  async "a request carries the page sizes and the search"(){
    const ui=await inbox();
    assert.deepEqual([ui.last().mode,ui.last().turns,ui.last().count,ui.last().query],["history",30,48,""]);
    await ui.type("  PLM  ");await ui.runLater();
    assert.equal(ui.last().query,"plm");
    await ui.click("list-live");await ui.click("list-history");
    assert.deepEqual([ui.last().mode,ui.last().query],["history",""]);
  },
  async "each passage says who it is from"(){
    const ui=await inbox({timeline:[turn("short question","short answer")]});
    assert.equal(ui.label("who-ask-0"),"你");assert.equal(ui.label("who-reply-0"),"AI");
    assert.equal(ui.label("said-ask-0"),"short question");assert.equal(ui.label("said-reply-0"),"short answer");
    assert(!ui.has("fold-ask-0"));assert(!ui.has("fold-reply-0"));
    // A turn the agent has not answered yet has no empty reply row.
    const open=await inbox({timeline:[turn("waiting","")]});
    assert(open.has("said-ask-0"));assert(!open.has("who-reply-0"));
  },
  async "long text is folded by lines or by length and opens on a click"(){
    const ui=await inbox({timeline:[turn(long,wide),turn("older","fine")]});
    assert.equal(ui.label("said-ask-0"),"第一行\n第二行\n第三行\n第四行 …");
    assert.equal(ui.label("fold-ask-0"),"展开全文 · "+long.length+" 字");
    assert.equal(ui.label("said-reply-0"),"长".repeat(420)+" …");
    assert.equal(ui.label("fold-reply-0"),"展开全文 · 500 字");
    await ui.click("fold-reply-0");
    assert.equal(ui.label("said-reply-0"),wide);assert.equal(ui.label("fold-reply-0"),"收起");
    // The question keeps its own state, and so does every other turn.
    assert.equal(ui.label("said-ask-0"),"第一行\n第二行\n第三行\n第四行 …");assert(!ui.has("fold-reply-1"));
    // A poll that brings the same turns keeps it open.
    await ui.poll();
    assert.equal(ui.label("said-reply-0"),wide);
    await ui.click("fold-reply-0");
    assert.equal(ui.label("said-reply-0"),"长".repeat(420)+" …");
  },
  async "an opened passage follows its turn when a newer turn arrives, and does not leak to another session"(){
    const first=turn("question one",wide);
    const ui=await inbox({timeline:[first]});
    await ui.click("fold-reply-0");
    ui.host.detail={timeline:[turn("newer question","brief"),first]};await ui.poll();
    assert.equal(ui.label("said-reply-0"),"brief");assert.equal(ui.label("said-reply-1"),wide);
    await ui.click("choose-"+B);
    assert.equal(ui.label("said-reply-1"),"长".repeat(420)+" …");
  },
  async "reply markdown markers are dropped, line breaks are kept"(){
    const ui=await inbox({timeline:[turn("q","## 结论\n**可以**做。\n- 第一步")]});
    assert.equal(ui.label("said-reply-0"),"结论\n可以做。\n- 第一步");
  },
  async "code and globs in a reply are left as written"(){
    const kept=["x**2 + y**2","src/**/*.ts and **/*.js","a ** b ** c","运行 `echo **x**` 即可","```sh\n## comment\necho **x**\n```","see ## here"];
    for(const text of kept){
      const ui=await inbox({timeline:[turn("q",text)]});
      assert.equal(ui.label("said-reply-0"),text,text);
    }
    const ui=await inbox({timeline:[turn("q","### 步骤\n先**读**，再 **写 完**。\n```js\nconst a = b**2; // **x**\n```\n**结论**：行。")]});
    assert.equal(ui.label("said-reply-0"),"步骤\n先读，再 写 完。\n```js\nconst a = b**2; // **x**\n```\n结论：行。");
  },
  async "an answer to the agent's question shows the question"(){
    const ui=await inbox({timeline:[turn("The second","going with that",{asked:"Which one?"}),turn("request","which one?")]});
    assert.equal(ui.label("asked-0"),"回答提问 · Which one?");assert(!ui.has("asked-1"));
    assert.equal(ui.label("said-ask-0"),"The second");
  },
  async "the scope line says whether earlier turns exist"(){
    const two=[turn("b","y"),turn("a","x")];
    for(const [fields,label] of [[{},"共 2 轮 · 新到旧"],[{more:true},"最近 2 轮 · 新到旧"],[{capped:true},"最近 2 轮 · 新到旧"],
      [{prompts_only:true,more:true},"仅提问 · 最近 2 条"]]){
      const ui=await inbox({timeline:two,...fields});
      assert.equal(ui.label("timeline-scope"),label,JSON.stringify(fields));
    }
  },
  async "earlier turns are asked for one page at a time"(){
    const ui=await inbox({timeline:[turn("a","x")],more:true});
    assert.equal(ui.label("more-turns"),"加载更早的对话");
    await ui.click("more-turns");
    assert.equal(ui.last().turns,60);
    await ui.click("more-turns");
    assert.equal(ui.last().turns,90);
    // A poll keeps the depth; choosing a session starts again from the newest page.
    await ui.poll();assert.equal(ui.last().turns,90);
    await ui.click("choose-"+B);
    assert.deepEqual([ui.last().id,ui.last().turns],[B,30]);
    await ui.click("more-turns");await ui.click("list-live");await ui.click("list-history");
    assert.equal(ui.last().turns,30);
  },
  async "one press asks once while the reader is still busy"(){
    const ui=await inbox({timeline:[turn("a","x")],more:true});
    let release;ui.host.hold=new Promise(resolve=>{release=resolve});
    await ui.click("more-turns");
    assert.equal(ui.label("more-turns"),"读取中…");
    const sent=ui.requests.length;
    await ui.click("more-turns");await ui.click("more-turns");
    assert.equal(ui.requests.length,sent);assert.equal(ui.desk.turns,60);
    ui.host.hold=null;release();await settle();
    assert.equal(ui.label("more-turns"),"加载更早的对话");
  },
  async "a background poll neither relabels the buttons nor swallows a press"(){
    const ui=await inbox({timeline:[turn("a","x")],more:true},{more:7});
    let release;ui.host.hold=new Promise(resolve=>{release=resolve});
    ui.poll();await settle();
    assert.equal(ui.desk.busy,true);
    assert.equal(ui.label("more-turns"),"加载更早的对话");assert.equal(ui.label("more-sessions"),"更早的会话 · 还有 7 个");
    await ui.click("more-turns");
    assert.equal(ui.last().turns,60);assert.equal(ui.label("more-turns"),"读取中…");
    // The other button waits for the request that is out.
    await ui.click("more-sessions");
    assert.equal(ui.desk.count,48);
    ui.host.hold=null;release();await settle();
    assert.equal(ui.label("more-turns"),"加载更早的对话");
    await ui.click("more-sessions");
    assert.equal(ui.last().count,96);
    // The list button is as free of the poll as the timeline one.
    let free;ui.host.hold=new Promise(resolve=>{free=resolve});
    ui.poll();await settle();
    await ui.click("more-sessions");
    assert.equal(ui.last().count,144);assert.equal(ui.label("more-sessions"),"读取中…");
    ui.host.hold=null;free();await settle();
  },
  async "another session coming into view without a press starts from the newest page"(){
    const ui=await inbox({timeline:[turn("a","x")],more:true});
    await ui.click("more-turns");await ui.click("more-turns");
    assert.equal(ui.desk.turns,90);
    // A search hides the selected session: the next one is shown, and read at the usual depth.
    await ui.type("second");
    assert(ui.has("choose-"+B));assert(!ui.has("choose-"+A));
    await ui.runLater();
    assert.deepEqual([ui.last().id,ui.last().turns],[B,30]);
  },
  async "what is on the page stays there while it goes back to the newest page"(){
    const ui=await inbox({timeline:[turn("a","x")],more:true});
    ui.host.fail=request=>request.turns>30;
    let release;const held=new Promise(resolve=>{release=resolve});
    ui.host.hold=request=>request.turns===30?held:null;
    await ui.click("more-turns");
    // The deeper read has failed and the usual one is still out: nothing has been taken off the page.
    assert.deepEqual(ui.requests.slice(-2).map(r=>r.turns),[60,30]);
    assert.equal(ui.label("said-ask-0"),"a");assert(ui.has("choose-"+A));assert(ui.has("choose-"+B));
    ui.host.hold=null;release();await settle();
    assert.equal(ui.label("said-ask-0"),"a");
  },
  async "a deeper read the reader refuses goes back to the newest page as well"(){
    const ui=await inbox({timeline:[turn("a","x")],more:true});
    ui.host.refuse=request=>request.turns>30;
    await ui.click("more-turns");
    assert.deepEqual(ui.requests.slice(-2).map(r=>r.turns),[60,30]);
    assert.equal(ui.desk.turns,30);assert.equal(ui.toasts.length,1);
    assert.equal(ui.label("said-ask-0"),"a");assert(ui.has("more-turns"));
    await ui.poll();
    assert.equal(ui.last().turns,30);
    // At the usual depth the reader's own note is shown as before, and nothing loops.
    ui.host.refuse=()=>true;
    const sent=ui.requests.length;
    await ui.poll();
    assert.equal(ui.requests.length,sent+1);assert.equal(ui.toasts.length,1);
    assert(!ui.has("said-ask-0"));
  },
  async "a failed read of earlier turns goes back to the newest page and says so"(){
    const ui=await inbox({timeline:[turn("a","x")],more:true});
    ui.host.fail=request=>request.turns>30;
    await ui.click("more-turns");
    // The deeper read failed once; the page asked again at the usual depth and still shows the session.
    assert.deepEqual(ui.requests.slice(-2).map(r=>r.turns),[60,30]);
    assert.equal(ui.desk.turns,30);
    assert.deepEqual(plain(ui.toasts),[{title:"更早的对话没有读出来",body:"日志太大或读取超时，已回到最近的对话。",level:"warning"}]);
    assert.equal(ui.label("said-ask-0"),"a");assert(ui.has("choose-"+A));assert(ui.has("more-turns"));
    // Later polls stay at the usual depth instead of repeating the expensive read.
    await ui.poll();
    assert.equal(ui.last().turns,30);assert.equal(ui.toasts.length,1);
    // An ordinary failure still blanks the page with the retry hint, and does not loop.
    ui.host.fail=()=>true;
    const sent=ui.requests.length;
    await ui.poll();
    assert.equal(ui.requests.length,sent+1);
    assert(!ui.has("choose-"+A));assert.equal(ui.desk.error,"本地会话读取失败，点刷新重试");
  },
  async "no button when everything is shown, a note at the display limit"(){
    const all=await inbox({timeline:[turn("a","x")]});
    assert(!all.has("more-turns"));assert(!all.has("turns-capped"));
    const top=await inbox({timeline:[turn("b","y"),turn("a","x")],capped:true});
    assert(!top.has("more-turns"));
    assert.equal(top.label("turns-capped"),"只显示最近 2 轮，更早的恢复会话后在终端里看。");
  },
  async "a file link asks with the turns on screen"(){
    const handle="f".repeat(64);
    const ui=await inbox({timeline:[turn("a","x",{files:["a.md"],links:{"a.md":handle}})],more:true});
    await ui.click("more-turns");
    await ui.click("document-0-0");
    assert.deepEqual(plain(ui.last()),{mode:"reference",id:A,handle,turns:60});
    assert.deepEqual(ui.opened,[["-t","/work/alpha/a.md"]]);
  },
  async "the session list offers the sessions past this page"(){
    const ui=await inbox({timeline:[]},{more:7});
    assert.equal(ui.label("more-sessions"),"更早的会话 · 还有 7 个");
    await ui.click("more-sessions");
    assert.equal(ui.last().count,96);
    await ui.click("more-sessions");
    assert.equal(ui.last().count,144);
    // A search starts from the first page again and counts what is left of the matches.
    await ui.type("alpha");
    assert.equal(ui.desk.count,48);
    assert.equal(ui.label("more-sessions"),"更多匹配的会话 · 还有 7 个");
    await ui.runLater();
    assert.deepEqual([ui.last().count,ui.last().query],[48,"alpha"]);
    const none=await inbox();
    assert(!none.has("more-sessions"));
    await none.click("list-live");assert(!none.has("more-sessions"));
  },
  async "typing filters the loaded rows by the fields the reader searches"(){
    for(const [text,keys] of [["claude",[A,C]],["CODEX",[B]],["alpha",[A]],["sonnet",[C]],["second",[B]],["first alpha opus claude",[A]],["nothing",[]]]){
      const ui=await inbox();
      await ui.type(text);
      assert.deepEqual([A,B,C].filter(key=>ui.has("choose-"+key)),keys,text);
    }
  },
  async "the draft task is the latest request on one line, never an answer"(){
    const ui=await inbox();
    const detail={timeline:[turn("The second","ok",{asked:"Which one?"}),turn("fix the\n  list   page\n"+"x".repeat(200),"working")]};
    const tasks=ui.desk.tasks(detail,{status:"working"});
    assert.equal(tasks.length,1);
    assert.equal(tasks[0].text,("fix the list page "+"x".repeat(200)).slice(0,140));
    assert.equal(tasks[0].draft,true);
    assert.deepEqual(plain(ui.desk.tasks(detail,{status:"done"})),[]);
    assert.deepEqual(plain(ui.desk.tasks({timeline:[turn("The second","ok",{asked:"Which one?"})]},{status:"working"})),[]);
  },
};
(async()=>{
  for(const [name,test] of Object.entries(cases)){await test();console.log("ok "+name)}
  console.log("Timeline and session list: "+Object.keys(cases).length+" cases OK.");
})().catch(e=>{console.error(e);process.exitCode=1});
