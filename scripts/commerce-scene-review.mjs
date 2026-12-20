// The primary and its one optional retest share a case, never a ticket or
// receipt. Neither has any authority to change model weights or production.
import fs from "node:fs";
import path from "node:path";
import {library,digest,loadCase} from "../dist/src/autolist/scene-learning.js";
import {webDirectory,webQuestionKey} from "../dist/src/autolist/scene-web-queue.js";
import {root,save,load,busy,read} from "./shop-study-collect.mjs";
import {queueExam,verifyDelivery} from "./commerce-teacher.mjs";
import {teacherPolicy} from "./commerce-teacher-rules.mjs";
import {sceneBallot,sceneCorrection,gradeScenes} from "./commerce-scene-correction.mjs";
export {sceneBallot,sceneCorrection,gradeScenes};

const hash=x=>digest(JSON.stringify(x));
const valid=k=>typeof k==="string"&&/^[a-f0-9]{64}$/.test(k);
const file=id=>"training/scene-review/"+id+".json";
const retest=id=>"training/scene-correction/"+id+".json";
const key=exam=>hash([teacherPolicy,exam.key,exam.ticket]);
const matches=(job,exam)=>job?.kind==="scene-pair"&&job.caseId===exam.key&&job.ticket===exam.ticket&&
  job.key===key(exam)&&job.request===digest(exam.prompt);
function verify(exam,item,source){
  verifyDelivery(exam,item);
  const grade=gradeScenes(exam,JSON.stringify({ticket:item.ticket,votes:item.votes}));
  if(item.source!==source||item.request!==digest(exam.prompt)||!grade||hash(grade.result)!==hash(item.result))
    throw Error("invalid-reply");
}
function received(job,exam,item,source){
  if(!item||!matches(job,exam)||job.phase!=="received"||job.receipt!==hash(item)||
    job.replyHash!==item.reply||job.topic!==item.topic||job.attempted!==item.attempted||
    job.observed!==item.observed)return false;
  verify(exam,item,source);
  return true;
}

