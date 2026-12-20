import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { atomicWriteJson } from "../utils/atomic-file.js";
import { digest,library } from "./scene-learning.js";
import { policy,modelPolicy,scopedProfile,nameBand } from "./shop-study-benefit.js";
import { family,day,type Index } from "./shop-study-rules.js";

const dirs=["MFrank55055-commerce","MFrank55055-commerce-vault"].map(n=>path.join(os.homedir(),n));
export function storeIndex(model:Index,locations=dirs){
  const key=digest(JSON.stringify(model));
  for(const dir of [...locations].reverse()){
    const data={key,model};
    const file=path.join(dir,"indexes",key+".json");
    if(!fs.existsSync(file))atomicWriteJson(file,data);
    atomicWriteJson(path.join(dir,"index.json"),data);
  }
}
export function loadIndex(locations=dirs,now=Date.now()):Index|undefined{
  if(["pause","pause-use"].some(n=>fs.existsSync(path.join(locations[0],n))))return;
  for(const dir of locations){
    try{
      const file=path.join(dir,"index.json");
      if(!fs.existsSync(file)||fs.statSync(file).size>32768)continue;
      const {key,model}=JSON.parse(fs.readFileSync(file,"utf8"));
      if(model.schema===1&&model.policy===policy&&key===digest(JSON.stringify(model))&&Number.isSafeInteger(model.updated)&&
         model.updated<=now&&now-model.updated<=14*day){
        const profiles=Object.fromEntries(Object.entries((model as Index).profiles).filter(([,p])=>
          p.validUntil===undefined||Number.isSafeInteger(p.validUntil)&&p.validUntil>=now));
        return {...model,profiles};
      }
    }catch{/* A missing or damaged optional model cannot stop production. */}
  }
}

export function withSpecialist(index:Index|undefined,name:string,locations=dirs,now=Date.now()){
  if(!index||!name||["pause","pause-use","pause-specialist"].some(n=>fs.existsSync(path.join(locations[0],n)))||
     (locations===dirs&&fs.existsSync(path.join(library,"pause-adapters"))))return;
  const id=digest(name.trim());
  for(const dir of locations){
    try{
      const read=(rel:string)=>{
        const file=path.join(dir,rel);
        if(fs.statSync(file).size>16384)throw Error("large specialist file");
        const {hash,data}=JSON.parse(fs.readFileSync(file,"utf8"));
        if(hash!==digest(JSON.stringify(data)))throw Error("invalid specialist file");
        return data;
      };
      const active=read("training/enabled.json");
      if(active.enabled!==true||active.policy!==modelPolicy||!Array.isArray(active.allowed)||!active.allowed.length||
         !Number.isSafeInteger(active.approvedAt)||active.approvedAt>now||now-active.approvedAt>14*day||
         ![active.key,active.adapter].every(x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x)))return;
      const health=read("training/self-check.json");
      const clearance=read("training/clearance.json");
      if(health.status!=="passed"||health.key!==active.checkedKey||health.trained!==health.recomputed||
        !(health.trained>0)||!(health.recovered>0)||health.automatic!==true||
        ![clearance.teacher,clearance.proof].every(x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x))||
        !Number.isSafeInteger(health.at)||health.at>now||now-health.at>=day||
        clearance.policy!==modelPolicy||clearance.key!==active.key||clearance.adapter!==active.adapter||
        clearance.at!==active.approvedAt||!Array.isArray(clearance.allowed)||
        active.allowed.some((k:string)=>!clearance.allowed.includes(k))||
        digest(JSON.stringify(clearance))!==active.clearance)return;
      const item=read("training/votes/"+active.key+"/"+id+".json");
      if(item.id===id&&item.key===active.key&&item.adapter===active.adapter&&Number.isSafeInteger(item.at)&&
        item.at<=now&&now-item.at<=14*day&&item.picks){
        const label=family(name);
        if(!label||!active.scope?.[label])return;
        const permitted=clearance.byName===undefined?active.allowed:clearance.byName?.[nameBand(name)];
        if(!Array.isArray(permitted)||!permitted.length)return;
        const safe=Object.fromEntries(Object.entries(item.picks).filter(([k,v])=>
          permitted.includes(k)&&active.allowed.includes(k)&&active.scope[label][k]===v));
        return scopedProfile(index,name,safe,now);
      }
    }catch{/* Optional evidence is unavailable. Fall back to the original production rules. */}
  }
  return;
}
