import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {atomicWriteJson} from "../dist/src/utils/atomic-file.js";
import {library,digest} from "../dist/src/autolist/scene-learning.js";
import {root,vault,load,save,read,active,background,busy} from "./shop-study-collect.mjs";
import {reviewVersion} from "./shop-study-quality.mjs";
import {verifiedLabel} from "./shop-study-validate.mjs";
import {orderedReports} from "./shop-study-learn.mjs";
import {reviewDeployment} from "./commerce-deployment.mjs";
import {liveUse} from "./commerce-clearance.mjs";
import {trusted} from "./commerce-self-check.mjs";
import {chooseStart,auditOrigin} from "./commerce-ancestry.mjs";
import {freezeBatch,readBatch,retryBatch} from "./commerce-batch.mjs";
import {verifyLineage} from "./commerce-lineage.mjs";
import {trainingFocus} from "./commerce-classes.mjs";
import {workEvidence} from "./commerce-progress.mjs";
import {planPractice} from "./commerce-practice.mjs";
import {pastQuestions,scorePast,trainingRecall} from "./commerce-teacher-rules.mjs";
import {correctionPlan,correctionScore} from "./commerce-teacher.mjs";
import {planTraining,partitionHistory,cohorts,expirePerformance,refreshEvidence} from "./commerce-curriculum.mjs";
import {checkTensors} from "./commerce-tensor-audit.mjs";
import {inventory,receipt} from "./commerce-audit.mjs";
import {protect,ensureWeights} from "./shop-study-backup.mjs";
import {makeSet,needsTraining,evaluate,fields,base,schema,hasRecall} from "./commerce-training-rules.mjs";

const home=path.dirname(library);
export const store=path.join(home,"commerce");
const python=path.join(home,"venv/bin/python");
const statePath="training/state.json";
const sum=f=>createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const valid=s=>typeof s==="string"&&/^[a-f0-9]{64}$/.test(s);
const paused=()=>fs.existsSync(path.join(library,"pause-training"))||fs.existsSync(path.join(root,"pause-training"));
export function observations(stores=orderedReports(load("sequence.json"))){
  const rows=[];
  for(const shop of stores){
    if(shop.compass===null&&!shop.deferred)continue;
    for(const r of shop.rows){
      const pic=load("lessons/"+digest(r.img.split("/").pop())+".json");
      if(!pic||!valid(pic.image))continue;
      const original=load("vision/"+pic.image+".json");
      if(!original||original.image!==pic.image||JSON.stringify(original.study)!==JSON.stringify(pic.study))continue;
      rows.push({name:r.name,code:r.code,id:r.id,at:r.at,fresh:r.fresh,signals:r.signals,image:pic.image,study:pic.study});
    }
  }
  return rows;
}
export function dataset(){
  const frozen=load("training/fold.json");
  if(!frozen&&[root,vault].some(d=>fs.existsSync(path.join(d,"training/fold.json"))))throw Error("Missing frozen split");
  const prior=load("training/examples.json")??[];
  const stores=orderedReports(load("sequence.json"));
  const records=refreshEvidence(prior,observations(stores),stores);
  if(digest(JSON.stringify(prior))!==digest(JSON.stringify(records)))save("training/examples.json",records);
  const now=Date.now();
  const checked=records.flatMap(row=>{
    const checked=verifiedLabel(row);
    return checked?[{...expirePerformance(row,now),...checked}]:[];
  });
  const data=makeSet(checked,frozen?.fold);
  if(!frozen&&needsTraining(data,{})==="ready")save("training/fold.json",{fold:data.fold,schema});
  return data;
}