export function sceneReviewStore(dir,get,put){
  function rejected(id,item){
    const f=path.join(dir,"feedback",digest(id+":"+item.id)+".json");
    return fs.existsSync(f)&&read(f).verdict!=="accept";
  }
  function rebuild(id){
    const c=loadCase(dir,id),parent=loadCase(dir,c.lesson.parent);
    const first=sceneBallot(id,c,parent);
    if(!first)throw Error("local-job");
    const item=get(file(id));
    return {first,item,derive:()=>sceneCorrection(id,c,parent,item,rejected)};
  }
  function question(job){
    const id=job.caseId;
    if(!valid(id)||job.kind!=="scene-pair")throw Error("local-job");
    const {first,item,derive}=rebuild(id);
    let exam=first,rel=file(id),source;
    if(job.ticket!==first.ticket){
      const primary=read(path.join(webDirectory(dir),"questions",key(first)+".json"));
      if(!received(primary,first,item))throw Error("missing-receipt");
      exam=derive()?.exam;
      rel=retest(id);
      source=hash(item);
    }
    if(!exam||!matches(job,exam))throw Error("local-job");
    const prior=get(rel);
    if(prior)verify(exam,prior,source);
    return {ticket:exam.ticket,prompt:exam.prompt,done:!!prior,receipt:prior?hash(prior):undefined,receive(text,meta){
      if(prior||get(rel))throw Error("missing-receipt");
      let grades;
      try{grades=gradeScenes(exam,text)}catch{throw Error("invalid-reply")}
      if(!grades)return null;
      const receipt={...meta,request:job.request,ticket:exam.ticket,...(source?{source}:{}),...grades};
      verify(exam,receipt,source);
      put(rel,receipt);
      return hash(receipt);
    }};
  }

  function prepareCorrection(jobs){
    const pairs=jobs.filter(j=>j.kind==="scene-pair");
    for(const job of pairs){
      const id=job.caseId;
      // A second job in ANY state closes dispatch, including a rejected answer.
      if(job.phase!=="received"||pairs.some(j=>j.caseId===id&&j.key!==job.key)||get(retest(id)))continue;
      if(!get(file(id)))continue;
      let exam;
      try{
        const {first,item,derive}=rebuild(id);
        if(!received(job,first,item))continue;
        exam=derive()?.exam;
      }catch{
        // Missing or obsolete source material must not stall unrelated lessons.
        console.warn("Scene correction skipped an unverifiable primary ballot.");
        continue;
      }
      if(exam)return queueExam(dir,exam,Date.now(),"scene-pair");
    }
  }
  function lines(jobs){
    const pairs=jobs.filter(j=>j.kind==="scene-pair");
    const id=pairs.at(-1)?.caseId;
    if(!id)return [];
    const {first,item,derive}=rebuild(id);
    const primary=pairs.find(j=>matches(j,first));
    const state=j=>({held:"等待人工处理",rejected:"答卷已隔离",ready:"已入队",waiting:"等待答卷"}[j?.phase]??"等待核对回执");
    if(!received(primary,first,item))return ["场景练习换位盲评"+state(primary)+"。",""];
    const line=(key,name)=>{
      const v=item.result[key];
      return name+"胜 "+v.win+"、负 "+v.loss+"、平 "+v.tie+"、无法判断 "+v.uncertain+"、换位冲突 "+v.conflict;
    };
    const report=["DeepSeek 换位盲评最近一份场景练习，共 "+first.rows.length/2+" 对同地点备选。"+
      line("motive","需求表现")+"。"+line("action","动作回应")+"。"];
    const plan=derive();
    if(!plan)return [...report,"原题来源无法核实，未纠偏。",""];
    const {records,exam}=plan;
    const count=s=>records.filter(r=>r.status===s).length;
    report.push("保留原动作、替换同题需求情境的候选 "+count("retest")+" 组。冲突隔离 "+count("conflict")+
      " 组，可靠证据不足 "+count("insufficient")+" 组。");
    const labels={win:"胜",loss:"负",tie:"平",conflict:"冲突",uncertain:"不确定"};
    for(const r of records)report.push(r.place+" 需求"+labels[r.motive]+"，动作"+labels[r.action]+"。");
    if(exam){
      const job=pairs.find(j=>matches(j,exam)),second=get(retest(id));
      if(!received(job,exam,second,hash(item)))report.push("匿名换位复测"+(job?state(job):"待安排")+"。");
      else{
        const n=s=>second.result.corrections.filter(r=>r.status===s).length;
        report.push("同时对照原练习和原参照，复测改善 "+n("improved")+"、退步 "+n("regressed")+
          "、换位冲突 "+n("conflict")+"、未证实 "+n("unproven")+"。");
      }
    }
    return [...report,"只检验训练题的场景线索，不能证明权重提升或转化，也不能授权生产。",""];
  }
  return {question,prepareCorrection,lines};
}

const store=sceneReviewStore(library,load,save);
export function sceneQuestion(job,dir){
  if(dir!==library)throw Error("local-job");
  return store.question(job);
}
export const sceneReviewLines=store.lines;

// Only a finished teacher lesson on the training side can be compared. This
// diagnostic cannot grant an adapter access to production or supply target text.
export function prepareSceneReview(jobs){
  if(busy()||jobs.some(j=>["ready","waiting","held"].includes(j.phase))||
      [library,root].some(dir=>fs.existsSync(path.join(dir,"pause-training")))||
      fs.existsSync(path.join(webDirectory(library),"pause")))return;
  const followup=store.prepareCorrection(jobs);
  if(followup)return followup;
  const folder=path.join(library,"cases");
  if(!fs.existsSync(folder))return;
  const done=new Set(jobs.filter(j=>j.kind==="scene-pair").map(j=>j.caseId));
  for(const f of fs.readdirSync(folder).sort()){
    const id=f.slice(0,-5);
    if(!valid(id)||done.has(id)||!f.endsWith(".json"))continue;
    const c=loadCase(library,id);
    if(c.lesson?.source!=="deepseek-web")continue;
    const parent=loadCase(library,c.lesson.parent);
    if(!jobs.some(j=>j.key===webQuestionKey(parent)&&j.phase==="received"))continue;
    const exam=sceneBallot(id,c,parent);
    if(exam)return queueExam(library,exam,Date.now(),"scene-pair");
  }
}
