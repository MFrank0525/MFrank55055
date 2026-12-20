import assert from "node:assert/strict";
import {digest} from "../dist/src/autolist/scene-learning.js";
import {day} from "../dist/src/autolist/shop-study-rules.js";
import {fullReadout} from "./commerce-training-rules.mjs";
import {partitionHistory} from "./commerce-curriculum.mjs";
import {startTrial,independent,selectFresh,identities,certificate} from "./commerce-forward-rules.mjs";
import {progress,examineTrial} from "./commerce-forward.mjs";

const at=100*day,now=at+1000,registry=partitionHistory([]);
const key=digest("sampling"),adapter=digest("adapter");
const run={key,adapter,active:key,readout:fullReadout,status:"qualified",finished:at-100,
  checks:{qualified:true,allowed:["layout"],control:{per:{layout:0.4}},after:{per:{layout:0.7}}}};
const teacher={at:at-50,result:{key,adapter,supported:["layout"],scores:{layout:{consistent:true,wins:2,losses:0}}}};
const sample=(i,long=false)=>({
  product:"编号"+i+(long?"具有完整规格和用途说明的超长商品名称":""),
  image:digest("image"+i),id:String(8100000000000000000n+BigInt(i)),group:digest("group"+(i%12)),code:"0"+(i%3+1),
  at:at+i+1,visionAt:at+i+1,qualityKey:digest("proof"+i),weight:1.8,organic:true,search:true,y:[i%2,i%2,1,2,1,0,1]});
const data={key,readout:fullReadout,train:[sample(500)],holdout:[]};
const trial=startTrial(run,teacher,data,[],at);
const rows=Array.from({length:36},(_,i)=>sample(i,i>=18));
const signal=new AbortController().signal;
const io={now:()=>now,read:()=>undefined,write:()=>assert.fail("too early to lock"),infer:()=>assert.fail("too early to grade")};

// A mixed set may pass the global minimum while neither producer name band
// can qualify. Do not burn the only forward test on a guaranteed rejection.
assert.ok(independent(rows).ready);
const split=await examineTrial(trial,{registry,rows},signal,io);
assert.equal(split.size.ready,false);
assert.equal(split.size.byName.short.rows,18);
assert.equal(split.size.byName.long.rows,18);
assert.equal(split.size.byName.short.deficit.rows,6);
// Both clocks must be new. Reading a known image again, changing a title or
// refreshing a listing is not a new observation.
assert.deepEqual(selectFresh(trial,[{...rows[0],visionAt:at},{...rows[1],at},{...rows[2],visionAt:now+1}],registry,now),[]);
const old={...trial,seen:identities([rows[0]])};
assert.deepEqual(selectFresh(old,[{...rows[1],image:rows[0].image},{...rows[2],id:rows[0].id}],registry,now),[]);
// The listing was already in yesterday's catalog but OCR had not started
// when the trial froze. Neither a refresh nor a new listing ID frees its title.
const refresh=await examineTrial(trial,{registry,rows:rows.slice(0,3)},signal,{...io,
  catalogSeen:()=>identities([{...rows[0],product:rows[1].product,image:digest("previous")}])});
assert.equal(refresh.size.rows,1);
assert.equal(refresh.size.flow.known,2);
const many=Array.from({length:210},(_,i)=>({...sample(i,i<180),organic:i>=180,search:i>=180,weight:i>=180?1.5:1}));
const bounded=selectFresh(trial,many,registry,now);
assert.equal(bounded.length,128);
assert.ok(independent(bounded.filter(r=>r.product.length<=16)).ready);
assert.deepEqual(bounded,selectFresh(trial,many.slice().reverse(),registry,now));

