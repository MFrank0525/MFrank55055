import fs from "node:fs";
import path from "node:path";
import { digest, type SceneCase } from "./scene-learning.js";
import { examId,questions } from "./scene-exam-rules.js";
import type {QwenSceneRecord} from "./qwen-scene-planner.js";
export const suiteId=digest(JSON.stringify([examId,questions]));
export const validId=(s:string)=>typeof s==="string"&&/^[a-f0-9]{64}$/.test(s);
export interface Release {
  suite:string;
  active?:string;
  trial?:string;
  previous?:string;
  blocked:string[];
  examined:string[];
  events:{at:string;key:string;decision:string}[];
}
export type Target=Pick<SceneCase,"version"|"record"|"product"|"task"|"revision">;
export const cacheId=(c:Target)=>digest(JSON.stringify([suiteId,c.version,c.record,c.product,c.task,c.revision]));
export function readRelease(root:string):Release {
  const file=path.join(root,"release.json");
  const initial={suite:suiteId,blocked:[],examined:[],events:[]};
  if(!fs.existsSync(file))return initial;
  const state:Release=JSON.parse(fs.readFileSync(file,"utf8"));
  if(state.suite!==suiteId)return initial;
  if([state.active,state.trial,state.previous,...state.blocked].some(k=>k&&!validId(k)))throw Error("Bad release key");
  return state;
}
export type Health={products:number;pass:number;total:number;rejected:boolean;losses:number;wins:number};
export function decide(s:Release,key:string,h:Health){
  if(key!==s.active&&key!==s.trial)return;
  const trial=s.trial===key;
  const bad=h.rejected||h.losses>=2||(h.total>=12 && h.pass/h.total<0.85);
  let decision;
  if(bad){
    s.blocked.push(key);
    if(trial)delete s.trial;
    else{
      s.active=s.previous&&!s.blocked.includes(s.previous)?s.previous:undefined;
      delete s.previous;
    }
    decision="rollback";
  }else if(trial&&h.products>=3&&h.total>=12&&h.pass/h.total>=0.95&&h.losses===0&&h.wins>=2){
    s.previous=s.active;
    s.active=key;
    delete s.trial;
    decision="promote";
  }
  if(decision)s.events.push({at:new Date().toISOString(),key,decision});
}

export function adapterCandidates(root:string,target:Target){
  try{
    if(!target.record||fs.existsSync(path.join(root,"pause-adapters")))return [];
    const state=readRelease(root);
    const id=cacheId(target);
    for(const key of [state.trial,state.active]){
      if(!key||state.blocked.includes(key))continue;
      const file=path.join(root,"predictions",key,id+".json");
      if(!fs.existsSync(file))continue;
      const c=JSON.parse(fs.readFileSync(file,"utf8"));
      if(c.id!==id||c.key!==key||!Array.isArray(c.scenes)||!c.scenes.length||c.scenes.length>5||
        c.checksum!==digest(JSON.stringify([id,key,c.scenes])))continue;
      return (c.scenes as QwenSceneRecord[]).slice(0,key===state.trial?1:5).map((scene,i)=>({
        scene,ref:{caseId:key,id:String(i+1),source:"adapter"}
      }));
    }
  }catch(error){console.warn("Skipping invalid adapter cache",String(error));}
  return [];
}
