// Which clip a companion shows. The sidebar and the session list both use it; mods cannot import
// each other, so mods/perch-agents/act.js is a copy and a test keeps the two files equal.
// One sheet row per move: Idle, Run →, Run ←, Wave, Jump, Fail, Wait, Work, Review.
export const LOOP=[1100,1060,1060,700,840,1220,1010,820,1030];
// A late switch would show the first frame of a second pass, so switch a little early.
const EARLY=40;
const rest=(status,activity)=>status==="working"?(activity==="test"||activity==="read"||activity==="git"?8:7)
  :status==="blocked"||status==="error"?6:0;
// Played once on entering a state: Wave before Wait, Fail on an error, Jump on done. A session
// being watched goes from working straight to idle, so that finish gets the Jump as well.
const entry=(from,to)=>to==="blocked"?3:to==="error"?5:to==="done"||(to==="idle"&&from==="working")?4:null;

// Call once before each draw of the view.
export function begin(stage){stage.due=0;stage.pass=(stage.pass||0)+1}

// stage: {seen: Map, due: ms or 0, pass: draw count}, kept by the view.
// loops: this role's own loop lengths where they differ from LOOP.
// Returns the clip and a key that restarts playback when it changes, and moves stage.due to the
// earliest moment a redraw is needed. A change of state lets the running loop finish first.
export function act(stage,id,slug,loops,status,activity,now){
  const length=clip=>loops?.[clip]??LOOP[clip];
  const goal=rest(status,activity);
  let s=stage.seen.get(id);
  if(!s||s.slug!==slug){
    // First sight: straight to the resting move, so a reload does not make everyone wave.
    s={slug,status,clip:goal,since:now,once:false,queue:[],until:0,n:0};
    stage.seen.set(id,s);
  }else{
    // Back after a draw without it (another session had the slot, the row was folded): the image
    // starts its clip over, so the timing does too.
    if(stage.pass-s.pass>1){s.since=now;s.until=s.once?now+length(s.clip):0}
    if(s.status!==status){
      // A Jump still waiting when done turns idle (the result was looked at) is kept.
      const move=entry(s.status,status)??(status==="idle"&&s.queue[0]===4?4:null);
      s.status=status;
      s.queue=move!=null?[move,goal]:[goal];
    }else if((s.queue.length?s.queue[s.queue.length-1]:s.clip)!==goal){
      // Same state, another resting move: Work and Review trade places as the activity changes.
      s.queue=[...s.queue.slice(0,-1),goal];
    }
  }
  s.pass=stage.pass;
  // The state came back before the running loop ended: nothing to change after all.
  if(s.queue.length===1&&s.queue[0]===s.clip&&!s.once){s.queue=[];s.until=0}
  // A one-shot ends after its single pass, a resting move at the end of the pass it is in.
  if(s.queue.length&&!s.until){
    const len=length(s.clip);
    s.until=s.since+Math.max(1,Math.ceil((now-s.since)/len))*len;
  }
  while(s.queue.length&&now>=s.until-EARLY){
    s.clip=s.queue.shift();s.since=now;s.n++;
    s.once=s.queue.length>0;
    s.until=s.once?now+length(s.clip):0;
  }
  if(s.until)stage.due=stage.due?Math.min(stage.due,s.until-EARLY):s.until-EARLY;
  return {clip:s.clip,key:id+"#"+s.n};
}