export async function runPython(mode,folder,signal,input,vaultOnly=false){
  signal.throwIfAborted();
  if(paused()||busy())throw Error("training paused");
  fs.mkdirSync(store,{recursive:true,mode:0o700});
  const proc=spawn(python,["-u","scripts/commerce-lora.py",mode,folder],{
    stdio:["pipe","pipe","pipe"],timeout:4500000,
    env:{...process.env,HF_HUB_OFFLINE:"1",PYTHONDONTWRITEBYTECODE:"1",COMMERCE_VAULT_ONLY:vaultOnly?"1":"0",
      OLLAMA_MODELS:path.join(store,"no-running-model-required")}});
  const log=fs.openSync(path.join(store,"training.log"),"a",0o600);
  let out="";
  proc.stdout.on("data",buf=>{out=(out+buf.toString()).slice(-65536);fs.writeSync(log,buf)});
  proc.stderr.on("data",buf=>fs.writeSync(log,buf));
  proc.stdin.on("error",()=>{});
  proc.stdin.end(input?JSON.stringify(input):"");
  const cancel=()=>proc.kill("SIGTERM");
  signal.addEventListener("abort",cancel,{once:true});
  const poll=setInterval(()=>{if(paused()||busy())cancel()},250);
  try{
    const code=await new Promise((resolve,reject)=>{proc.once("error",reject);proc.once("close",resolve)});
    signal.throwIfAborted();
    if(code!==0)throw Error(mode+" failed, see private training.log");
    return out.trim().split("\n").at(-1);
  }finally{
    clearInterval(poll);
    signal.removeEventListener("abort",cancel);
    fs.closeSync(log);
  }
}
// A platform hold freezes collection. No platform connection is used for offline training.
function pausedState(){return paused()||busy()}
function lastState(){return load(statePath)??{}}
function folderFor(key){
  if(!valid(key))throw Error("invalid run key");
  return path.join(store,"runs",key);
}
export function verifyReplay(data,folder){
  const r=read(path.join(folder,"report.json")),v=read(path.join(folder,"replay.json"));
  if(!valid(r.adapter)||sum(path.join(folder,"adapter.safetensors"))!==r.adapter||
    sum(path.join(folder,"dataset.json"))!==r.dataset||sum(path.join(folder,"settings.json"))!==r.settings||
    r.schema!==schema||v.base!==base||v.key!==data.key||v.final!==r.final||v.adapter!==r.adapter||
    v.priorCount!==r.priorAnswers?.length||v.predictions!==data.holdout.length||Math.abs(v.after-r.after)>1e-5||r.scoreHash!==v.scoreHash)
    throw Error("unverified cold reload");
  if(data.readout&&(!valid(r.head?.sha)||sum(path.join(folder,"readout.safetensors"))!==r.head.sha||
     v.head!==r.head.sha||v.logitDelta!==r.logitDelta))throw Error("Unverified product readout");
  const settings=read(path.join(folder,"settings.json"));
  if(settings.continuation){
    if(r.continuation!==settings.continuation||r.parent!==settings.parent||
      (settings.parentHead&&(settings.parentHead!==r.head?.sha||r.head.inherited!==settings.parent||
        JSON.stringify(r.head.predictions)!==JSON.stringify(r.reference)))||
      (settings.parent&&(r.initial!==settings.parentFinal||v.parentFinal!==r.initial||
        !Array.isArray(r.reference)||v.referenceHash!==digest(JSON.stringify(r.reference)))))
      throw Error("Unverified reference replay");
  }
  const measured=checkTensors(folder,r);
  if(data.review&&(!measured.recalculated||v.initial!==r.initial||v.changed!==r.changed||
    !Number.isFinite(v.effective)||Math.abs(v.effective-r.effective)>1e-7))throw Error("Missing independent weight proof");
  return {r,checks:evaluate(data,r)};
}
export function brief(data){
  return {key:data.key,fold:data.fold,train:data.train.length,holdout:data.holdout.length,
    review:data.review,method:data.method,objective:data.objective,readout:data.readout,practice:data.practice,teacher:data.teacher,excluded:data.excluded,poolTrain:data.population?.train.length,poolTest:data.population?.holdout.length,added:data.added,
    trainGroups:data.trainGroups,holdoutGroups:data.holdoutGroups};
}
export function historyBatches(){
  const history=path.join(root,"training/history");
  return (fs.existsSync(history)?fs.readdirSync(history):[]).filter(n=>/^[a-f0-9]{64}\.json$/.test(n)).map(n=>{
    const run=load("training/history/"+n);
    if(!run||run.key+".json"!==n)throw Error("Missing historical receipt");
    return run;
  }).sort((a,b)=>a.finished-b.finished).map(run=>{
    const folder=folderFor(run.key);
    const f=path.join(folder,"dataset.json"),r=read(path.join(folder,"report.json"));
    if(r.adapter!==run.adapter||r.dataset!==sum(f))throw Error("Prior input mismatch");
    return read(f);
  });
}
function planBatch(previous,batches,accepted,offline){
  const quality=load("quality-status.json");
  if(!quality||quality.version!==reviewVersion||quality.remaining>0){
    save("training/pending.json",{status:"reviewing",remaining:quality?.remaining});
    return "reviewing";
  }
  const full=dataset();
  const prior=previous.key?read(path.join(folderFor(previous.key),"dataset.json")):null;
  const registry=partitionHistory(batches);
  const normal=planTraining(full,prior,registry);
  const standard=needsTraining(normal,previous,prior?.train);
  const eligible=standard==="waiting-new-samples"?workEvidence(normal,batches):null;
  // Only reconsider a smaller batch if the actual selected pool contains new
  // material. Neither a different ancestor nor a different clock is evidence.
  const why=eligible?.reason==="new-evidence"?"ready":standard;
  const lesson=correctionPlan(batches,full.train.filter(r=>!registry.conflicts("train",r)));
  const exercise=planPractice({data:normal,full,registry,batches,prior,previous,reason:why,offline,lesson,
    reviewing:!!(quality.archive?.waiting||quality.second?.waiting)});
  const data=exercise??normal;
  if(!exercise&&why!=="ready"){
    save("training/pending.json",{...brief(data),status:why});
    return why;
  }
  const evidence=workEvidence(data,batches);
  if(evidence.reason==="insufficient-change"||batches.some(b=>b.key===data.key)){
    save("training/pending.json",{...brief(data),status:"insufficient-change",evidence});
    return "insufficient-change";
  }
  if(previous.failedKey===data.key&&previous.retryAt>Date.now())return "backoff";
  const at=Date.now();
  const focus=previous.nextFocus??Object.keys(fields).map(()=>1);
  const history=pastQuestions(batches);
  const recall=hasRecall(data.readout)?trainingRecall(data,history):undefined;
  const start=chooseStart(data,batches,accepted,recall);
  const settings={...start,focus,...(history.products.length?{priorProducts:history.products}:{})};
  if(recall)settings.recall=recall;
  if(prior?.readout===data.readout&&previous.diagnostics?.trainAnswers?.length){
    settings.classSource=prior.key;
    settings.classFocus=trainingFocus(prior.train,previous.diagnostics.trainAnswers,fields);
  }
  const {plan}=freezeBatch(data,settings,previous.key,evidence,at);
  return {data,settings,evidence,at,plan};
}

