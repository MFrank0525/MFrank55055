import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import {EventEmitter} from "node:events";
import {digest} from "../dist/src/autolist/scene-learning.js";
import {day} from "../dist/src/autolist/shop-study-rules.js";
import {eligiblePower,requestPower,graceSeconds} from "./commerce-awake.mjs";
import {checkDue,verifyLocal,trusted} from "./commerce-self-check.mjs";
import {makeSet} from "./commerce-training-rules.mjs";
import {planTraining,partitionHistory} from "./commerce-curriculum.mjs";
import {planPractice,verifyPractice,reviewMistakes} from "./commerce-practice.mjs";
import {due,resumeDue} from "./commerce-scheduler.mjs";
import {resumeFirst,teacherGap} from "./scene-worker.mjs";
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"local-autonomy-"));
try{
 assert.equal(eligiblePower(dir,"darwin",1),false);
 fs.writeFileSync(path.join(dir,"signed-in"),"");
 assert.equal(eligiblePower(dir,"darwin",1),true);
 assert.equal(eligiblePower(dir,"darwin",42),false);
 for(const phase of ["work","gap"]){
   const result=await requestPower(dir,phase,{platform:"darwin",parent:1,start:(cmd,args,opts)=>{
     assert.equal(cmd,"/usr/bin/caffeinate");
     assert.deepEqual(args,phase==="work"?["-s","-w",String(process.pid)]:["-s","-t",String(graceSeconds)]);
     assert.equal(phase==="gap",opts.detached);
     const sub=Object.assign(new EventEmitter(),{pid:12,unref(){}});
     queueMicrotask(()=>sub.emit("spawn"));
     return sub;
   }});
   assert.equal(result,"requested");
 }
 for(const flag of ["pause","allow-sleep"]){
   fs.writeFileSync(path.join(dir,flag),"");
   assert.equal(eligiblePower(dir,"darwin",1),false);
   fs.unlinkSync(path.join(dir,flag));
 }
 // An interrupted batch owns its original inputs. Never start a second one
 // just because an observation arrived while production was active.
 const key=digest("interrupted"),pending={status:"training",key},state={key:digest("previous")};
 const files={"training/pending.json":pending,"training/state.json":state};
 const get=name=>files[name],dueNow=()=>resumeDue(get,500);
 assert.ok(dueNow());
 pending.status="yielded";
 assert.ok(dueNow());
 for(const status of ["failed","reviewing","qualified","quarantined"]){
   pending.status=status;
   assert.equal(dueNow(),false);
 }
 pending.status="yielded";
 pending.key="../bad";
 assert.equal(dueNow(),false);
 pending.key=state.key;
 assert.equal(dueNow(),false);
 pending.key=key;
 files["training/history/"+key+".json"]={key};
 assert.equal(dueNow(),false);
 delete files["training/history/"+key+".json"];
 state.failedKey=key;
 state.retryAt=501;
 assert.equal(dueNow(),false);
 state.failedKey=state.key;
 assert.ok(dueNow());
 const calls=[],jobs=[];
 const service={resumeDue:dueNow,webJobs:()=>jobs,specialistTick:async options=>{
   assert.deepEqual(options,{resumeOnly:true,study:"resume"});
   calls.push("resume");
   return "quarantined";
 }};
 for(const phase of ["waiting","held"]){
   jobs.splice(0,jobs.length,{phase});
   assert.equal(await resumeFirst(dir,service),false);
 }
 jobs.splice(0,jobs.length,{phase:"ready"});
 assert.equal(await resumeFirst(dir,service),true);
 assert.deepEqual(calls,["resume"]);
 assert.equal(JSON.parse(fs.readFileSync(path.join(dir,"service-specialist.json"))).status,"quarantined");
 pending.status="quarantined";
 assert.equal(await resumeFirst(dir,service),false);
 const work={review:async()=>{calls.push("review");return "reviewed"},short:async()=>calls.push("short"),
   defer:async()=>false};
 await teacherGap(dir,work);
 assert.deepEqual(calls,["resume","review"]);
 work.review=async()=>"empty";
 await teacherGap(dir,work);
 work.defer=async()=>true;
 await teacherGap(dir,work);
 assert.deepEqual(calls,["resume","review","short"]);
}finally{fs.rmSync(dir,{recursive:true,force:true})}
const key=digest("checkpoint"),now=Date.now();
const latest={key,adapter:digest("adapter"),base:digest("base"),active:null,final:digest("final"),manifest:digest("receipt"),checked:23};
const proof={...latest,run:key,vaultOnly:true,matched:23,realDecisions:3,retained:{base:latest.base,bytes:5,files:1}};
let cached,restores=0;
const io={read:file=>file.includes("history")?latest:cached,restore:async()=>{restores++;return proof},now:()=>now,
  audit:async()=>({ok:true,trained:2,recomputedDeltas:2,uniqueParameters:2,coldReplayRows:55})};
