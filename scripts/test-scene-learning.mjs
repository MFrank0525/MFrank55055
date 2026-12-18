import {learningStatus} from "./scene-readiness.mjs";
import {testRollout} from "./test-scene-rollout.mjs";
import {compareCandidates} from "./scene-auto-train.mjs";
import { imageDataset } from "../dist/src/autolist/scene-image-training.js";
import { LOCAL_QWEN_VISION_MODEL as vision, MAIN_IMAGE_SCENE_ADHERENCE_GATE_VERSION as gateVersion } from "../dist/src/autolist/main-image-scene-adherence-rules.js";
import { compete } from "../dist/src/autolist/scene-selection-rules.js";
import { approvedCandidates } from "../dist/src/autolist/scene-learning.js";
import { trialExample,recordExperience } from "../dist/src/autolist/scene-experience.js";
import { evolveOne } from "../dist/src/autolist/scene-evolution-action.js";
import { enqueue,pendingTeacherCases,queueCounts,drainOne } from "../dist/src/autolist/scene-queue-action.js";
import { foreground,modelBusy } from "../dist/src/autolist/scene-priority-action.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { criteria, chooseFive, ratePool } from "../dist/src/autolist/scene-selection-rules.js";
import { generatePosterScenesWithLocalQwen, LOCAL_QWEN_SCENE_PLANNER_VERSION as version } from "../dist/src/autolist/qwen-scene-planner.js";
import { loadCase, saveCase, digest, reviewCase, recall } from "../dist/src/autolist/scene-learning.js";
import { recordPerformance, recordSceneImages } from "../dist/src/autolist/scene-feedback-action.js";
import { teacherRequest, study } from "../dist/src/autolist/scene-lesson-action.js";
import { exportLessons, trainRanker, loadRanker, exportDataset, trainingData } from "../dist/src/autolist/scene-training.js";

import { assertSceneDemandCue } from "../dist/src/autolist/scene-demand-rules.js";

const root=fs.mkdtempSync(path.join(os.tmpdir(),"scene-learning-"));
const sellingPointText="突出放大的有设计感的艺术字：唇部干燥护理，尺寸略小一些的有设计感的艺术字：日常清爽润护，官方正品，聚乙二醇成分，保湿润护，清透凝胶，便携管装，日常可用，图示产品的使用步骤，突出产品使用部位。";
const scenes=[
  ["office","上午会议结束","办公室工位","桌边合上笔记本"],
  ["home-care","清晨洗漱结束","浴室镜子旁","用毛巾擦干面部"],
  ["travel-transit","长途出行休息","高铁车厢内","倚着靠背抬头"],
  ["sports","跑步训练结束","开阔运动场","跑者停下喝水"],
  ["beach","傍晚沿岸散步","海滩沙地上","手扶帽檐看向远处"]
];
const old=globalThis.fetch;
let calls=0,veto=false,truncate=false,repair=false,focused=false;
globalThis.fetch=async(url,opts)=>{
  assert.match(url,/^http:\/\/127\.0\.0\.1:11434\/api\/generate$/);
  const {model,format,prompt,options,think}=JSON.parse(opts.body);
  assert.equal(options.num_predict,think?8192:3072);
  calls++;
  let response;
  if(format.properties.scenes){
    if(repair && format.properties.scenes.items.properties.locationConcept.enum.length<12) {
      const choices=format.properties.scenes.items.properties.locationConcept.enum;
      assert.ok(choices.includes("beach") && !choices.includes("office"));
      focused=true;
    }
    const userNeed=format.properties.scenes.items.properties.userNeed.enum[0];
    response={scenes:scenes.map(([locationConcept,consumerMoment,environment,interaction])=>({
      locationConcept,userNeed,consumerMoment:consumerMoment+"第"+calls+"次",environment,mood:"平和明亮",interaction
    }))};
  }else{
    if(truncate && Object.keys(format.properties).length>5) {
      return new Response(JSON.stringify({model,response:"{",done_reason:"length"}));
    }
    assert.ok(prompt.includes("独立的电商场景审稿人"));
    response=Object.fromEntries(Object.keys(format.properties).map(id=>[id,{
      ...Object.fromEntries(criteria.map(k=>[k,9])), veto:veto || (repair && !focused && Number(id.slice(1))%5===0), reason:"有具体线索"
    }]));
  }
  return new Response(JSON.stringify({model,response:JSON.stringify(response),done_reason:"stop"}));
};
const options={ runtimeDir:root,learningRoot:root,taskId:"t",sellingPointText,userCognitionName:"唇部护理",
  batch:"batch",record:"record",promptCount:5,simulateOnly:false };
