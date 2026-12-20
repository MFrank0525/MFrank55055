import {POSTER_RUBRIC} from "../dist/src/autolist/poster-score-rules.js";
import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";
import {spawn} from "node:child_process";
import {atomicWriteJson} from "../dist/src/utils/atomic-file.js";
import * as evidence from "../dist/src/autolist/scene-image-training.js";
import {modelBusy} from "../dist/src/autolist/scene-priority-action.js";
import {reviewStamp} from "../dist/src/autolist/scene-release.js";
import {digest,loadCase} from "../dist/src/autolist/scene-learning.js";
import {parseAnswer} from "./scene-exam.mjs";
import {LOCAL_QWEN_SCENE_PLANNER_VERSION as version} from "../dist/src/autolist/qwen-scene-planner.js";

const read=file=>JSON.parse(fs.readFileSync(file,"utf8"));
const stamp=file=>fs.existsSync(file)?fs.statSync(file,{bigint:true}).mtimeNs.toString():"none";
export const inputStamp=root=>[version,POSTER_RUBRIC,evidence.sceneEvidencePolicy,"strict-transition-1",reviewStamp(root),stamp(path.join(root,"images"))].join(":");

export function compareNeeds(report,targets){
  if(!targets.length||!Array.isArray(report?.baseline)||!Array.isArray(report.predictions)||
    [report.baseline,report.predictions].some(rows=>rows.length!==targets.length))throw Error("Incomplete need probe");
  const matches=rows=>rows.filter((line,i)=>{
    try{
      const answer=JSON.parse(line);
      return Object.keys(answer).length===1&&typeof answer.userNeed==="string"&&answer.userNeed.trim()===targets[i];
    }catch{return false}
  }).length;
  return {original:matches(report.baseline),adapted:matches(report.predictions),total:targets.length};
}

export function compareCandidates(report,targets,products=[]){
  function passes(lines){
    if(lines.length!==5||targets.length!==5)throw Error("Incomplete comparison");
    return lines.filter((line,i)=>{
      try{
        parseAnswer(line,{product:products[i]??"",task:targets[i].userNeed,location:targets[i].locationConcept});
        return true;
      }catch{return false;}
    }).length;
  }
  const original=passes(report.baseline),adapted=passes(report.predictions);
  return {original,adapted,status:report.after<report.before && adapted===5 && adapted>original?"candidate":"quarantined"};
}

// New datasets include a distinct product-only test. An exact canonical
// answer is conservative and provides no evidence of a commercial lift.
export function assessTraining(root,data,report,source=data.dataset){
  if(report.dataset!==source||report.train!==data.auxiliary.combinedTrain||report.holdout!==data.holdout||
      report.needs?.train!==data.need.train||report.needs.holdout!==data.need.holdout||
      report.loss?.length!==report.train+data.need.train||!report.loss.every(Number.isFinite))
    throw Error("Dataset mismatch");
  const files=["train","holdout","need-train","need-holdout"];
  const rows=files.map(name=>{
    const file=name+".jsonl",text=fs.readFileSync(path.join(data.dataset,file),"utf8");
    if(report.files?.[file]!==digest(text)||report.files[file]!==data.filesHash[file])throw Error("Changed scene inputs");
    return text.trim().split("\n").map(line=>JSON.parse(line).messages);
  });
  const manifest=read(path.join(data.dataset,"manifest.json"));
  const [train,held,needs,tests]=rows;
  if(manifest.key!==data.key||[report.train,data.holdout,data.need.train,data.need.holdout].some((n,i)=>rows[i].length!==n)||
      manifest.sources.length!==train.length+held.length||manifest.needSources.length!==needs.length+tests.length)
    throw Error("Unconfirmed probe identity");
  const seen=new Set(manifest.sources.slice(0,train.length).map(s=>s.product));
  const sources=manifest.sources.slice(train.length);
  if(sources.some(s=>s.split!=="holdout"||s.slots.length!==4||seen.has(s.product)))throw Error("Holdout contamination");
  const probes=held.slice(0,5),masked=tests.slice(0,5);
  if(probes.some(([q],i)=>q.content!==report.probe[i])||masked.some(([q],i)=>q.content!==report.needs.probe[i]))
    throw Error("Probe mismatch");
  const products=probes.map((_,i)=>loadCase(root,sources[i].caseId).product);
  if(masked.some(([q,a],i)=>{
    const c=loadCase(root,manifest.needSources[needs.length+i]);
    return !q.content.includes(c.product)||q.content.includes(c.task)||JSON.parse(a.content).userNeed!==c.task;
  }))throw Error("Unverified product task");
  const result=compareCandidates(report,probes.map(([,answer])=>JSON.parse(answer.content)),products);
  const need=compareNeeds(report.needs,masked.map(([,answer])=>JSON.parse(answer.content).userNeed));
  if(!data.ready||need.adapted<Math.max(1,need.original))result.status="quarantined";
  return {...result,realProducts:new Set(products).size,need};
}

