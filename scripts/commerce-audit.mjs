import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";
import {library,digest} from "../dist/src/autolist/scene-learning.js";
import {base,schema} from "./commerce-training-rules.mjs";
import {read,save,load} from "./shop-study-collect.mjs";

const hash=file=>createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const valid=k=>typeof k==="string"&&/^[a-f0-9]{64}$/.test(k);
export function binding(report,candidate){
  if(report.base!==base||report.schema!==schema||!valid(report.adapter))throw Error("Unknown commerce adapter");
  return report.base===candidate?"direct":"retained-base";
}

export function inventory(home=path.dirname(library)){
  const weights=[];
  for(const section of ["adapters","commerce/runs"]){
    const folder=path.join(home,section);
    if(!fs.existsSync(folder))continue;
    for(const key of fs.readdirSync(folder).filter(valid).sort()){
      const scene=section==="adapters";
      const file=path.join(folder,key,"adapter.safetensors");
      const manifest=path.join(folder,key,scene?"manifest.json":"report.json");
      if(!fs.existsSync(manifest)&&!scene)continue;
      const r=read(manifest),actual=hash(file);
      if(actual!==r.adapter||r.base!==base||(scene?actual!==key:r.key!==key))throw Error("Invalid adapter "+key);
      if(r.head&&(!valid(r.head.sha)||hash(path.join(folder,key,"readout.safetensors"))!==r.head.sha))
        throw Error("Invalid product readout "+key);
      weights.push({section,key,actual,...(r.head?{head:r.head.sha}:{})});
    }
  }
  return {weights,stamp:digest(JSON.stringify(weights))};
}

export function receipt(kind,before,details,home=path.dirname(library)){
  const after=inventory(home);
  const changed=after.weights.filter(w=>!before.weights.some(old=>old.actual===w.actual));
  const missing=before.weights.filter(w=>!after.weights.some(next=>next.actual===w.actual));
  const at=Date.now();
  const record={at,kind,...details,before:before.stamp,after:after.stamp,
    changed:changed.map(w=>w.actual),missing:missing.map(w=>w.actual),
    approved:load("training/enabled.json")?.enabled?load("training/enabled.json").key:null};
  save("training/receipts/"+at+"-"+kind+".json",record);
  save("training/latest-"+kind+".json",record);
  if(missing.length)throw Error("Previously saved adapter missing");
  if(kind==="observation"&&changed.length)throw Error("Unexpected training during observation");
  return record;
}
