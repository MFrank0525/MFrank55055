import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {digest,saveCase,reviewCase,productKey,isHoldout} from "../dist/src/autolist/scene-learning.js";
import {needLessons,productIdentity} from "../dist/src/autolist/scene-evidence.js";
import {imageDataset} from "../dist/src/autolist/scene-image-training.js";
import {recordSceneImages} from "../dist/src/autolist/scene-feedback-action.js";
import {LOCAL_QWEN_VISION_MODEL as model,MAIN_IMAGE_SCENE_ADHERENCE_GATE_VERSION as gateVersion} from "../dist/src/autolist/main-image-scene-adherence-rules.js";
import {criteria} from "../dist/src/autolist/scene-selection-rules.js";
import * as train from "./scene-auto-train.mjs";
const root=fs.mkdtempSync(path.join(os.tmpdir(),"lesson-test-"));
import {LOCAL_QWEN_SCENE_PLANNER_VERSION as version} from "../dist/src/autolist/qwen-scene-planner.js";
const task="日常生活中需要防晒";
const names=Array.from({length:100},(_,i)=>"日间防护乳"+i);
const some=names.filter(p=>!isHoldout(productKey(p))),held=names.filter(p=>isHoldout(productKey(p)));
const locations=[["beach","白天海滩"],["office","窗边的办公室"],["mountain","山林步道"],["home-care","居家卧室"],["sports","学校运动场"]];
function add(dir,product,pass,change={},tag=""){
  const reviewed=locations.map(([locationConcept,environment],i)=>({
    id:"s"+i,scene:{locationConcept,environment,mood:"自然清爽",interaction:"抬手压低帽檐遮挡阳光",userNeed:task,consumerMoment:"午后阳光直射脸颊"},
    scores:Object.fromEntries(criteria.map(k=>[k,10])),veto:false,total:100,reason:"动作清晰"}));
  const prompts=locations.map(a=>a[1]);
  const data={version,taskId:"test",selected:reviewed.map(x=>x.id),reviewed,model,task,product,batch:"test",revision:"r",record:product,
    promptHash:digest(JSON.stringify(prompts)),...change};
  const caseId=saveCase(dir,data);
  const slots=Array.from({length:20},(_,i)=>({slot:i+1,round:1+Math.floor(i/4),shop:String(i+1),prompt:prompts[Math.floor(i/4)],
    imageDigest:digest(product+tag+"img"+i),rawImageDigest:digest(product+tag+"raw"+i)}));
  const qualityReport={images:slots.map(s=>({file:"f"+s.slot})),gateVersion:"main-image-visual-diversity-v2",ok:true,expectedImageCount:20,actualImageCount:20,issues:[]};
  const items=slots.map((slot,i)=>({imageIndex:i+1,scenePrompt:slot.prompt,
    art:{naturalLight:true,materialDetail:true,restrainedDesign:true,readableType:true},
    model,productMatchesReference:true,copyIssues:[],productVisible:true,productDominant:true,needMatch:true,environmentMatch:true,
    interactionMatch:pass(i),brandFrameClear:true,brandFrameBreathingRoom:true,observedLocationConcept:locations[slot.round-1][0]}));
  recordSceneImages(dir,caseId,{...data,prompts,qualityReport},slots,{gateVersion,model,items});
  return caseId;
}
try{
  const dir=path.join(root,"one");
  const caseId=add(dir,some[0],i=>i<2);
  add(dir,held[0],i=>i<2);
  const current=imageDataset(dir,version);
  assert.equal(current.train+current.holdout,0);
  assert.equal(current.auxiliary.train,1);
  assert.equal(current.auxiliary.excludedHoldout,1);
  assert.equal(current.auxiliary.eligible,false);
  assert.equal(current.ready,false);
  const inputs=(d,f)=>fs.readFileSync(path.join(d.dataset,f+".jsonl"),"utf8").split("\n").filter(Boolean).map(x=>JSON.parse(x).messages);
  const needs=inputs(current,"need-train");
  assert.equal(needs.length,1);
  assert.ok(needs[0][0].content.includes(some[0]));
  assert.ok(!needs[0][0].content.includes(task));
  assert.deepEqual(JSON.parse(needs[0][1].content),{userNeed:task});
  assert.equal(inputs(current,"train").length,1);
  assert.equal(inputs(current,"holdout").length,0);
  assert.equal(inputs(current,"need-holdout").length,0);
  add(dir,some[0],i=>i<2,{},"repeat");
  assert.equal(imageDataset(dir,version).auxiliary.train,1);
  reviewCase(dir,{caseId,id:"s0",verdict:"reject",reason:"拍法有误"});
  assert.equal(imageDataset(dir,version).auxiliary.train,0);
  add(dir,some[1],i=>i===0,{task:"无关用途"});
  assert.equal(imageDataset(dir,version).auxiliary.train,0);

  assert.equal(productIdentity("日间 防护乳－０１"),productIdentity("日间防护乳01"));
  const alias=path.join(root,"alias");
  for(const p of [held[0],some[0]])add(alias,p,()=>true,{record:"rec1234567890123"});
  const isolated=imageDataset(alias,version,{persist:false});
  assert.equal(isolated.holdout+isolated.train,0);
  assert.ok(!fs.existsSync(path.join(alias,"image-training")));
  assert.equal(needLessons([{name:"护理",product:"k",task:"甲",split:"train"},{name:"护理",product:"k",task:"乙",split:"train"}]).train.length,0);

  const mixed=path.join(root,"mixed");
  for(const product of some.slice(0,4))add(mixed,product,i=>i%4===0);
  add(mixed,held[0],()=>true);
  const dataset=imageDataset(mixed,version);
  assert.equal(dataset.train,0);
  assert.equal(dataset.holdout,5);
  assert.equal(dataset.ready,false);
  assert.equal(dataset.auxiliary.eligible,true);
  assert.equal(dataset.auxiliary.combinedTrain,20);
  assert.equal(inputs(dataset,"need-holdout").length,1);
  for(const [q] of [...inputs(dataset,"need-train"),...inputs(dataset,"train")])assert.ok(!q.content.includes(held[0]+"。"));
  const blank={baseline:["{}"],predictions:[JSON.stringify({userNeed:task})]};
  assert.deepEqual(train.compareNeeds(blank,[task]),{original:0,adapted:1,total:1});
  assert.equal(train.compareNeeds({...blank,predictions:[JSON.stringify({userNeed:task,promise:"虚构"})]},[task]).adapted,0);
  assert.throws(()=>train.compareNeeds(blank,[]));
  function mock(data){
    const quiz=part=>{
      const entries=inputs(data,part).slice(0,5);
      return {probe:entries.map(([q])=>q.content),baseline:entries.map(()=>"{}"),predictions:entries.map(([,a])=>a.content)};
    };
    return {dataset:data.dataset,train:data.auxiliary.combinedTrain,holdout:data.holdout,files:{...data.filesHash},
      before:2,after:1,loss:Array(data.auxiliary.combinedTrain+data.need.train).fill(1),
      ...quiz("holdout"),needs:{...data.need,...quiz("need-holdout")}};
  }
  assert.equal(train.assessTraining(mixed,dataset,mock(dataset)).status,"quarantined");
  const full=path.join(root,"full");
  for(const p of [held[0],...some.slice(0,4)])add(full,p,()=>true);
  const good=imageDataset(full,version),report=mock(good);
  assert.equal(train.assessTraining(full,good,report).status,"candidate");
  const prior={previousKey:dataset.key,lastCount:20,strictEvaluated:false};
  assert.equal(train.trainingDecision(good,prior),"strict");
  assert.equal(train.trainingDecision(good,{...prior,strictEvaluated:true}),"collecting");
  assert.equal(train.trainingDecision(good,{...prior,previousKey:good.key}),"collecting");
  for(const part of ["train","holdout"])assert.equal(train.trainingDecision({...good,need:{...good.need,[part]:0}},prior),"collecting");
  assert.equal(train.trainingDecision(dataset,{}),"train");
  assert.deepEqual(dataset.filesHash,good.filesHash);
  // Same inputs, stronger evidence. No Python executable exists in the fixture.
  const key=digest("fixture"),adapter=path.join(root,"adapters",key);
  fs.mkdirSync(adapter,{recursive:true});
  fs.writeFileSync(path.join(adapter,"adapter.safetensors"),"fixture");
  fs.writeFileSync(path.join(adapter,"manifest.json"),JSON.stringify({...mock(dataset),adapter:key,
    initial:"a",final:"b",changed:1,delta:1,effective:1}));
  const stateFile=path.join(mixed,"image-training/state.json");
  fs.writeFileSync(stateFile,JSON.stringify({...prior,lastAdapter:key}));
  for(const product of some.slice(0,4))add(mixed,product,()=>true);
  assert.equal(await train.autoTrain(mixed),"candidate");
  const state=JSON.parse(fs.readFileSync(stateFile,"utf8"));
  assert.ok(state.reassessed&&state.strictEvaluated);
  assert.equal(await train.autoTrain(mixed),"empty");
  report.needs.predictions=["{}"];
  assert.equal(train.assessTraining(full,good,report).status,"quarantined");
  report.needs.probe[0]="bad";
  assert.throws(()=>train.assessTraining(full,good,report),/Probe mismatch/);
  const change=mock(good);
  const file=path.join(good.dataset,"need-train.jsonl");
  fs.appendFileSync(file,"{}\n");
  change.files["need-train.jsonl"]=digest(fs.readFileSync(file,"utf8"));
  assert.throws(()=>train.assessTraining(full,good,change),/Changed scene inputs/);
  console.log("Scene partial evidence, isolated products and masked need probes passed");
}finally{fs.rmSync(root,{recursive:true,force:true})}