export async function trainOne(signal,{offline=false}={}){
  if(pausedState())return "paused";
  const previous=lastState(),pending=load("training/pending.json");
  // Recover an interruption between immutable history and the state pointer.
  if(retryBatch()){
    if(!valid(pending.key))throw Error("Invalid continuation key");
    const done=load("training/history/"+pending.key+".json");
    if(done){
      if(done.key!==pending.key||previous.key!==done.key&&previous.key!==pending.plan.previous)
        throw Error("Conflicting committed batch");
      const {data,settings}=readBatch(pending.plan.previous);
      const folder=folderFor(done.key);
      const {r}=verifyReplay(data,folder);
      auditOrigin(done,data,settings,r);
      if(previous.key!==done.key)save(statePath,done);
      save("training/pending.json",{...brief(data),status:done.status});
      return done.status;
    }
    if(previous.failedKey===pending.key&&previous.retryAt>Date.now())return "backoff";
  }
  if(previous.key&&!trusted(load("training/self-check.json"),previous))return "unverified";
  const batches=historyBatches();
  if(batches.at(-1)?.key!==previous.key)throw Error("Unverified training history");
  const accepted=liveUse()??null;
  const batch=retryBatch()?readBatch(previous.key):planBatch(previous,batches,accepted,offline);
  if(typeof batch==="string")return batch;
  const {data,settings,evidence,at,plan}=batch;
  const {parent,incumbent,continuation,parentFinal,parentAdapter,parentFields,parentTeacher,focus}=settings;
  const origin=parent?batches.find(b=>b.key===parent):null;
  if(parent&&!origin)throw Error("Missing training parent");
  const history=pastQuestions(batches),folder=folderFor(data.key);
  fs.mkdirSync(folder,{recursive:true,mode:0o700});
  const started={...brief(data),at,evidence,plan,parent,incumbent,updated:settings.updateImages?.length??data.train.length};
  save("training/pending.json",{...started,status:"training"});
  try{
    const {writeReport}=await import("./commerce-report.mjs");
    writeReport();
    signal.throwIfAborted();
    for(const [name,content] of [["dataset",data],["settings",settings]]){
      const f=path.join(folder,name+".json");
      if(fs.existsSync(f)&&JSON.stringify(read(f))!==JSON.stringify(content))throw Error("changed training snapshot");
      if(!fs.existsSync(f))atomicWriteJson(f,content);
    }
    if(!fs.existsSync(path.join(folder,"report.json")))await runPython("train",folder,signal);
    const report=read(path.join(folder,"report.json"));
    if(report.parent!==parent||report.adapter===previous.adapter)throw Error("invalid predecessor or repeated weights");
    await runPython("replay",folder,signal);
    const {r,checks}=verifyReplay(data,folder);
    const seed=parent?load("training/history/"+parent+".json"):null;
    verifyLineage(data,settings,r,seed,origin);
    const current=accepted?.key===incumbent?accepted:null;
    const deployment=reviewDeployment(current,{key:data.key,adapter:r.adapter,checks},origin,data,r,at);
    const evaluation=path.join(folder,"evaluation.json");
    const finished=fs.existsSync(evaluation)?read(evaluation).finished:Date.now();
    const result={...brief(data),at,finished,base,schema,evidence,adapter:r.adapter,initial:r.initial,final:r.final,
      continuation,incumbent,parentFinal,parentAdapter,parentFields,parentTeacher,parentHead:settings.parentHead,plan,updated:r.examples,
      resumedSteps:r.resumedSteps??0,checkpointRejected:r.checkpointRejected===true,
      total:r.total,changed:r.changed,delta:r.delta,effective:r.effective,logitDelta:r.logitDelta,
      head:r.head?.sha,headParameters:r.head?.parameters,steps:r.steps,contrasts:r.contrasts,before:r.before,after:r.after,checked:data.holdout.length,checks,cohorts:cohorts(data,r),
      parent,focus,diagnostics:r.diagnostics,correction:correctionScore(data,r.diagnostics?.trainAnswers),
      priorCorrections:scorePast(history,settings,r.priorAnswers),
      status:checks.qualified?"qualified":"quarantined",active:deployment.key,deployment,
      nextFocus:r.trainError.map((v,i)=>1+Math.min(0.5,v/2+(r.diagnostics?.flat[i]?0.1:0)))};
    auditOrigin(result,data,settings,r);
    if(fs.existsSync(evaluation)&&JSON.stringify(read(evaluation))!==JSON.stringify(result))
      throw Error("Changed completed evaluation");
    if(!fs.existsSync(evaluation))atomicWriteJson(evaluation,result);
    signal.throwIfAborted();
    const manifest=protect(signal);
    save("training/history/"+data.key+".json",{...result,manifest});
    save(statePath,{...result,manifest});
    save("training/pending.json",{...brief(data),status:result.status});
    return result.status;
  }catch(error){
    const interrupted=signal.aborted||pausedState();
    const attempts=previous.failedKey===data.key?(previous.attempts??0)+1:1;
    const info={...started,status:interrupted?"yielded":"failed",message:String(error).slice(0,160)};
    save("training/pending.json",info);
    if(!interrupted)save(statePath,{...previous,failedKey:data.key,attempts,retryAt:Date.now()+Math.min(3600000,60000*2**attempts)});
    return info.status;
  }
}
export async function trainTick(options={}){
  if(active()||pausedState())return "busy";
  return background(async signal=>{
    const restored=ensureWeights(signal);
    const before=inventory();
    let status="error";
    try{
      status=await trainOne(signal,options);
      return status;
    }finally{
      const pending=load("training/pending.json");
      receipt("training",before,{status,restored,key:pending?.key,train:pending?.train,holdout:pending?.holdout});
    }
  },5400000);
}

export function status(){
  const s=lastState(),pending=load("training/pending.json");
  return {pending,latest:s.key?{...s,diagnostics:s.diagnostics?{...s.diagnostics,trainAnswers:undefined}:undefined,deployment:s.deployment?{...s.deployment,seen:s.deployment.seen?.length}:null,checks:{original:s.checks.before.mean,adapter:s.checks.after.mean,
    majority:s.checks.naive.mean,weak:s.checks.weak,allowed:s.checks.allowed,shops:s.checks.shops}}:null};
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  if(process.argv[2]==="train"){
    for(let i=0;i<180&&active()&&!busy();i++)await delay(2000);
    const result=await trainTick();
    console.log(result);
    if(result==="failed")process.exitCode=1;
  }
  console.log(JSON.stringify(status(),null,2));
}
