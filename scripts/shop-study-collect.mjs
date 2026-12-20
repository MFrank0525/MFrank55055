import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {SHOP_SPECS} from "../dist/src/autolist/shop-rules.js";
import {library,digest} from "../dist/src/autolist/scene-learning.js";
import {priorityReason} from "../dist/src/autolist/scene-priority-action.js";
import {atomicWriteJson} from "../dist/src/utils/atomic-file.js";
import {chinaDay} from "../dist/src/autolist/shop-study-rules.js";
import {clearCompassRetry,visitCompass,compassRetry} from "./shop-study-throttle.mjs";
import {nextFailure} from "./shop-study-recovery.mjs";
import {fromCardCache} from "./shop-study-card.mjs";
import {inShop,collectListings} from "./shop-study-browser.mjs";
import {acquireBrowserProfileLease,releaseBrowserProfileLease} from "../dist/src/browser/profile-lease.js";
import {doudianHoldIn} from "../dist/src/browser/doudian-access-rules.js";

export const root=path.join(os.homedir(),"MFrank55055-commerce");
export const vault=path.join(os.homedir(),"MFrank55055-commerce-vault");
export const read=f=>JSON.parse(fs.readFileSync(f,"utf8"));
export function busy(base=root,scene=library,control="data/auto-listing/control"){
  return priorityReason(scene,120000,control,base)!=="idle";
}

export function active(){
  try{
    const {pid}=read(path.join(root,"worker.lock"));
    if(!Number.isSafeInteger(pid)||pid<1)return true;
    process.kill(pid,0);
    return true;
  }catch(e){return !["ENOENT","ESRCH"].includes(e.code)}
}
const checkpoints=new WeakMap();
// A synchronous archive loop must be able to yield even while its event loop
// is occupied. Only the owner of this worker's signal can cancel its work.
export function checkBackground(signal){
  if(!signal)return;
  checkpoints.get(signal)?.();
  signal.throwIfAborted();
}
export async function background(action,ms=480000){
  if(busy())return "busy";
  for(const dir of [root,vault])fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const leaseFile=path.join(root,"worker.lock");
  try{ acquireBrowserProfileLease({leaseFile}) }catch{return "busy"}
  const controller=new AbortController();
  const poll=()=>{if(busy())controller.abort()};
  let due=0;
  checkpoints.set(controller.signal,()=>{
    if(performance.now()>=due){poll();due=performance.now()+100}
  });
  const timer=setInterval(poll,250);
  const timeout=setTimeout(()=>controller.abort(new Error("worker-timeout")),ms);
  try{
    if(busy())return "busy";
    const result=await action(controller.signal);
    return controller.signal.aborted?"yielded":result;
  }catch(err){
    if(controller.signal.aborted)return "yielded";
    throw err;
  }finally{
    checkpoints.delete(controller.signal);
    clearInterval(timer);clearTimeout(timeout);releaseBrowserProfileLease({leaseFile});
  }
}

export function save(rel,data){
  const hash=digest(JSON.stringify(data));
  const sealed={hash,data};
  for(const dir of [vault,root]){
    const file=path.join(dir,rel);
    if(fs.existsSync(file)){
      const prior=read(file);
      if(prior.hash!==digest(JSON.stringify(prior.data)))throw Error("damaged prior snapshot");
      if(prior.hash===hash)continue;
      const history=path.join(dir,"versions",prior.hash+".json");
      if(!fs.existsSync(history))atomicWriteJson(history,prior);
    }
    atomicWriteJson(file,sealed);
  }
}
export function load(rel){
  for(const dir of [root,vault]){
    try{const s=read(path.join(dir,rel));if(s.hash===digest(JSON.stringify(s.data)))return s.data}catch{}
  }
}
export const snapshotPath=(kind,code,at=Date.now())=>path.join(kind,chinaDay(at),code+".json");
const safeError=error=>{
  const m=String(error.message||error);
  return doudianHoldIn(m)||(/login required|登录|扫码/i.test(m)?"login required":
    /timeout/i.test(m)?"timeout "+(String(error.stack).match(/shop-study-[a-z]+\.mjs:\d+/)?.[0]||""):m.split("\n")[0].replace(/https?:\S+/g,"[page]").slice(0,110));
};
export async function captureStore(state,signal,windowOptions={}){
  const shop=SHOP_SPECS.find(s=>s.shopCode===state.code);
  const kind=state.phase;
  if(!shop||!["catalog","compass"].includes(kind))throw Error("invalid study step");
  const capture=kind==="catalog"?collectListings:(await import("./shop-study-compass.mjs")).collectCompass;
  const recovered=kind==="compass"&&!state.recheck?load(snapshotPath("card-recovery",state.code)):null;
  const visit=()=>inShop(shop,signal,(page,guard)=>capture(page,shop,signal,guard),{...windowOptions,
    retry:kind==="compass"&&compassRetry(root)?.retryAt!==undefined});
  const verified=recovered&&recovered.code===state.code&&recovered.catalogAt===state.at&&fromCardCache(recovered,load(snapshotPath("catalog",state.code)));
  const data=kind==="catalog"?await visit():verified?recovered:await visitCompass(state,signal,visit,{dir:root,ready:()=>{
    const current=load("sequence.json");
    return !busy()&&fs.existsSync(path.join(root,"signed-in"))&&current?.phase==="compass"&&
      current.code===state.code&&current.started===state.started&&current.at===state.at;
  }});
  signal.throwIfAborted();
  if(chinaDay(data.at)!==chinaDay(Date.now())||data.code!==state.code)throw Error("capture identity changed");
  for(const prior of state.completed){
    if(load(snapshotPath(kind,prior.code,prior.at))?.shop===data.shop)throw Error("duplicate shop");
  }
  save(snapshotPath(data.unavailable?"pending-compass":kind,state.code,data.at),data);
  return data;
}
export function platformStop(error){
  const reason=safeError(error);
  return !!doudianHoldIn(reason)||reason==="compass_permission_denied"||reason==="login required"||reason==="image rate limited";
}
export function recordFailure(state,error,dir=root){
  const failed=state.phase==="compass"&&error.compassRetry;
  const platform=platformStop(error),hold=platform||!!failed;
  const reason=failed&&!platform?"compass_retry_failed":safeError(error);
  const at=Date.now(),retry=path.join(dir,"ordered-retry.json");
  const prior=!hold&&fs.existsSync(retry)?read(retry):null;
  const result={kind:state.phase,code:state.code,reason,at,...nextFailure(prior,state,at),
    source:error?.source,scope:error?.scope,trace:error?.trace,...(hold&&error.display?{display:error.display}:{}),
    ...(failed?{compassRetry:failed,interrupted:error.message==="compass_retry_interrupted"}:{})};
  if(error.retryAfter>result.next)result.next=error.retryAfter;
  if(!hold)save("failures/"+at+".json",result);
  atomicWriteJson(hold?path.join(dir,"hold"):retry,result);
  if(failed)clearCompassRetry(dir);
  return hold?"hold":"retry";
}
