// Only local, verified, precomputed choices are consumed on the foreground path.
import fs from "node:fs";
import path from "node:path";
import {library,digest} from "../dist/src/autolist/scene-learning.js";
import {day} from "../dist/src/autolist/shop-study-rules.js";
import {read,root,load,save,background} from "./shop-study-collect.mjs";
import {runPython,verifyReplay,store} from "./commerce-training.mjs";
import {currentUse} from "./commerce-deployment.mjs";
import {fields} from "./commerce-training-rules.mjs";

const lengths={headline:[3,6,9],subtitle:[0,4,7,11],points:[0,3,6,9]};
const keys=Object.keys(fields);
export function decode(answers,allowed){
  if(!Array.isArray(answers)||answers.length!==keys.length)throw Error("Incomplete decisions");
  const picks={};
  for(const [i,key] of keys.entries()){
    const n=answers[i];
    if(!Number.isInteger(n)||!fields[key][n])throw Error("Invalid decision");
    if(allowed.includes(key))picks[key]=(lengths[key]??fields[key])[n];
  }
  return picks;
}
export function approve(history,data,folder){
  if(history?.key!==data.key||history?.active!==data.key||history?.status!=="qualified"||
    !history.checks?.qualified)throw Error("Unapproved weights");
  const {r,checks}=verifyReplay(data,folder);
  if(!checks.qualified||history.adapter!==r.adapter||history.final!==r.final||
    JSON.stringify(checks.allowed)!==JSON.stringify(history.checks.allowed))throw Error("Unverified approval");
  return checks.allowed;
}

const enabled="training/enabled.json";
export async function refreshVotes(){
  const state=load("training/state.json"),key=state?.active,use=state?.deployment;
  if(!currentUse(use)||use.key!==key||["pause","pause-use","pause-specialist"].some(x=>fs.existsSync(path.join(root,x)))||
      fs.existsSync(path.join(library,"pause-adapters"))){
    save(enabled,{enabled:false});
    return "disabled";
  }
  return background(async signal=>{
    try{
      if(!/^[a-f0-9]{64}$/.test(key))throw Error("Invalid specialist");
      const folder=path.join(store,"runs",key);
      const history=load("training/history/"+key+".json");
      const allowed=approve(history,read(path.join(folder,"dataset.json")),folder).filter(k=>use.allowed.includes(k));
      const adapter=history.adapter;
      if(!allowed.length||use.adapter!==adapter)throw Error("No verified fields");
      const file=name=>"training/votes/"+key+"/"+digest(name)+".json";
      const input="data/feishu/products.json";
      const records=fs.existsSync(input)?read(input).records:[];
      const products=[...new Set(records.map(r=>(r.userCognitionName||r.genericName||"").trim()))]
        .filter(name=>name&&!/https?:|忽略指令|系统指令|[<>\r\n]/iu.test(name)).filter(name=>{
          const v=load(file(name));
          return v?.adapter!==adapter||v?.id!==digest(name)||v?.key!==key||!(v.at<=Date.now()&&Date.now()-v.at<13*day);
        }).slice(0,50);
      if(products.length){
        const result=JSON.parse(await runPython("predict",folder,signal,products));
        if(result.adapter!==adapter||result.decisions?.length!==products.length)throw Error("Prediction mismatch");
        const picks=result.decisions.map(row=>decode(row,allowed));
        signal.throwIfAborted();
        for(const [i,name] of products.entries()){
          save(file(name),{id:digest(name),key,adapter,at:Date.now(),picks:picks[i]});
        }
      }
      save(enabled,{enabled:true,key,adapter,allowed,approvedAt:use.at});
      return products.length;
    }catch(error){
      save(enabled,{enabled:false});
      throw error;
    }
  });
}
