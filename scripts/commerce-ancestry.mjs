// Check retained evidence before reading an ancestor into the trainer.
import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";
import {digest,library} from "../dist/src/autolist/scene-learning.js";
import {read,load,vault} from "./shop-study-collect.mjs";
import {isBound} from "./commerce-self-check.mjs";
import {retainedCourse,receiptPath,verifyReceipt} from "./commerce-teacher.mjs";
import {selectOrigin,increment,verifyLineage,eligibleFields,rehearsalVersion} from "./commerce-lineage.mjs";
import {checkTensors} from "./commerce-tensor-audit.mjs";
import {evaluate} from "./commerce-training-rules.mjs";
const hash=x=>digest(JSON.stringify(x));
const sum=file=>createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const history=key=>load("training/history/"+key+".json");

function inspect(s){
  const teacher=load(receiptPath(s.key));
  if(!teacher||!isBound(load("training/restore/"+s.key+".json"),s))return;
  const {run,data,exam}=retainedCourse(s.key);
  verifyReceipt(exam,teacher);
  const dir=path.join(library,"../commerce/runs",s.key);
  const file=name=>path.join(dir,name);
  const r=read(file("report.json")),v=read(file("replay.json"));
  const manifest=path.join(vault,"manifests",s.manifest);
  if(sum(manifest)!==s.manifest)throw Error("Invalid parent archive");
  const files=new Map(read(manifest));
  for(const name of ["settings.json","report.json","adapter.safetensors","initial.safetensors","readout.safetensors","replay.json","dataset.json"]){
    const id=files.get("commerce/runs/"+s.key+"/"+name);
    if(id!==sum(file(name))||sum(path.join(vault,"objects",id))!==id)throw Error("Changed ancestor evidence");
  }
  const checks=evaluate(data,r);
  if(!checks.qualified||hash(checks.allowed)!==hash(s.checks.allowed)||hash(checks.after)!==hash(s.checks.after)||
    hash(checks.control)!==hash(s.checks.control)||r.final!==s.final||r.head?.sha!==s.head||r.final!==v.final||
    r.scoreHash!==v.scoreHash||v.adapter!==s.adapter||r.adapter!==sum(file("adapter.safetensors"))||
    r.head.sha!==sum(file("readout.safetensors"))||!checkTensors(dir,r).recalculated)
    throw Error("Unverified ancestor replay");
  return {run,teacher,data};
}

export function chooseStart(data,batches,live,recall=[]){
  const runs=batches.map(d=>history(d.key));
  const monitor=load("training/forward/monitor.json");
  const source=selectOrigin(data,runs,live,s=>{
    const decision=load("training/forward/decisions/"+s.key+".json");
    if(!live&&(decision?.reason==="rejected"||monitor?.key===s.key&&monitor.reason==="regression"))return;
    return inspect(s);
  });
  if(source.parent){
    const prior=batches.find(d=>d.key===source.parent);
    source.parentHead=runs.find(s=>s.key===source.parent).head;
    if(!source.parentHead)throw Error("Unverified parent head");
    source.rehearsal=rehearsalVersion;
    source.updateImages=increment(data.train,prior.train,recall,source.rehearsal);
  }
  return source;
}

// Recheck from immutable artifacts during audit, never from today's live pointer.
export function auditOrigin(s,data,settings,r){
  if((s.parent??null)!==settings.parent||r.parent!==settings.parent||s.initial!==r.initial||s.continuation!==settings.continuation)
    throw Error("Changed lineage");
  if(!settings.continuation)return;
  const parent=settings.parent;
  if(s.parentHead!==settings.parentHead||s.incumbent!==settings.incumbent||s.updated!==r.examples||s.parentFinal!==settings.parentFinal||
     s.parentAdapter!==settings.parentAdapter||s.parentTeacher!==settings.parentTeacher||
     hash(s.parentFields??[])!==hash(settings.parentFields??[]))throw Error("Changed continuation receipt");
  if(!parent)return verifyLineage(data,settings,r);
  if(!/^[a-f0-9]{64}$/.test(parent))throw Error("Unknown ancestor");
  const prior=history(parent),evidence=inspect(prior);
  if(!evidence||prior.finished>s.at||evidence.teacher.at>s.at||hash(evidence.teacher)!==settings.parentTeacher||
    !Array.isArray(settings.parentFields)||!settings.parentFields.length||
    !settings.incumbent&&hash(eligibleFields(evidence.run,evidence.teacher))!==hash(settings.parentFields))
    throw Error("Ineligible continuation");
  return verifyLineage(data,settings,r,prior,evidence.data);
}
