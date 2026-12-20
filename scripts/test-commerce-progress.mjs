import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {digest,isHoldout,productKey} from "../dist/src/autolist/scene-learning.js";
import {webDirectory} from "../dist/src/autolist/scene-web-queue.js";
import {gradeScenes,sceneBallot} from "./commerce-scene-review.mjs";
import {queueExam} from "./commerce-teacher.mjs";
import {makeExam,judge} from "./commerce-teacher-rules.mjs";
import {classReview,trainingFocus} from "./commerce-classes.mjs";
import {fullReadout} from "./commerce-training-rules.mjs";
import {screened} from "./commerce-forward-rules.mjs";
import {webTick,settleReply} from "./scene-web.mjs";
import {pairedScore,workEvidence,matchedRetest} from "./commerce-progress.mjs";

const key=digest("checkpoint"),adapter=digest("adapter");
const rows=["防晒","护手霜","牙膏","维生素","体温计","关节"].map((p,i)=>({
  product:p+"样品",image:digest(p),qualityKey:digest("ocr"+p),weight:1,group:digest("group"+i),y:[0,0,0,0,0,0,0]}));
const before=rows.map(x=>x.y.slice()),after=structuredClone(before);
before[0][0]=1;after[1][0]=2;before[2][1]=1;
const result=pairedScore(rows,before,after);
assert.equal(result.gain,2);assert.equal(result.loss,1);
assert.equal(result.after-result.before,1);
assert.throws(()=>pairedScore(rows,[],after));
const retest=(holdout,predictions)=>({data:{holdout},report:{predictions}});
assert.deepEqual(matchedRetest(retest(rows,before),retest([...rows].reverse(),[...after].reverse())),result);
assert.equal(matchedRetest(retest(rows,before),retest(rows.map(r=>({...r,qualityKey:digest("new")})),after)),null);
// Net gain is positive, yet an entire class disappears.
const sample=Array.from({length:12},(_,i)=>({image:digest(String(i)),y:[Number(i>=8)]}));
const base=sample.map((x,i)=>[i<4?1:Number(i>=8&&i<10)]);
const majority=sample.map(()=>[0]);
assert.ok(base.filter((p,i)=>p[0]===sample[i].y[0]).length<8);
const collapsed=classReview(sample,base,majority,0);
assert.deepEqual(collapsed.missing,[1]);
assert.equal(collapsed.safe,false);
const partial=majority.map((p,i)=>i===11?[1]:p);
const weighted=classReview(sample,sample.map((p,i)=>[i<3?1:p.y[0]]),partial,0);
assert.deepEqual(weighted.missing,[]);
assert.equal(weighted.safe,false);
assert.equal(classReview(sample,base,sample.map(r=>r.y),0).safe,true);
const panel=sample.map((r,i)=>({image:r.image,prediction:partial[i]}));
assert.deepEqual(trainingFocus(sample,panel,{label:["a","b"]}),[[1,1.25]]);
assert.deepEqual(trainingFocus(sample,panel.slice(0,11),{label:["a","b"]}),[[1,1]]);
assert.throws(()=>trainingFocus(sample.slice(1),panel,{label:["a","b"]}));
assert.throws(()=>trainingFocus(sample,[...panel,panel[0]],{label:["a","b"]}));
const data={key,train:rows,readout:fullReadout,method:"product-contrast-v3"};
const anchored={...data,objective:"paired-anchor-v1"};
assert.equal(workEvidence(anchored,[data]).reason,"new-method");
assert.equal(workEvidence({...anchored,holdout:rows},[data,anchored]).reason,"insufficient-change");
assert.equal(workEvidence(data,[]).reason,"new-method");
assert.equal(workEvidence({...data,holdout:[...rows]},[data]).reason,"insufficient-change");
assert.equal(workEvidence({...data,train:rows.map(x=>({...x,weight:1.8}))},[data]).reason,"new-evidence");
const correction={...data,teacher:{fields:1},train:rows.map(r=>({...r,teacherFocus:[1]}))};
assert.equal(workEvidence(correction,[data]).reason,"teacher");
assert.equal(workEvidence(correction,[data,correction]).reason,"insufficient-change");
const answers=rows.map(({image},i)=>({image,prediction:[1,i?0:1,0,0,0,0,0]}));
const candidate={key,adapter,active:key,readout:fullReadout,diagnostics:{trainAnswers:answers},review:"vision-text-v2",
  manifest:digest("verified"),method:data.method,status:"qualified",checks:{qualified:true,allowed:["style","layout"],
    control:{per:{style:0.5,layout:0.6}},after:{per:{style:0.7,layout:0.8}}}};
