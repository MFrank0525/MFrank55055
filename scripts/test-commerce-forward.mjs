import assert from "node:assert/strict";
import {digest} from "../dist/src/autolist/scene-learning.js";
import {day} from "../dist/src/autolist/shop-study-rules.js";
import {modelPolicy} from "../dist/src/autolist/shop-study-benefit.js";
import {partitionHistory} from "./commerce-curriculum.mjs";
import {startTrial,selectFresh,assess,certificate,independent,screened} from "./commerce-forward-rules.mjs";
const key=digest("model"),adapter=digest("adapter"),at=100*day;
const run={key,adapter,finished:at-100,checks:{qualified:true,allowed:["style","setting"]},status:"qualified",active:key};
const teacher={at:at-50,result:{key,adapter,supported:["style"]}};
const rows=Array.from({length:37},(_,i)=>({
  image:digest("image"+i),product:"商品"+i,id:String(9000000000000000000n+BigInt(i)),code:"0"+(1+i%4),
  organic:true,search:true,channel:"natural-search",weight:1.8,at:at+i+1,qualityKey:digest("evidence"+i),
  group:digest("group"+(i%12)),y:[(Math.floor(i/12)+i)%2,1,1,2,1,2,3]
}));
const reference={key,train:rows.slice(0,1),holdout:[]};
const trial=startTrial(run,teacher,reference,rows.slice(0,1),at);
assert.equal(trial.policy,modelPolicy);
assert.deepEqual(trial.allowed,["style"]);
assert.deepEqual(screened({...run,status:"quarantined"},teacher),[]);
assert.deepEqual(screened({...run,checks:{qualified:false}},teacher),[]);
assert.deepEqual(screened({...run,correction:{per:{0:{count:3,correct:2}}}},teacher),[]);
assert.deepEqual(screened(run,null),[]);
assert.deepEqual(screened({...run,priorCorrections:{per:{0:{count:1,correct:0}}}},teacher),[]);
assert.deepEqual(screened(run,{...teacher,result:{...teacher.result,adapter:"other"}}),[]);
assert.equal(startTrial(run,teacher,reference,[],at+15*day),undefined);
const registry=partitionHistory([]);
assert.equal(selectFresh(trial,[rows[0],{...rows[1],at},rows[1],{...rows[1],id:"1"}],registry,at+10).length,1);
for(const k of ["id","product","image"]){
  const probe={...rows[1],[k]:rows[0][k]};
  assert.deepEqual(selectFresh(trial,[probe],registry,at+10),[]);
}
assert.deepEqual(selectFresh(trial,[rows[1]],partitionHistory([{train:[rows[1]],holdout:[]}]),at+10),[]);
const subset=selectFresh(trial,rows,registry,at+100);
assert.equal(subset.length,36);
assert.ok(independent(subset).ready);
assert.equal(independent(subset.slice(0,18)).ready,false);
assert.equal(independent(subset.map(x=>({...x,organic:false}))).ready,false);
assert.equal(independent(subset.map(x=>({...x,code:"01"}))).ready,false);
const guesses=subset.map(x=>x.y);
const baseline=guesses.map(x=>[1-x[0],...x.slice(1)]);
const result={adapter,decisions:guesses,baseline};
const evaluation=assess(trial,subset,result);
assert.deepEqual(evaluation.allowed,["style"]);
const current="product-readout-v3";
const tested={...run,readout:current,checks:{...run.checks,control:{per:{style:0.5}},after:{per:{style:0.75}}}};
const graded={...teacher,result:{...teacher.result,scores:{style:{consistent:true,losses:0,wins:2}}}};
assert.deepEqual(screened({...run,readout:current},graded),[]);
assert.deepEqual(screened(tested,teacher),[]);
for(const missing of [{control:{}},{after:{}},{after:tested.checks.control},{control:{per:{style:null}}}])
  assert.deepEqual(screened({...tested,checks:{...tested.checks,...missing}},graded),[]);
