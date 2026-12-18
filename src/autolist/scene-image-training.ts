import { POSTER_RUBRIC, type PosterScore } from "./poster-score-rules.js";
import fs from "node:fs";
import path from "node:path";
import { atomicWriteJson,atomicWriteFile } from "../utils/atomic-file.js";
import { digest,loadCase,productKey,isHoldout } from "./scene-learning.js";
import { eligible } from "./scene-selection-rules.js";
import { sceneLessonPrompt } from "./scene-demand-rules.js";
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
export function imageDataset(root:string,version:string){
  const dir=path.join(root,"images");
  const files=fs.existsSync(dir)?fs.readdirSync(dir).filter(f=>/^[a-f0-9]{64}\.json$/.test(f)).sort():[];
  const samples=new Map<string,{product:string;caseId:string;set:string;id:string;line:string;split:string}>();
  const excluded=new Set<string>();
  const failures:string[]=[];
  const signals=outcomes(root);
  const stats=new Map<string,{products:Set<string>;wins:Set<string>;losses:Set<string>;shots:Map<string,boolean>;rejected:boolean}>();
  const rejected = { unverified: 0, repeated: 0, quality: 0, humanOrMarket: 0, lowSceneScore: 0 };
  let rounds=0;
  for(const file of files){
    try{
      const set=file.slice(0,-5);
      const {caseId,records}:{caseId:string;records:Evidence[]}=readImageSet(root,set);
      const c=loadCase(root,caseId);
      if(c.version!==version||c.lesson||c.taskId.startsWith("trial-")||examProducts.some(q=>q.product===c.product.trim()))continue;
      if(!c.batch||!c.record||!c.promptHash||c.selected.length!==5)throw Error("Unverified evidence");
      const product=productKey(c.product);
      const split=isHoldout(product)?"holdout":"train";
      for(const [i,id] of c.selected.entries()){
        rounds++;
        const item=c.reviewed.find(r=>r.id===id);
        if(!item||!eligible(item))continue;
        const scene=item.scene;
        const key=digest(product+JSON.stringify(scene));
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
        if(shots.some(s=>!s.audit?.verified || s.audit.score?.rubric!==POSTER_RUBRIC || s.audit.score.total===null)){
          rejected.unverified++;continue;
        }
        if(!unique){rejected.repeated++;continue;}
        if(!passes.every(Boolean)){rejected.quality++;continue;}
        if(item.total<90&&verdict!=="accept"&&!won){rejected.lowSceneScore++;continue;}
        const messages=[{role:"user",content:sceneLessonPrompt(c.product,c.task,scene.locationConcept)},
          {role:"assistant",content:JSON.stringify(scene)}];
        samples.set(key,{product,caseId,id,set:file.slice(0,-5),split,line:JSON.stringify({messages})});
      }
    }catch{failures.push(file);}
  }
  for(const key of excluded)samples.delete(key);
  const rows=[...samples.values()];
  const train=rows.filter(r=>r.split==="train"),holdout=rows.filter(r=>r.split==="holdout");
  const counts={train:train.length,holdout:holdout.length,trainProducts:new Set(train.map(r=>r.product)).size,
    holdoutProducts:new Set(holdout.map(r=>r.product)).size};
  const ready=!failures.length&&Object.values(trainingGap(counts)).every(n=>n===0);
  const key=digest(JSON.stringify([version,rows.map(r=>r.line)]));
  const dataset=path.join(root,"image-training",key);
  const health:Record<string,Health>={};
  for(const [adapter,h] of stats)health[adapter]={products:h.products.size,pass:[...h.shots.values()].filter(Boolean).length,
    total:h.shots.size,rejected:h.rejected,wins:h.wins.size,losses:h.losses.size};
  const summary={version,key,health,rounds,rejected,rubric:POSTER_RUBRIC,ready,sets:files.length,failures,...counts};
  for(const [split,items] of Object.entries({train,holdout})){
    atomicWriteFile(path.join(dataset,split+".jsonl"),items.map(r=>r.line+"\n").join(""));
  }
  atomicWriteJson(path.join(dataset,"manifest.json"),{...summary,origin:"visual feedback",sources:rows.map(({line,...r})=>r)});
  atomicWriteJson(path.join(root,"image-training","current.json"),summary);
  return {...summary,dataset};
}
