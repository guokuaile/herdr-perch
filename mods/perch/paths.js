// Share the prototype’s convex stage and route around occupied footprints.
const meadow=[
  [433,580],[1186,546],[245,702],[903,633],[1357,672],[745,500],
  [583,794],[1166,785],[140,534],[746,694],[983,832],[1517,511]
].map(([x,y])=>({x,y}));
const onGrass=({x,y})=>x>=82&&x<=1590&&y>=478&&y<=Math.min(854,630+x*.52,632+(1672-x)*.52);
const clearSpot=(p,other)=>Math.abs(other.x-p.x)>=94||Math.abs(other.y-p.y)>=116;
const distance=(p,q)=>Math.hypot(p.x-q.x,p.y-q.y);
// Separating axes for a segment against the full swept footprint. Test the
// x/y bounds plus the normals to both paths so crossing corners are covered.
function separated(a,b,p,q,dx,dy){
  if(!dx&&!dy)return false;
  const pad=94*Math.abs(dy)+116*Math.abs(dx);
  const u=a.x*dy-a.y*dx,v=b.x*dy-b.y*dx,l=p.x*dy-p.y*dx,r=q.x*dy-q.y*dx;
  return Math.max(u,v)+pad<=Math.min(l,r)||Math.min(u,v)-pad>=Math.max(l,r);
}
function openLine(a,b,others){
  for(const p of others){
    const q=p.to||p;
    if(Math.min(a.x,b.x)>=Math.max(p.x,q.x)+94||Math.max(a.x,b.x)<=Math.min(p.x,q.x)-94||
       Math.min(a.y,b.y)>=Math.max(p.y,q.y)+116||Math.max(a.y,b.y)<=Math.min(p.y,q.y)-116)continue;
    if(separated(a,b,p,q,b.x-a.x,b.y-a.y)||separated(a,b,p,q,q.x-p.x,q.y-p.y))continue;
    return false;
  }
  return true;
}
// Route deliberate clicks via visible corners. The meadow outline is convex.
function routeTo(a,goal,others){
  if(openLine(a,goal,others))return [goal];
  const nodes=[a,goal];
  for(const o of others)for(const dx of [-99,99])for(const dy of [-121,121]){
    const p={x:o.x+dx,y:o.y+dy};
    if(onGrass(p)&&others.every(n=>clearSpot(p,n)))nodes.push(p);
  }
  const cost=nodes.map(()=>Infinity),via=[],done=new Set();
  cost[0]=0;
  while(done.size<nodes.length){
    let n=-1;
    for(let i=0;i<nodes.length;i++)if(!done.has(i)&&cost[i]<(n<0?Infinity:cost[n]))n=i;
    if(n<0)break;
    if(n===1){
      const path=[];
      for(let i=n;i!==0;i=via[i])path.unshift(nodes[i]);
      return path;
    }
    done.add(n);
    for(let i=1;i<nodes.length;i++){
      if(done.has(i))continue;
      const next=cost[n]+distance(nodes[n],nodes[i]);
      if(next<cost[i]&&openLine(nodes[n],nodes[i],others)){cost[i]=next;via[i]=n}
    }
  }
  return [];
}

