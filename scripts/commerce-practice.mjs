import {digest} from "../dist/src/autolist/scene-learning.js";
import {fields,needsTraining,sampleId} from "./commerce-training-rules.mjs";

const identity=row=>digest(JSON.stringify([row.image,row.product,row.y,row.qualityKey]));
// Reconstruct the errors from the training predictions. There is no input for test answers.
export function reviewMistakes(source,answers=[]){
  const rows=new Map((source?.train??[]).map(row=>[row.image,row]));
  const result=new Map(),seen=new Set();
  for(const {image,prediction} of answers){
    const row=rows.get(image);
    if(!row||seen.has(image)||!Array.isArray(prediction)||prediction.length!==Object.keys(fields).length||
       prediction.some((v,i)=>!Number.isInteger(v)||!Object.values(fields)[i][v]))throw Error("Invalid training diagnosis");
    seen.add(image);
    const wrong=prediction.flatMap((v,i)=>row.y[i]===v?[]:[i]);
    if(wrong.length)result.set(identity(row),wrong);
  }
  return result;
}

export function verifyPractice(data,prior,answers,spent=new Set()){
  const marked=data.train.filter(row=>row.revisit?.length);
  if(!data.practice){
    if(marked.length)throw Error("Untraceable practice");
    return;
  }
  if(!prior||prior.key!==data.practice.source||prior.method!==data.method||
    prior.review!==data.review||marked.length!==data.practice.targeted)throw Error("Invalid practice source");
  const original=reviewMistakes(prior,answers);
  let n=0;
  for(const row of marked){
    const id=identity(row);
    for(const field of row.revisit){
      const task=id+"-"+field;
      if(spent.has(task)||!original.get(id)?.includes(field))throw Error("Unsupported review target");
      spent.add(task);
      n++;
    }
  }
  if(data.practice.fields!==n||!n&&!data.practice.unseen&&!data.teacher?.fields)throw Error("Empty practice");
}

// A candidate only inherits verified active weights. A rejected model can identify difficult
// examples, but its answers are never used as targets. Each training error gets one extra pass.
export function planPractice({data,full,registry,batches,prior,previous,reason,offline,reviewing,lesson}){
  const normal=reason==="ready";
  if(!prior||prior.key!==previous.key||prior.method!==data.method||prior.review!==data.review)return;
  if(!normal&&((!offline&&!lesson)||!["unchanged","waiting-new-samples"].includes(reason)))return;
  const used=new Set(),practiced=new Set();
  for(const batch of batches){
    if(batch.review!==data.review||batch.method!==data.method)continue;
    for(const row of batch.train){
      used.add(identity(row));
      for(const k of row.revisit??[])practiced.add(identity(row)+"-"+k);
    }
  }
  const errors=reviewMistakes(prior,previous.diagnostics?.trainAnswers);
  const pool=full.train.filter(row=>!registry.conflicts("train",row));
  const missing=pool.filter(row=>!used.has(identity(row))).sort((a,b)=>b.weight-a.weight||a.image.localeCompare(b.image));
  const difficult=pool.flatMap(row=>{
    const id=identity(row);
    const revisit=(errors.get(id)??[]).filter(k=>!practiced.has(id+"-"+k));
    return revisit.length?[{...row,revisit}]:[];
  }).sort((a,b)=>b.weight-a.weight||b.revisit.length-a.revisit.length||a.image.localeCompare(b.image));
  if(lesson&&prior.teacher&&!normal&&!missing.length)return;
  if(normal&&!difficult.length&&!lesson)return;
  if(!normal&&!lesson){
    if(!missing.length&&(!difficult.length||prior.practice?.offline))return;
    if(reviewing&&missing.length<32)return;
  }
  const chosen=new Map();
  const add=(rows,limit=448)=>{
    for(const item of rows){
      if(chosen.size>=limit)break;
      if(!chosen.has(item.image))chosen.set(item.image,item);
    }
  };
  if(lesson){
    if(!lesson.rows.length||lesson.rows.length>6)throw Error("Invalid lesson");
    for(const r of lesson.rows){
      const verified=pool.find(x=>x.image===r.image&&identity(x)===identity(r));
      if(!verified||!r.teacherFocus?.length)throw Error("Teacher outside the verified training pool");
      const marked=difficult.find(x=>x.image===r.image);
      chosen.set(r.image,{...(marked??verified),teacherFocus:r.teacherFocus});
    }
  }
  add(difficult,64);
  add(data.train.filter(row=>row.weight>1),160);
  add(missing);
  add(data.train);
  const train=[...chosen.values()].sort((a,b)=>a.image.localeCompare(b.image));
  const included=train.filter(r=>!used.has(identity(r))).length;
  const targeted=train.filter(r=>r.revisit?.length).length;
  if(!normal&&!included&&!targeted&&!lesson)return;
  const practice={source:prior.key,offline:!normal,unseen:included,remaining:missing.length-included,
    targeted,fields:train.reduce((sum,r)=>sum+(r.revisit?.length??0),0)};
  const teacher=lesson?{source:lesson.source,receipt:lesson.receipt,targeted:lesson.rows.length,
    fields:train.reduce((s,r)=>s+(r.teacherFocus?.length??0),0)}:undefined;
  const candidate={...data,practice,teacher,train,trainGroups:new Set(train.map(r=>r.group)).size};
  if(needsTraining(candidate,{})!=="ready")return;
  if(train.some(r=>!data.population.train.includes(sampleId(r))))throw Error("Practice outside training pool");
  verifyPractice(candidate,prior,previous.diagnostics?.trainAnswers,practiced);
  candidate.key=digest(JSON.stringify(teacher?["teacher-correction-v1",data.key,practice,teacher,train]:
    ["review-train-errors-v1",data.key,practice,train]));
  if(batches.some(batch=>batch.key===candidate.key))return;
  return candidate;
}