try {
  assert.throws(()=>assertSceneDemandCue("皲裂护理","冬季","公园","显见干燥气流"),/不可直接看见/);
  assert.throws(()=>assertSceneDemandCue("冻疮手足护理","暖气干燥","卧室","拉高袜口"),/缺少可见/);
  assert.doesNotThrow(()=>assertSceneDemandCue("冻疮手足护理","寒风中等车","街区","双手缩进袖口"));
  assert.throws(()=>assertSceneDemandCue("防晒","驾车行驶至开阔路段","阳光直射","拉下遮阳板"),/停稳/);
  const plan=await generatePosterScenesWithLocalQwen(options);
  assert.equal(calls,4);
  const unavailable=path.join(root,"read-only-learning");
  fs.writeFileSync(unavailable,"file");
  const degraded=await generatePosterScenesWithLocalQwen({...options,taskId:"no-archive",learningRoot:unavailable});
  assert.equal(degraded.caseId,undefined);
  assert.equal(degraded.prompts.length,5);
  const caseId=plan.caseId,c=loadCase(root,caseId);
  assert.equal(c.reviewed.length,15);
  assert.equal(c.selected.length,5);
  assert.equal(new Set(c.reviewed.filter(r=>c.selected.includes(r.id)).map(r=>r.scene.locationConcept)).size,5);
  assert.equal(c.reviewed[0].total,90);
  assert.throws(()=>ratePool({s:c.reviewed[0].scene}, {s:{...c.reviewed[0].scores,veto:false,reason:"清楚",match:11}}),/Invalid score/);
  assert.equal(chooseFive(c.reviewed.map(r=>({...r,total:84}))).length,0);
  assert.equal(chooseFive(c.reviewed.map(r=>({...r,scene:{...r.scene,interaction:"一样的活动"}}))).length,0);
  assert.equal(chooseFive(c.reviewed.map(r=>({...r,scores:{...r.scores,motive:6}}))).length,0);
  assert.equal(chooseFive(c.reviewed.map((r,i)=>({...r,scene:{...r.scene,
    interaction:i%2?"侧身步入遮阳伞投下的阴影区域":"加快步伐移入建筑的投影范围内"}}))).length,0);
  assert.equal(recall(root,c.task,version),"");
  assert.throws(()=>exportDataset(root,version),/No complete/);
  for(const id of c.selected)reviewCase(root,{caseId,id,verdict:"accept",reason:"人工备注禁止回流"});
  assert.ok(recall(root,c.task,version).includes("accept"));
  assert.ok(!recall(root,c.task,version).includes("人工备注"));
  assert.equal(recall(root,"其他任务",version),"");
  const data=exportDataset(root,version);
  assert.equal(data.counts.train+data.counts.holdout,1);
  reviewCase(root,{caseId,id:c.selected[0],verdict:"reject",reason:"镜头冲突"});
  assert.equal(trainingData(root,version).examples.length,0);
  assert.throws(()=>trainRanker(root,version),/Insufficient/);
  assert.throws(()=>loadRanker(root,version,"../other"),/Invalid/);

  const slots=Array.from({length:20},(_,i)=>({slot:i+1,round:Math.floor(i/4)+1,shop:String(i+1).padStart(2,"0"),prompt:"场景",imageDigest:digest(String(i))}));
  const qualityReport={images:slots.map(s=>({file:"f"+s.slot})),gateVersion:"main-image-visual-diversity-v2",ok:true,expectedImageCount:20,actualImageCount:20,issues:[]};
  const src={...options,revision:c.revision,prompts:plan.prompts,qualityReport};
  assert.throws(()=>recordSceneImages(root,caseId,{...src,batch:"x"},slots),/identity/);
  const set=recordSceneImages(root,caseId,src,slots);
  assert.throws(()=>assertSceneDemandCue("日常防晒","阳光直射","公园","伸手轻触身旁放置的防晒产品"),/商品摆放/);
  assert.throws(()=>assertSceneDemandCue("日常防晒","阳光直射","沙滩","拉下遮阳板"),/地点不匹配/);
  const labImages=path.join(root,"visual");
  saveCase(labImages,c);
  const report={model:vision,gateVersion,items:slots.map(s=>({imageIndex:s.slot,scenePrompt:plan.prompts[s.round-1],
    art:{naturalLight:true,materialDetail:true,restrainedDesign:true,readableType:true},
    model:vision,productMatchesReference:true,copyIssues:[],productVisible:true,productDominant:true,needMatch:true,environmentMatch:true,interactionMatch:true,
    brandFrameClear:true,brandFrameBreathingRoom:true,observedLocationConcept:c.reviewed.find(r=>r.id===c.selected[s.round-1]).scene.locationConcept}))};
  const actual=slots.map(s=>({...s,rawImageDigest:digest("raw"+s.slot)}));
  const count=()=>{const a=imageDataset(labImages,version);return a.train+a.holdout;};
  recordSceneImages(labImages,caseId,src,actual);
  assert.equal(count(),0);
  assert.deepEqual(learningStatus(labImages).neededForNextRun,{train:20,holdout:5,trainProducts:4,holdoutProducts:1});
  recordSceneImages(labImages,caseId,{...src,qualityReport:undefined},actual,report);
  assert.equal(count(),0);
  recordSceneImages(labImages,caseId,{...src,qualityReport:{...qualityReport,ok:false,issues:[{code:"near_duplicate_images"}]}},actual,report);
  assert.equal(count(),0);
  recordSceneImages(labImages,caseId,{...src,qualityReport:{...qualityReport,ok:false,issues:[
    {code:"near_duplicate_images",pairs:[{left:"f1",right:"f5"}]},
    {code:"round_palette_homogeneity",pairs:[{leftRound:3,rightRound:4}]}]}},actual,report);
  assert.equal(count(),1);
  report.items[3].art.readableType=false;
  recordSceneImages(labImages,caseId,src,actual,report);
  assert.equal(count(),4);
  assert.equal(imageDataset(labImages,version).rejected.quality,1);
  report.items[3].art.readableType=true;
  const partial={...report,items:report.items.slice(1),failures:[{imageIndex:1,issue:"timeout"}]};
  recordSceneImages(labImages,caseId,src,actual,partial);
  assert.equal(count(),4);
  recordSceneImages(labImages,caseId,src,actual,{...partial,failures:[{imageIndex:2,issue:"duplicate"}]});
  assert.equal(count(),0);
  report.items[0].productMatchesReference=false;
  report.items[4].copyIssues=["漏卖点"];
  recordSceneImages(labImages,caseId,src,actual,report);
  assert.equal(count(),3);
  report.items[0].productMatchesReference=true;
  report.items[4].copyIssues=[];
  report.items[0].productDominant=false;
  report.items[4].interactionMatch=false;
  recordSceneImages(labImages,caseId,src,actual,report);
  assert.equal(count(),3);
  report.items[0].productDominant=true;
  report.items[4].interactionMatch=true;
  recordSceneImages(labImages,caseId,src,actual,report);
  assert.equal(count(),5);
  await testRollout(path.join(root,"rollout"),c,src,actual,report);
  reviewCase(labImages,{caseId,id:c.selected[0],verdict:"reject",reason:"不贴合"});
  assert.equal(count(),4);
  const cross=path.join(root,"cross-round");
  saveCase(cross,c);
  const repeated=actual.map((shot,i)=>i===4 ? {...shot,rawImageDigest:actual[0].rawImageDigest} : shot);
  recordSceneImages(cross,caseId,src,repeated,report);
  const checked=imageDataset(cross,version);
  assert.equal(checked.train+checked.holdout,3);
  const duplicate=path.join(root,"duplicate");
  saveCase(duplicate,c);
  recordSceneImages(duplicate,caseId,src,actual.map(s=>({...s,rawImageDigest:digest("duplicate")})),report);
  const dupe=imageDataset(duplicate,version);
  assert.equal(dupe.train+dupe.holdout,0);
  for(let i=0;i<50;i++){
    const k=saveCase(labImages,{...c,product:"隔离样例"+i});
    recordSceneImages(labImages,k,src,actual.map(s=>({...s,rawImageDigest:digest(i+s.rawImageDigest)})),report);
  }
  assert.ok(imageDataset(labImages,version).ready);
  const metric={set,slot:1,shop:"01",imageDigest:slots[0].imageDigest,listing:"test",channel:"自然",day:"2026-12-01",priceFen:2000,impressions:200,clicks:10,orders:2,carts:2,refunds:1,revenueFen:4000};
  assert.equal(recordPerformance(root,metric).ctr,0.05);
  assert.throws(()=>recordPerformance(root,{...metric,shop:"02"}),/mismatch/);
  assert.throws(()=>recordPerformance(root,{...metric,clicks:250}),/counts/);
  for(let i=0;i<60;i++){
    const reviewed=c.reviewed.slice(0,2).map((r,j)=>({...r,scores:{...r.scores,style:j?9:10,variety:j?8:10,match:j?10:9},total:j?92:91.5}));
    const key=saveCase(root,{...c,product:"样品"+i,reviewed,selected:[]});
    for(const [j,r] of reviewed.entries())reviewCase(root,{caseId:key,id:r.id,verdict:j?"reject":"accept",reason:"测试"});
  }
  const m=trainRanker(root,version);
  assert.ok(m.measured>m.baseline);
  assert.equal(typeof loadRanker(root,version,m.key),"function");
  assert.throws(()=>loadRanker(root,"other",m.key),/incompatible/);
  reviewCase(root,{caseId,id:c.selected[0],verdict:"accept",reason:"修正标签"});
  assert.throws(()=>loadRanker(root,version,m.key),/stale/);
  const {ticket,prompt}=teacherRequest(root,caseId);
  assert.ok(!prompt.includes(caseId) && !prompt.includes("人工备注"));
  const reply={ticket,scenes:scenes.map(([loc,moment,env,act])=>[loc,moment+"暂停",env,act,"清新平和"].join("|"))};
  await assert.rejects(study(root,caseId,{...reply,ticket:"wrong"}),/ticket/);
  await assert.rejects(study(root,caseId,{ticket,scenes:reply.scenes.map(s=>s+"标题")}),/plain scene/);
  const lessonId=await study(root,caseId,reply);
  const lesson=loadCase(root,lessonId), before=calls;
  assert.equal(await study(root,caseId,reply),lessonId);
  assert.equal(calls,before);
  assert.equal(lesson.lesson.parent,caseId);
  assert.equal(lesson.batch,undefined);
  assert.equal(lesson.reviewed.length,15);
  assert.equal(lesson.selected.length,5);
  await assert.rejects(study(root,lessonId,reply),/original/);
  assert.throws(()=>exportLessons(root,version),/No approved/);
  const example=lesson.reviewed.find(r=>lesson.lesson.origins[r.id].source==="teacher");
  assert.ok(!recall(root,c.task,version).includes(example.scene.consumerMoment));
  reviewCase(root,{caseId:lessonId,id:example.id,verdict:"accept",reason:"活动真实"});
  assert.ok(recall(root,c.task,version).includes(example.scene.consumerMoment));
  assert.equal(approvedCandidates(root,c).length,1);
  assert.equal(approvedCandidates(root,{...c,revision:"new"}).length,0);
  assert.equal(approvedCandidates(root,{...c,record:"other"}).length,0);
  const union=await generatePosterScenesWithLocalQwen({...options,taskId:"compete"});
  const mixed=loadCase(root,union.caseId);
  assert.equal(Object.keys(mixed.challengers).length,1);
  assert.ok(mixed.selected.every(id=>!mixed.challengers[id]));
  const lessons=exportLessons(root,version);
  assert.equal(lessons.counts.train+lessons.counts.holdout,1);
  assert.equal(lessons.counts.train,data.counts.train);
  reviewCase(root,{caseId:lessonId,id:example.id,verdict:"reject",reason:"更正"});
  assert.throws(()=>exportLessons(root,version),/No approved/);
  assert.equal(approvedCandidates(root,c).length,0);
  const targets=c.reviewed.slice(0,5).map(r=>r.scene);
  const outputs=targets.map(r=>JSON.stringify(r));
  const comparison={baseline:outputs,predictions:outputs,before:2,after:1};
  assert.equal(compareCandidates(comparison,targets).status,"quarantined");
  assert.equal(compareCandidates({...comparison,baseline:outputs.map(()=>"{}")},targets).status,"candidate");
  const local=c.reviewed.slice(0,5);
  const alt=local.map((r,i)=>({...r,total:95,id:"a"+i}));
  const outsiders=new Set(alt.map(r=>r.id));
  assert.ok(compete([...local,...alt],outsiders).every(r=>outsiders.has(r.id)));
  const compare=r=>compete([...local,r],outsiders).filter(s=>outsiders.has(s.id)).length;
  assert.equal(compare(alt[0]),1);
  assert.equal(compare({...alt[0],total:90}),0);
  assert.equal(compare({...alt[0],total:89}),0);
  assert.equal(compare({...alt[0],scores:{...alt[0].scores,focus:8}}),0);
  assert.equal(compare({...alt[0],veto:true}),0);
  const lab=path.join(root,"isolated");
  saveCase(lab,c);
  assert.equal(await evolveOne(lab,0),"reviewed");
  assert.equal(await evolveOne(lab,0),"empty");
  const hint=trialExample(lab,c.task,version);
  assert.ok(hint);
  assert.equal(trialExample(lab,"unrelated",version),undefined);
  const trialPlan=await generatePosterScenesWithLocalQwen({...options,learningRoot:lab,taskId:"trial"});
  const trialCase=loadCase(lab,trialPlan.caseId);
  assert.equal(trialCase.trial.ids.length,5);
  assert.ok(!trialCase.selected.some(id=>trialCase.trial.ids.includes(id)));
  recordExperience(lab,trialPlan.caseId,[]);
  recordExperience(lab,trialPlan.caseId,[]);
  const again=saveCase(lab,{...trialCase,taskId:"trial-2"});
  recordExperience(lab,again,[]);
  assert.notEqual(trialExample(lab,c.task,version)?.id,hint.id);
  assert.equal(trainingData(lab,version).rows.length,0);
  const incoming={ticket,scenes:reply.scenes.map(s=>s.replace("清新平和","清新明亮"))};
  const queued=enqueue(root,caseId,incoming);
  assert.deepEqual(enqueue(root,caseId,incoming),queued);
  assert.equal(queueCounts(root).pending,1);
  assert.deepEqual([...pendingTeacherCases(root)],[caseId]);
  await foreground(root,async()=>{
    assert.ok(modelBusy(root,0));
    assert.equal(await drainOne(root,0),"busy");
  });
  assert.equal(await drainOne(root),"busy");
  const saved=globalThis.fetch;
  let unblock,workerStarted;
  const active=new Promise(resolve=>workerStarted=resolve);
  const pause=new Promise(resolve=>unblock=resolve);
  globalThis.fetch=async(url,opts)=>{
    if(JSON.parse(opts.body).format.properties.scenes)return saved(url,opts);
    workerStarted();
    return new Promise((_,reject)=>opts.signal.addEventListener("abort",()=>reject(Error("yield")),{once:true}));
  };
  const processing=drainOne(root,0);
  await active;
  const production=foreground(root,()=>pause);
  assert.equal(await processing,"yielded");
  unblock();
  await production;
  globalThis.fetch=saved;
  const priorCalls=calls;
  assert.equal(await drainOne(root,0),"done");
  assert.equal(calls,priorCalls+1);
  assert.equal(enqueue(root,caseId,incoming).state,"done");
  assert.equal(queueCounts(root).pending,0);
  assert.equal(pendingTeacherCases(root).size,0);
  assert.equal(await drainOne(root,0),"empty");
  truncate=true;
  const retried=await generatePosterScenesWithLocalQwen({...options,taskId:"truncated"});
  assert.equal(retried.prompts.length,5);
  truncate=false;
  repair=true;
  const repaired=await generatePosterScenesWithLocalQwen({...options,taskId:"missing-place"});
  assert.equal(focused,true);
  assert.equal(repaired.prompts.length,5);
  repair=false;
  veto=true;
  await assert.rejects(generatePosterScenesWithLocalQwen({...options,taskId:"all-veto"}),/No five distinct/);
  assert.equal(fs.existsSync(path.join(root,"tasks","all-veto","qwen-scene-plan.json")),false);
  assert.match(fs.readFileSync("src/autolist/orchestrator.ts","utf8"),/sceneCaseId: current.scenePlanArtifact!.caseId/);
  console.log("Scene selection, local feedback, performance, export and ranker tests passed");
}finally{
  globalThis.fetch=old;
  fs.rmSync(root,{recursive:true,force:true});
}
