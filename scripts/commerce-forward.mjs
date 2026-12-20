import fs from "node:fs";
import path from "node:path";
import {digest,library} from "../dist/src/autolist/scene-learning.js";
import {day} from "../dist/src/autolist/shop-study-rules.js";
import {load,save,active,background,busy,root} from "./shop-study-collect.mjs";
import {historyBatches,dataset,runPython,store} from "./commerce-training.mjs";
import {trusted} from "./commerce-self-check.mjs";
import {course,receiptPath,verifyReceipt} from "./commerce-teacher.mjs";
import {partitionHistory} from "./commerce-curriculum.mjs";
import {currentUse} from "./commerce-deployment.mjs";
import {liveUse,proofPath} from "./commerce-clearance.mjs";
import {screened,startTrial,assess,productText,selectFresh,independent,identities,certificate} from "./commerce-forward-rules.mjs";

const hash=x=>digest(JSON.stringify(x));
const prefix="training/forward/";
const pending=prefix+"pending.json",clearance="training/clearance.json",enabled="training/enabled.json";
const decision=key=>prefix+"decisions/"+key+".json";
const valid=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
function closeTrial(io,trial,reason,proof){
  const info={key:trial.key,reason,at:io.now(),proof};
  io.write(decision(trial.key),info);
  io.write(pending,{});
  io.write(prefix+"latest.json",info);
}
function withdraw(io,use,reason,proof){
  io.write(enabled,{enabled:false});
  io.write(clearance,{});
  io.write(prefix+"monitor.json",{key:use.key,reason,at:io.now(),proof});
}
function currentCohort(){
  const full=dataset();
  const snapshots=load("training/examples.json")??[];
  const dates=new Map(snapshots.map(r=>[r.code+"/"+r.id+"/"+r.image,r.at]));
  const rows=full.holdout.map(r=>({...r,at:dates.get(r.code+"/"+r.id+"/"+r.image)}));
  const prior=historyBatches();
  return {rows,registry:partitionHistory(prior),seen:[...snapshots,...prior.flatMap(b=>[...b.train,...b.holdout])]};
}
const local={
  read:load,write:save,now:Date.now,live:liveUse,cohort:currentCohort,
  enroll(key,teacher,seen,parent){
    const {run,data,exam}=course(key);
    verifyReceipt(exam,teacher);
    if(run.parent!==(parent?.key??null))return;
    return startTrial(run,teacher,data,seen,Date.now(),parent);
  },
  async infer(mode,key,signal,products){
    if(!valid(key))throw Error("Invalid candidate");
    return JSON.parse(await runPython(mode,path.join(store,"runs",key),signal,products));
  }
};

// Freeze both the candidate and the first adequate subsequent batch. Interrupted evaluations
// reuse that exact batch. Labels and channel data are never arguments to the inference worker.
export async function examineTrial(trial,cohort,signal,io=local){
  const file=prefix+"locked/"+hash(trial)+".json";
  const frozen=io.read(file);
  const rows=frozen?.rows??selectFresh(trial,cohort.rows,cohort.registry,io.now());
  const size=independent(rows);
  if(!size.ready)return {size};
  if(!frozen)io.write(file,{at:io.now(),rows});
  if(rows.some(r=>cohort.registry.conflicts("holdout",r)))throw Error("Prior training overlap");
  const products=rows.map(r=>productText(r,trial));
  signal.throwIfAborted();
  const result=await io.infer("compare",trial.key,signal,products);
  if(trial.parent){
    signal.throwIfAborted();
    result.reference=await io.infer("predict",trial.parent.key,signal,products);
  }
  signal.throwIfAborted();
  const proof={trial,rows,result,at:io.now()};
  const verdict=assess(trial,rows,result);
  const use=certificate(proof,io.read(receiptPath(trial.key)));
  const id=hash(proof);
  io.write(proofPath(id),proof);
  io.write(prefix+"scores/"+id+".json",verdict);
  return {size,use,id};
}

export async function progress(signal,io=local){
  const state=io.read("training/state.json");
  const current=io.read(clearance);
  if(current?.key&&!currentUse(current,io.now()))withdraw(io,current,"expired");
  let live=io.live();
  if(live&&state.parent===live.key&&state.deployment?.reason==="regression"){
    withdraw(io,live,"regression");
    live=undefined;
  }
  let cached;
  const samples=()=>cached??=io.cohort();
  // Confirmed versions have a separate rolling window. A candidate never displaces an incumbent
  // until it also beats the incumbent on previously unseen, time-separated examples.
  if(live){
    const prior=io.read(proofPath(live.proof));
    const watch={...prior.trial,at:live.at,parent:null,allowed:live.allowed,
      seen:[...new Set([...prior.trial.seen,...identities(prior.rows)])].sort()};
    const result=await examineTrial(watch,samples(),signal,io);
    if(result.id){
      if(!result.use){
        withdraw(io,live,"regression",result.id);
        live=undefined;
      }else{
        io.write(clearance,result.use);
        live=result.use;
        io.write(prefix+"monitor.json",{key:live.key,reason:"rechecked",proof:live.proof,at:live.at});
      }
    }else io.write(prefix+"monitor.json",{key:live.key,reason:"monitoring",size:result.size,at:live.at});
  }
  let trial=io.read(pending);
  if(trial?.key){
    if(trial.key===live?.key){closeTrial(io,trial,"passed",live.proof);return "passed"}
    const enrolled=io.read("training/history/"+trial.key+".json");
    if(trial.readout||enrolled?.readout||enrolled?.checks?.control){
      const eligible=screened(enrolled,io.read(receiptPath(trial.key)));
      if(trial.allowed.some(k=>!eligible.includes(k))){
        closeTrial(io,trial,"insufficient-contrast");
        return "insufficient-contrast";
      }
    }
    if(!currentUse(trial,io.now())||(trial.parent?.key??null)!==(live?.key??null)){
      closeTrial(io,trial,"expired");
      return "expired";
    }
  }else{
    const newest=io.read("training/latest-teacher.json");
    if(!newest||!valid(newest.key)||io.read(decision(newest.key)))return "idle";
    const teacher=io.read(receiptPath(newest.key));
    if(!teacher||hash(teacher)!==newest.receipt)throw Error("Unverified answer");
    const run=io.read("training/history/"+newest.key+".json");
    if(run?.checks.qualified)trial=io.enroll(newest.key,teacher,samples().seen,live);
    if(!trial?.key){
      const status=run?.checks.qualified?"not-supported":"failed-screen";
      closeTrial(io,newest,status);
      return status;
    }
    io.write(pending,trial);
  }
  const result=await examineTrial(trial,samples(),signal,io);
  if(!result.id){
    io.write(prefix+"latest.json",{key:trial.key,reason:"waiting",size:result.size,at:trial.at});
    return "waiting";
  }
  signal.throwIfAborted();
  if(result.use)io.write(clearance,result.use);
  const reason=result.use?"passed":"rejected";
  closeTrial(io,trial,reason,result.id);
  return reason;
}

export async function forwardTick(){
  const state=load("training/state.json");
  if(!trusted(load("training/self-check.json"),state))return "unverified";
  if(active()||busy()||[root,library].some(dir=>fs.existsSync(path.join(dir,"pause-training"))))return "busy";
  return background(signal=>progress(signal),5400000);
}