export const pageSize = meadow.length;
const idleMs = status => (status === 'working' ? 2400 : 5200) + Math.floor(Math.random()*3800);
export function at(a,now) {
  if(!a.to)return {x:a.x,y:a.y};
  const k=Math.max(0,Math.min(1,(now-a.start)/a.duration));
  return {x:a.x+(a.to.x-a.x)*k,y:a.y+(a.to.y-a.y)*k};
}
function halt(a,now) {
  Object.assign(a,at(a,now),{to:null,route:[],goal:null,rest:now+idleMs(a.status)});
}
function start(a,to,now,speed) {
  a.to=to; a.start=now;
  a.duration=Math.max(240,Math.round(1000*distance(a,to)/speed));
}
export function sync(old,rows,now) {
  if(old.length===rows.length&&old.every((a,i)=>a.id===rows[i].address)){
    // A partner may have been sent to make room just as its session stops.
    if(old.some(a=>a.goal)&&old.some((a,i)=>a.to&&!a.goal&&a.status!==rows[i].status))freeze(old,now);
    for(const [i,a] of old.entries()){
      const state=rows[i].status;
      if(a.status!==state){
        if(!a.goal)halt(a,now);
        a.status=state;
      }
    }
    return old;
  }
  const startSlots=rows.length===1?[[825,698]]:rows.length===2?[[604,614],[1084,710]]:
    rows.length===3?[[467,671],[856,564],[1216,740]]:null;
  return rows.map((r,i)=>{
    const spot=startSlots?{x:startSlots[i][0],y:startSlots[i][1]}:meadow[i];
    return {...spot,id:r.address,status:r.status,route:[],rest:now+1400+i*560};
  });
}
export function freeze(actors,now){
  for(const a of actors)halt(a,now);
}
// Preserve waiting/completed positions. Add the other obstacles back one at
// a time whenever there is still a route, so only the necessary actors yield.
function makeWay(origin,point,peers,spots){
  const fixed=spots.filter((_,i)=>['blocked','done'].includes(peers[i].status));
  let route=routeTo(origin,point,fixed);
  if(!route.length)return;
  const yielding=[];
  for(const o of spots){
    if(fixed.includes(o))continue;
    const path=routeTo(origin,point,fixed.concat(o));
    if(path.length){fixed.push(o);route=path}
    else yielding.push(o);
  }
  const moves=[];
  for(const o of yielding){
    const obstacles=spots.filter(p=>p!==o).concat(origin);
    let spot;
    for(const radius of [120,160,215,280,340])for(let j=0;j<32&&!spot;j++){
      const angle=j*Math.PI/16;
      const p={x:o.x+radius*Math.cos(angle),y:o.y+radius*Math.sin(angle)};
      if(!onGrass(p)||!openLine(o,p,obstacles))continue;
      if(route.some((end,i)=>!openLine(i?route[i-1]:origin,end,[p])))continue;
      // Equal durations make each relative path a single straight segment.
      if(moves.some(m=>!openLine(o,{x:p.x+m.from.x-m.spot.x,y:p.y+m.from.y-m.spot.y},[m.from])))continue;
      spot=p;
    }
    if(!spot)return;
    moves.push({mover:peers[spots.indexOf(o)],from:o,spot});
  }
  return {moves,route};
}
export function steer(actors,id,point,now,paused){
  const a=actors.find(item=>item.id===id);
  if(!a||!onGrass(point))return false;
  const origin=at(a,now),peers=actors.filter(b=>b!==a),spots=peers.map(b=>at(b,now));
  if(spots.some(o=>!clearSpot(point,o)))return false;
  const route=routeTo(origin,point,spots);
  const detour=route.length?null:makeWay(origin,point,peers,spots);
  if(!route.length&&!detour)return false;
  freeze(actors,now);
  if(paused){
    Object.assign(a,point);
  }else{
    a.route=detour?detour.route:route;
    a.goal=point;
    if(detour){
      const duration=Math.ceil(Math.max(...detour.moves.map(m=>distance(m.from,m.spot)))*1000/190);
      for(const {mover,spot} of detour.moves){
        mover.to=spot;mover.start=now;mover.duration=duration;
      }
      a.rest=now+duration+40;
    }else start(a,a.route.shift(),now,248);
  }
  return true;
}
// Only plan at state changes. GPUI, not the JS scheduler, interpolates every step.
export function advance(actors,now) {
  let next=now+10000;
  for(const a of actors){
    if(!a.to&&a.goal&&a.rest<=now)start(a,a.route.shift(),now,248);
    if(!a.to||now<a.start+a.duration)continue;
    Object.assign(a,a.to);a.to=null;
    if(a.route.length)start(a,a.route.shift(),now,248);
    else {a.rest=now+(a.goal?6400:idleMs(a.status));a.goal=null}
  }
  const guide=actors.some(a=>a.goal);
  for(const a of actors){
    if(guide||a.to||a.rest>now||a.status==='blocked'||a.status==='done')continue;
    const occupied=actors.filter(b=>b!==a);
    for(let i=0;i<26;i++){
      const dest={x:88+Math.random()*1490,y:491+Math.random()*350};
      const d=distance(a,dest);
      if(!onGrass(dest)||d<140||d>(a.status==='working'?710:510)||!openLine(a,dest,occupied))continue;
      start(a,dest,now,a.status==='working'?174:116);break;
    }
    if(!a.to)a.rest=now+2100;
  }
  for(const a of actors){
    if(a.to)next=Math.min(next,a.start+a.duration);
    else if(a.goal||(!guide&&a.status!=='blocked'&&a.status!=='done'))next=Math.min(next,a.rest);
  }
  return Math.max(80,Math.ceil(next-now));
}
