// Checks which clip a companion shows as its session changes state.
// Usage: node tests/test-act.mjs <repository root>
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";

const home=process.argv[2];
const file=home+"/mods/perch/act.js";
const {act,begin,LOOP}=await import(pathToFileURL(file).href);
// The session list runs its own copy: mods cannot import each other.
assert.equal(readFileSync(home+"/mods/perch-agents/act.js","utf8"),readFileSync(file,"utf8"),"the two copies of act.js differ");

const IDLE=0,WAVE=3,JUMP=4,FAIL=5,WAIT=6,WORK=7,REVIEW=8,EARLY=40;
const fresh=()=>({seen:new Map(),due:0});
// One draw of the view with this companion in it.
const show=(stage,status,now,activity,loops)=>{begin(stage);return act(stage,"t1","ace",loops,status,activity,now)};

// First sight: the resting move at once, nothing scheduled.
for(const [status,activity,clip] of [["idle",null,IDLE],["done",null,IDLE],["blocked",null,WAIT],["error",null,WAIT],
  ["working",null,WORK],["working","write",WORK],["working","commit",WORK],["working","read",REVIEW],["working","test",REVIEW],["working","git",REVIEW]]){
  const stage=fresh();
  assert.deepEqual([show(stage,status,5000,activity).clip,stage.due],[clip,0],status+" "+activity);
}

// Idle to working in the middle of an Idle pass: the pass ends first.
{
  const stage=fresh();
  const first=show(stage,"idle",0);
  assert.equal(show(stage,"working",300).clip,IDLE);
  assert.equal(stage.due,LOOP[IDLE]-EARLY);
  assert.deepEqual(show(stage,"working",LOOP[IDLE]-EARLY-1),first);
  const next=show(stage,"working",LOOP[IDLE]-EARLY);
  assert.equal(next.clip,WORK);
  assert.notEqual(next.key,first.key);
  assert.equal(stage.due,0);
  // Redrawn later with nothing new: same clip, same key, so playback is not restarted.
  assert.deepEqual(show(stage,"working",9000),next);
}

// Each state's entry move plays once, then its resting move.
// A session being watched goes from working straight to idle: that finish jumps too.
for(const [status,once,then] of [["blocked",WAVE,WAIT],["done",JUMP,IDLE],["idle",JUMP,IDLE],["error",FAIL,WAIT]]){
  const stage=fresh();
  show(stage,"working",0);
  assert.equal(show(stage,status,1000).clip,WORK,status);
  const end=2*LOOP[WORK];
  assert.equal(stage.due,end-EARLY);
  assert.equal(show(stage,status,end-EARLY-1).clip,WORK);
  const entry=show(stage,status,end-EARLY);
  assert.equal(entry.clip,once);
  assert.equal(stage.due,end-EARLY+LOOP[once]-EARLY);
  assert.deepEqual(show(stage,status,stage.due-1),entry);
  const settled=show(stage,status,end-EARLY+LOOP[once]-EARLY);
  assert.equal(settled.clip,then);
  assert.notEqual(settled.key,entry.key);
  assert.equal(stage.due,0);
}

// A state that comes back before the pass ends changes nothing, and does not restart the clip.
{
  const stage=fresh();
  const work=show(stage,"working",0);
  show(stage,"done",100);
  assert.deepEqual([show(stage,"working",200),stage.due],[work,0]);
  assert.deepEqual(show(stage,"working",5000),work);
}

// Done that turns idle before the Work pass ends (the result was looked at) still jumps; a block
// that is over before its Wave started does not wave.
{
  const stage=fresh();
  show(stage,"working",0);
  show(stage,"done",100);
  assert.equal(show(stage,"idle",200).clip,WORK);
  assert.equal(show(stage,"idle",LOOP[WORK]-EARLY).clip,JUMP);
  assert.equal(show(stage,"idle",LOOP[WORK]-EARLY+LOOP[JUMP]-EARLY).clip,IDLE);
  const brief=fresh();
  const work=show(brief,"working",0);
  show(brief,"blocked",100);
  assert.deepEqual([show(brief,"working",200),brief.due],[work,0]);
}

