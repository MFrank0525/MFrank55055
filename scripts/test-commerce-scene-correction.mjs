import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {digest,isHoldout,productKey,saveCase} from "../dist/src/autolist/scene-learning.js";
import {productIdentity} from "../dist/src/autolist/scene-evidence.js";
import {webDirectory} from "../dist/src/autolist/scene-web-queue.js";
import {sceneBallot,sceneCorrection,gradeScenes,sceneReviewStore} from "./commerce-scene-review.mjs";
import {queueExam} from "./commerce-teacher.mjs";
import {webJobs} from "./scene-web.mjs";

const hash=x=>digest(JSON.stringify(x));
const task="日常生活中需要防晒";
let product="防晒乳内部资料";
while(isHoldout(productKey(product))||isHoldout(productIdentity(product)))product+="甲";
const shot=(id,place,moment,action)=>({id,total:93,veto:false,scores:{match:9,focus:9,feasible:9,motive:9},
  scene:{locationConcept:place,userNeed:task,consumerMoment:moment,environment:"日光照在户外空地上",mood:"轻松惬意",interaction:action}});
const parent={version:"v",product,task,batch:"private",revision:"r",record:"hidden",taskId:"production",
  reviewed:[shot("s1","beach","正午阳光直射沙滩","压低帽檐挡住阳光"),shot("s2","park-camping","正午在草坪野餐","起身移至树荫下")]};
const lesson={...parent,lesson:{parent:hash(parent),source:"deepseek-web",origins:{s3:{source:"practice"},s4:{source:"practice"}}},
  reviewed:[shot("s3","beach","抵达沙滩准备活动时","抬手遮挡面部强光"),shot("s4","park-camping","草坪上野餐时","抬手遮挡面部强光")]};
const id=hash(lesson),first=sceneBallot(id,lesson,parent);
const answer=(exam,f)=>JSON.stringify({ticket:exam.ticket,votes:exam.rows.map(f)});
const other=r=>r.side==="A"?"B":"A";
const original=r=>(r.place==="beach"?other(r):"A")+r.side;
const grade=(exam,f)=>gradeScenes(exam,answer(exam,f));
const marks=grade(first,original);
const plan=sceneCorrection(id,lesson,parent,marks);
assert.deepEqual(plan.records.map(r=>[r.place,r.motive,r.action,r.status]),[
  ["beach","loss","win","retest"],["park-camping","conflict","win","conflict"]]);
assert.deepEqual(plan.records[0].scene,{...lesson.reviewed[0].scene,consumerMoment:parent.reviewed[0].scene.consumerMoment});
const exam=plan.exam;
assert.equal(exam.rows.length,4);
assert.notEqual(exam.ticket,first.ticket);
assert.doesNotMatch(exam.prompt,/park-camping|内部资料|private|hidden|s3|s1|户外空地/);
assert.deepEqual(sceneCorrection(id,lesson,parent,marks),plan);
const success=r=>r.i===0?r.side+"T":"T"+r.side;
const status=f=>grade(exam,f).result.corrections[0].status;
assert.equal(status(success),"improved");
assert.equal(status(r=>r.i===0?r.side+other(r):success(r)),"regressed");
assert.equal(status(r=>r.i===1?"TT":success(r)),"regressed");
assert.equal(status(r=>r.i===0?"TT":success(r)),"unproven");
assert.equal(status(r=>r.i===0?"AT":success(r)),"conflict");
assert.equal(status(r=>r.i===1?"XU":success(r)),"unproven");
const weak=structuredClone(lesson);weak.reviewed[0].veto=true;
const insufficient=sceneCorrection(hash(weak),weak,parent,grade(sceneBallot(hash(weak),weak,parent),original));
assert.equal(insufficient.records[0].status,"insufficient");
assert.equal(insufficient.exam,undefined);
assert.equal(sceneCorrection(id,{...lesson,task:"别的任务"},parent,marks),undefined);
let held="防晒乳留出题";
while(!isHoldout(productIdentity(held)))held+="甲";
assert.equal(sceneCorrection(id,{...lesson,product:held},{...parent,product:held},marks),undefined);
assert.equal(sceneCorrection(id,lesson,parent,grade(first,()=>"AA")).exam,undefined);
assert.equal(sceneCorrection(id,lesson,parent,marks,(_,shot)=>shot.id==="s1").exam,undefined);
assert.equal(sceneCorrection(id,lesson,parent,grade(first,r=>other(r)+"U")).exam,undefined);
const same=structuredClone(lesson);
same.reviewed[0].scene.consumerMoment=parent.reviewed[0].scene.consumerMoment;
assert.equal(sceneCorrection(hash(same),same,parent,grade(sceneBallot(hash(same),same,parent),original)).exam,undefined);
const tampered=structuredClone(marks);
tampered.result.motive.win++;
assert.throws(()=>sceneCorrection(id,lesson,parent,tampered));
let disguised="防晒乳 留出题";
while(isHoldout(productKey(disguised))||!isHoldout(productIdentity(disguised)))disguised+="甲";
assert.equal(sceneBallot(id,{...lesson,product:disguised},{...parent,product:disguised}),undefined);

