import { agents, shared, terminals, panes, spaces, props, closeOverlay, run, notify } from "herdr";

export function sessionAgents() {
  const asks = shared("perch.codexQuestions");
  return agents().map(a => {
    const ask = asks?.[a.address];
    return ask && ask.pane === a.pane && ask.since === a.since
      ? { ...a, status: "blocked" } : a;
  });
}

export function crew() {
  const all = sessionAgents();
  const members = new Map(all.map(a => [a.address, a]));
  const live = terminals().filter(t => t.state === "live" && t.parent);
  const helpers = new Map(live.map(k => [k.address, k]));
  const rows = all.map(a => ({ ...a, helper: helpers.has(a.address), parent:helpers.get(a.address)?.parent }));
  for (const k of live) {
    if (members.has(k.address)) continue;
    let parent = k.parent;
    for (let i = 0; i < helpers.size && !members.has(parent) && helpers.has(parent); i++)
      parent = helpers.get(parent).parent;
    const owner = members.get(parent);
    if (!owner) continue;
    rows.push({ address: k.address, helper: true, parent:k.parent, space:owner.space, tab:owner.tab, program:k.program, title: k.name || k.program?.name,
      space_name: owner.space_name, tab_index: owner.tab_index, app: k.app,
      status: k.status === "error" ? "blocked" : k.status === "done" ? "idle" : k.status || "idle" });
  }
  // An ordinary shell gets a companion even before it launches a CLI.
  const tabs=new Map();
  for(const s of spaces())for(const t of s.tabs)tabs.set(t.id,{s,t});
  const known=new Set(rows.map(a=>a.address));
  for(const p of panes()){
    if(!p.terminal||known.has(p.terminal)||!tabs.has(p.tab))continue;
    const {s,t}=tabs.get(p.tab);
    rows.push({address:p.terminal,pane:p.pane,space:s.id,tab:p.tab,tab_name:t.name,tab_index:t.index,
      space_name:s.name,app:p.app,program:p.program,title:p.title,pane_name:p.name,
      status:p.status||"idle",focused:p.focused,shell:!p.status,helper:false});
    known.add(p.terminal);
  }
  const projects=new Map(spaces().map(s=>[s.id,s]));
  for(const row of rows) {
    const project=projects.get(row.space);
    row.machine=project?.machine;
    row.remote=!project||!!project.machine;
    row.branch=project?.branch;
  }
  return rows;
}

export function jump(a) {
  const current=crew().find(x=>x.address===a.address&&x.pane===a.pane);
  if(!current){notify({title:"会话已经结束",level:"warning"});return}
  if (props()?.overlay) closeOverlay(props().overlay);
  if (a.pane) run("pane.focus", {pane:a.pane});
  else run("terminal.peek", {terminal:a.address});
}
