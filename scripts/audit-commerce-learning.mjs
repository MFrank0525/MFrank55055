import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
import {fileURLToPath} from "node:url";
import {getOrderedShopCodes} from "../dist/src/autolist/shop-rules.js";
import {cursor} from "../dist/src/autolist/shop-study-rules.js";
import {root,vault,load,read} from "./shop-study-collect.mjs";
import {auditOrigin} from "./commerce-ancestry.mjs";
import {verifyPlan} from "./commerce-lineage.mjs";
import {store,verifyReplay} from "./commerce-training.mjs";
import {reviewMistakes,verifyPractice} from "./commerce-practice.mjs";
import {partitionHistory} from "./commerce-curriculum.mjs";
import {inventory} from "./commerce-audit.mjs";
import {checkTensors,tensorBytes} from "./commerce-tensor-audit.mjs";
import {proposal,confirmed,secondFile} from "./shop-study-second.mjs";
import {liveUse,authorized,proofPath} from "./commerce-clearance.mjs";
import {assess,certificate} from "./commerce-forward-rules.mjs";
import {verifyCorrection,correctionScore,verifyReceipt,receiptPath} from "./commerce-teacher.mjs";
import {trainingFocus} from "./commerce-classes.mjs";
import {hasRecall,fields} from "./commerce-training-rules.mjs";
import {makeExam,pastQuestions,scorePast,trainingRecall} from "./commerce-teacher-rules.mjs";
import {approvedScope} from "./commerce-bridge.mjs";
import {library} from "../dist/src/autolist/scene-learning.js";
import {webJobs} from "./scene-web.mjs";

