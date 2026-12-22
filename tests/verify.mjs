import fs from 'node:fs';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import path from 'node:path';
const root=path.resolve(process.argv[2]||'.'), mod=root+'/mods/perch';
const load=key=>import(pathToFileURL(mod+'/'+key+'.js').href);
const {scenes,matches,groups,assignments,identity,swap,pose}=await load('model');
const {default:roles}=await load('roles');
const {sync,steer,at,advance,freeze,pageSize}=await load('paths');
const read=p=>JSON.parse(fs.readFileSync(root+'/'+p,'utf8'));
assert.equal(roles.length,12);
assert.equal(new Set(roles.map(r=>r.slug)).size,12);
assert.equal(roles[0].slug,'pip');
assert.equal(read('layouts/perch.json').title,'栖木 · Perch');
const layout=read('layouts/perch.json');
const installed = new Set(fs.readdirSync(root+'/mods'));
for (const node of JSON.stringify(layout).matchAll(/"mod":"(perch[^"]*)"/g)) assert(installed.has(node[1]));
for (const dir of installed) {
  assert.match(dir,/^perch(?:-(?:agents|finder|review|tabs))?$/);
  assert.ok(read('mods/'+dir+'/mod.json').title);
}
assert.equal(installed.size,5);
for (const name of Object.values(layout.theme)) assert(read('themes/'+name+'.json').colors.perchPaper);
// The line between split panes must stand out from the terminal background in both themes,
// solid or under glass (3:1, WCAG 1.4.11).
const node=(n,id)=>n.id===id?n:(n.children||[]).map(c=>node(c,id)).find(Boolean);
const luminance=hex=>[1,3,5].reduce((sum,at,i)=>{
  const c=parseInt(hex.slice(at,at+2),16)/255;
  return sum+[.2126,.7152,.0722][i]*(c<=.04045?c/12.92:((c+.055)/1.055)**2.4);
},0);
const frame=node(layout,'main').content.pane;
const glass=fs.readFileSync(mod+'/launch.js','utf8').match(/dark\?"(#[0-9a-f]{6})00":"(#[0-9a-f]{6})00"/);
for (const [mode,name] of Object.entries(layout.theme)) for (const edge of [frame.border,frame.focus]) {
  const theme=read('themes/'+name+'.json'), line=theme.colors[edge.color];
  assert.match(line??'',/^#[0-9a-f]{6}$/,name+' must define '+edge.color);
  for (const paper of [theme.background,glass[mode==='dark'?1:2]]) {
    const [light,dark]=[luminance(line),luminance(paper)].sort((a,b)=>b-a);
    assert((light+.05)/(dark+.05)>=3,name+' split line is too faint: '+line+' on '+paper);
  }
}
for (const name of [layout.preview,'preview.png','images/activity.png','images/inbox.png','images/collection.png']) {
  const img=fs.readFileSync(path.join(root,name));
  assert.equal(img.readUInt32BE(0),0x89504e47);
  assert(img.readUInt32BE(16)>1000 && img.readUInt32BE(20)>600);
}
assert.deepEqual(Object.keys(read('keys.json')),['layout:perch']);
assert.deepEqual(scenes.map(s=>s[1]),['樱灯参道','风车王城','极光雪原','電虹天台','青丘火山']);
assert.deepEqual(fs.readdirSync(mod+'/lands').filter(s=>s.endsWith('.png')).sort(),scenes.map(s=>s[0]+'.png').sort());
for(const p of roles)for(const key of [0,1,2,3,4,5,6,7,8,'still']){
  const data=fs.readFileSync(mod+'/pets/'+p.slug+'/'+key+'.webp');
  assert.equal(data.toString('ascii',8,12),'WEBP');
  if(key!=='still'){
    const frames=new Set();
    for(let i=12;i+8<=data.length;){
      const size=data.readUInt32LE(i+4);
      assert(i+8+size<=data.length);
      if(data.toString('ascii',i,i+4)==='ANMF')frames.add(data.subarray(i+24,i+8+size).toString('base64'));
      i+=8+size+(size%2);
    }
    assert(frames.size>1,p.slug+' clip '+key+' must animate');
  }
}
for(const [key,n,group] of [['Pip',1,'全部'],['pip.zip',1,'Grove'],['Pip',0,'Workshop'],['Bolt',1,'Workshop'],['zzz999',0,'全部']]){
  assert.equal(roles.filter(p=>matches(p,key,group)).length,n,key);
}
for(const g of groups)assert.ok(roles.some(p=>matches(p,'',g)));
console.log('Five scene files and labels, 12 roles, 108 loops, search and series checked');
const make=n=>Array.from({length:n},(_,i)=>({address:'t'+(i+1),space:'s1',tab:'tb'+Math.max(1,i-1),pane:'p'+i,status:['working','blocked','idle','working'][i%4]}));
const all=make(33);
// Pin both ends of the swap so the shuffled starter pool cannot change the fixture.
assignments(all,[[identity(all[0]),roles[0].slug],[identity(all[2]),roles[2].slug]]);
const binding=swap(all,all[0],roles[2]);
const reversed=make(33).reverse();assignments(reversed,binding);
for(let i=0;i<all.length;i++)assert.equal(all[i].pet.slug,reversed[32-i].pet.slug);
assert.equal(reversed[30].pet.slug,'pip');
assert.equal(new Set(reversed.map(a=>a.pet.slug)).size,roles.length);
assert.deepEqual(['working','blocked','done','idle'].map(status=>pose({status})),[7,6,4,0]);
assert.equal(pose({status:'working'},{activity:'test'}),8);
assert.equal(pageSize,12);
assert.equal(sync([],[],0).length,0);
console.log('Role swap and reordered session bindings, 33 entries, 12 per page, empty state and action mapping checked');
let seed=2741;
Math.random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
let steps=0,overlap=0,off=0;
for(let n=1;n<=12;n++){
  const rows=make(n),actors=sync([],rows,0);
  assert.ok(!steer(actors,'t1',{x:1200,y:100},0,false));
  assert.ok(!steer(actors,'t1',{x:1550,y:812},0,false));
  if(n>1)assert.ok(!steer(actors,'t1',at(actors[1],0),0,false));
  assert.ok(steer(actors,'t1',{x:1510,y:655},0,false));
  if(n>=5)assert.ok(actors.slice(1).some(a=>!!a.to));
  const fixed=actors.filter(a=>a.status==='blocked').map(a=>[a,at(a,0)]);
  let now=0,next=advance(actors,0),reached=false;
  for(;now<90000;now+=40){
    if(now>=next)next=now+advance(actors,now);
    const cur=actors.map(a=>at(a,now));
    if(cur[0].x===1510&&cur[0].y===655)reached=true;
    for(const [i,a] of cur.entries()){
      if(a.x<82||a.x>1590||a.y<478||a.y>Math.min(854,630+a.x*.52,632+(1672-a.x)*.52))off++;
      for(let j=0;j<i;j++)if(Math.abs(a.x-cur[j].x)<94&&Math.abs(a.y-cur[j].y)<116)overlap++;
    }
    steps++;
  }
  assert.ok(reached);
  for(const [a,pos] of fixed)assert.deepEqual(pos,at(a,now));
  const positions=actors.map(a=>at(a,now));
  freeze(actors,now);assert.deepEqual(actors.map(a=>at(a,now+2000)),positions);
  if(n>1)assert.deepEqual(positions[1],at(sync([],rows,0)[1],0));
}
console.log({steps,off,overlap});assert.equal(off,0);assert.equal(overlap,0);
console.log('Routing, click target, occupied destination, blocked anchor, freeze checked');

const busy=make(12), party=sync([],busy,0);
const target={x:1510,y:655};
assert.ok(steer(party,'t1',target,0,false));
const index=party.findIndex(a=>!!a.to);
busy[index].status='blocked';
sync(party,busy,160);
assert.ok(party.every(a=>!a.to&&!a.goal));
const stable=make(12).map(row=>({...row,status:'done'}));
const stopped=sync([],stable,0), snapshot=JSON.stringify(stopped);
assert.equal(steer(stopped,'t1',target,0,false),false);
assert.equal(JSON.stringify(stopped),snapshot);
console.log('1..12 actors, yielding, state change during detour and all-finished obstruction checked');
let collisions=0,frames=0;
for(let seed=1; seed<=50;seed++){
  let x=seed;Math.random=()=>((x=Math.imul(x,1664525)+1013904223>>>0)/4294967296);
  const actors=sync([],Array.from({length:12},(_,i)=>({address:'t'+i,status:'working'})),0);
  for(let now=0,next=0;now<120000;now+=50){
    if(now>=next)next=now+advance(actors,now);
    const cur=actors.map(a=>at(a,now));
    for(let i=0;i<cur.length;i++)for(let j=0;j<i;j++)if(Math.abs(cur[i].x-cur[j].x)<94&&Math.abs(cur[i].y-cur[j].y)<116)collisions++;
    frames++;
  }
}
console.log({frames,collisions});if(collisions)process.exitCode=1
