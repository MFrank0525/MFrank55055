import {active,busy,load,save} from "./shop-study-collect.mjs";
import {readoutVersion,objectiveVersion} from "./commerce-training-rules.mjs";
import {trainTick} from "./commerce-training.mjs";
import {selfCheck,trusted} from "./commerce-self-check.mjs";

export function due(last,observed,pending,state,now=Date.now(),offline=false){
  if(state?.retryAt>now&&last?.observed===observed)return false;
  if(offline&&(!last?.offline||["qualified","quarantined"].includes(last.status)))return true;
  return !last||last.observed!==observed||["training","yielded","failed"].includes(pending?.status)||
    ["paused","busy","yielded","error"].includes(last.status);
}

// Only an interrupted, uncommitted run may jump ahead of new observations.
// The trainer revalidates its frozen inputs before doing any work.
export function resumeDue(get=load,now=Date.now()){
  const p=get("training/pending.json");
  if(!["training","yielded"].includes(p?.status)||typeof p.key!=="string"||!/^[a-f0-9]{64}$/.test(p.key))return false;
  const state=get("training/state.json");
  if(state?.key===p.key||state?.failedKey===p.key&&state.retryAt>now)return false;
  return !get("training/history/"+p.key+".json");
}

export async function specialistTick({offline=false,study="idle",resumeOnly=false}={}){
  if(active()||busy())return "busy";
  if(resumeOnly&&!resumeDue())return "idle";
  const last=load("training/scheduler.json");
  const observed=Math.max(load("training/latest-observation.json")?.at??0,load("training/latest-teacher.json")?.at??0);
  const pending=load("training/pending.json"),state=load("training/state.json");
  let status=last?.status??"idle";
  // A crash after saving a checkpoint must not let its successor skip the recovery drill.
  if(state?.key&&!trusted(load("training/self-check.json"),state)){
    await selfCheck();
    if(active()||busy())return "busy";
    if(!trusted(load("training/self-check.json"),state)){
      save("training/enabled.json",{enabled:false});
      (await import("./commerce-report.mjs")).writeReport();
      return "unverified";
    }
  }
  if(resumeOnly||last?.readout!==readoutVersion||last?.objective!==objectiveVersion||due(last,observed,pending,state,Date.now(),offline)){
    if(resumeOnly&&!resumeDue())return "idle";
    try{
      status=await trainTick({offline});
    }catch(error){
      status="error";
      console.warn("Offline training deferred",String(error).slice(0,180));
    }
    // A resumed job consumed its original snapshot only. Preserve eligibility
    // for any newer teacher response or observation on the next normal pass.
    const seen=resumeOnly?Math.min(observed,pending.at??last?.observed??0):observed;
    save("training/scheduler.json",{at:Date.now(),readout:readoutVersion,objective:objectiveVersion,observed:seen,status,offline,study,pid:process.pid});
  }
  if(!busy()&&!active()){
    try{
      await selfCheck();
      if(active()||busy())return "busy";
      const {forwardTick}=await import("./commerce-forward.mjs");
      await forwardTick();
      if(active()||busy())return "busy";
      const {refreshVotes}=await import("./commerce-bridge.mjs");
      await refreshVotes();
    }catch(error){
      save("training/enabled.json",{enabled:false});
      console.warn("Offline specialist unavailable",String(error).slice(0,180));
    }
    if(active()||busy())return "busy";
    const {writeReport}=await import("./commerce-report.mjs");
    writeReport();
  }
  return status;
}