const signal=new AbortController().signal;
const verified=await verifyLocal(latest,signal,io);
assert.equal(verified.drills,1);
assert.ok(trusted(verified,latest,now));
assert.equal(trusted(verified,latest,now+day),false);
assert.equal(trusted(verified,{...latest,key:"wrong"},now),false);
assert.equal(checkDue(verified,latest,now),false);
const missingHead={...latest,head:digest("trained-readout")};
await assert.rejects(verifyLocal(missingHead,signal,{...io,read:f=>f.includes("history")?missingHead:undefined,
  restore:async()=>proof}),/Backup/);
assert.equal(checkDue({...verified,recovered:5},latest,now),true);
assert.equal(trusted({...verified,automatic:false},latest,now),false);
assert.equal(checkDue(verified,latest,now+day),true);
assert.equal(checkDue({...verified,status:"failed",retryAt:now+1},latest,now),false);
cached=proof;
assert.equal((await verifyLocal(latest,signal,io)).drills,0);
assert.equal(restores,1);
await assert.rejects(verifyLocal(latest,AbortSignal.abort(),io));
await assert.rejects(verifyLocal(latest,signal,{...io,audit:async()=>({ok:true,trained:2,recomputedDeltas:1})}));
cached=undefined;
await assert.rejects(verifyLocal(latest,signal,{...io,restore:async()=>({...proof,matched:1})}));
assert.equal(due({observed:1,status:"unchanged",offline:false},1,null,latest,now,true),true);
assert.equal(due({observed:1,status:"unchanged",offline:true},1,null,latest,now,true),false);
const study={style:"纯色棚拍",layout:"左文右图",cue:"动作呼应",setting:"居家",headline:"样品",subtitle:"示例",points:["合适"],readable:true,scene:"家中"};
const records=Array.from({length:200},(_,i)=>({image:digest("cover"+i),id:String(9000000000000001000n+BigInt(i)),
 name:"日常用品"+i,qualityKey:digest("checked"+i),code:"01",signals:{},study,fresh:false}));
const full=makeSet(records),registry=partitionHistory([]);
const prior=planTraining(full,null,registry);
const data=planTraining(full,prior,registry);
const first=prior.train[0];
const wrong=[...first.y];
wrong[0]=0;
const trainAnswers=[{image:first.image,prediction:wrong}];
assert.throws(()=>reviewMistakes(prior,[{image:prior.holdout[0].image,prediction:wrong}]));
const options={data,prior,full,registry,batches:[prior],previous:{key:prior.key,diagnostics:{trainAnswers}},
  reason:"unchanged",offline:true,reviewing:false};
const revisit=planPractice(options);
assert.equal(revisit.practice.targeted,1);
assert.deepEqual(revisit.train[0].revisit,[0]);
assert.equal(planPractice({...options,batches:[prior,revisit]}),undefined);
assert.equal(planPractice({...options,offline:false}),undefined);
assert.throws(()=>verifyPractice(revisit,prior,[{image:first.image,prediction:first.y}]));
const lesson={source:key,receipt:digest("receipt"),rows:[{...first,teacherFocus:[0]}]};
const enhanced=planPractice({...options,offline:false,lesson});
assert.equal(enhanced.teacher.fields,1);
assert.deepEqual(enhanced.train[0].y,first.y);
assert.deepEqual(enhanced.train[0].teacherFocus,[0]);
assert.throws(()=>planPractice({...options,lesson:{...lesson,rows:[{...prior.holdout[0],teacherFocus:[0]}]}}));
const sparse={...prior,train:prior.train.slice(37)};
const added=planPractice({...options,batches:[sparse],prior:sparse,previous:{key:prior.key}});
assert.equal(added.practice.unseen,37);
console.log("Autonomous practice, recovery tests, pauses and teacher isolation passed");
