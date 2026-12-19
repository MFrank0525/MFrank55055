import path from "node:path";
import fs from "node:fs";
import {createHash} from "node:crypto";
import {fileURLToPath} from "node:url";
import {library} from "../dist/src/autolist/scene-learning.js";
import {atomicWriteFile} from "../dist/src/utils/atomic-file.js";
import {vault,background} from "./shop-study-collect.mjs";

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
const sections=["adapters","comparisons","datasets","learning/cases","learning/feedback","learning/experience",
  "learning/lessons","learning/practice","learning/images","learning/second-review","learning/exams","learning/rankers",
  "learning/compass","learning/release.json","learning/image-training","learning/outcomes"];
export function archive(src,dest,signal){
  const records=[];
  function visit(rel){
    signal?.throwIfAborted();
    const f=path.join(src,rel);
    if(!fs.existsSync(f)||/secret|cookie|credential|token|profile|\.tmp$/i.test(rel))return;
    const stat=fs.lstatSync(f);
    if(stat.isDirectory())for(const n of fs.readdirSync(f).sort())visit(path.join(rel,n));
    if(stat.isFile()&&/\.(jsonl?|safetensors)$/.test(rel))
      records.push([rel,save(path.join(dest,"objects"),fs.readFileSync(f))]);
  }
  sections.forEach(visit);
  if(!records.length)throw Error("empty archive");
  return save(path.join(dest,"manifests"),Buffer.from(JSON.stringify(records)));
}

export function restore(dest,key,target){
  const records=JSON.parse(checked(path.join(dest,"manifests"),key));
  if(fs.existsSync(target))throw Error("restore to a new directory only");
  fs.mkdirSync(target,{mode:0o700});
  for(const [rel,id] of records){
    if(!path.resolve(target,rel).startsWith(path.resolve(target)+path.sep))throw Error("bad path");
    atomicWriteFile(path.join(target,rel),checked(path.join(dest,"objects"),id));
  }
  return records.length;
}

export function protect(signal){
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
