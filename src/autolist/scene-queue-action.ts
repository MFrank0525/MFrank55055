import fs from "node:fs";
import path from "node:path";
import { atomicWriteJson } from "../utils/atomic-file.js";
import { digest } from "./scene-learning.js";
import { modelBusy } from "./scene-priority-action.js";
import { parseReferences, study, teacherRequest } from "./scene-lesson-action.js";

interface Job {
  key:string;
  reply:{ticket:string;scenes:string[]};
  failures:number;
  next:number;
}
const jobId=(job:Job)=>digest(JSON.stringify([job.key,job.reply]));
export function enqueue(root:string,key:string,input:unknown) {
  const {ticket}=teacherRequest(root,key);
  const job:Job={key,reply:{ticket,scenes:parseReferences(input,ticket)},failures:0,next:0};
  const id=jobId(job);
  for(const state of ["done","failed","pending"]){
    if(fs.existsSync(path.join(root,state,id+".json")))return {id,state};
  }
  atomicWriteJson(path.join(root,"pending",id+".json"),job);
  return {id,state:"pending"};
}

// Keep the review page and CLI in sync even while the worker drains the queue.
export function pendingTeacherCases(root:string):Set<string> {
  const dir=path.join(root,"pending");
  const keys=new Set<string>();
  if (!fs.existsSync(dir)) return keys;
  for (const name of fs.readdirSync(dir).filter(f=>/^[a-f0-9]{64}\.json$/.test(f))) {
    try {
      const job:Job=JSON.parse(fs.readFileSync(path.join(dir,name),"utf8"));
      if (job && jobId(job)+".json"===name) keys.add(job.key);
    } catch (error) {
      // A completed job may have moved. Malformed files are quarantined by drainOne.
      if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code!=="ENOENT") throw error;
    }
  }
  return keys;
}

export function queueCounts(root:string){
  const count=(dir:string)=>fs.existsSync(path.join(root,dir))?
    fs.readdirSync(path.join(root,dir)).filter(f=>/^[a-f0-9]{64}\.json$/.test(f)).length:0;
  return {pending:count("pending"),failed:count("failed"),done:count("done")};
}

// One invocation handles at most one job. macOS launchd serializes invocations.
export async function drainOne(root:string,grace=30000){
  const pending=path.join(root,"pending");
  if(!fs.existsSync(pending)) return "empty";
  if(modelBusy(root,grace)) return "busy";
  const files=fs.readdirSync(pending).filter(f=>/^[a-f0-9]{64}\.json$/.test(f))
    .map(name=>({name,time:fs.statSync(path.join(pending,name)).mtimeMs})).sort((a,b)=>a.time-b.time);
  for(const {name} of files){
    const file=path.join(pending,name);
    const controller=new AbortController();
    const check=()=>{try{if(modelBusy(root,grace))controller.abort();}catch{controller.abort();}};
    const monitor=setInterval(check,200);
    let job:Job|undefined;
    try{
      const input:Job=JSON.parse(fs.readFileSync(file,"utf8"));
      if(jobId(input)+".json"!==name || !Number.isInteger(input.failures) || !Number.isFinite(input.next))
        throw Error("Invalid lesson queue entry");
      job=input;
      if(job.next>Date.now())continue;
      check();
      if(controller.signal.aborted)return "busy";
      const id=await study(root,job.key,job.reply,false,controller.signal);
      atomicWriteJson(path.join(root,"done",name),{id,parent:job.key});
      fs.unlinkSync(file);
      return "done";
    } catch(error){
      if(controller.signal.aborted)return "yielded";
      if(!job || ++job.failures>=3){
        const failed=path.join(root,"failed");
        fs.mkdirSync(failed,{recursive:true});
        fs.renameSync(file,path.join(failed,name));
        atomicWriteJson(path.join(failed,name+".error"),{error:String(error).slice(0,500)});
        return "failed";
      }
      job.next=Date.now()+60000*job.failures;
      atomicWriteJson(file,job);
      return "retry";
    } finally {clearInterval(monitor);}
  }
  return "empty";
}
