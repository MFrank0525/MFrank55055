import fs from "node:fs";
import path from "node:path";
import {digest,library} from "../dist/src/autolist/scene-learning.js";
import {load,save,active,background,busy,root} from "./shop-study-collect.mjs";
import {historyBatches,dataset,runPython,store} from "./commerce-training.mjs";
import {productionOrigin} from "./commerce-lineage.mjs";
import {fullReadout} from "./commerce-training-rules.mjs";
import {trusted} from "./commerce-self-check.mjs";
import {retainedCourse as course,receiptPath,verifyReceipt} from "./commerce-teacher.mjs";
import {partitionHistory} from "./commerce-curriculum.mjs";
import {currentUse} from "./commerce-deployment.mjs";
import {liveUse,proofPath} from "./commerce-clearance.mjs";
import {screened,startTrial,assess,productText,identities,certificate,retainsScope} from "./commerce-forward-rules.mjs";
import {bindObservations,sampleWindow,seenCatalog} from "./commerce-forward-sampling.mjs";
import {refreshQueue,queueFile} from "./commerce-forward-queue.mjs";

const hash=x=>digest(JSON.stringify(x));
const prefix="training/forward/";
const pending=prefix+"pending.json",clearance="training/clearance.json",enabled="training/enabled.json";
const decision=key=>prefix+"decisions/"+key+".json";
const valid=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
function closeTrial(io,trial,reason,proof,narrower=false){
  const last=io.read(prefix+"latest.json");
  const info={key:trial.key,reason,at:io.now(),proof,...(narrower?{narrower:true}:{}),
    ...(last?.key===trial.key&&last.size?{frozenAt:trial.at,lastSize:last.size}:{})};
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
  const prior=historyBatches();
  return {...bindObservations(full,snapshots,load),registry:partitionHistory(prior),
    seen:[...snapshots,...prior.flatMap(b=>[...b.train,...b.holdout])]};
}
const local={
  read:load,write:save,now:Date.now,live:liveUse,cohort:currentCohort,
  catalogSeen:at=>seenCatalog(root,at,load,save),
  receipts(){
    const dir=path.join(root,"training/teacher");
    if(!fs.existsSync(dir))return [];
    return fs.readdirSync(dir).filter(f=>/^[a-f0-9]{64}\.json$/.test(f)).map(f=>({key:f.slice(0,-5)}));
  },
  enroll(key,teacher,seen,parent){
    const {run,data,exam}=course(key);
    verifyReceipt(exam,teacher);
    if(productionOrigin(run)!==(parent?.key??null))return;
    return startTrial(run,teacher,data,seen,Date.now(),parent);
  },
  infer:inferTrial
};
export async function inferTrial(mode,key,signal,products){
  if(!valid(key)||!["compare","predict"].includes(mode))throw Error("Invalid candidate");
  return JSON.parse(await runPython(mode,path.join(store,"runs",key),signal,products));
}

// Freeze both the candidate and the first adequate subsequent batch. Interrupted evaluations
// reuse that exact batch. Labels and channel data are never arguments to the inference worker.
export async function examineTrial(trial,cohort,signal,io=local){
  const file=prefix+"locked/"+hash(trial)+".json";
  const frozen=io.read(file);
  if(io.catalogSeen){
    trial={...trial,seen:[...new Set([...trial.seen,...io.catalogSeen(trial.at)])].sort()};
    if(frozen?.boundary&&hash(trial.seen)!==frozen.boundary)throw Error("Changed catalog boundary");
  }
  const {rows,size}=sampleWindow(trial,cohort,io.now(),frozen);
  if(!size.ready)return {size};
  if(!frozen)io.write(file,{at:io.now(),rows,boundary:hash(trial.seen)});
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
  if(live&&productionOrigin(state)===live.key&&state.deployment?.reason==="regression"){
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
  let trial=io.read(pending),closed;
  if(trial?.key){
    const enrolled=io.read("training/history/"+trial.key+".json");
    if(trial.key===live?.key)closed="passed";
    else{
      const evidence=io.read(receiptPath(trial.key)),eligible=screened(enrolled,evidence);
      if(trial.readout!==fullReadout||enrolled?.readout!==fullReadout||!evidence||hash(evidence)!==trial.teacher||
          trial.adapter!==enrolled.adapter||trial.allowed.some(k=>!eligible.includes(k)))closed="insufficient-contrast";
    }
    if(!closed&&(!currentUse(trial,io.now())||(trial.parent?.key??null)!==(live?.key??null)))closed="expired";
    if(closed){
      closeTrial(io,trial,closed,closed==="passed"?live.proof:undefined);
      trial=null;
    }
  }
  const queue=refreshQueue(io,trial,live);
  while(!trial?.key&&queue.items.length){
    const next=queue.items.shift();
    const teacher=io.read(receiptPath(next.key));
    if(!teacher||hash(teacher)!==next.receipt)throw Error("Unverified answer");
    // Bind the seen set only when this candidate actually gets its turn.
    trial=io.enroll(next.key,teacher,samples().seen,live);
    if(!trial?.key||trial.readout!==fullReadout){
      closeTrial(io,next,"not-supported");closed="not-supported";trial=null;continue;
    }
    io.write(pending,trial);
  }
  io.write(queueFile,{items:queue.items});
  if(!trial?.key){
    if(!closed&&queue.last)io.write(prefix+"latest.json",queue.last);
    return closed??queue.last?.reason??"idle";
  }
  const result=await examineTrial(trial,samples(),signal,io);
  if(!result.id){
    io.write(prefix+"latest.json",{key:trial.key,reason:"waiting",size:result.size,at:trial.at});
    return "waiting";
  }
  signal.throwIfAborted();
  // Only replacements must preserve scope. The monitor above must still
  // remove an incumbent's own regressions as soon as they are measured.
  const narrower=!!result.use&&!retainsScope(live,result.use);
  if(result.use&&!narrower)io.write(clearance,result.use);
  const reason=result.use&&!narrower?"passed":"rejected";
  closeTrial(io,trial,reason,result.id,narrower);
  return reason;
}

export async function forwardTick(){
  const state=load("training/state.json");
  if(!trusted(load("training/self-check.json"),state))return "unverified";
  if(active()||busy()||[root,library].some(dir=>fs.existsSync(path.join(dir,"pause-training"))))return "busy";
  return background(signal=>progress(signal),5400000);
}