const v3=startTrial(tested,graded,{...reference,readout:current},rows.slice(0,1),at);
assert.equal(v3.readout,current);
assert.throws(()=>assess(v3,subset,result));
assert.deepEqual(assess(v3,subset,{...result,control:baseline}).allowed,["style"]);
assert.deepEqual(assess(v3,subset,{...result,control:guesses}).allowed,[]);
const shared="相同商品名称".repeat(5);
const reserved={...v3,seen:(await import("./commerce-forward-rules.mjs")).identities([{...rows[0],product:shared+"规格甲"}])};
assert.deepEqual(selectFresh(reserved,[{...rows[1],product:shared+"规格乙"}],registry,at+10),[]);
assert.equal(assess(trial,subset,{...result,baseline:guesses}).allowed.length,0);
assert.equal(assess(trial,subset,{...result,decisions:baseline}).allowed.length,0);
assert.equal(assess(trial,subset,{...result,decisions:guesses.map(()=>guesses[0])}).allowed.length,0);
const challenger={...trial,parent:{key:digest("prior"),adapter:digest("prior-weight")}};
assert.throws(()=>assess(challenger,subset,result));
assert.equal(assess(challenger,subset,{...result,reference:{adapter:challenger.parent.adapter,decisions:guesses}}).allowed.length,0);
assert.throws(()=>assess(trial,subset,{...result,adapter:"wrong"}));
assert.throws(()=>assess(trial,subset,{...result,decisions:[]}));
assert.throws(()=>assess(trial,subset.slice(0,12),result));
assert.throws(()=>assess(trial,[...subset,subset[0]],result));
const receipt={trial,rows:subset,result,at:at+150};
const valid=certificate(receipt,teacher);
assert.deepEqual(valid.allowed,["style"]);
assert.equal(valid.at,at+150);
assert.equal(valid.teacher,digest(JSON.stringify(teacher)));
assert.equal(certificate({...receipt,result:{...result,baseline:guesses}},teacher),undefined);
assert.throws(()=>certificate({...receipt,at:at+15*day},teacher));
assert.throws(()=>certificate(receipt,{...teacher,at:at+1}));
assert.throws(()=>certificate({...receipt,rows:subset.map(r=>({...r,at:at-1}))},teacher));
console.log("Independent forward cohorts, frozen challengers, regression and teacher gate passed");
const {progress,examineTrial,inferTrial}=await import("./commerce-forward.mjs");
// Exercise the actual path to the python runner without loading a model in CI.
for(const mode of ["compare","predict"]){
  const stop=AbortSignal.abort();
  await assert.rejects(inferTrial(mode,key,stop,["商品"]),e=>e===stop.reason);
  await assert.rejects(inferTrial(mode,"../bad",stop,["商品"]),/Invalid candidate/);
}
await assert.rejects(inferTrial("train",key,AbortSignal.abort(),["商品"]),/Invalid candidate/);
const longRows=subset.map((r,i)=>({...r,product:r.product+shared+"剂量30mL*3支"}));
const freshReceipt={trial:v3,rows:longRows,result:{...result,control:baseline},at:at+150};
assert.deepEqual(certificate(freshReceipt,graded).byName,{short:[],long:["style"]});
assert.deepEqual(certificate({...freshReceipt,rows:subset},graded).byName,{short:["style"],long:[]});
const splitRows=[...subset.slice(0,18),...longRows.slice(18)];
assert.equal(certificate({...freshReceipt,rows:splitRows},graded),undefined);
const mixed=assess(v3,splitRows,freshReceipt.result);
assert.deepEqual(mixed.allowed,[]);
assert.equal(mixed.checks.style.accepted,false);
for(const task of [trial,v3]){
 const expect=task===v3?longRows.map(r=>r.product):longRows.map(r=>r.product.slice(0,16));
 await examineTrial(task,{rows:longRows,registry},new AbortController().signal,{
   read:file=>file.startsWith("training/teacher/")?(task===v3?graded:teacher):undefined,write:()=>{},now:()=>at+500,
   infer:async(mode,who,signal,products)=>{
     assert.deepEqual(products,expect);
     return task===v3?{...result,control:baseline}:result;
   }
 });
}
const {authorized,liveUse}=await import("./commerce-clearance.mjs");
const {receiptPath}=await import("./commerce-teacher.mjs");
const signal=new AbortController().signal;
const store=new Map();
const put=(k,v)=>store.set(k,structuredClone(v));
const read=k=>store.get(k);
const ref="training/clearance.json";
let clock=at,seen=[],inferences=0,failed=false,failOnce=false;
put("training/state.json",tested);
put("training/history/"+key+".json",tested);
put("training/latest-teacher.json",{key,receipt:digest(JSON.stringify(graded))});
put(receiptPath(key),graded);
const conditions={read,write:put,now:()=>clock,live:()=>read(ref)?.key?read(ref):undefined,
 cohort:()=>({rows:seen,registry,seen:rows.slice(0,1)}),enroll:()=>v3,
 infer:async(mode,who,sig,items)=>{
   assert.equal(mode,"compare");
   assert.equal(who,key);
   assert.ok(items.every(x=>typeof x==="string"));
   inferences++;
   if(failOnce){failOnce=false;throw Error("preempted")}
   assert.equal(items.length,36);
   if(!failed)assert.deepEqual(items,subset.map(x=>x.product));
   return {...result,decisions:failed?baseline:guesses,control:baseline};
 }};
