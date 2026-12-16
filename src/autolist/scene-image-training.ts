import fs from "node:fs";
import path from "node:path";
import { atomicWriteJson,atomicWriteFile } from "../utils/atomic-file.js";
import { digest,loadCase } from "./scene-learning.js";
import { eligible } from "./scene-selection-rules.js";
import { sceneLessonPrompt } from "./scene-demand-rules.js";
import type { SceneSlot } from "./scene-feedback-action.js";

type Evidence=SceneSlot & {id:string; audit:null|{
  verified:boolean;productVisible:boolean;productDominant:boolean;brandFrameClear:boolean;
  brandFrameBreathingRoom:boolean;needMatch:boolean;environmentMatch:boolean;
  interactionMatch:boolean;location:string;
}};
const hash=/^[a-f0-9]{64}$/;
export function imageDataset(root:string,version:string){
  const dir=path.join(root,"images");
  const files=fs.existsSync(dir)?fs.readdirSync(dir).filter(f=>/^[a-f0-9]{64}\.json$/.test(f)).sort():[];
  const samples=new Map<string,{product:string;caseId:string;set:string;id:string;line:string;split:string}>();
  const excluded=new Set<string>();
  const failures:string[]=[];
  let rounds=0;
  for(const file of files){
    try{
      const {caseId,records,checksum}:{caseId:string;records:Evidence[];checksum:string}=
        JSON.parse(fs.readFileSync(path.join(dir,file),"utf8"));
      const c=loadCase(root,caseId);
      if(c.version!==version||c.lesson||!c.batch||!c.record||!c.promptHash||c.selected.length!==5||
        c.taskId.startsWith("trial-") || records.length!==20||
        checksum!==digest(JSON.stringify({caseId,records})))throw Error("Unverified evidence");
      const product=digest(c.product.trim().toLowerCase());
      const split=parseInt(product.slice(0,8),16)%5===0?"holdout":"train";
      for(const [i,id] of c.selected.entries()){
        rounds++;
        const item=c.reviewed.find(r=>r.id===id);
        if(!item||!eligible(item))continue;
        const scene=item.scene;
        const key=digest(product+JSON.stringify(scene));
        const feedback=path.join(root,"feedback",digest(caseId+":"+id)+".json");
        const verdict=fs.existsSync(feedback)?JSON.parse(fs.readFileSync(feedback,"utf8")).verdict:null;
        if(verdict==="reject"){excluded.add(key);continue;}
        const shots=records.slice(i*4,i*4+4);
        const passed=shots.every((s,j)=>{
          const a=s.audit;
          return s.slot===4*i+j+1&&s.id===id&&s.round===i+1&&hash.test(s.rawImageDigest||"")&&hash.test(s.imageDigest)&&
            a?.verified&&a.productVisible&&a.productDominant&&a.needMatch&&a.environmentMatch&&a.interactionMatch&&
            a.brandFrameClear&&a.brandFrameBreathingRoom&&a.location===scene.locationConcept;
        });
        if(!passed || new Set(shots.map(s=>s.rawImageDigest)).size!==4 ||
          (item.total<90&&verdict!=="accept"))continue;
        const messages=[{role:"user",content:sceneLessonPrompt(c.product,c.task,scene.locationConcept)},
          {role:"assistant",content:JSON.stringify(scene)}];
        samples.set(key,{product,caseId,id,set:file.slice(0,-5),split,line:JSON.stringify({messages})});
      }
    }catch{failures.push(file);}
  }
  for(const key of excluded)samples.delete(key);
  const rows=[...samples.values()];
  const train=rows.filter(r=>r.split==="train"),holdout=rows.filter(r=>r.split==="holdout");
  const ready=train.length>=20&&holdout.length>=5&&new Set(train.map(r=>r.product)).size>=4&&
    new Set(holdout.map(r=>r.product)).size>=1;
  const key=digest(JSON.stringify([version,rows.map(r=>r.line)]));
  const dataset=path.join(root,"image-training",key);
  const summary={version,key,rounds,ready,sets:files.length,failures,train:train.length,holdout:holdout.length};
  for(const [split,items] of Object.entries({train,holdout})){
    atomicWriteFile(path.join(dataset,split+".jsonl"),items.map(r=>r.line+"\n").join(""));
  }
  atomicWriteJson(path.join(dataset,"manifest.json"),{...summary,origin:"visual feedback",sources:rows.map(({line,...r})=>r)});
  atomicWriteJson(path.join(root,"image-training","current.json"),summary);
  return {...summary,dataset};
}
