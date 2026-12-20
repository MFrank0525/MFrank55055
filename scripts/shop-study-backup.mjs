import path from "node:path";
import fs from "node:fs";
import {createHash} from "node:crypto";
import {fileURLToPath} from "node:url";
import {library} from "../dist/src/autolist/scene-learning.js";
import {atomicWriteFile} from "../dist/src/utils/atomic-file.js";
import {vault,background,checkBackground,save as record} from "./shop-study-collect.mjs";

const hash=b=>createHash("sha256").update(b).digest("hex");
const valid=k=>/^[0-9a-f]{64}$/.test(k);
function save(dir,bytes){
  const key=hash(bytes),file=path.join(dir,key);
  if(!fs.existsSync(file))atomicWriteFile(file,bytes);
  if(hash(fs.readFileSync(file))!==key)throw Error("backup checksum");
  return key;
}
function checked(dir,key){
  if(!valid(key))throw Error("invalid key");
  const bytes=fs.readFileSync(path.join(dir,key));
  if(hash(bytes)!==key)throw Error("bad backup");
  return bytes;
}
const sections=["commerce/runs","adapters","comparisons","datasets","learning/cases","learning/feedback","learning/experience",
  "learning/lessons","learning/practice","learning/images","learning/production-capture","learning/second-review","learning/exams","learning/rankers",
  "learning/compass","learning/release.json","learning/image-training","learning/outcomes"];
export function archive(src,dest,signal){
  const records=[];
  function visit(rel){
    checkBackground(signal);
    const f=path.join(src,rel);
    if(!fs.existsSync(f)||/secret|cookie|credential|token|profile|\.tmp$/i.test(rel))return;
    const stat=fs.lstatSync(f);
    // An interrupted job may contain a temporary classifier but no verified
    // update. Its mirrored training plan survives independently of this archive.
    if(stat.isDirectory()&&/^commerce\/runs\/[a-f0-9]{64}$/.test(rel)&&
       !fs.existsSync(path.join(f,"evaluation.json"))&&fs.existsSync(path.join(f,"settings.json"))&&
       JSON.parse(fs.readFileSync(path.join(f,"settings.json"),"utf8")).continuation)return;
    if(stat.isDirectory())for(const n of fs.readdirSync(f).sort())visit(path.join(rel,n));
    if(stat.isFile()&&/\.(jsonl?|safetensors)$/.test(rel))
      records.push([rel,save(path.join(dest,"objects"),fs.readFileSync(f))]);
  }
  sections.forEach(visit);
  if(!records.length)throw Error("empty archive");
  return save(path.join(dest,"manifests"),Buffer.from(JSON.stringify(records)));
}

export function restore(dest,key,target,signal){
  const records=JSON.parse(checked(path.join(dest,"manifests"),key));
  if(fs.existsSync(target))throw Error("restore to a new directory only");
  fs.mkdirSync(target,{mode:0o700});
  for(const [rel,id] of records){
    checkBackground(signal);
    if(!path.resolve(target,rel).startsWith(path.resolve(target)+path.sep))throw Error("bad path");
    atomicWriteFile(path.join(target,rel),checked(path.join(dest,"objects"),id));
  }
  return records.length;
}

// Reconstitute only missing, immutable training artifacts. Never replace a conflicting file.
export function repairMissing(home,dest,key,signal){
  const records=JSON.parse(checked(path.join(dest,"manifests"),key));
  const missing=[];
  for(const [rel,id] of records){
    checkBackground(signal);
    if(!/^(?:adapters|commerce\/runs)\/[a-f0-9]{64}\/(?:(?:adapter|initial|readout)\.safetensors|(?:manifest|report|settings|dataset|replay|evaluation)\.json)$/.test(rel))continue;
    const file=path.join(home,rel);
    if(fs.existsSync(file)){
      if(!fs.lstatSync(file).isFile()||hash(fs.readFileSync(file))!==id)throw Error("Conflicting retained artifact "+rel);
    }else{
      checked(path.join(dest,"objects"),id);
      missing.push([file,id]);
    }
  }
  for(const [file,id] of missing){
    checkBackground(signal);
    const bytes=checked(path.join(dest,"objects"),id);
    fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
    const tmp=fs.mkdtempSync(path.join(path.dirname(file),".restore-"));
    try{
      const staged=path.join(tmp,"verified");
      atomicWriteFile(staged,bytes);
      fs.linkSync(staged,file);
    }finally{fs.rmSync(tmp,{recursive:true,force:true})}
  }
  return missing.length;
}
export function ensureWeights(signal){
  const marker=path.join(vault,"last-verified");
  if(!fs.existsSync(marker))return 0;
  const key=fs.readFileSync(marker,"utf8").trim();
  const restored=repairMissing(path.dirname(library),vault,key,signal);
  if(restored)record("training/repaired/"+Date.now()+".json",{at:Date.now(),key,restored});
  return restored;
}
export function protect(signal){
  ensureWeights(signal);
  const id=archive(path.dirname(library),vault,signal);
  atomicWriteFile(path.join(vault,"last-verified"),id+"\n");
  return id;
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const [cmd,id,target]=process.argv.slice(2);
  if(cmd==="restore"&&target)console.log(restore(vault,id,target));
  else if(cmd==="backup")console.log(await background(protect));
  else throw Error("backup | restore <manifest> <new directory>");
}
