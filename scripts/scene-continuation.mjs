import fs from "node:fs";
import path from "node:path";
import {digest,isHoldout} from "../dist/src/autolist/scene-learning.js";
import {validId,readRelease,reviewStamp,suiteId} from "../dist/src/autolist/scene-release.js";
import {beats} from "./scene-exam.mjs";

const read=f=>JSON.parse(fs.readFileSync(f,"utf8"));
const hash=x=>digest(JSON.stringify(x));

// Bind each line to its original product, evidence and split, including
// product-only questions. A descendant must retain every ancestor row on
// the same side. A removed/relabelled example therefore forces a cold start.
export function sceneScope(data){
  const m=read(path.join(data.dataset,"manifest.json"));
  if(m.origin!=="visual feedback"||m.key!==data.key||m.version!==data.version||m.policy!==data.policy||
     m.rubric!==data.rubric||m.ready!==data.ready||m.failures.length||
     m.sources.length!==m.auxiliary.combinedTrain+m.holdout||m.needSources.length!==m.need.train+m.need.holdout)
    throw Error("Invalid scene evidence");
  const rows=new Set(),seen=new Map();
  for(const split of ["train","holdout"]){
    const left=split==="train";
    const sources=left?m.sources.slice(0,m.auxiliary.combinedTrain):m.sources.slice(m.auxiliary.combinedTrain);
    const cases=new Set(sources.map(s=>s.caseId));
    for(const s of sources){
      if(s.split!==split||isHoldout(s.product)===left||!s.raw.length||s.raw.length!==s.slots.length)
        throw Error("Invalid scene split");
      for(const key of [s.product,...s.raw,...(s.recordKey?[s.recordKey]:[])]){
        if(!validId(key)||seen.has(key)&&seen.get(key)!==split)throw Error("Scene evidence overlap");
        seen.set(key,split);
      }
    }
    const needs=left?m.needSources.slice(0,m.need.train):m.needSources.slice(m.need.train);
    if(needs.some(k=>!cases.has(k)))throw Error("Unbound scene question");
    for(const [type,ids] of [[split,sources],["need-"+split,needs]]){
      const file=type+".jsonl",text=fs.readFileSync(path.join(data.dataset,file),"utf8");
      const lines=text.trimEnd().split("\n");
      if(digest(text)!==data.filesHash[file]||lines.length!==ids.length)throw Error("Changed scene rows");
      ids.forEach((id,i)=>rows.add(hash([type,id,lines[i]])));
    }
  }
  return {rows,scope:hash(["scene-generation-v1",m.version,m.policy,m.rubric,m.ready,m.key,[...rows].sort()])};
}

// A trial alone has no right to seed training. Re-read the blind exam and
// current four-shot health; a superseded review never confers approval.
export function activeScene(root,data){
  if(!data.ready||fs.existsSync(path.join(root,"pause-adapters")))return null;
  const s=readRelease(root),key=s.active,h=data.health[key];
  if(!key||s.reviewedStamp!==reviewStamp(root)||s.blocked.includes(key)||!s.examined.includes(key)||
    !(h?.products>=3&&h.total>=12&&h.pass/h.total>=0.95&&h.wins>=2&&h.losses===0&&h.rejected===false))return null;
  const events=s.events.filter(e=>e.key===key);
  const trial=events.at(-2);
  if(events.at(-1)?.decision!=="promote"||trial?.decision!=="trial"||
    path.dirname(trial.report)!==path.join(root,"exams",suiteId))return null;
  const r=read(trial.report);
  if(path.basename(trial.report)!==key+"-"+hash(r)+".json"||r.suite!==suiteId||r.key!==key||
    r.passed!==true||!beats(r.scores.candidate,r.scores.base)||
    r.incumbent&&!beats(r.scores.candidate,r.scores.incumbent))return null;
  return key;
}
