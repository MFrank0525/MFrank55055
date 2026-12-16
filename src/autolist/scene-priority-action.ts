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

export function modelBusy(root:string,grace=30000){
  const dir=path.join(root,"foreground");
  if (!fs.existsSync(dir)) return false;
  for(const file of fs.readdirSync(dir)){
    if(!/^[1-9]\d*-[a-f0-9-]{36}$/.test(file)) continue;
    try {process.kill(Number(file.split("-")[0]),0);return true;}
    catch(error){
      if((error as NodeJS.ErrnoException).code!=="ESRCH") return true;
      fs.rmSync(path.join(dir,file),{force:true});
    }
  }
  return grace>0 && Date.now()-fs.statSync(dir).mtimeMs<grace;
}
