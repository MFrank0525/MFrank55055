import fs from "node:fs";
import os from "node:os";
import {requestPower} from "./commerce-awake.mjs";
import path from "node:path";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {priorityGate} from "./learning-priority.mjs";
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

// Record only a stage and code. Browser errors can contain account links or page content.
export async function runStage(dir,stage,work){
  const file=path.join(dir,"service-"+stage+".json");
  const record={pid:process.pid,started:Date.now(),status:"running"};
  const save=()=>{
    try{atomicWriteJson(file,record)}catch{console.warn("Failed to save learning service status.")}
  };
  save();
  try{
    const status=await work();
    record.status=typeof status==="string"&&/^[a-z][a-z -]{0,35}$/.test(status)?status:"finished";
  }catch(error){
    record.status="error";
    record.location=String(error?.stack).match(/(?:shop-study|commerce|scene)-[a-z-]+\.mjs:\d+/)?.[0];
    record.reason=error?.name==="SyntaxError"?"module-or-data":error?.code==="ENOENT"?"missing-file":"runtime";
    console.warn(stage,"deferred. Check the local learning service status.");
  }finally{
    record.finished=Date.now();
    save();
    if(record.status==="error"){
      try{atomicWriteJson(path.join(dir,"last-"+stage+"-error.json"),record)}catch{}
    }
  }
  return record.status;
}
export async function pendingNotice(dir,send=async()=> (await import("./shop-study-alert.mjs")).notifyHold(dir)){
  if(!fs.existsSync(path.join(dir,"hold")))return "none";
  return runStage(dir,"alert",send);
}

export async function scheduledPass(service){
  // Relay a pending hold even if the browser or local model modules fail to initialize.
  await pendingNotice(service);
  // Manual read-only batches and the scheduled teacher must not operate in parallel.
  const defer=(heartbeat=false)=>priorityGate(service,library,heartbeat);
  if(await defer(true))return "deferred";
  const {active,background}=await import("./shop-study-collect.mjs");
  if(active())return;
  // Isolate Chrome failures and missing browser dependencies from local learning.
  try {
    const {webTick,webJobs,settleReply}=await import("./scene-web.mjs");
    let nextReview=false;
    const {teacherNotice}=await import("./shop-study-alert.mjs");
    const teacher=await runStage(service,"teacher",async()=>background(async signal=>{
      if(!fs.existsSync(path.join(library,"web-teacher/pause"))){
        try{(await import("./commerce-teacher.mjs")).prepareTeacher()}
        catch{console.warn("Local teacher evidence deferred.")}
        try{(await import("./commerce-scene-review.mjs")).prepareSceneReview(webJobs(library))}
        catch{console.warn("Local scene comparison deferred.")}
      }
      signal.throwIfAborted();
      let status=await webTick(library,undefined,signal);
      if(status==="settling")status=await settleReply(library,undefined,signal);
      if(status==="received"&&!signal.aborted){
        // Register a pending correction before a long catalog pass can displace it.
        // It may only be sent by a subsequent scheduled worker.
        try{nextReview=!!(await import("./commerce-scene-review.mjs")).prepareSceneReview(webJobs(library))}
        catch{console.warn("Scene correction deferred.")}
      }
      if(status==="held"){
        // A failed foreground operation must never suppress the independent alert.
        try{
          const {installTeacherReview,handleTeacher}=await import("./teacher-review.mjs");
          try{installTeacherReview(service)}catch{console.warn("Local teacher shortcut unavailable.")}
          await handleTeacher(library,"display",signal);
        }catch{console.warn("Teacher window could not be confirmed.")}
        await teacherNotice(service,webJobs(library));
      }
      return status;
    },120000));
    if(await defer())return "deferred";
    // Keep the response window short. Only a small, serial cover batch fits between two web reads.
    if(nextReview||["restored","waiting","settling"].includes(teacher)){
      await runStage(service,"study",async()=> (await import("./shop-study-worker.mjs")).studyTick({short:true}));
      if(!await defer())(await import("./commerce-report.mjs")).writeReport();
      return;
    }
  } catch {
    console.warn("DeepSeek teacher unavailable. Local learning continues.");
  }
  if(await defer())return "deferred";
  try {
    const {drainCompass}=await import("./scene-attribution.mjs");
    if(drainCompass(library)==="needs-review")console.warn("Review the local Compass inbox receipt");
  } catch(error) {
    console.warn("Compass evidence unavailable", String(error).slice(0,180));
  }
  if(await defer())return "deferred";
  try{
    await tick(library);
    if(await defer())return "deferred";
    const outdated=Math.max(...["cases","feedback","pending","web-teacher/questions"].map(d=>modified(path.join(library,d))))>modified(path.join(library,"场景复核.html"));
    if(outdated)await background(signal=>promisify(execFile)(process.execPath,["scripts/scene-learning.mjs","review"],{signal,timeout:60000}));
  }catch(error){
    console.warn("Scene learning deferred",String(error).slice(0,180));
  }
  if(await defer())return "deferred";
  const study=await runStage(service,"study",async()=> (await import("./shop-study-worker.mjs")).studyTick());
  if(await defer())return "deferred";
  const offline=["complete","hold","backoff","login required","retry","waiting-compass"].includes(study);
  if(offline)await runStage(service,"local",async()=> (await import("./shop-study-worker.mjs")).reviewIdle());
  if(await defer())return "deferred";
  await runStage(service,"specialist",async()=> (await import("./commerce-scheduler.mjs")).specialistTick({offline,study}));
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  const service=path.join(os.homedir(),"MFrank55055-commerce");
  await requestPower(service,"work");
  try{await scheduledPass(service)}
  finally{
    await priorityGate(service,library,true);
    await requestPower(service,"gap");
  }
}