// Back after draws without it: the image starts its clip over, so the pass is counted from there.
{
  const stage=fresh();
  const idle=show(stage,"idle",0);
  begin(stage);begin(stage);
  assert.deepEqual(show(stage,"idle",5000),idle);
  assert.equal(show(stage,"working",5200).clip,IDLE);
  assert.equal(stage.due,5000+LOOP[IDLE]-EARLY);
  assert.equal(show(stage,"working",5000+LOOP[IDLE]-EARLY-1).clip,IDLE);
  assert.equal(show(stage,"working",5000+LOOP[IDLE]-EARLY).clip,WORK);
  // An entry move interrupted that way plays again in full.
  show(stage,"blocked",9000);
  const wave=show(stage,"blocked",9000+LOOP[WORK]);
  assert.equal(wave.clip,WAVE);
  begin(stage);
  assert.deepEqual(show(stage,"blocked",12000),wave);
  assert.equal(show(stage,"blocked",12000+LOOP[WAVE]-EARLY-1).clip,WAVE);
  assert.equal(show(stage,"blocked",12000+LOOP[WAVE]-EARLY).clip,WAIT);
}

// A new state during an entry move: the move still plays to its end.
{
  const stage=fresh();
  show(stage,"working",0);
  show(stage,"blocked",10);
  const wave=show(stage,"blocked",LOOP[WORK]-EARLY);
  assert.equal(wave.clip,WAVE);
  const until=LOOP[WORK]-EARLY+LOOP[WAVE]-EARLY;
  assert.deepEqual(show(stage,"working",LOOP[WORK]+100),wave);
  assert.deepEqual(show(stage,"working",until-1),wave);
  assert.equal(show(stage,"working",until).clip,WORK);
}

// Work and Review trade places with the activity, at the end of a pass.
{
  const stage=fresh();
  show(stage,"working",0,"write");
  assert.equal(show(stage,"working",100,"read").clip,WORK);
  assert.equal(show(stage,"working",LOOP[WORK]-EARLY,"read").clip,REVIEW);
  assert.equal(show(stage,"working",LOOP[WORK]+100,"write").clip,REVIEW);
  assert.equal(show(stage,"working",LOOP[WORK]-EARLY+LOOP[REVIEW]-EARLY,"write").clip,WORK);
}

// A role with longer clips waits for its own loop length.
{
  const stage=fresh(),loops={7:1093};
  show(stage,"working",0,null,loops);
  show(stage,"done",100,null,loops);
  assert.equal(stage.due,1093-EARLY);
  assert.equal(show(stage,"done",LOOP[WORK],null,loops).clip,WORK);
  assert.equal(show(stage,"done",1093-EARLY,null,loops).clip,JUMP);
}

// Another role under the same id starts over; another id has its own state.
{
  const stage=fresh();
  show(stage,"working",0);
  show(stage,"done",10);
  stage.due=0;
  assert.equal(act(stage,"t1","buya",undefined,"done",null,20).clip,IDLE);
  assert.equal(act(stage,"t2","ace",undefined,"blocked",null,20).clip,WAIT);
}

// However the states and redraws fall, no clip is replaced before one full pass (less the early margin).
{
  let seed=12345;
  const rand=n=>(seed=(seed*1103515245+12345)%2147483648)%n;
  const states=["idle","working","blocked","done","error"],activities=[null,"read","write","test"];
  for(let run=0;run<400;run++){
    const stage=fresh();
    let now=rand(5000),last=show(stage,states[rand(5)],now,activities[rand(4)]),since=now,status;
    for(let step=0;step<60;step++){
      now+=rand(4)?rand(400):rand(3000);
      if(rand(3)===0)status=states[rand(5)];
      // Now and then the view is drawn without this companion, which restarts its image.
      const away=rand(6)===0;
      if(away)begin(stage);
      const next=show(stage,status??"idle",now,activities[rand(4)]);
      if(away&&next.key===last.key)since=now;
      if(next.key!==last.key){
        assert.ok(now-since>=LOOP[last.clip]-EARLY,"run "+run+": clip "+last.clip+" cut after "+(now-since)+" ms");
        since=now;
      }else assert.equal(next.clip,last.clip);
      if(stage.due)assert.ok(stage.due>now,"a due time in the past would redraw forever");
      last=next;
    }
  }
}
console.log("Moves: entry moves play once, running loops finish first even after a redraw gap, Work and Review follow the activity, both copies equal OK");
