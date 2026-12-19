import {active,busy,load,save} from "./shop-study-collect.mjs";
import {trainTick} from "./commerce-training.mjs";

export function due(last,observed,pending,state,now=Date.now()){
  if(state?.retryAt>now&&last?.observed===observed)return false;
  return !last||last.observed!==observed||["training","yielded","failed"].includes(pending?.status)||
    ["paused","busy","yielded","error"].includes(last.status);
}

export async function specialistTick(){
  if(active()||busy())return "busy";
  const last=load("training/scheduler.json");
  const observed=load("training/latest-observation.json")?.at??0;
  const pending=load("training/pending.json"),state=load("training/state.json");
  let status=last?.status??"idle";
  if(due(last,observed,pending,state)){
    try{
      status=await trainTick();
    }catch(error){
      status="error";
      console.warn("Offline training deferred",String(error).slice(0,180));
    }
    save("training/scheduler.json",{at:Date.now(),observed,status,pid:process.pid});
  }
  if(!busy()&&!active()){
    try{
      const {refreshVotes}=await import("./commerce-bridge.mjs");
      await refreshVotes();
    }catch(error){
      console.warn("Offline specialist unavailable",String(error).slice(0,180));
    }
    const {writeReport}=await import("./commerce-report.mjs");
    writeReport();
  }
  return status;
}
