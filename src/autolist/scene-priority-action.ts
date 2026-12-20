import os from "node:os";
import { library } from "./scene-learning.js";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

export async function foreground<T>(root:string, work:()=>Promise<T>):Promise<T>{
  const dir=path.join(root,"foreground");
  const lease=path.join(dir,process.pid+"-"+randomUUID());
  try {
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(lease,"",{flag:"wx"});
  } catch(error) {
    console.warn("Could not mark local model busy",String(error));
    return work();
  }
  try { return await work(); }
  finally {
    try {fs.unlinkSync(lease);} catch(error){console.warn("Model marker cleanup failed",String(error));}
  }
}

// Only ESRCH proves that an owner is gone. Never remove or rewrite production
// state here. Its controller remains responsible for lifecycle and recovery.
function occupied(pid: number) {
  if (!Number.isSafeInteger(pid) || pid < 1) return true;
  try { process.kill(pid,0); return true; }
  catch (err) { return (err as NodeJS.ErrnoException).code !== "ESRCH"; }
}

export function priorityReason(root:string,grace=30000,
  control:string|undefined=root===library?path.resolve("data/auto-listing/control"):undefined,
  service:string|undefined=root===library?path.join(os.homedir(),"MFrank55055-commerce"):undefined) {
  try {
    if(service && fs.existsSync(path.join(service,"pause")))return "manual";
    if(control){
      for(const [kind,filename] of [
        ["controller","auto-listing-controller-job.json"],
        ["child","auto-listing-child.json"],
        ["browser","doudian-browser-owner.json"]
      ] as const){
        const f=path.join(control,filename);
        if(!fs.existsSync(f))continue;
        const owner=JSON.parse(fs.readFileSync(f,"utf8"));
        if(kind==="controller"&&["completed","failed","cancelled"].includes(owner.status))continue;
        if(occupied(owner.pid))return kind;
      }
    }
    const dir=path.join(root,"foreground");
    if(!fs.existsSync(dir))return "idle";
    for(const file of fs.readdirSync(dir)){
      if(!/^[1-9]\d*-[a-f0-9-]{36}$/.test(file))continue;
      if(occupied(Number(file.split("-")[0])))return "foreground";
      fs.rmSync(path.join(dir,file),{force:true});
    }
    return grace>0&&Date.now()-fs.statSync(dir).mtimeMs<grace?"grace":"idle";
  }catch{return "unconfirmed"}
}

export function modelBusy(root:string,grace=30000){
  return priorityReason(root,grace)!=="idle";
}
