import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {atomicWriteJson} from "../dist/src/utils/atomic-file.js";
import {chinaDay,cursor,advance} from "../dist/src/autolist/shop-study-rules.js";
import {active,busy,root,vault,background,read,load,save,captureStore,recordFailure} from "./shop-study-collect.mjs";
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
    const next=pending?state:advance(state,"learn",Date.now(),pending);
    await io.publish(next);
    return {next,result:pending?"learning":"shop-complete",pending};
  }
  const data=await io.read(state,signal);
  signal.throwIfAborted();
  if(data.code!==state.code)throw Error("wrong shop");
  return {next:advance(state,state.phase,data.at),result:state.phase+"-saved"};
}
async function observe(state,signal){
  const restored=ensureWeights(signal);
  const before=inventory();
  let status="incomplete",pending;
  try{
    pending=await learnStore(state,signal);
    const review=await validatePending(signal);
    if(!pending)pending=review.remaining||review.second.waiting;
    status="observed";
    return pending;
  }finally{
    receipt("observation",before,{status,restored,shop:state.code,pending});
  }
}
async function relay(){
  try{
    return await notifyHold();
  }catch{
    console.warn("Unable to relay shop hold to Feishu, will retry.");
    return "retry";
  }
}
export async function studyTick(){
  if(active())return "busy";
  if(fs.existsSync(path.join(root,"hold"))){
    await relay();
    return "hold";
  }
  return background(async signal=>{
    const verified=path.join(vault,"last-verified");
    if(!fs.existsSync(verified)||chinaDay(fs.statSync(verified).mtimeMs)!==chinaDay(Date.now()))protect(signal);
    if(!fs.existsSync(path.join(root,"signed-in")))return "login required";
    if(fs.existsSync(path.join(root,"hold")))return "hold";
    const retry=path.join(root,"ordered-retry.json");
    const state=position();
    if(state.phase==="complete")return "complete";
    if(fs.existsSync(retry)){
      const failure=read(retry);
      if(failure.code===state.code&&failure.kind===state.phase&&failure.next>Date.now())return "backoff";
    }
    save(name,state);
    try{
      const {next,result,pending}=await runStep(state,signal,{read:captureStore,learn:observe,publish:rebuild});
      signal.throwIfAborted();
      save(name,next);
      if(state.phase!=="learn")refreshReport(next);
      if(result==="shop-complete")save("rounds/"+state.started+"/"+state.code+".json",next.completed.at(-1));
      fs.rmSync(retry,{force:true});
      atomicWriteJson(path.join(root,"worker.json"),{at:new Date().toISOString(),shop:state.code,step:state.phase,result,pending,next:next.code});
      return result;
    }catch(error){
      if(signal.aborted)return "yielded";
      const result=recordFailure(state,error);
      if(result==="hold")await relay();
      return result;
    }
  });
}
if(process.argv[1]===fileURLToPath(import.meta.url))console.log(await studyTick());