const exam=makeExam(candidate,data);
const marks=exam.rows.map(r=>r.truth.map((val,i)=>val===r.prediction[i]?"T":r.side).join(""));
const verdict=judge(exam,JSON.stringify({ticket:exam.ticket,votes:marks}));
assert.deepEqual(verdict.supported,["style"]);
assert.deepEqual(screened(candidate,{result:verdict}),["style"]);
assert.deepEqual(screened(candidate,{result:{...verdict,supported:["layout"]}}),[]);
assert.equal(verdict.scores.layout.wins,1);
const unchanged=structuredClone(candidate);
unchanged.checks.control.per.style=0.7;
assert.deepEqual(screened(unchanged,{result:verdict}),[]);
assert.equal(makeExam({...candidate,diagnostics:{trainAnswers:rows.map(r=>({image:r.image,prediction:r.y}))}},data),undefined);

const scene=(place,i,act)=>({id:String(i),total:93,veto:false,scores:{match:9,focus:9,feasible:9,motive:9},
  scene:{locationConcept:place,userNeed:"日常防晒",consumerMoment:"正午阳光 私密商号",environment:"海面直射",interaction:act}});
let product="防晒乳内部资料";
while(isHoldout(productKey(product)))product+="甲";
const parent={version:"v",product,task:"日常防晒",batch:"private",revision:"r",record:"hidden",taskId:"production",
  reviewed:[scene("beach",0,"压低帽檐"),scene("office",1,"拉下窗帘")]};
const lesson={...parent,lesson:{source:"deepseek-web",origins:{"0":{source:"practice"},"1":{source:"practice"}}},
  reviewed:[scene("beach",0,"抬手遮挡"),scene("office",1,"起身移至阴影")]};
const pair=sceneBallot(key,lesson,parent);
assert.ok(pair.rows.length===4&&!/内部资料|私密|private|hidden/.test(pair.prompt));
const text=pick=>JSON.stringify({ticket:pair.ticket,votes:pair.rows.map(pick)});
assert.equal(gradeScenes(pair,text(x=>x.side+"T")).result.motive.win,2);
assert.equal(gradeScenes(pair,text(()=>"AA")).result.action.conflict,2);
assert.equal(gradeScenes(pair,text(()=>"??")),null);
assert.throws(()=>gradeScenes(pair,text(()=>"XX").replace(pair.ticket,"spoof")));
assert.equal(sceneBallot(key,{...lesson,task:"其他"},parent),undefined);
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"practice-ballot-"));
try{
  let count=0,t=100,reply={count:2,last:"fixture",answer:true,previous:"example"};
  const push=()=>queueExam(dir,pair,t,"scene-pair");
  assert.equal(push(),push());
  const url="https://chat.deepseek.com/a/chat/s/fixture";
  fs.writeFileSync(path.join(webDirectory(dir),"topic.json"),JSON.stringify({url}));
  const io={now:()=>t,withTab:async work=>work({}),inspect:async()=>reply,submit:async(p,u,prompt,s,commit)=>{
    assert.equal(prompt,pair.prompt);commit();count++;
  },scenePair:()=>({...pair,receive:line=>digest(JSON.stringify(gradeScenes(pair,line)))})};
  const run=()=>webTick(dir,io);
  assert.equal(await run(),"waiting");
  reply={count:3,last:text(r=>r.side+"T"),answer:true,previous:pair.prompt};
  assert.equal(await run(),"settling");
  const cancelled=new AbortController();
  assert.equal(await settleReply(dir,io,cancelled.signal,async()=>cancelled.abort()),"yielded");
  assert.equal(await settleReply(dir,io,undefined,async n=>{
    assert.ok(n>=8000&&n<=10000);
    t+=n;
    reply={...reply,last:text(r=>r.side+r.side)};
  }),"settling");
  assert.equal(await settleReply(dir,io,undefined,async n=>{t+=n}),"received");
  const more=queueExam(dir,{...pair,key:digest("unrelated"),ticket:"b".repeat(24)},++t,"scene-pair");
  assert.equal(await settleReply(dir,io,undefined,async()=>assert.fail()),"idle");
  assert.equal(await webTick(dir,io,undefined,{key:more}),"idle");
  fs.unlinkSync(path.join(webDirectory(dir),"questions",more+".json"));
  assert.equal(await run(),"idle");assert.equal(count,1);
}finally{fs.rmSync(dir,{recursive:true,force:true})}
await import("./test-commerce-scene-correction.mjs");
console.log("Commerce paired gains, evidence gate and anonymized scene comparisons passed");