const sha=buf=>createHash("sha256").update(buf).digest("hex");
const names=rel=>fs.existsSync(path.join(root,rel))?fs.readdirSync(path.join(root,rel)).filter(n=>n.endsWith(".json")):[];
function paired(rel){
  const a=read(path.join(root,rel)),b=read(path.join(vault,rel));
  assert.equal(a.hash,sha(JSON.stringify(a.data)),"damaged evidence");
  assert.equal(a.hash,b.hash,"different receipts");
  assert.equal(b.hash,sha(JSON.stringify(b.data)),"damaged mirror");
  return a.data;
}
function archiveProof(run){
  assert.match(run.manifest,/^[a-f0-9]{64}$/);
  const contents=fs.readFileSync(path.join(vault,"manifests",run.manifest));
  assert.equal(sha(contents),run.manifest);
  const records=new Map(JSON.parse(contents));
  for(const file of ["adapter.safetensors","report.json","settings.json","dataset.json","replay.json","evaluation.json",
    ...(run.review?["initial.safetensors"]:[]),...(run.readout?["readout.safetensors"]:[])]){
    const id=records.get("commerce/runs/"+run.key+"/"+file);
    assert.match(id,/^[a-f0-9]{64}$/);
    assert.equal(id,sha(fs.readFileSync(path.join(vault,"objects",id))));
    assert.equal(id,sha(fs.readFileSync(path.join(store,"runs",run.key,file))));
    if(file==="adapter.safetensors")assert.equal(id,run.adapter);
    if(file==="readout.safetensors")assert.equal(id,run.head);
  }
}
export function auditLearning(){
  const sequence=paired("sequence.json");
  cursor(sequence,Date.now());
  assert.deepEqual(sequence.completed.map(x=>x.code),getOrderedShopCodes().slice(0,sequence.completed.length));
  const timing=names("timing").flatMap(n=>read(path.join(root,"timing",n)).trace);
  assert.ok(timing.every(t=>t.requested>=3000&&t.requested<=5000&&t.elapsed>=t.requested));
  const all=inventory();
  const runs=names("training/history").map(n=>paired("training/history/"+n)).sort((a,b)=>a.at-b.at);
  const init=new Map(),used=[],unique=new Set();
  const reconstructed=path.join(root,"training/baselines");
  if(fs.existsSync(reconstructed))for(const n of fs.readdirSync(reconstructed)){
    if(!/^[0-9a-f]{64}\.safetensors$/.test(n))continue;
    const file=path.join(reconstructed,n);
    const original=tensorBytes(fs.readFileSync(file));
    assert.equal(n,original.hash+".safetensors");
    assert.equal(tensorBytes(fs.readFileSync(path.join(vault,"training/baselines",n))).hash,original.hash);
    init.set(original.hash,file);
  }
  let verifiedDeltas=0,checks=0,evaluated=0;
  const practiced=new Set(),corrected=new Set();
  const jobs=webJobs(library).filter(j=>j.kind==="commerce");
  let teacherTimingChecks=0;
  let teacherJudgments=0,improvedFields=0;
  for(const s of runs){
    const file=path.join(store,"runs",s.key,"initial.safetensors");
    if(fs.existsSync(file))init.set(tensorBytes(fs.readFileSync(file)).hash,file);
  }
  for(const s of runs){
    const dir=path.join(store,"runs",s.key);
    archiveProof(s);
    const data=read(path.join(dir,"dataset.json"));
    const {r,checks:score}=verifyReplay(data,dir);
    if(r.diagnostics?.trainAnswers){
      assert.deepEqual(r.diagnostics,s.diagnostics);
      assert.equal(r.diagnostics.trainAnswers.length,r.diagnostics.count);
      reviewMistakes(data,r.diagnostics.trainAnswers);
    }
    assert.equal(data.readout,s.readout);
    assert.equal(data.objective,s.objective);
    if(s.readout){
      assert.equal(s.head,r.head.sha);
      assert.equal(s.headParameters,r.head.parameters);
      assert.deepEqual(s.checks.control,score.control);
    }
    assert.deepEqual(data.practice,s.practice);
    assert.deepEqual(data.teacher,s.teacher);
    const teacherFile=receiptPath(data.key);
    if(fs.existsSync(path.join(root,teacherFile))){
      const receipt=paired(teacherFile);
      assert.ok(receipt.attempted>=s.finished);
      const exam=makeExam(s,data);
      const result=verifyReceipt(exam,receipt);
      const matching=jobs.filter(j=>j.caseId===s.key);
      if(matching.length){
        assert.equal(matching.length,1);
        const [j]=matching;
        assert.ok(j.ticket===exam.ticket&&j.attempted===receipt.attempted&&j.replyHash===receipt.reply&&
          j.topic===receipt.topic&&j.request===result.request&&receipt.at-j.observed>=5000);
        assert.deepEqual(j.mode,receipt.mode);
        if(j.mode)assert.deepEqual(j.mode,{task:"cover-review",thinking:true,search:false});
        if(j.phase==="received")assert.equal(j.receipt,sha(JSON.stringify(receipt)));
      }
      if(exam.named){
        assert.ok(receipt.observed&&receipt.timing?.length>=2);
        teacherTimingChecks+=receipt.timing.length;
      }
      teacherJudgments++;
    }
    const which=data.teacher?used.findIndex(b=>b.key===data.teacher.source):-1;
    const teacher=which<0?undefined:paired(receiptPath(data.teacher.source));
    if(teacher)assert.ok(teacher.at<=s.at);
    verifyCorrection(data,used[which],runs[which],teacher,corrected);
    assert.deepEqual(s.correction,correctionScore(data,r.diagnostics?.trainAnswers));
    improvedFields+=s.correction?.correct??0;
    const past=pastQuestions(used),settings=read(path.join(dir,"settings.json"));
    auditOrigin(s,data,settings,r);
    if(s.continuation){
      const plan=paired("training/plans/"+s.key+".json");
      verifyPlan(s.plan,plan.data,plan.settings,used.at(-1)?.key);
      assert.deepEqual(plan.data,data);
      assert.deepEqual(plan.settings,settings);
      assert.deepEqual(plan.evidence,s.evidence);
      assert.equal(plan.at,s.at);
      assert.equal(s.resumedSteps,r.resumedSteps??0);
      assert.equal(!!s.checkpointRejected,!!r.checkpointRejected);
      assert.ok(Number.isSafeInteger(s.resumedSteps)&&s.resumedSteps>=0&&s.resumedSteps<=r.steps);
      if(s.parent){
        const source=used.findIndex(d=>d.key===s.parent);
        assert.ok(source>=0);
        assert.equal(r.initial,runs[source].final);
        assert.equal(s.parentAdapter,runs[source].adapter);
        assert.equal(s.parentTeacher,sha(JSON.stringify(paired(receiptPath(s.parent)))));
      }
    }
    assert.deepEqual(s.priorCorrections,scorePast(past,settings,r.priorAnswers));
    if(settings.classFocus!==undefined||settings.classSource!==undefined){
      const prior=used.at(-1);
      assert.equal(settings.classSource,prior.key);
      assert.deepEqual(settings.classFocus,trainingFocus(prior.train,runs[used.length-1].diagnostics.trainAnswers,fields));
    }
    if(hasRecall(data.readout)){
      assert.deepEqual(settings.recall,trainingRecall(data,past));
      if(settings.rehearsal)assert.ok(settings.recall.every(([image])=>r.updateImages.includes(image)));
      if(settings.parentHead){
        const parent=runs.find(x=>x.key===settings.parent);
        assert.equal(settings.parentHead,parent.head);
        const original=read(path.join(store,"runs",parent.key,"report.json")).head;
        for(const field of ["rows","recall","tuning","version","parameters","sha"])assert.deepEqual(r.head[field],original[field]);
        assert.deepEqual(r.head.predictions,r.reference);
      }else assert.equal(r.head.recall,settings.recall.length);
    }
    verifyPractice(data,used.at(-1),runs[used.length-1]?.diagnostics?.trainAnswers,practiced);
    assert.equal(s.final,r.final);
    assert.equal(s.adapter,r.adapter);
    assert.equal(s.changed,r.changed);
    assert.equal(s.checks.after.mean,score.after.mean);
    assert.equal(s.checks.naive.mean,score.naive.mean);
    assert.equal(s.checked,data.holdout.length);
    if(s.method==="product-contrast-v3"){
      assert.deepEqual(s.checks.swapped,score.swapped);
      assert.deepEqual(s.checks.allowed,score.allowed);
      assert.deepEqual(s.contrasts,r.contrasts);
      assert.equal(s.steps,r.steps);
    }
    assert.ok(!unique.has(r.final),"duplicate trained parameter set");
    unique.add(r.final);
    if(checkTensors(dir,r,init.get(r.initial)).recalculated)verifiedDeltas++;
    if(s.active===s.key)assert.equal(score.qualified,true);
    if(s.review)for(const row of [...data.train,...data.holdout]){
      assert.equal(typeof row.qualityKey,"string");
      const proof=paired("quality/"+row.qualityKey+".json");
      assert.ok(proof.usable&&proof.image===row.image&&proof.version===s.review);
      if(s.review==="vision-text-v2"){
        let original=paired("vision/"+row.image+".json");
        if(proof.parent){
          const first=paired("quality/"+proof.parent+".json");
          const second=paired(secondFile(proof.parent));
          assert.equal(second.first,first.key);
          assert.equal(second.status,"approved");
          assert.equal(second.key,proof.key);
          original=proposal(original,first,second.answer);
          assert.ok(confirmed(original,first,proof));
        }
        assert.equal(proof.key,sha(JSON.stringify([proof.version,row.image,original.study])));
        assert.equal(row.qualityKey,proof.key);
        assert.equal(proof.boxes.length,proof.points.length);
        assert.ok(proof.points.every(p=>original.study.points.includes(p)));
        if(original.study.subtitle.trim())assert.ok(proof.subtitle?.confidence>=0.5);
        assert.ok([proof.title,...proof.boxes].every(b=>b.confidence>=0.5&&b.parts>0));
      }
      checks++;
    }
    evaluated+=s.checked;
    used.push(data);
  }
  const registry=partitionHistory(used);
  const windows=names("training/forward/proofs");
  for(const file of windows){
    const id=file.slice(0,-5);
    const proof=paired(proofPath(id));
    assert.equal(sha(JSON.stringify(proof)),id);
    const {trial,rows,result}=proof;
    assert.ok(!rows.some(r=>registry.conflicts("holdout",r)));
    for(const row of rows){
      const label=paired("quality/"+row.qualityKey+".json");
      assert.ok(label.usable&&label.image===row.image);
    }
    const teacher=paired(receiptPath(trial.key));
    const outcome=assess(trial,rows,result);
    assert.deepEqual(paired("training/forward/scores/"+file),outcome);
    assert.deepEqual(certificate(proof,teacher)?.allowed??[],outcome.allowed);
  }
  const receipts=names("training/receipts").map(n=>paired("training/receipts/"+n));
  for(const item of receipts){
    assert.equal(item.missing.length,0);
    if(item.kind==="observation")assert.equal(item.before,item.after);
  }
  const enabled=load("training/enabled.json");
  if(enabled?.enabled){
    const active=liveUse();
    assert.ok(authorized(enabled,active));
    assert.deepEqual(active,paired("training/clearance.json"));
    const approved=runs.find(r=>r.key===enabled.key);
    const exam=makeExam(approved,used.find(d=>d.key===enabled.key));
    assert.deepEqual(enabled.scope,approvedScope(exam,verifyReceipt(exam,paired(receiptPath(enabled.key))),enabled.allowed));
    assert.ok(approved?.checks.qualified&&enabled.allowed.every(k=>approved.checks.allowed.includes(k)));
  }
  let verifiedReadouts=0;
  for(const s of runs.filter(t=>t.readout)){
    const file="training/restore/"+s.key+".json";
    if(!fs.existsSync(path.join(root,file)))continue;
    const recovered=paired(file);
    assert.equal(recovered.head,s.head);
    assert.equal(recovered.manifest,s.manifest);
    assert.equal(recovered.matched,s.checked);
    assert.equal(recovered.vaultOnly,true);
    verifiedReadouts++;
  }
  const latest=runs.at(-1);
  const proof=names("training/restore").map(n=>paired("training/restore/"+n));
  const vaultOnly=proof.filter(v=>v.vaultOnly&&runs.some(r=>r.key===v.run&&r.adapter===v.adapter&&r.final===v.final&&v.matched===r.checked));
  return {ok:true,completed:sequence.completed.length,shop:sequence.code,timedWaits:timing.length,
    measuredObservations:receipts.filter(r=>r.kind==="observation").length,
    inherited:runs.filter(s=>s.parent).length,isolated:runs.filter(s=>s.parent&&s.continuation&&!s.incumbent).length,
    gradientRowsSaved:runs.reduce((n,s)=>n+(s.train-(s.updated??s.train)),0),
    files:all.weights.length,trained:runs.length,uniqueParameters:unique.size,recomputedDeltas:verifiedDeltas,
    coldReplayRows:evaluated,independentOcrRows:checks,practicedFields:practiced.size,restoredFromVault:vaultOnly.map(v=>v.matched),
    verifiedReadouts,masteredPrior:latest?.priorCorrections?.correct??0,priorTests:latest?.priorCorrections?.count??0,
    independentWindows:windows.length,teacherJudgments,teacherTimingChecks,correctedFields:corrected.size,improvedFields,enabled:enabled?.enabled===true,pausedForPlatform:fs.existsSync(path.join(root,"hold"))};
}
if(process.argv[1]===fileURLToPath(import.meta.url))console.log(JSON.stringify(auditLearning(),null,2));