assert.equal(await progress(signal,conditions),"waiting");
assert.equal(read(ref),undefined);
assert.equal(inferences,0);
clock+=500;
seen=subset.slice(0,11);
assert.equal(await progress(signal,conditions),"waiting");
assert.equal(inferences,0);
seen=subset;
failOnce=true;
await assert.rejects(progress(signal,conditions),/preempted/);
assert.equal(read(ref),undefined);
seen=[];
assert.equal(await progress(signal,conditions),"passed");
const first=read(ref);
assert.equal(first.key,key);
assert.equal(first.at,clock);
assert.equal(inferences,2);
const enabled={...first,enabled:true,approvedAt:first.at,clearance:digest(JSON.stringify(first))};
assert.equal(authorized(enabled,first),true);
assert.equal(authorized({...enabled,allowed:["setting"]},first),false);
const damaged=new Map(store);
damaged.delete("training/forward/proofs/"+first.proof+".json");
assert.throws(()=>liveUse(clock,k=>damaged.get(k)),/Missing independent evidence/);
assert.equal(liveUse(clock+15*day,read),undefined);
seen=subset;
assert.equal(await progress(signal,conditions),"idle");
assert.equal(inferences,2);
failed=true;
seen=subset.map((r,i)=>({...r,image:digest("new"+i),product:"后续商品"+i,id:(BigInt(r.id)+100n).toString(),at:clock+1}));
clock+=200;
assert.equal(await progress(signal,conditions),"idle");
assert.equal(read(ref).key,undefined);
assert.equal(read("training/enabled.json").enabled,false);
assert.equal(read("training/forward/monitor.json").reason,"regression");
assert.equal(inferences,3);
assert.equal(await progress(signal,conditions),"idle");
assert.equal(inferences,3);
put(ref,first);
clock=first.at+15*day;
await progress(signal,conditions);
assert.equal(read("training/forward/monitor.json").reason,"expired");
assert.equal(read(ref).key,undefined);
console.log("Frozen retry, certificate scope, continuous monitoring, fallback and expiry passed");
// This challenger demonstrably wins on short names. That alone must not
// replace a parent authorized for both long and short names.
for(const broad of [true,false]){
  const live={...first,key:digest("incumbent"),adapter:digest("incumbent-adapter"),at:at-1,
    allowed:["style"],byName:{short:["style"],long:broad?["style"]:[]}};
  const candidate=startTrial(tested,graded,{...reference,readout:current},[],at,live);
  const records=new Map([[ref,live],["training/forward/pending.json",candidate],
    ["training/state.json",tested],["training/history/"+key+".json",tested],[receiptPath(key),graded],
    ["training/forward/proofs/"+live.proof+".json",{trial:{...v3,key:live.key,adapter:live.adapter},rows:subset}]]);
  const outcome=await progress(signal,{read:k=>records.get(k),write:(k,v)=>records.set(k,v),now:()=>at+1000,
    live:()=>live,cohort:()=>({rows:subset,registry,seen:[]}),
    infer:async mode=>mode==="compare"?{...result,control:baseline}:{adapter:live.adapter,decisions:baseline}});
  assert.equal(outcome,broad?"rejected":"passed");
  assert.equal(records.get(ref).key,broad?live.key:key);
  assert.equal(!!records.get("training/forward/latest.json").narrower,broad);
}
await import("./test-commerce-forward-sampling.mjs");
