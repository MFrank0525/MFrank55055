import {POSTER_RUBRIC} from "../dist/src/autolist/poster-score-rules.js";
import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";
import {spawn} from "node:child_process";
import {atomicWriteJson} from "../dist/src/utils/atomic-file.js";
import {imageDataset,trainingGap} from "../dist/src/autolist/scene-image-training.js";
import {modelBusy} from "../dist/src/autolist/scene-priority-action.js";
import {reviewStamp} from "../dist/src/autolist/scene-release.js";
import {digest} from "../dist/src/autolist/scene-learning.js";
import {parseAnswer} from "./scene-exam.mjs";
import {LOCAL_QWEN_SCENE_PLANNER_VERSION as version} from "../dist/src/autolist/qwen-scene-planner.js";

const read=file=>JSON.parse(fs.readFileSync(file,"utf8"));
const stamp=file=>fs.existsSync(file)?fs.statSync(file,{bigint:true}).mtimeNs.toString():"none";
export const inputStamp=root=>[version,POSTER_RUBRIC,reviewStamp(root),stamp(path.join(root,"images"))].join(":");

export function compareCandidates(report,targets){
  function passes(lines){
    if(lines.length!==5||targets.length!==5)throw Error("Incomplete comparison");
    return lines.filter((line,i)=>{
      try{
        parseAnswer(line,{product:"",task:targets[i].userNeed,location:targets[i].locationConcept});
        return true;
      }catch{return false;}
    }).length;
  }
  const original=passes(report.baseline),adapted=passes(report.predictions);
  return {original,adapted,status:report.after<report.before && adapted===5 && adapted>original?"candidate":"quarantined"};
}

export async function autoTrain(root){
  const folder=path.join(root,"image-training");
  const stateFile=path.join(folder,"state.json");
  const prev=fs.existsSync(stateFile)?read(stateFile):{};
  const stamp=inputStamp(root);
  const same=prev.stamp===stamp;
  if(same&&prev.status!=="waiting"&&!(prev.status==="error"&&prev.attempts<3&&Date.now()>=prev.retryAt))return "empty";
  if(same&&prev.status==="waiting"&&fs.existsSync(path.join(root,"pause-training")))return "empty";
  if(modelBusy(root,120000))return "busy";
  const data=imageDataset(root,version);
  const state={stamp,key:data.key,train:data.train,holdout:data.holdout,lastCount:prev.lastCount||0,
    lastAdapter:prev.lastAdapter,previousKey:prev.previousKey,eligibleAdapter:prev.previousKey===data.key?prev.eligibleAdapter:undefined,attempts:same?prev.attempts||0:0};
  const save=(status,extra={})=>{atomicWriteJson(stateFile,{...state,status,...extra});return status;};
  if(data.failures.length)return save("invalid-evidence",{eligibleAdapter:undefined,failures:data.failures});
  if(data.key===prev.previousKey&&prev.comparison)return save(prev.comparison.status,{comparison:prev.comparison,before:prev.before,after:prev.after});
  if(!data.ready || data.key===prev.previousKey || trainingGap(data,state.lastCount).train>0)return save("collecting");
  if(fs.existsSync(path.join(root,"pause-training"))||modelBusy(root,120000))return save("waiting");
  const python=path.join(root,"../venv/bin/python");
  const log=fs.openSync(path.join(data.dataset,"training.log"),"a",0o600);
  let interrupted=false;
  try{
    const child=spawn(python,["-u","scripts/scene-lora.py","--train",data.dataset],
      {stdio:["ignore",log,log],env:{...process.env,HF_HUB_OFFLINE:"1",PYTHONDONTWRITEBYTECODE:"1"}});
    const monitor=setInterval(()=>{
      if(modelBusy(root,120000)||inputStamp(root)!==stamp||fs.existsSync(path.join(root,"pause-training"))){
        interrupted=true;
        child.kill("SIGTERM");
      }
    },200);
    let result;
    try{
      result=await new Promise((resolve,reject)=>{
        child.once("error",reject);
        child.once("close",resolve);
      });
    }finally{clearInterval(monitor);}
    if(interrupted||inputStamp(root)!==stamp)return save("waiting");
    if(result!==0)throw Error("Training failed, inspect training.log");
    const {key}=read(path.join(data.dataset,"trained.json"));
    if(!/^[a-f0-9]{64}$/.test(key))throw Error("Bad adapter id");
    const report=read(path.join(root,"../adapters",key,"manifest.json"));
    const actual=createHash("sha256").update(fs.readFileSync(path.join(root,"../adapters",key,"adapter.safetensors"))).digest("hex");
    if(actual!==key||key===prev.lastAdapter||report.initial===report.final||!Number.isInteger(report.changed)||report.changed<1||
       ![report.delta,report.effective].every(n=>Number.isFinite(n)&&n>0))throw Error("No verified scene weight update");
    if(report.adapter!==key||report.dataset!==data.dataset||report.train!==data.train||report.holdout!==data.holdout||
       !["train.jsonl","holdout.jsonl"].every(name=>report.files?.[name]===digest(fs.readFileSync(path.join(data.dataset,name),"utf8"))))
      throw Error("Dataset mismatch");
    const tests=fs.readFileSync(path.join(data.dataset,"holdout.jsonl"),"utf8").trim().split("\n").slice(0,5)
      .map(line=>JSON.parse(line).messages);
    if(tests.some(([q],i)=>q.content!==report.probe[i]))throw Error("Probe mismatch");
    const comparison=compareCandidates(report,tests.map(([,answer])=>JSON.parse(answer.content)));
    return save(comparison.status,
      {comparison,eligibleAdapter:comparison.status==="candidate"?key:undefined,lastAdapter:key,lastCount:data.train,previousKey:data.key,before:report.before,after:report.after});
  }catch(error){
    const attempts=state.attempts+1;
    return save("error",{attempts,retryAt:Date.now()+60000*attempts,error:String(error).slice(0,300)});
  }
  finally{fs.closeSync(log);}
}
