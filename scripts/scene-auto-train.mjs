import fs from "node:fs";
import path from "node:path";
import {spawn} from "node:child_process";
import {atomicWriteJson} from "../dist/src/utils/atomic-file.js";
import {imageDataset} from "../dist/src/autolist/scene-image-training.js";
import {modelBusy} from "../dist/src/autolist/scene-priority-action.js";
import {assertSceneDemandCue} from "../dist/src/autolist/scene-demand-rules.js";
import {validateRecords,LOCAL_QWEN_SCENE_PLANNER_VERSION as version} from "../dist/src/autolist/qwen-scene-planner.js";

const read=file=>JSON.parse(fs.readFileSync(file,"utf8"));
const stamp=file=>fs.existsSync(file)?fs.statSync(file,{bigint:true}).mtimeNs.toString():"none";
export const inputStamp=root=>[version,stamp(path.join(root,"comparisons")),stamp(path.join(root,"images")),stamp(path.join(root,"feedback"))].join(":");

export function compareCandidates(report,targets){
  function passes(lines){
    if(lines.length!==5||targets.length!==5)throw Error("Incomplete comparison");
    return lines.filter((line,i)=>{
      try{
        const parsed=JSON.parse(line);
        if(Object.keys(parsed).length!==6)return false;
        const [s]=validateRecords({scenes:[parsed]},{},1);
        if(s.userNeed!==targets[i].userNeed||s.locationConcept!==targets[i].locationConcept)return false;
        assertSceneDemandCue(s.userNeed,s.consumerMoment,s.environment,s.interaction);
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
  if(prev.stamp===stamp && prev.status!=="waiting")return;
  if(modelBusy(root,120000))return;
  const data=imageDataset(root,version);
  const state={stamp,key:data.key,train:data.train,holdout:data.holdout,lastCount:prev.lastCount||0,
    lastAdapter:prev.lastAdapter,previousKey:prev.previousKey,eligibleAdapter:prev.eligibleAdapter};
  const save=(status,extra={})=>atomicWriteJson(stateFile,{...state,status,...extra});
  if(!data.ready || data.key===prev.previousKey || data.train<state.lastCount+10)return save("collecting");
  if(fs.existsSync(path.join(root,"pause-training"))||modelBusy(root,120000))return save("waiting");
  const python=path.join(root,"../venv/bin/python");
  const log=fs.openSync(path.join(data.dataset,"training.log"),"a",0o600);
  let interrupted=false;
  try{
    const child=spawn(python,["-u","scripts/scene-lora.py","--train",data.dataset],
      {stdio:["ignore",log,log],env:{...process.env,HF_HUB_OFFLINE:"1"}});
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
    if(report.adapter!==key||report.dataset!==data.dataset)throw Error("Dataset mismatch");
    const tests=fs.readFileSync(path.join(data.dataset,"holdout.jsonl"),"utf8").trim().split("\n").slice(0,5)
      .map(line=>JSON.parse(line).messages);
    if(tests.some(([q],i)=>q.content!==report.probe[i]))throw Error("Probe mismatch");
    const comparison=compareCandidates(report,tests.map(([,answer])=>JSON.parse(answer.content)));
    save(comparison.status,
      {comparison,eligibleAdapter:comparison.status==="candidate"?key:undefined,lastAdapter:key,lastCount:data.train,previousKey:data.key,before:report.before,after:report.after});
  }catch(error){save("error",{error:String(error).slice(0,300)});}
  finally{fs.closeSync(log);}
}