const {forwardLines,bindObservations}=await import("./commerce-forward-sampling.mjs");
const input=rows.slice(0,4);
const original=bindObservations({train:[],holdout:input},input,f=>{
  const image=f.slice("vision/".length,-5);
  if(image===input[0].image)return;
  return {image,at:image===input[1].image?at-5:at+10};
});
assert.deepEqual(selectFresh(trial,original.rows,registry,now).map(r=>r.image),input.slice(2).map(r=>r.image));
// Historical day rollover must not turn an already-known image into a valid proof.
const bad=rows.map((row,i)=>({...row,visionAt:i===0?at-1:row.visionAt}));
assert.throws(()=>certificate({trial,rows:bad,at:now,result:{adapter}},teacher),/contaminated/);
const fail=await examineTrial(trial,{registry,rows:[{...rows[0],at},{...rows[1],visionAt:at},rows[2],rows[2]]},signal,io);
assert.equal(fail.size.flow.oldCatalog,1);
assert.equal(fail.size.flow.oldImage,1);
assert.equal(fail.size.flow.duplicate,1);
assert.equal(fail.size.rows,1);
const lines=forwardLines({reason:"waiting",at,size:fail.size}).join("");
assert.match(lines,/短名称/);
assert.match(lines,/自然/);
assert.ok(!lines.includes(rows[2].product));

// The newest pointer may advance several times while another trial waits.
// Persist all eligible receipts in stable order, do not backdate the next trial.
const files=new Map(),get=k=>files.get(k),write=(k,v)=>files.set(k,structuredClone(v));
const base="training/forward/",pending=base+"pending.json",queue=base+"queue.json";
let clock=now,available=[];
const record=(name,finished)=>{
  const id=digest(name),r={...run,key:id,active:id,finished},t={...teacher,at:finished+5,result:{...teacher.result,key:id}};
  const note={key:id,at:t.at,receipt:digest(JSON.stringify(t))};
  write("training/history/"+id+".json",r);
  write("training/teacher/"+id+".json",t);
  write("training/latest-teacher.json",note);
  available.push(note);
  return id;
};
const first=record("first",at-100);
const work={...io,now:()=>clock,read:get,write,live:()=>undefined,receipts:()=>available,
  cohort:()=>({registry,rows:[],seen:[sample(12)]}),
  enroll:(id,t,seen)=>startTrial(get("training/history/"+id+".json"),t,{...data,key:id},seen,clock)};
assert.equal(await progress(signal,work),"waiting");
assert.equal(get(pending).key,first);
clock+=day;
const legacy=record("legacy",clock-101);
write("training/history/"+legacy+".json",{...get("training/history/"+legacy+".json"),readout:"product-readout-v2"});
const stale=record("stale",at+100);
const equal=[record("next",clock-100),record("last",clock-100)].sort();
await progress(signal,work);
assert.deepEqual(get(queue).items.map(x=>x.key),[stale,...equal]);
assert.equal(get(base+"decisions/"+legacy+".json").reason,"insufficient-contrast");
available=[];
clock=now+14*day+1;
assert.equal(await progress(signal,work),"waiting");
assert.equal(get(base+"decisions/"+first+".json").reason,"expired");
assert.equal(get(base+"decisions/"+stale+".json").reason,"expired");
assert.equal(get(pending).key,equal[0]);
assert.equal(get(pending).at,clock);
assert.ok(get(pending).seen.includes(identities([sample(12)])[0]));
assert.deepEqual(get(queue).items.map(x=>x.key),[equal[1]]);
// A challenger must retain every approved field in every previously
// authorized name band. An incumbent's own regression test remains separate.
const {retainsScope}=await import("./commerce-forward-rules.mjs");
const incumbent={allowed:["style","layout"],byName:{short:["style"],long:["layout"]}};
assert.ok(retainsScope(incumbent,incumbent));
assert.ok(retainsScope(null,incumbent));
assert.equal(retainsScope(incumbent,{allowed:["style"],byName:{short:["style"],long:[]}}),false);
assert.equal(retainsScope(incumbent,{...incumbent,byName:{long:["layout","style"],short:[]}}),false);
assert.equal(retainsScope({allowed:["style"]},incumbent),false);
assert.ok(retainsScope(incumbent,{...incumbent,byName:{short:["style","layout"],long:["layout"]}}));
console.log("Forward clock isolation, eligible name bands, channel coverage and pending candidate order passed");
