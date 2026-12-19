import fs from "node:fs";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {library} from "../dist/src/autolist/scene-learning.js";
import {atomicWriteJson} from "../dist/src/utils/atomic-file.js";
import {modelBusy} from "../dist/src/autolist/scene-priority-action.js";
import {drainOne} from "../dist/src/autolist/scene-queue-action.js";
import {evolveOne} from "../dist/src/autolist/scene-evolution-action.js";
import {autoTrain} from "./scene-auto-train.mjs";
import {rollout} from "./scene-rollout.mjs";

const modified=file=>fs.existsSync(file)?fs.statSync(file).mtimeMs:0;
const inputs=dir=>fs.existsSync(dir)?fs.readdirSync(dir).filter(n=>/^[a-f0-9]{64}\.json$/.test(n)):[];
const idle=new Set(["empty","busy","yielded"]);
const services={lesson:drainOne,review:evolveOne,train:autoTrain,release:rollout};

// launchd serializes invocations. Rotate after actual work, skipping paused and delayed jobs.
export async function tick(root,work=services){
  if(modelBusy(root))return "busy";
  const file=path.join(root,"worker.json");
  const previous=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,"utf8")):{};
  const jobs=Object.keys(services);
  const start=jobs.indexOf(previous.last)+1;
  const images=fs.existsSync(path.join(root,"images"));
  for(const task of [...jobs.slice(start),...jobs.slice(0,start)]){
    if(task==="lesson"&&!inputs(path.join(root,"pending")).length)continue;
    if(task==="review"&&(fs.existsSync(path.join(root,"pause-experience"))||
      !inputs(path.join(root,"cases")).some(n=>!fs.existsSync(path.join(root,"second-review",n)))))continue;
    if((task==="train"||task==="release")&&!images)continue;
    if(modelBusy(root))return "busy";
    try{
      const result=await work[task](root);
      if(idle.has(result))continue;
      atomicWriteJson(file,{last:task,result,at:new Date().toISOString()});
      return task;
    }catch(error){
      atomicWriteJson(file,{last:task,result:"error",error:String(error).slice(0,300),at:new Date().toISOString()});
      throw error;
    }
  }
  return "empty";
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  // Manual read-only batches and the scheduled teacher must not operate in parallel.
  const {active}=await import("./shop-study-collect.mjs");
  if(active())process.exit(0);
  // Isolate Chrome failures and missing browser dependencies from local learning.
  try {
    const {webTick}=await import("./scene-web.mjs");
    await webTick(library);
  } catch {
    console.warn("DeepSeek teacher unavailable. Local learning continues.");
  }
  try {
    const {drainCompass}=await import("./scene-attribution.mjs");
    if(drainCompass(library)==="needs-review")console.warn("Review the local Compass inbox receipt");
  } catch(error) {
    console.warn("Compass evidence unavailable", String(error).slice(0,180));
  }
  try{
    await tick(library);
    const outdated=Math.max(...["cases","feedback","pending","web-teacher/questions"].map(d=>modified(path.join(library,d))))>modified(path.join(library,"场景复核.html"));
    if(outdated&&!modelBusy(library))execFileSync(process.execPath,["scripts/scene-learning.mjs","review"],{timeout:60000});
  }catch(error){
    console.warn("Scene learning deferred",String(error).slice(0,180));
  }
  try {
    const {studyTick}=await import("./shop-study-worker.mjs");
    await studyTick();
  } catch {
    console.warn("Shop study deferred. Check the local study status.");
  }
  try{
    const {specialistTick}=await import("./commerce-scheduler.mjs");
    await specialistTick();
  }catch(error){
    console.warn("Specialist task deferred",String(error).slice(0,180));
  }
}
