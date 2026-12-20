import fs from "node:fs";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {LOCAL_QWEN_SCENE_MODEL,LOCAL_QWEN_SCENE_PLANNER_VERSION as version} from "../dist/src/autolist/qwen-scene-planner.js";
import {LOCAL_QWEN_VISION_MODEL} from "../dist/src/autolist/main-image-scene-adherence-rules.js";
import {COPY_REVIEW_MODEL,assertLocalVisionModelAvailable} from "../dist/src/autolist/local-vision-ollama-contract.js";
import {requireLocalOllamaHost} from "../dist/src/autolist/local-ollama-rules.js";
import {trainingGap} from "../dist/src/autolist/scene-image-training.js";
import {readRelease,reviewStamp} from "../dist/src/autolist/scene-release.js";
import {inputStamp} from "./scene-auto-train.mjs";
import {outcomes,overview} from "../dist/src/autolist/scene-compass.js";
const read=file=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,"utf8")):null;

export function learningStatus(root){
  const current=read(path.join(root,"image-training","current.json"));
  const state=read(path.join(root,"image-training","state.json"));
  const release=readRelease(root);
  const paused=["training","experience","adapters"].filter(s=>fs.existsSync(path.join(root,"pause-"+s)));
  const pending=fs.existsSync(path.join(root,"images"))&&(!current||current.version!==version||
    state?.stamp!==inputStamp(root)||current.key!==state.key);
  const counts=current?.version===version?current:{};
  const aux=counts.auxiliary;
  const combined=aux?{...counts,train:aux.combinedTrain,trainProducts:aux.combinedProducts}:counts;
  return {paused,pending,rejected:counts.rejected,worker:read(path.join(root,"worker.json")),sets:counts.sets??0,
    trainingStatus:state?.status??"collecting",invalidSets:counts.failures?.length??0,
    train:counts.train??0,holdout:counts.holdout??0,trainProducts:counts.trainProducts??0,holdoutProducts:counts.holdoutProducts??0,
    auxiliary:aux,need:counts.need,neededForNextRun:trainingGap(combined,state?.lastCount),
    completeGroupGap:trainingGap(counts),active:release.active??null,trial:release.trial??null,
    adapterEvidenceCurrent:release.active||release.trial?release.reviewedStamp===reviewStamp(root):null};
}

export async function preflight(root){
  const checks={},errors=[];
  const check=async(name,action)=>{
    try{checks[name]=Boolean(await action());}
    catch(error){checks[name]=false;errors.push(name+" "+error.message.slice(0,160));}
  };
  let models=[];
  await check("ollama",async()=>{
    const res=await fetch(requireLocalOllamaHost(process.env.OLLAMA_HOST)+"/api/tags",{signal:AbortSignal.timeout(5000),redirect:"error"});
    if(!res.ok)return false;
    models=(await res.json()).models;
    return Array.isArray(models);
  });
  const planner=models.find(m=>m.name===LOCAL_QWEN_SCENE_MODEL);
  checks.planner=!!planner;
  for (const [name,model] of [["vision",LOCAL_QWEN_VISION_MODEL],["copyReviewer",COPY_REVIEW_MODEL]]) {
    await check(name,async()=>{
      await assertLocalVisionModelAvailable({host:requireLocalOllamaHost(process.env.OLLAMA_HOST),model,signal:AbortSignal.timeout(10000)});
      return true;
    });
  }
  await check("snapshotAndMlx",()=>{
    const result=execFileSync(path.join(root,"../venv/bin/python"),["scripts/scene-lora.py","--check"],{encoding:"utf8",timeout:45000});
    return JSON.parse(result).layers>0;
  });
  await check("scheduled",()=>{
    const text=execFileSync("launchctl",["print","gui/"+process.getuid()+"/com.mfrank.doudian-scene-learning"],{encoding:"utf8"});
    return text.includes("scripts/scene-worker.mjs")&&text.includes(process.cwd())&&
      (!text.includes("last exit code")||/last exit code = 0\b/.test(text));
  });
  await check("writable",()=>{fs.accessSync(root,fs.constants.W_OK);return true;});
  let learning,compassWeeks,linkedImages;
  await check("localEvidence",()=>{
    learning=learningStatus(root);
    compassWeeks=overview(root).length;
    linkedImages=outcomes(root).size;
    return !learning.invalidSets&&!["error","invalid-evidence"].includes(learning.trainingStatus)&&learning.worker?.result!=="error";
  });
  return {environmentReady:Object.values(checks).every(Boolean),checks,errors,learning,compassWeeks,linkedImages};
}
