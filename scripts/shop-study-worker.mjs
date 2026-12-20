import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {atomicWriteJson} from "../dist/src/utils/atomic-file.js";
import {chinaDay,cursor,advance} from "../dist/src/autolist/shop-study-rules.js";
import {library} from "../dist/src/autolist/scene-learning.js";
import {active,busy,root,vault,background,read,load,save,captureStore,recordFailure,platformStop} from "./shop-study-collect.mjs";
import {CompassDeferred} from "./shop-study-throttle.mjs";
import {planRecheck,visitFor} from "./shop-study-recovery.mjs";
import {learnStore,rebuild,refreshReport} from "./shop-study-learn.mjs";
import {validatePending} from "./shop-study-validate.mjs";
import {notifyHold} from "./shop-study-alert.mjs";
import {inventory,receipt} from "./commerce-audit.mjs";
import {protect,ensureWeights} from "./shop-study-backup.mjs";

const name="sequence.json";
function position(){
  const saved=load(name);
  if(!saved&&[root,vault].some(dir=>fs.existsSync(path.join(dir,name))))throw Error("damaged shop cursor");
  return cursor(saved,Date.now());
}
export async function runStep(state,signal,io){
  if(state.phase==="complete")return {next:state,result:"complete"};
  if(state.phase==="learn"){
    const pending=await io.learn(state,signal);
    signal.throwIfAborted();
    // Finish a same-day recheck even when every image was already cached.
    const now=Date.now();
    if(!pending&&state.recheck>now&&chinaDay(state.at)===chinaDay(now)){
      await io.publish(state);
      return {next:state,result:"waiting-compass",pending};
    }
    const next=pending?state:advance(state,"learn",now,pending);
    await io.publish(next);
    return {next,result:pending?"learning":"shop-complete",pending};
  }
  const data=await io.read(state,signal);
  signal.throwIfAborted();
  if(data.code!==state.code)throw Error("wrong shop");
  const next=advance(state,state.phase,data.at);
  if(state.phase==="compass")return {next:planRecheck(next,data,Date.now()),
    result:data.unavailable?"compass-deferred":data.gaps?.length?"compass-partial":"compass-saved"};
  delete next.recheck;
  return {next,result:state.phase+"-saved"};
}
async function observe(state,signal,limit){
  const restored=ensureWeights(signal);
  const before=inventory();
  let status="incomplete",pending;
  try{
    pending=await learnStore(state,signal,limit);
    const review=await validatePending(signal,240,trainingPaused()?0:2);
    if(!pending)pending=review.remaining||review.second.waiting;
    status="observed";
    return pending;
  }finally{
    receipt("observation",before,{status,restored,shop:state.code,pending});
  }
}
function trainingPaused(){
  return [root,library].some(dir=>fs.existsSync(path.join(dir,"pause-training")));
}
export function localQueueDue(q,now=Date.now()){
  if(!q?.archive||q.remaining||q.second.waiting||q.archive.waiting)return true;
  return !!(q.second.deferred||q.archive.deferred)&&now-q.at>=900000;
}
// The local queue reads stored images and loopback inference only, including during a platform hold.
export async function reviewIdle(){
  if(active()||busy()||trainingPaused())return "busy";
  const state=load(name);
  if(!state||!localQueueDue(load("quality-status.json")))return "empty";
  return background(async signal=>{
    const restored=ensureWeights(signal),before=inventory();
    let status="incomplete";
    try{
      await validatePending(signal,160,10);
      signal.throwIfAborted();
      rebuild(state);
      status="observed";
      return "reviewed";
    }finally{
      receipt("observation",before,{status,restored,offline:true,shop:state.code||"all"});
    }
  });
}
async function relay(){
  try{
    return await notifyHold();
  }catch{
    console.warn("Unable to relay shop hold to Feishu, will retry.");
    return "retry";
  }
}
export async function studyTick({short=false,readShop=captureStore}={}){
  if(active())return "busy";
  if(fs.existsSync(path.join(root,"hold"))){
    await relay();
    if(!short&&!busy()&&fs.existsSync(path.join(root,"hold"))&&read(path.join(root,"hold")).reason==="login required")
      return (await import("./shop-study-review.mjs")).resumeLogin();
    return "hold";
  }
  return background(async signal=>{
    const verified=path.join(vault,"last-verified");
    if(!fs.existsSync(verified)||chinaDay(fs.statSync(verified).mtimeMs)!==chinaDay(Date.now()))protect(signal);
    if(!fs.existsSync(path.join(root,"signed-in")))return "login required";
    if(fs.existsSync(path.join(root,"hold")))return "hold";
    const retry=path.join(root,"ordered-retry.json");
    const state=visitFor(position(),Date.now());
    if(state.phase==="complete")return "complete";
    if(short&&state.phase!=="learn")return "waiting";
    if(fs.existsSync(retry)){
      const failure=read(retry);
      if(failure.code===state.code&&failure.kind===state.phase&&failure.next>Date.now()&&
          (!failure.catalogAt||failure.catalogAt===state.at))return "backoff";
    }
    save(name,state);
    try{
      const {next,result,pending}=await runStep(state,signal,{read:readShop,learn:(s,a)=>observe(s,a,short?3:16),publish:rebuild});
      signal.throwIfAborted();
      save(name,next);
      if(state.phase!=="learn")refreshReport(next);
      if(result==="shop-complete")save("rounds/"+state.started+"/"+state.code+".json",next.completed.at(-1));
      fs.rmSync(retry,{force:true});
      atomicWriteJson(path.join(root,"worker.json"),{at:new Date().toISOString(),shop:state.code,step:state.phase,result,pending,next:next.code});
      return result;
    }catch(error){
      if(error instanceof CompassDeferred)return "backoff";
      if(signal.aborted&&!platformStop(error))return "yielded";
      const result=recordFailure(state,error);
      if(result==="hold")await relay();
      return result;
    }
  });
}
if(process.argv[1]===fileURLToPath(import.meta.url))console.log(await studyTick());
