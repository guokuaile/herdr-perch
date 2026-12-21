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
