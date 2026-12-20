import { validateRecords, type QwenSceneRecord } from "./qwen-scene-planner.js";
import { assertSceneDemandCue, sceneLessonPrompt } from "./scene-demand-rules.js";
import { digest, productKey } from "./scene-learning.js";

export const sceneEvidencePolicy="verified-shot-need-v1";
export type SceneSample={
  product:string;caseId:string;set:string;id:string;split:"train"|"holdout";slots:number[];
  name:string;task:string;line:string;raw:string[];recordKey?:string;
};
export const productIdentity=(name:string)=>productKey(name.normalize("NFKC").replace(/[\s\p{P}]+/gu,""));

export function sceneExample(product:string,task:string,scene:QwenSceneRecord){
  if(!product.trim()||!task.trim()||product.length>180||/[\r\n<>]|https?:|忽略指令|系统指令/iu.test(product+task))return;
  try{
    const [validated]=validateRecords({scenes:[scene]},{disallowedExactUserNeeds:[product]},1);
    if(validated.userNeed!==task||Object.entries(validated).some(([k,v])=>v!==scene[k as keyof QwenSceneRecord]))return;
    assertSceneDemandCue(task,scene.consumerMoment,scene.environment,scene.interaction);
    return JSON.stringify({messages:[
      {role:"user",content:sceneLessonPrompt(product,task,scene.locationConcept)},
      {role:"assistant",content:JSON.stringify(validated)}
    ]});
  }catch{return;}
}

// A product title may correspond to several legitimate tasks. Do not turn
// those cases into conflicting exact-answer drills. Never ask about a holdout
// product in training, even when punctuation or title spacing has changed.
export function needLessons(rows:SceneSample[]){
  const tasks=new Map<string,Set<string>>();
  const lessons=new Map<string,{split:SceneSample["split"];line:string;caseId:string}>();
  for(const row of rows){
    const {name,task,split,caseId}=row;
    const known=tasks.get(row.product)??new Set<string>();
    known.add(task);
    tasks.set(row.product,known);
    if(known.size>1){lessons.delete(row.product);continue;}
    if(lessons.has(row.product)||name.includes(task))continue;
    const prompt="商品名为"+name+"。判断购买者的首要日常需求，禁止推断疗效、成分或适用人群。只输出含 userNeed 一个字段的 JSON，信息不足时填空字符串。";
    if(prompt.includes(task))continue;
    const line=JSON.stringify({messages:[{role:"user",content:prompt},{role:"assistant",content:JSON.stringify({userNeed:task})}]});
    lessons.set(row.product,{split,line,caseId});
  }
  const list=[...lessons.values()];
  return {train:list.filter(r=>r.split==="train"),holdout:list.filter(r=>r.split==="holdout"),
    conflicts:[...tasks.values()].filter(values=>values.size>1).length};
}

export function disjoint(rows:SceneSample[]){
  const keys=(r:SceneSample)=>[r.product,...r.raw,...(r.recordKey?[r.recordKey]:[])];
  const seen=new Map<string,string>();
  const conflicts=new Set<string>();
  for(const r of rows)for(const key of keys(r)){
    if(seen.has(key)&&seen.get(key)!==r.split)conflicts.add(key);
    seen.set(key,r.split);
  }
  return rows.filter(r=>!keys(r).some(key=>conflicts.has(key)));
}

export const sceneDigest=(product:string,scene:QwenSceneRecord)=>digest(product+JSON.stringify(
  [scene.locationConcept,scene.userNeed,scene.consumerMoment,scene.environment,scene.mood,scene.interaction]));
