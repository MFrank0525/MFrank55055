import assert from "node:assert/strict";
import {teacherMode,applyMode,checkMode} from "./teacher-mode.mjs";
const hard=teacherMode("cover-review");
for(const task of ["cover-review","scene-design","motive-review"]){
  assert.equal(teacherMode(task).thinking,true);
  assert.equal(teacherMode(task).search,false);
}
assert.equal(teacherMode("format").thinking,false);
assert.equal(teacherMode("format").search,false);
assert.equal(teacherMode("public-lookup").search,true);
assert.equal(teacherMode("public-lookup").thinking,false);
assert.throws(()=>teacherMode("unknown"),/mode-unavailable/);
let state={thinking:false,search:true},log=[];
const io={read:async()=>({...state}),guard:async()=>log.push("guard"),
  wait:async part=>log.push("wait-"+part),toggle:async part=>{log.push(part);state[part]=!state[part]}};
const proof=await applyMode(hard,io);
assert.deepEqual(state,{thinking:true,search:false});
assert.equal(proof.thinking,true);assert.equal(proof.search,false);
assert.deepEqual(log.filter(x=>x!=="guard"),["wait-search","search","wait-thinking","thinking"]);
log=[];
await applyMode(hard,io);
assert.deepEqual(log.filter(x=>x!=="guard"),[]);
state.search=true;
await assert.rejects(checkMode(hard,io),/mode-unavailable/);
await assert.rejects(applyMode(hard,{...io,read:async()=>({thinking:null,search:false})}),/mode-unavailable/);
await assert.rejects(applyMode(hard,{...io,toggle:async()=>{}}),/mode-unavailable/);
await assert.rejects(applyMode(hard,{...io,guard:async()=>{throw Error("platform-hold")}}),/platform-hold/);
await assert.rejects(applyMode(hard,{...io,wait:async()=>{state.thinking=false}}),/mode-unavailable/);
console.log("Teacher mode routing, two independent switches, stable confirmation and no repeated clicks passed");
