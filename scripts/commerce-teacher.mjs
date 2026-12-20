import fs from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {webDirectory} from "../dist/src/autolist/scene-web-queue.js";
import {library,digest} from "../dist/src/autolist/scene-learning.js";
import {load,save,root,read,busy} from "./shop-study-collect.mjs";
import {pairedReview,measured,declines} from "./commerce-progress.mjs";
import {isBound,trusted} from "./commerce-self-check.mjs";
import {makeExam,judge,envelope,verifyJudgment,teacherPolicy,exerciseFrom,lessonId} from "./commerce-teacher-rules.mjs";

export const receiptPath=key=>"training/teacher/"+key+".json";
const examKey=exam=>digest(JSON.stringify([teacherPolicy,exam.key,exam.ticket]));
const valid=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
const hash=x=>digest(JSON.stringify(x));
export function queueExam(dir,exam,now=Date.now(),kind="commerce"){
  if(!["commerce","scene-pair"].includes(kind))throw Error("local-job");
  const key=examKey(exam);
  const directory=path.join(webDirectory(dir),"questions");
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  const file=path.join(directory,key+".json");
  if(fs.existsSync(file))return key;
  const tmp=path.join(directory,randomUUID()+".tmp");
  fs.writeFileSync(tmp,JSON.stringify({kind,key,caseId:exam.key,phase:"ready",
    ticket:exam.ticket,request:digest(exam.prompt),created:now}),{flag:"wx",mode:0o600});
  try{fs.linkSync(tmp,file)}catch(e){if(e.code!=="EEXIST")throw e}
  finally{fs.unlinkSync(tmp)}
  return key;
}
// Only classify a broken ballot. Never repair, interpret or run the text.
// Unknown tickets, platform notices and unrelated prose must still stop the queue.
export function malformedBallot(text,ticket){
  if(typeof text!=="string"||text.length>2048||!/^[a-f0-9]{24}$/.test(ticket))return false;
  const body=text.trim().replace(/^(?:json\s*\n|```(?:json)?\s*\n)/i,"").replace(/\n```$/,"");
  if(/^\{\s*"ticket"/.test(body)&&body.includes('"votes"')&&body.includes('"'+ticket+'"')&&
     /^\{\s*"ticket"\s*:\s*"[a-f0-9]{24}"\s*,\s*"votes"\s*:\s*\{[ABTXUabtxu1-7\s",:?\[\]]*\}\s*\}$/.test(body))return true;
  const match=/^\{\s*"ticket"\s*:\s*"([a-f0-9]{24})"\s*,\s*"votes"\s*:\s*\[([\s\S]*)\]\s*\}$/.exec(body);
  if(!match||match[1]!==ticket)return false;
  return /^[ABTXUabtxu\s",.()'?\[\]]*$/.test(match[2].replace(/\.replace\(/g,"("));
}
export function question(job,exam,prior,write){
  if(!exam||job.kind!=="commerce"||job.caseId!==exam.key||job.key!==examKey(exam)||
     job.ticket!==exam.ticket||job.request!==digest(exam.prompt))throw Error("local-job");
  const done=prior();
  if(done)verifyReceipt(exam,done);
  return {ticket:exam.ticket,prompt:exam.prompt,done:!!done,receipt:done?hash(done):undefined,receive(text,meta){
    if(![meta.topic,meta.reply].every(valid)||!Number.isSafeInteger(meta.attempted)||
       meta.at<meta.attempted||prior())throw Error("missing-receipt");
    let result;
    try{result=judge(exam,text)}catch{
      // Only a stable, authenticated ballot with malformed choice codes can be quarantined.
      // Any uncertain identity, platform text or unexpected content retains the full hold.
      let response;
      try{response=envelope(text)}catch{}
      if(malformedBallot(text,exam.ticket)||(response?.ticket===exam.ticket&&Object.keys(response).length===2&&
          Array.isArray(response.votes)&&response.votes.every(v=>typeof v==="string"&&/^[ABTXU ]{0,32}$/i.test(v))))return null;
      throw Error("invalid-reply");
    }
    const receipt={...meta,result};
    verifyReceipt(exam,receipt);
    write(receipt);
    return hash(receipt);
  }};
}
export function verifyReceipt(exam,receipt){
  verifyDelivery(exam,receipt);
  return verifyJudgment(exam,receipt.result);
}
export function verifyDelivery(exam,receipt){
  if(!exam||![receipt?.topic,receipt?.reply].every(valid)||
    !Number.isSafeInteger(receipt.attempted)||!Number.isSafeInteger(receipt.at)||
    receipt.at<receipt.attempted)throw Error("Invalid teacher receipt");
  if(exam.named&&(!receipt.observed||!receipt.timing))throw Error("Missing teacher timing");
  if(receipt.observed!==undefined&&(!Number.isSafeInteger(receipt.observed)||receipt.observed<receipt.attempted||
      receipt.at-receipt.observed<5000))throw Error("Unstable teacher answer");
  if(receipt.timing!==undefined){
    const actions=receipt.timing;
    if(!Array.isArray(actions)||actions.slice(-2).map(t=>t.step).join()!=="input,submit"||
      actions.some(t=>!Number.isInteger(t.requested)||t.requested<3000||t.requested>5000||!(t.elapsed>=t.requested))||
      actions.some((t,i)=>i>0&&t.at<actions[i-1].at+t.requested-1))throw Error("Missing teacher wait");
  }
}

export function course(key){
  if(!valid(key))throw Error("local-job");
  const run=load("training/history/"+key+".json");
  if(!run||run.key!==key||!isBound(load("training/restore/"+key+".json"),run))throw Error("local-job");
  const folder=path.join(library,"../commerce/runs",key);
  const data=read(path.join(folder,"dataset.json"));
  const result=read(path.join(folder,"report.json"));
  if(run.adapter!==result.adapter||result.key!==key||result.dataset!==digest(fs.readFileSync(path.join(folder,"dataset.json"),"utf8"))||
     hash(result.diagnostics??{})!==hash(run.diagnostics??{}))throw Error("local-job");
  return {run,data,exam:makeExam(run,data)};
}
// Same-item comparisons are only a veto at enrollment and re-authorization.
// Always reconstruct the teacher exam from the original unfiltered checkpoint.
export function retainedCourse(key){
  const original=course(key);
  const {run,data}=original;
  if(!data.objective)return original;
  const dir=path.join(library,"../commerce/runs",key);
  const raw=fs.readFileSync(path.join(dir,"settings.json"),"utf8");
  const report=read(path.join(dir,"report.json"));
  if(report.settings!==digest(raw))throw Error("Changed comparison settings");
  const previous=JSON.parse(raw).classSource;
  if(!previous){
    if(run.evidence?.reason==="new-method")return original;
    throw Error("Missing comparison source");
  }
  if(!valid(previous)||previous===key)throw Error("Invalid comparison source");
  const prior=load("training/history/"+previous+".json");
  if(prior?.key!==previous||!(prior.finished<=run.at)||prior.readout!==run.readout)
    throw Error("Unverified comparison source");
  const lost=declines(pairedReview(measured(prior),measured(run)));
  const allowed=run.checks.allowed.filter(k=>!lost.includes(k));
  return {...original,run:{...run,checks:{...run.checks,allowed}}};
}
export function specialty(job,dir){
  if(dir!==library)throw Error("local-job");
  const {exam}=course(job.caseId);
  const rel=receiptPath(job.caseId);
  return question(job,exam,()=>load(rel),value=>{
    save(rel,value);
    save("training/latest-teacher.json",{key:exam.key,at:value.at,receipt:hash(value)});
  });
}
// Only the login worker enrolls a measured checkpoint. CLI tests and old scene tasks never dispatch it.
export function prepareTeacher(){
  const state=load("training/state.json");
  if(!trusted(load("training/self-check.json"),state)||busy()||
     [root,library].some(d=>fs.existsSync(path.join(d,"pause-training"))))return "deferred";
  const {exam}=course(state.key);
  if(!exam)return "insufficient";
  const prior=load(receiptPath(state.key));
  if(prior){verifyReceipt(exam,prior);return "received"}
  queueExam(library,exam);
  return "ready";
}

export function correctionPlan(batches,pool){
  const spent=new Set();
  for(const d of batches)for(const row of d.train)
    for(const i of row.teacherFocus??[])spent.add(lessonId(row,i));
  for(const d of batches.slice().reverse()){
    if(!d.review)continue;
    const receipt=load(receiptPath(d.key));
    if(!receipt)continue;
    const {exam}=course(d.key);
    const verdict=verifyReceipt(exam,receipt);
    const rows=exerciseFrom(d,verdict,pool,spent);
    if(rows.length)return {source:d.key,receipt:hash(receipt),rows};
  }
}

export function correctionScore(data,answers){
  if(!data.teacher)return;
  const results=new Map(answers.map(x=>[x.image,x.prediction]));
  const per={};
  let correct=0,count=0;
  for(const row of data.train)for(const k of row.teacherFocus??[]){
    const guess=results.get(row.image)?.[k];
    if(!Number.isInteger(guess))throw Error("Missing teacher recheck");
    const hit=Number(row.y[k]===guess);
    const group=per[k]??={correct:0,count:0};
    group.correct+=hit;
    group.count++;
    count++;
    correct+=hit;
  }
  if(!count||count!==data.teacher.fields)throw Error("Unverified teacher recheck");
  return {count,correct,per};
}

export function verifyCorrection(data,prior,run,receipt,spent){
  const marked=data.train.filter(r=>r.teacherFocus?.length);
  if(!data.teacher){
    if(marked.length)throw Error("Untraceable teacher focus");
    return;
  }
  if(!prior||data.teacher.source!==prior.key||hash(receipt)!==data.teacher.receipt)throw Error("Missing teacher receipt");
  const result=verifyReceipt(makeExam(run,prior),receipt);
  const validRows=exerciseFrom(prior,result,data.train,spent);
  if(!marked.length||marked.length!==data.teacher.targeted||validRows.length!==marked.length||
     marked.some(r=>!validRows.some(v=>v.image===r.image&&hash(v.teacherFocus)===hash(r.teacherFocus))))
    throw Error("Unverified corrections");
  let count=0;
  for(const r of marked)for(const i of r.teacherFocus){
    const task=lessonId(r,i);
    if(spent.has(task))throw Error("Repeated teacher correction");
    spent.add(task);
    count++;
  }
  if(count!==data.teacher.fields)throw Error("Unknown teacher correction count");
}
