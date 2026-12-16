import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { criteria, chooseFive, ratePool } from "../dist/src/autolist/scene-selection-rules.js";
import { generatePosterScenesWithLocalQwen, LOCAL_QWEN_SCENE_PLANNER_VERSION as version } from "../dist/src/autolist/qwen-scene-planner.js";
import { loadCase, saveCase, digest, reviewCase, recall } from "../dist/src/autolist/scene-learning.js";
import { recordPerformance, recordSceneImages } from "../dist/src/autolist/scene-feedback-action.js";
import { trainRanker, loadRanker, exportDataset, trainingData } from "../dist/src/autolist/scene-training.js";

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
  const src={...options,revision:c.revision,prompts:plan.prompts};
  assert.throws(()=>recordSceneImages(root,caseId,{...src,batch:"x"},slots),/identity/);
  const set=recordSceneImages(root,caseId,src,slots);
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
