// The existing launchd worker verifies each new checkpoint without Codex or an online teacher.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {chinaDay,day} from "../dist/src/autolist/shop-study-rules.js";
import {library} from "../dist/src/autolist/scene-learning.js";
import {active,background,busy,load,save,root} from "./shop-study-collect.mjs";
import {ensureWeights} from "./shop-study-backup.mjs";
import {currentUse} from "./commerce-deployment.mjs";

const run=promisify(execFile);
const statusFile="training/self-check.json";
export function isBound(proof,s){
  return !!s?.key&&proof?.run===s.key&&proof.vaultOnly===true&&proof.base===s.base&&
    proof.adapter===s.adapter&&proof.head===s.head&&proof.final===s.final&&proof.manifest===s.manifest&&
    proof.matched===s.checked&&proof.matched>0&&proof.realDecisions===3&&
    proof.retained?.base===s.base&&proof.retained.files>0&&proof.retained.bytes>0;
}
export function checkDue(last,state,now=Date.now()){
  if(!state?.key)return false;
  if(last?.key!==state.key||last.active!==state.active||last.at>now)return true;
  if(last.status==="failed")return !(last.retryAt>now);
  return !trusted(last,state,now)||chinaDay(last.at)!==chinaDay(now);
}
export function trusted(last,state,now=Date.now()){
  return !!state?.key&&last?.status==="passed"&&last.automatic===true&&last.key===state.key&&last.active===state.active&&
    Number.isSafeInteger(last.at)&&last.at<=now&&now-last.at<day&&last.trained===last.recomputed&&
    last.trained>0&&last.recovered===state.checked&&state.checked>0;
}
export async function verifyLocal(state,signal,io){
  const keys=new Set([state.key]);
  const use=io.read("training/clearance.json");
  if(currentUse(use,io.now()))keys.add(use.key);
  let recovered=0,drills=0;
  for(const key of keys){
    signal.throwIfAborted();
    if(!/^[0-9a-f]{64}$/.test(key))throw Error("Invalid checkpoint identity");
    const snapshot=io.read("training/history/"+key+".json");
    if(snapshot?.key!==key||key===state.key&&(snapshot.adapter!==state.adapter||snapshot.head!==state.head||snapshot.final!==state.final||
        snapshot.manifest!==state.manifest||snapshot.checked!==state.checked))throw Error("History mismatch");
    let proof=io.read("training/restore/"+key+".json");
    if(!isBound(proof,snapshot)){
      proof=await io.restore(signal,key);
      drills++;
    }
    signal.throwIfAborted();
    if(!isBound(proof,snapshot))throw Error("Backup could not reproduce the checkpoint");
    if(key===state.key)recovered=proof.matched;
  }
  const result=await io.audit(signal);
  signal.throwIfAborted();
  if(!result.ok||!(result.trained>0)||result.trained!==result.recomputedDeltas||
     result.uniqueParameters!==result.trained||result.coldReplayRows<recovered)
    throw Error("Independent verification failed");
  return {status:"passed",key:state.key,active:state.active,at:io.now(),recovered,drills,
    trained:result.trained,recomputed:result.recomputedDeltas,observations:result.measuredObservations,
    checkedRows:result.coldReplayRows,automatic:true};
}
const local={
  now:Date.now,read:load,
  async restore(signal,key){
    const {restoreTest,foreignDigest}=await import("./commerce-transfer.mjs");
    const registry=path.join(os.homedir(),".ollama/models/manifests/registry.ollama.ai/library");
    return restoreTest(signal,key,foreignDigest(registry));
  },
  async audit(signal){
    const {stdout}=await run(process.execPath,["scripts/audit-commerce-learning.mjs"],{signal,timeout:300000});
    return JSON.parse(stdout);
  }
};
export async function selfCheck(){
  const state=load("training/state.json"),prior=load(statusFile);
  if(!state?.key)return "collecting";
  if(!checkDue(prior,state))return prior.status;
  if(active()||busy()||[root,library].some(dir=>fs.existsSync(path.join(dir,"pause-training"))))return "busy";
  return background(async signal=>{
    const current=load("training/enabled.json");
    try{
      const {liveUse,authorized}=await import("./commerce-clearance.mjs");
      if(current?.enabled&&!authorized(current,liveUse()))save("training/enabled.json",{enabled:false});
      const repaired=ensureWeights(signal);
      const record=await verifyLocal(state,signal,local);
      const next=load("training/state.json");
      if(!trusted(record,next))throw Error("Training version changed");
      record.repaired=repaired;
      save("training/self-checks/"+record.at+"-"+state.key+".json",record);
      save(statusFile,record);
      return record.status;
    }catch(error){
      if(signal.aborted||busy())return "yielded";
      save("training/enabled.json",{enabled:false});
      const attempts=prior?.key===state.key?(prior.attempts??0)+1:1;
      const at=Date.now();
      save(statusFile,{status:"failed",key:state.key,active:state.active,at,attempts,
        retryAt:at+Math.min(3600000,60000*2**attempts),automatic:true});
      return "failed";
    }
  },1800000);
}
