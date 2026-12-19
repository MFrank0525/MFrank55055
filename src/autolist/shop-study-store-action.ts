import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { atomicWriteJson } from "../utils/atomic-file.js";
import { digest } from "./scene-learning.js";
import { day,type Index } from "./shop-study-rules.js";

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
      if(model.schema===1&&key===digest(JSON.stringify(model))&&Number.isSafeInteger(model.updated)&&
         model.updated<=now&&now-model.updated<=14*day)return model;
    }catch{/* A missing or damaged optional model cannot stop production. */}
  }
}