export function trainingDecision(data,previous){
  if(!data.auxiliary.eligible||data.key===previous.previousKey||data.failures.length||
      ![data.need?.train,data.need?.holdout].every(n=>Number.isSafeInteger(n)&&n>0))return "collecting";
  if(data.ready&&previous.previousKey&&!previous.strictEvaluated)return "strict";
  return evidence.trainingGap({train:data.auxiliary.combinedTrain},previous.lastCount||0).train>0?"collecting":"train";
}

function verifiedAdapter(root,key){
  if(!/^[a-f0-9]{64}$/.test(key))throw Error("Bad adapter id");
  const folder=path.join(root,"../adapters",key);
  const report=read(path.join(folder,"manifest.json"));
  const actual=createHash("sha256").update(fs.readFileSync(path.join(folder,"adapter.safetensors"))).digest("hex");
  if(actual!==key||report.adapter!==key||report.initial===report.final||!Number.isInteger(report.changed)||report.changed<1||
     ![report.delta,report.effective].every(n=>Number.isFinite(n)&&n>0))throw Error("No verified scene weight update");
  return report;
}

export async function autoTrain(root){
  if(!evidence.sceneEvidencePolicy)return "empty";
  const folder=path.join(root,"image-training");
  const stateFile=path.join(folder,"state.json");
  const prev=fs.existsSync(stateFile)?read(stateFile):{};
  const stamp=inputStamp(root);
  const same=prev.stamp===stamp;
  if(same&&prev.status!=="waiting"&&!(prev.status==="error"&&prev.attempts<3&&Date.now()>=prev.retryAt))return "empty";
  if(same&&prev.status==="waiting"&&fs.existsSync(path.join(root,"pause-training")))return "empty";
  if(modelBusy(root,120000))return "busy";
  const data=evidence.imageDataset(root,version);
  const state={stamp,key:data.key,train:data.train,holdout:data.holdout,auxiliary:data.auxiliary,need:data.need,
    lastCount:prev.lastCount||0,strictEvaluated:prev.strictEvaluated??false,
    lastAdapter:prev.lastAdapter,previousKey:prev.previousKey,eligibleAdapter:prev.previousKey===data.key?prev.eligibleAdapter:undefined,attempts:same?prev.attempts||0:0};
  const save=(status,extra={})=>{atomicWriteJson(stateFile,{...state,status,...extra});return status;};
  if(data.failures.length)return save("invalid-evidence",{eligibleAdapter:undefined,failures:data.failures});
  if(data.key===prev.previousKey&&prev.comparison)return save(prev.comparison.status,{comparison:prev.comparison,before:prev.before,after:prev.after});
  const decision=trainingDecision(data,prev);
  if(decision==="collecting")return save("collecting");
  if(fs.existsSync(path.join(root,"pause-training"))||modelBusy(root,120000))return save("waiting");
  const python=path.join(root,"../venv/bin/python");
  const log=fs.openSync(path.join(data.dataset,"training.log"),"a",0o600);
  let interrupted=false;
  try{
    const finish=(report,source)=>{
      const comparison=assessTraining(root,data,report,source);
      if(inputStamp(root)!==stamp)return save("waiting");
      return save(comparison.status,{comparison,reassessed:!!source,strictEvaluated:state.strictEvaluated||data.ready,
        eligibleAdapter:comparison.status==="candidate"?report.adapter:undefined,lastAdapter:report.adapter,
        lastCount:data.auxiliary.combinedTrain,previousKey:data.key,before:report.before,after:report.after});
    };
    // Full four-shot evidence can arrive without a single changed training
    // line. Recheck the original adapter instead of repeating identical work.
    if(decision==="strict"&&prev.lastAdapter&&/^[a-f0-9]{64}$/.test(prev.previousKey)){
      const prior=verifiedAdapter(root,prev.lastAdapter);
      if(Object.entries(data.filesHash).every(([file,id])=>prior.files?.[file]===id))
        return finish(prior,path.join(folder,prev.previousKey));
    }
    const child=spawn(python,["-u","scripts/scene-lora.py","--train",data.dataset],
      {stdio:["ignore",log,log],timeout:4500000,env:{...process.env,HF_HUB_OFFLINE:"1",PYTHONDONTWRITEBYTECODE:"1"}});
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
    if(key===prev.lastAdapter)throw Error("Repeated scene weights");
    return finish(verifiedAdapter(root,key));
  }catch(error){
    const attempts=state.attempts+1;
    return save("error",{attempts,retryAt:Date.now()+60000*attempts,error:String(error).slice(0,300)});
  }
  finally{fs.closeSync(log);}
}
