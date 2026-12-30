import roles from "./roles.js";
export const scenes=[["lantern","樱灯参道"],["crown","风车王城"],["aurora","极光雪原"],["neon","電虹天台"],["vale","青丘火山"]];
export const labels={working:"Working",blocked:"Needs input",done:"Done",idle:"Idle"};
export const moves=["Idle","Run →","Run ←","Wave","Jump","Fail","Wait","Work","Review"];
export const groupName=tag=>tag==="全部"?"All":tag;
export const petName=pet=>pet.name;
export const bySlug=new Map(roles.map(r=>[r.slug,r]));
export function activeRoles(removed){
  const excluded=new Set(Array.isArray(removed)?removed:[]);
  const available=roles.filter(role=>!excluded.has(role.slug));
  return available.length?available:roles;
}
export const groups=["全部",...new Set(roles.flatMap(r=>r.tags))];
export function matches(p,query,group){
  const term=query.trim().toLowerCase().replace(/\.zip$/,"");
  return (group==="全部"||p.tags.includes(group))&&[p.name,petName(p),p.slug,p.match,p.creator,...p.tags,...p.tags.map(groupName)].join(" ").toLowerCase().includes(term);
}
export function identity(a){return JSON.stringify([a.space,a.tab,a.pane||"",a.address])}
// The sidebar, desk and scene must see the same draw, including after a relaunch.
export function bindRoles(rows,workspace,read,write){
  const key=workspace?"perch.workspaceRoles":"perch.roles";
  const previous=read(key);
  const state={roles:activeRoles(read("perch.removedRoles")),load:()=>({remaining:read(key+".remaining"),other:read(workspace?"perch.roles":"perch.workspaceRoles")})};
  const next=(workspace?workspaceAssignments:assignments)(rows,previous,state);
  if(rows.length&&write&&JSON.stringify(previous)!==JSON.stringify(next)){
    write(key,next);
    if(state.next)write(key+".remaining",state.next);
  }
  return next;
}
export function workspaceAssignments(rows,previous,state={}){
  return allocate(rows,previous,w=>w.id,state);
}
export function assignments(rows,previous,state={}){
  return allocate(rows,previous,identity,state);
}
function shuffled(available){
  const pool=available.map(role=>role.slug);
  for(let i=pool.length-1;i>0;i--){
    const j=Math.floor(Math.random()*(i+1));
    [pool[i],pool[j]]=[pool[j],pool[i]];
  }
  return pool;
}
function allocate(rows,previous,keyOf,state){
  const available=state.roles??roles;
  const allowed=new Set(available.map(role=>role.slug));
  const saved=new Map(Array.isArray(previous)?previous.filter(e=>Array.isArray(e)&&allowed.has(e[1])):[]);
  const used=new Set();
  const pending=[];
  for(const a of rows){
    const key=saved.get(keyOf(a));
    // Once all roles are in use, preserve overflow bindings instead of redrawing every frame.
    if(!key||(used.has(key)&&rows.length<=allowed.size)){pending.push(a);continue}
    used.add(key);a.pet=bySlug.get(key);
  }
  if(pending.length){
    const {remaining,other:peers}=state.load?.()??{};
    const other=new Set(Array.isArray(peers)?peers.map(e=>e?.[1]):[]);
    const last=new Set(saved.values());
    let pool=Array.isArray(remaining)?[...new Set(remaining)].filter(s=>allowed.has(s)&&!used.has(s)):[];
    for(const a of pending){
      if(used.size===allowed.size)used.clear();
      if(!pool.length)pool=shuffled(available).filter(s=>!used.has(s));
      // Avoid the other list and the previous assignment whenever this round allows.
      let i=pool.findIndex(s=>!other.has(s)&&!last.has(s));
      if(i<0)i=pool.findIndex(s=>!other.has(s));
      const [slug]=pool.splice(Math.max(0,i),1);
      used.add(slug);a.pet=bySlug.get(slug);
    }
    state.next=pool;
  }
  return rows.map(a=>[keyOf(a),a.pet.slug]);
}
export function swap(rows,current,role){
  const other=rows.find(a=>a.pet.slug===role.slug);
  if(other)other.pet=current.pet;
  current.pet=role;
  return rows.map(a=>[identity(a),a.pet.slug]);
}
export function pose(a,data){
  if(a.status==="working")return ["test","read","git"].includes(data?.activity)?8:7;
  if(a.status==="blocked")return 6;
  if(a.status==="done")return 4;
  return 0;
}
