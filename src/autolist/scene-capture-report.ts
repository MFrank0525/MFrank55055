// Idle reporting only. Never walk historical products during a production task.
import fs from "node:fs";
import path from "node:path";
import { captureKey, retryDir, type Capture } from "./scene-capture-action.js";
import { digest, loadCase, type SceneCase } from "./scene-learning.js";
import { readImageSet } from "./scene-feedback-action.js";
import { existingQuestion, webQuestionKey } from "./scene-web-queue.js";

const id=(x:unknown):x is string=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
function receipts(root:string) {
  const dir=path.join(root,"production-capture");
  const rows:Capture[]=[];
  let invalid=0;
  if(fs.existsSync(dir))for(const name of fs.readdirSync(dir).filter(n=>n.endsWith(".json"))){
    try{
      const text=fs.readFileSync(path.join(dir,name),"utf8");
      const row:Capture=JSON.parse(text);
      if(name!==digest(text)+".json"||!id(row.source)||!Number.isSafeInteger(row.at)||row.at<=0||
         (row.caseId!==undefined&&!id(row.caseId)))throw Error("invalid receipt");
      if(row.stage==="case"){
        if(row.caseId?!["queued","disabled","failed"].includes(row.teacher):row.teacher!=="no-case")
          throw Error("invalid case");
        if(row.unpublished!==undefined&&(row.teacher!=="failed"||!id(row.unpublished))||
          row.recovered!==undefined&&(row.teacher!=="queued"||row.recovered!==true))throw Error("invalid queue recovery");
      }else if(row.stage!=="images"||row.set!==undefined&&(!id(row.set)||!row.caseId))throw Error("invalid set");
      rows.push(row);
    }catch{invalid++}
  }
  return {rows,invalid};
}
export function captureStats(root:string) {
  const {rows,invalid}=receipts(root);
  const s={invalid,caseFailures:0,queueFailures:0,missingCases:0,imageFailures:0,invalidSets:0,
    invalidQuestions:0,openQuestions:0,held:0,received:0,rejected:0,verified:0,disabled:0};
  const cases=new Map<string,SceneCase>(),incomplete=new Set<string>(),waiting=new Set<string>();
  const seenSets=new Set<string>(),sets=new Set<string>(),questions=new Set<string>(),recovered=new Set<string>();
  // Work in two passes. Images can be written first on resume and a single
  // queue ticket may serve several unchanged product revisions across batches.
  for(const row of rows){
    if(row.stage==="case"&&row.teacher==="failed")s.queueFailures++;
    if(!row.caseId){
      if(row.stage==="case")s.caseFailures++;else s.missingCases++;
      continue;
    }
    if(row.stage==="images"&&!row.set)s.imageFailures++;
    try{
      const c=cases.get(row.caseId)??loadCase(root,row.caseId);
      if(c.lesson||captureKey(c)!==row.source)throw Error("mismatched case");
      const question=webQuestionKey(c);
      if(row.stage==="case"&&row.unpublished&&row.unpublished!==question)throw Error("mismatched question");
      cases.set(row.caseId,c);
      if(c.selected.length===5)waiting.add(row.caseId);else incomplete.add(row.caseId);
      if(row.stage==="case"){
        if(row.teacher==="queued")questions.add(question);
        if(row.recovered)recovered.add(question);
        if(row.teacher==="disabled")s.disabled++;
      }
    }catch{s.invalid++}
  }
  for(const row of rows){
    if(row.stage!=="images"||!row.set||!row.caseId)continue;
    const c=cases.get(row.caseId);
    if(!c||captureKey(c)!==row.source||incomplete.has(row.caseId))continue;
    if(seenSets.has(row.set))continue;
    seenSets.add(row.set);
    try{
      const {caseId,records}=readImageSet(root,row.set);
      if(caseId!==row.caseId||records.some((r:{slot:number;round:number;id:string},i:number)=>
        r.slot!==i+1||r.round!==Math.floor(i/4)+1||r.id!==c.selected[r.round-1]))throw Error("slot mismatch");
      s.verified+=records.filter((r:{audit?:{verified?:boolean}})=>r.audit?.verified===true).length;
      sets.add(row.set);
      waiting.delete(row.caseId);
    }catch{s.invalidSets++}
  }
  for(const key of questions){
    try{
      const q=existingQuestion(root,key);
      if(!q)throw Error("missing ticket");
      if(q.phase==="ready"||q.phase==="waiting")s.openQuestions++;
      else if(q.phase==="held")s.held++;
      else if(q.phase==="received")s.received++;
      else if(q.phase==="rejected")s.rejected++;
      else s.invalidQuestions++;
    }catch{s.invalidQuestions++}
  }
  const dir=retryDir(root);
  const markers=fs.existsSync(dir)?fs.readdirSync(dir):[];
  const pendingQuestions=markers.filter(n=>/^[a-f0-9]{64}\.json$/.test(n)).length;
  const uncertainQuestions=markers.filter(n=>/^[a-f0-9]{64}\.json\.claimed$/.test(n)).length;
  return {...s,pendingQuestions,uncertainQuestions,recoveredQuestions:recovered.size,cases:cases.size,
    incomplete:incomplete.size,waitingImages:waiting.size,sets:sets.size,slots:sets.size*20};
}

export function captureLines(root:string):string[] {
  const heading="## 上架过程中留存的学习证据";
  try{
    const s=captureStats(root);
    return [heading,"",
      "仅统计启用收据后有凭证的正式任务。去重场景案例 "+s.cases+" 个，未选足五个场景 "+s.incomplete+" 个，尚未匹配完整成图 "+s.waitingImages+" 个。未完成生产、重选文案或归档失败均可能造成缺口。","",
      "成图归档 "+s.sets+" 组，共 "+s.slots+" 个位置，有核实过的视觉审查记录 "+s.verified+" 个。归档不代表审核通过、训练有效或销量提高。","",
      "场景老师问题按原题去重，待处理 "+s.openQuestions+"，暂停 "+s.held+"，已接收 "+s.received+"，隔离 "+s.rejected+"，无法核对 "+s.invalidQuestions+"。","",
      "本地入队失败的原题按题目去重，空闲时已恢复 "+s.recoveredQuestions+" 个，待核对 "+s.pendingQuestions+" 个，恢复结果不确定、停止重试 "+s.uncertainQuestions+" 个。","",
      "历史尝试中场景归档失败 "+s.caseFailures+" 次，老师入队失败 "+s.queueFailures+" 次，未启用提问 "+s.disabled+" 次，成图缺案例 "+s.missingCases+" 次、归档失败 "+s.imageFailures+" 次。异常收据或案例 "+s.invalid+" 条，无法核对图集 "+s.invalidSets+" 组。",""];
  }catch{return [heading,"","本次无法核对生产学习收据，未认定新增成果。",""]}
}
