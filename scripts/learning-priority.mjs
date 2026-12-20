// Only small local state is touched while production owns the machine.
import fs from "node:fs";
import path from "node:path";
import {atomicWriteJson} from "../dist/src/utils/atomic-file.js";
import {priorityReason} from "../dist/src/autolist/scene-priority-action.js";

const file=dir=>path.join(dir,"service-priority.json");
const read=dir=>fs.existsSync(file(dir))?JSON.parse(fs.readFileSync(file(dir),"utf8")):{};
export async function priorityGate(dir,scene,heartbeat=false){
  const reason=priorityReason(scene,120000,undefined,dir);
  const deferred=reason!=="idle";
  try{
    let prior;
    try{prior=read(dir)}catch{prior={}}
    const at=Date.now();
    if(heartbeat||prior.reason!==reason){
      const state={...prior,at,reason};
      if(deferred){
        if(!prior.reason||prior.reason==="idle")state.deferredAt=at;
        state.lastReason=reason;
      }else if(prior.reason&&prior.reason!=="idle")state.resumedAt=at;
      atomicWriteJson(file(dir),state);
    }
  }catch{console.warn("Unable to record learning priority.")}
  if(deferred&&reason!=="manual"){
    try{(await import("./scene-web.mjs")).markTeacherYield(scene)}
    catch{console.warn("Unable to mark teacher deferral.")}
  }
  return deferred;
}

const stamp=at=>new Date(at).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai",hour12:false});
export function priorityLines(dir){
  const s=read(dir);
  if(!s.at)return [];
  const names={manual:"手动暂停",controller:"上架主任务",child:"上架子任务",browser:"生产浏览器",
    foreground:"前台任务",grace:"前台结束后的缓冲期",unconfirmed:"无法确认生产状态"};
  const status=s.reason==="idle"?"允许空闲学习":"已让出资源，原因是"+(names[s.reason]??"状态待核");
  return ["最近一次资源检查在 "+stamp(s.at)+"，"+status+"。"+
    (s.deferredAt?"最近让出时间为 "+stamp(s.deferredAt)+"。":"")+
    (s.resumedAt>=s.deferredAt?"随后在 "+stamp(s.resumedAt)+" 恢复调度。":""),
    "生产期间保存现场案例与成品核验结果。空闲后按队列复核，满足新证据条件再训练。资源检查次数不计入学习成果。",""];
}
