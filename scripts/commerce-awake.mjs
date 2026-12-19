import fs from "node:fs";
import path from "node:path";
import {spawn} from "node:child_process";
import {atomicWriteJson} from "../dist/src/utils/atomic-file.js";

// The existing login job owns both assertions. -s is AC only, and never turns on the display.
// A short, self-expiring assertion covers the gap before launchd starts the next pass.
export const graceSeconds=105;
export function eligiblePower(dir,platform=process.platform,parent=process.ppid){
  return platform==="darwin"&&parent===1&&fs.existsSync(path.join(dir,"signed-in"))&&
    !["pause","allow-sleep"].some(f=>fs.existsSync(path.join(dir,f)));
}
export async function requestPower(dir,phase,io={}){
  const worker=process.pid;
  if(!eligiblePower(dir,io.platform,io.parent))return "disabled";
  const file=path.join(dir,"service-power.json");
  const record={worker,at:Date.now(),phase,acOnly:true};
  const args=phase==="work"?["-s","-w",String(worker)]:["-s","-t",String(graceSeconds)];
  if(phase==="gap")record.expires=record.at+graceSeconds*1000;
  try{
    const child=(io.start??spawn)("/usr/bin/caffeinate",args,{stdio:"ignore",detached:phase==="gap"});
    await new Promise((resolve,reject)=>{child.once("error",reject);child.once("spawn",resolve)});
    record.pid=child.pid;
    child.unref();
    record.status="requested";
  }catch{
    record.status="unavailable";
  }
  try{atomicWriteJson(file,record)}catch{/* Losing a power receipt must not stop local work. */}
  return record.status;
}
