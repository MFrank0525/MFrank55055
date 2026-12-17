import fs from "node:fs";
import path from "node:path";
import {atomicWriteJson} from "../dist/src/utils/atomic-file.js";
import {cacheId,decide,readRelease,validId} from "../dist/src/autolist/scene-release.js";
import {digest} from "../dist/src/autolist/scene-learning.js";
import {sceneLessonPrompt} from "../dist/src/autolist/scene-demand-rules.js";
import {planningTarget,LOCAL_QWEN_SCENE_PLANNER_VERSION as version} from "../dist/src/autolist/qwen-scene-planner.js";
import {examine,inference,parseAnswer,offline} from "./scene-exam.mjs";
import {inputStamp} from "./scene-auto-train.mjs";

const read=file=>JSON.parse(fs.readFileSync(file,"utf8"));
function locations(task){
  if(/防晒|防紫外线/.test(task))return ["city-street","sports","beach","park-camping","mountain"];
  if(/颈|肩|腰/.test(task))return ["office","travel-transit","home-care","kitchen-dining","cafe-patio"];
  if(/手|足|冻疮|皲裂/.test(task))return ["home-care","city-street","kitchen-dining","mountain","park-camping"];
  return ["home-care","travel-transit","office","sports","city-street"];
}
export async function prepare(root,key,records,signal,run=inference){
  for(const record of records){
    let target;
    try{target=planningTarget(record);}catch{continue;}
    if(!target.product||!target.record)continue;
    const id=cacheId(target);
    const file=path.join(root,"predictions",key,id+".json");
    if(fs.existsSync(file))continue;
    const questions=locations(target.task).map(location=>({...target,location}));
    const {after}=await run(root,key,questions.map(q=>sceneLessonPrompt(q.product,q.task,q.location)),false,signal);
    signal.throwIfAborted();
    const scenes=after.flatMap((line,i)=>{
      try{return [parseAnswer(line,questions[i])];}catch{return [];}
    });
    atomicWriteJson(file,{id,key,scenes,checksum:digest(JSON.stringify([id,key,scenes]))});
    return scenes.length;
  }
}

export async function advance(root,signal,exam=examine){
  const folder=path.join(root,"image-training");
  const file=path.join(folder,"state.json");
  if(!fs.existsSync(file)||fs.existsSync(path.join(root,"pause-adapters")))return;
  const training=read(file);
  if(training.stamp!==inputStamp(root))return;
  const data=read(path.join(folder,"current.json"));
  if(data.version!==version||data.key!==training.key||data.failures.length)return;
  const state=readRelease(root);
  const dest=path.join(root,"release.json");
  const count=state.events.length;
  for(const key of [state.active,state.trial]){
    if(key&&data.health?.[key])decide(state,key,data.health[key]);
  }
  if(state.events.length!==count)atomicWriteJson(dest,state);
  const key=training.eligibleAdapter;
  if(validId(key)&&!state.trial&&!state.blocked.includes(key)&&!state.examined.includes(key)&&key!==state.active){
    const result=await exam(root,key,state.active,signal);
    signal.throwIfAborted();
    if(training.stamp!==inputStamp(root))return;
    state.examined.push(key);
    if(result.passed)state.trial=key;
    else state.blocked.push(key);
    state.events.push({key,at:new Date().toISOString(),decision:result.passed?"trial":"failed",report:result.file});
    atomicWriteJson(dest,state);
    return;
  }
  const products=path.resolve("data/feishu/products.json");
  if(!(state.trial||state.active)||!fs.existsSync(products))return;
  const batch=read(products);
  if(!batch.ok||!Array.isArray(batch.records))return;
  for(const adapter of [state.trial,state.active]){
    if(adapter && !state.blocked.includes(adapter) && await prepare(root,adapter,batch.records,signal)!==undefined)return;
  }
}
export async function rollout(root){
  try{await offline(root,signal=>advance(root,signal));}
  catch(err){
    if(err.name!=="AbortError")throw err;
  }
}