// Replay a pre-existing primary receipt in an isolated queue. Restart between
// dispatch and receipt, then ensure neither success nor rejection can resend it.
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"scene-correction-"));
try{
  const cache=new Map(),store=()=>sceneReviewStore(dir,k=>cache.get(k),(k,v)=>cache.set(k,v));
  saveCase(dir,parent);saveCase(dir,lesson);
  const key=queueExam(dir,first,1,"scene-pair");
  const submit=(key,text,t)=>{
    const file=path.join(webDirectory(dir),"questions",key+".json");
    const job=webJobs(dir).find(j=>j.key===key);
    const q=store().question(job);
    const meta={topic:digest("topic"),reply:digest(text),at:t+6000,observed:t+1000,attempted:t,
      timing:[{step:"input",at:t-4000,requested:3500,elapsed:3500},{step:"submit",at:t,requested:4000,elapsed:4000}]};
    const receipt=q.receive(text,meta);
    assert.ok(receipt);
    assert.throws(()=>q.receive(text,meta));
    fs.writeFileSync(file,JSON.stringify({...job,phase:"received",receipt,topic:meta.topic,attempted:t,
      observed:meta.observed,replyHash:meta.reply,timing:meta.timing}));
    assert.equal(store().question(job).receipt,receipt);
  };
  submit(key,answer(first,original),10000);
  const old=cache.get("training/scene-review/"+id+".json");
  const bad=[{...webJobs(dir)[0],receipt:digest("forged")}];
  assert.equal(store().prepareCorrection(bad),undefined);
  const feedback=path.join(dir,"feedback");
  fs.mkdirSync(feedback);
  const review=path.join(feedback,digest(id+":s3")+".json");
  fs.writeFileSync(review,JSON.stringify({verdict:"reject"}));
  assert.equal(store().prepareCorrection(webJobs(dir)),undefined);
  assert.match(store().lines(webJobs(dir)).join(""),/证据不足 1/);
  fs.unlinkSync(review);
  const next=store().prepareCorrection([{...bad[0],caseId:digest("missing")},...webJobs(dir)]);
  assert.ok(next&&next!==key);
  assert.equal(store().prepareCorrection(webJobs(dir)),undefined);
  assert.match(store().lines(webJobs(dir)).join(""),/复测/);
  const second=webJobs(dir).find(j=>j.key===next);
  assert.equal(store().prepareCorrection([webJobs(dir)[0],{...second,phase:"rejected"}]),undefined);
  assert.throws(()=>store().question({...second,request:digest("tampered")}));
  assert.throws(()=>store().question(second).receive(answer(first,original),{}));
  submit(next,answer(exam,success),20000);
  assert.equal(store().prepareCorrection(webJobs(dir)),undefined);
  assert.equal(webJobs(dir).length,2);
  assert.equal(cache.get("training/scene-review/"+id+".json"),old);
  assert.match(store().lines(webJobs(dir)).join(""),/改善 1/);
  const value=cache.get("training/scene-correction/"+id+".json");
  assert.equal(value.source,hash(old));
  assert.deepEqual(value.result.diagnoses,plan.records.map(({scene,...r})=>r));
  value.result.corrections[0].status="conflict";
  assert.throws(()=>store().question(second));
}finally{fs.rmSync(dir,{recursive:true,force:true})}
console.log("Scene motive correction and one-shot blind retest passed");
