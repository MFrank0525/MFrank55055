import { POSTER_RUBRIC, type PosterScore } from "./poster-score-rules.js";
import fs from "node:fs";
import path from "node:path";
import { atomicWriteJson,atomicWriteFile } from "../utils/atomic-file.js";
import { digest,loadCase,productKey,isHoldout } from "./scene-learning.js";
import { eligible } from "./scene-selection-rules.js";
import { sceneEvidencePolicy,sceneExample,needLessons,productIdentity,disjoint,sceneDigest,type SceneSample } from "./scene-evidence.js";
export {sceneEvidencePolicy};
import { outcomes } from "./scene-compass.js";
import { examProducts } from "./scene-exam-rules.js";
import { readImageSet } from "./scene-feedback-action.js";
import type { Health } from "./scene-release.js";
import type { SceneSlot } from "./scene-feedback-action.js";

type Evidence=SceneSlot & {id:string; audit:null|{
  score?:PosterScore;verified:boolean;diverse:boolean|null;productVisible:boolean;productDominant:boolean;brandFrameClear:boolean;
  brandFrameBreathingRoom:boolean;needMatch:boolean;environmentMatch:boolean;
  interactionMatch:boolean;location:string;productMatchesReference:boolean;copyMatch:boolean;
}};
const hash=/^[a-f0-9]{64}$/;
export const trainingMinimum={train:20,holdout:5,trainProducts:4,holdoutProducts:1};
export function trainingGap(counts:Partial<typeof trainingMinimum>,lastCount=0){
  const goal={...trainingMinimum,train:Math.max(trainingMinimum.train,lastCount+10)};
  const fields=Object.keys(goal) as (keyof typeof goal)[];
  return Object.fromEntries(fields.map(k=>[k,Math.max(0,goal[k]-(counts[k]??0))]));
}
export function imageDataset(root:string,version:string,{persist=true}={}){
  const dir=path.join(root,"images");
  const files=fs.existsSync(dir)?fs.readdirSync(dir).filter(f=>/^[a-f0-9]{64}\.json$/.test(f)).sort():[];
  const samples=new Map<string,SceneSample>(),single=new Map<string,SceneSample>();
  const excluded=new Set<string>();
  const failures:string[]=[];
  const signals=outcomes(root);
  const stats=new Map<string,{products:Set<string>;wins:Set<string>;losses:Set<string>;shots:Map<string,boolean>;rejected:boolean}>();
  const rejected = { unverified: 0, repeated: 0, quality: 0, humanOrMarket: 0, lowSceneScore: 0 };
  let rounds=0,excludedHoldout=0;
  for(const file of files){
    try{
      const set=file.slice(0,-5);
      const {caseId,records}:{caseId:string;records:Evidence[]}=readImageSet(root,set);
      const c=loadCase(root,caseId);
      if(c.version!==version||c.lesson||c.taskId.startsWith("trial-")||
          examProducts.some(q=>productIdentity(q.product)===productIdentity(c.product)))continue;
      if(!c.batch||!c.record||!c.promptHash||c.selected.length!==5)throw Error("Unverified evidence");
      const product=productIdentity(c.product);
      const split=isHoldout(product)?"holdout":"train";
      for(const [i,id] of c.selected.entries()){
        rounds++;
        const item=c.reviewed.find(r=>r.id===id);
        if(!item||!eligible(item))continue;
        const scene=item.scene;
        const key=sceneDigest(product,scene);
        const feedback=path.join(root,"feedback",digest(caseId+":"+id)+".json");
        const verdict=fs.existsSync(feedback)?JSON.parse(fs.readFileSync(feedback,"utf8")).verdict:null;
        const shots=records.slice(i*4,i*4+4);
        const evidence=shots.flatMap(s=>[...signals.get(set+":"+s.slot)??[]]);
        const lost=evidence.includes("loss"),won=evidence.includes("win")&&!lost;
        const passes=shots.map((s,j)=>{
          const a=s.audit;
          return s.slot===4*i+j+1&&s.id===id&&s.round===i+1&&hash.test(s.rawImageDigest||"")&&hash.test(s.imageDigest)&&
            a?.score?.rubric===POSTER_RUBRIC && a.score.eligible===true && a.verified===true&&a.diverse===true&&a.productMatchesReference===true&&a.copyMatch===true&&
            a.productVisible&&a.productDominant&&a.needMatch&&a.environmentMatch&&a.interactionMatch&&
            a.brandFrameClear&&a.brandFrameBreathingRoom&&a.location===scene.locationConcept;
        });
        const unique = shots.every(s => records.filter(r =>
          r.rawImageDigest === s.rawImageDigest || r.imageDigest === s.imageDigest).length === 1);
        const source=c.challengers?.[id];
        if(source?.source==="adapter"&&hash.test(source.caseId)){
          const adapter=source.caseId;
          if(!stats.has(adapter))stats.set(adapter,{products:new Set(),wins:new Set(),losses:new Set(),shots:new Map(),rejected:false});
          const h=stats.get(adapter)!;
          h.rejected ||= verdict==="reject";
          if(lost)h.losses.add(product);
          if(won&&unique&&passes.every(Boolean))h.wins.add(product);
          if(unique&&shots.every(s=>s.audit?.verified&&s.audit.score?.rubric===POSTER_RUBRIC&&typeof s.audit.diverse==="boolean"&&
              typeof s.audit.productMatchesReference==="boolean"&&typeof s.audit.copyMatch==="boolean")){
            for(const [j,s] of shots.entries()){
              if(!s.rawImageDigest)continue;
              h.shots.set(s.rawImageDigest,h.shots.get(s.rawImageDigest)!==false&&!!passes[j]);
            }
            h.products.add(product);
          }
        }
        if(verdict==="reject"||lost){excluded.add(key);rejected.humanOrMarket++;continue;}
        // Never change a prior split when canonicalization matches a different
        // fold. Negative feedback and health checks above still apply.
        if(isHoldout(product)!==isHoldout(productKey(c.product))){rejected.unverified++;continue;}
        if(shots.some(s=>!s.audit?.verified || s.audit.score?.rubric!==POSTER_RUBRIC || s.audit.score.total===null)){
          rejected.unverified++;continue;
        }
        if(!unique){rejected.repeated++;continue;}
        const full=passes.every(Boolean);
        if(!full)rejected.quality++;
        if(!passes.some(Boolean))continue;
        if(item.total<90&&(verdict!=="accept"&&!won||!full)){rejected.lowSceneScore++;continue;}
        const line=sceneExample(c.product,c.task,scene);
        if(!line){rejected.unverified++;continue;}
        if(!full&&split==="holdout"){excludedHoldout++;continue;}
        // A partial group can teach one scene once. It cannot provide a
        // validation answer, a market win, or a successful four-image group.
        const checked=shots.filter((_,j)=>passes[j]);
        const row:SceneSample={product,caseId,id,set,split,line,name:c.product,task:c.task,
          slots:checked.map(s=>s.slot),raw:checked.map(s=>s.rawImageDigest!),
          recordKey:/^rec[a-zA-Z0-9]{8,}$/.test(c.record)?digest("record/"+c.record):undefined};
        (full?samples:single).set(key,row);
      }
    }catch{failures.push(file);}
  }
  for(const key of excluded){samples.delete(key);single.delete(key);}
  for(const key of samples.keys())single.delete(key);
  const all=[...samples.values(),...single.values()];
  const rows=disjoint(all).sort((a,b)=>a.product.localeCompare(b.product)||a.id.localeCompare(b.id));
  rejected.repeated+=all.length-rows.length;
  const additions=rows.filter(r=>r.slots.length<4);
  const train=rows.filter(r=>r.split==="train"),holdout=rows.filter(r=>r.split==="holdout");
  const strict=train.filter(r=>r.slots.length===4),needs=needLessons(rows);
  const counts={train:strict.length,holdout:holdout.length,trainProducts:new Set(strict.map(r=>r.product)).size,
    holdoutProducts:new Set(holdout.map(r=>r.product)).size};
  const ready=!failures.length&&Object.values(trainingGap(counts)).every(n=>n===0);
  const combined={...counts,train:train.length,trainProducts:new Set(train.map(r=>r.product)).size};
  const auxiliary={passingImages:additions.reduce((n,r)=>n+r.slots.length,0),train:additions.length,excludedHoldout,
    products:new Set(additions.map(r=>r.product)).size,combinedTrain:combined.train,combinedProducts:combined.trainProducts,
    eligible:!failures.length&&needs.train.length>0&&needs.holdout.length>0&&Object.values(trainingGap(combined)).every(n=>n===0)};
  const need={train:needs.train.length,holdout:needs.holdout.length,conflicts:needs.conflicts};
  const lines={train,holdout,"need-train":needs.train,"need-holdout":needs.holdout};
  const filesHash=Object.fromEntries(Object.entries(lines).map(([part,items])=>
    [part+".jsonl",digest(items.map(r=>r.line+"\n").join(""))]));
  const key=digest(JSON.stringify([sceneEvidencePolicy,version,counts,filesHash]));
  const dataset=path.join(root,"image-training",key);
  const health:Record<string,Health>={};
  for(const [adapter,h] of stats)health[adapter]={products:h.products.size,pass:[...h.shots.values()].filter(Boolean).length,
    total:h.shots.size,rejected:h.rejected,wins:h.wins.size,losses:h.losses.size};
  const summary={version,key,health,rounds,rejected,rubric:POSTER_RUBRIC,policy:sceneEvidencePolicy,
    ready,sets:files.length,failures,...counts,auxiliary,need};
  if(!persist)return {...summary,dataset,filesHash};
  for(const [split,items] of Object.entries(lines)){
    atomicWriteFile(path.join(dataset,split+".jsonl"),items.map(r=>r.line+"\n").join(""));
  }
  const sources=[...train,...holdout].map(({line,name,task,...r})=>r);
  atomicWriteJson(path.join(dataset,"manifest.json"),{...summary,origin:"visual feedback",sources,
    needSources:[...needs.train,...needs.holdout].map(r=>r.caseId)});
  atomicWriteJson(path.join(root,"image-training","current.json"),summary);
  return {...summary,dataset,filesHash};
}
