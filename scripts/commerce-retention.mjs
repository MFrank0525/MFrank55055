import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";

export const manifest="manifests/registry.ollama.ai/library/qwen3.6/35b-a3b";
const hash=x=>createHash("sha256").update(x).digest("hex");

async function verify(file,hex,bytes,signal){
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.size!==bytes)throw Error("Snapshot integrity failure");
  const h=createHash("sha256");
  for await(const part of fs.createReadStream(file,{highWaterMark:4194304,signal}))h.update(part);
  if(h.digest("hex")!==hex)throw Error("Snapshot integrity failure");
}

// Independent files outside the runtime and the model registry. Copy on write where available.
export async function retainBase(home,vault,base,signal){
  if(!/^[a-f0-9]{64}$/.test(base))throw Error("Bad snapshot identity");
  const src=path.join(home,base);
  const dir=path.join(vault,"bases"),target=path.join(dir,base);
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const present=fs.existsSync(target);
  const raw=fs.readFileSync(path.join(present?target:src,manifest));
  if(hash(raw)!==base)throw Error("Invalid retained manifest");
  const spec=JSON.parse(raw);
  const items=new Map([spec.config,...spec.layers].map(row=>[row.digest,row.size]));
  const out=present?target:fs.mkdtempSync(path.join(dir,"retaining-"));
  try{
    if(!present){
      fs.mkdirSync(path.dirname(path.join(out,manifest)),{recursive:true});
      fs.writeFileSync(path.join(out,manifest),raw,{mode:0o600});
      fs.mkdirSync(path.join(out,"blobs"));
    }
    let bytes=0;
    for(const [id,size] of items){
      signal.throwIfAborted();
      if(!/^sha256:[a-f0-9]{64}$/.test(id)||!Number.isSafeInteger(size)||size<0)throw Error("Invalid retained file");
      const rel=path.join("blobs",id.replace(":","-"));
      const file=path.join(out,rel);
      if(!present)await fs.promises.copyFile(path.join(src,rel),file,fs.constants.COPYFILE_FICLONE|fs.constants.COPYFILE_EXCL);
      await verify(file,id.slice(7),size,signal);
      bytes+=size;
    }
    signal.throwIfAborted();
    if(!present)fs.renameSync(out,target);
    return {base,files:items.size,bytes};
  }finally{
    if(!present&&fs.existsSync(out))fs.rmSync(out,{recursive:true,force:true});
  }
}
