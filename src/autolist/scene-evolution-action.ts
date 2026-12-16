import fs from "node:fs";
import path from "node:path";
import { atomicWriteJson } from "../utils/atomic-file.js";
import { loadCase } from "./scene-learning.js";
import { recordExperience } from "./scene-experience.js";
import { modelBusy } from "./scene-priority-action.js";
import { callLocalQwen,LOCAL_QWEN_SCENE_MODEL as model,LOCAL_QWEN_SCENE_PLANNER_VERSION as version } from "./qwen-scene-planner.js";
import { eligible, ratePool, reviewPrompt, reviewSchema } from "./scene-selection-rules.js";

// Second review gets no old grades, original IDs, reviewer notes or source labels.
export async function evolveOne(root:string,grace=30000){
  if(fs.existsSync(path.join(root,"pause-experience"))||modelBusy(root,grace))return "busy";
  const dir=path.join(root,"cases"),out=path.join(root,"second-review");
  if(!fs.existsSync(dir))return "empty";
  const files=fs.readdirSync(dir).filter(n=>/^[a-f0-9]{64}\.json$/.test(n)&&!fs.existsSync(path.join(out,n)))
    .map(n=>({n,time:fs.statSync(path.join(dir,n)).mtimeMs})).sort((a,b)=>a.time-b.time);
  if(!files.length)return "empty";
  const name=files[0].n,key=name.slice(0,-5),file=path.join(out,name);
  const controller=new AbortController();
  const timer=setInterval(()=>{
    try{if(modelBusy(root,grace))controller.abort();}catch{controller.abort();}
  },200);
  try{
    const c=loadCase(root,key);
    const list=c.reviewed.filter(r=>eligible(r) && r.total>=90 &&
      (c.lesson || c.selected.includes(r.id))).slice(0,12).reverse();
    if(c.version!==version || c.model!==model){
      atomicWriteJson(file,{state:"outdated"});
      return "outdated";
    }
    const pool=Object.fromEntries(list.map((r,i)=>["s"+(i+1),r.scene]));
    const second=list.length?ratePool(pool,(await callLocalQwen({model,host:"http://127.0.0.1:11434",think:false,
      yieldSignal:controller.signal,timeoutMs:90000,format:reviewSchema(Object.keys(pool)),
      promptText:reviewPrompt(c.product,c.task,pool)+"\n做第二次严格核验。若去掉商品名也看不出需求诱因，或姿态矛盾、动作与需求脱节，必须扣分。"
    })).payload).map((r,i)=>({...r,id:list[i].id})):[];
    controller.signal.throwIfAborted();
    recordExperience(root,key,second);
    atomicWriteJson(file,{state:"reviewed",second});
    return "reviewed";
  }catch(error){
    if(controller.signal.aborted)return "yielded";
    const failFile=file+".retry";
    const attempts=fs.existsSync(failFile)?Number(fs.readFileSync(failFile,"utf8"))+1:1;
    atomicWriteJson(failFile,attempts);
    if(attempts>=3)atomicWriteJson(file,{state:"failed",message:String(error).slice(0,300)});
    return "retry";
  }finally{clearInterval(timer);}
}
