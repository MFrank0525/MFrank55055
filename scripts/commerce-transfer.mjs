import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {createHash} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import {atomicWriteFile} from "../dist/src/utils/atomic-file.js";
import {tensorBytes,checkTensors} from "./commerce-tensor-audit.mjs";
import {inventory,binding} from "./commerce-audit.mjs";
import {restore} from "./shop-study-backup.mjs";
import {load,read,background,root,vault,save,active,busy} from "./shop-study-collect.mjs";
import {retainBase} from "./commerce-retention.mjs";
import {store,runPython,verifyReplay} from "./commerce-training.mjs";
import {base} from "./commerce-training-rules.mjs";

export async function restoreTest(signal,key,foreign){
  const state=load("training/state.json");
  const run=key||state?.key;
  if(!/^[a-f0-9]{64}$/.test(run))throw Error("No completed training");
  const s=load("training/history/"+run+".json");
  if(!s?.manifest||s.key!==run)throw Error("No retained manifest");
  const retained=await retainBase(path.dirname(store),vault,base,signal);
  save("training/retained-base.json",{...retained,at:Date.now()});
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),"commerce-replay-"));
  try{
    const target=path.join(temp,"recovered");
    const count=restore(vault,s.manifest,target,signal);
    const files=inventory(target);
    const folder=path.join(target,"commerce","runs",run);
    const saved=read(path.join(folder,"report.json"));
    const direct=binding(saved,base);
    const fallback=binding(saved,foreign);
    if(direct!=="direct"||fallback!==(foreign===base?"direct":"retained-base")||s.adapter!==saved.adapter)throw Error("Unsafe remapping");
    const data=read(path.join(folder,"dataset.json"));
    fs.unlinkSync(path.join(folder,"replay.json"));
    await runPython("replay",folder,signal,undefined,true);
    const {r}=verifyReplay(data,folder);
    const reconstructed=path.join(folder,"reconstructed.safetensors");
    if(fs.existsSync(reconstructed)){
      const bytes=fs.readFileSync(reconstructed);
      if(tensorBytes(bytes).hash!==r.initial||!checkTensors(folder,r,reconstructed).recalculated)throw Error("Incorrect reconstruction");
      for(const dir of [vault,root]){
        const f=path.join(dir,"training/baselines",r.initial+".safetensors");
        if(!fs.existsSync(f))atomicWriteFile(f,bytes);
        if(tensorBytes(fs.readFileSync(f)).hash!==r.initial)throw Error("Stored baseline conflict");
      }
    }
    const queries=data.holdout.slice(0,3).map(row=>row.product);
    const out=JSON.parse(await runPython("predict",folder,signal,queries,true));
    if(out.adapter!==r.adapter||JSON.stringify(out.decisions)!==JSON.stringify(r.predictions.slice(0,queries.length)))
      throw Error("Recovered model did not reproduce offline decisions");
    const result={at:Date.now(),run,manifest:s.manifest,files:count,adapters:files.weights.length,
      retained,vaultOnly:true,realDecisions:queries.length,base,foreign,direct,fallback,adapter:r.adapter,head:r.head?.sha,final:r.final,
      matched:r.predictions.length,scoreHash:r.scoreHash};
    save("training/restore/"+run+".json",result);
    return result;
  }finally{fs.rmSync(temp,{recursive:true,force:true})}
}
export function foreignDigest(dir,explicit){
  const hash=f=>createHash("sha256").update(fs.readFileSync(f)).digest("hex");
  if(explicit)return hash(explicit);
  for(const name of ["qwen3.6/35b-a3b","qwen3-vl/8b"]){
    const file=path.join(dir,name);
    if(fs.existsSync(file)){
      const id=hash(file);
      if(id!==base)return id;
    }
  }
  return null;
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const foreign=foreignDigest(path.join(os.homedir(),".ollama/models/manifests/registry.ollama.ai/library"),process.argv[3]);
  for(let n=0;n<2700&&active()&&!busy();n++)await delay(2000);
  const result=await background(signal=>restoreTest(signal,process.argv[2],foreign),1800000);
  console.log(JSON.stringify(result));
  if(typeof result==="string")process.exitCode=1;
}
