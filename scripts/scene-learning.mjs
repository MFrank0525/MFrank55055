import {webQuestionKey} from "../dist/src/autolist/scene-web-queue.js";
import {webJobs,webStatus} from "./scene-web.mjs";
import { enqueue,pendingTeacherCases,queueCounts } from "../dist/src/autolist/scene-queue-action.js";
import { teacherRequest } from "../dist/src/autolist/scene-lesson-action.js";
import fs from "node:fs";
import path from "node:path";
import { library, loadCase, reviewCase, feedbackRows } from "../dist/src/autolist/scene-learning.js";
import { recordPerformance } from "../dist/src/autolist/scene-feedback-action.js";
import { trainRanker, exportLessons, exportDataset, trainingData } from "../dist/src/autolist/scene-training.js";
import { LOCAL_QWEN_SCENE_PLANNER_VERSION as version } from "../dist/src/autolist/qwen-scene-planner.js";
import { eligible } from "../dist/src/autolist/scene-selection-rules.js";
import { atomicWriteFile } from "../dist/src/utils/atomic-file.js";

const [cmd="status",file] = process.argv.slice(2);
const print = obj => console.log(JSON.stringify(obj,null,2));
const dir = path.join(library,"cases");
const cases = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter(x => /^[a-f0-9]{64}\.json$/.test(x))
  .map(x => x.slice(0,-5)).sort((a,b)=>fs.statSync(path.join(dir,b+".json")).mtimeMs-fs.statSync(path.join(dir,a+".json")).mtimeMs);

const parents=cases.filter(id=>{
  const c=loadCase(library,id);
  return !c.lesson && c.version===version;
});
const taught=new Set(cases.map(id=>loadCase(library,id).lesson?.parent).filter(Boolean));
const pending=pendingTeacherCases(library);
const web=webJobs(library);
const managed=new Map(web.map(j=>[j.caseId,j.phase]));
const byKey=new Map(web.map(j=>[j.key,j.phase]));
for(const id of parents){
  const c=loadCase(library,id);
  if(c.batch&&c.record&&c.revision&&c.taskId&&!/^(trial|lesson|simulate)-/.test(c.taskId)){
    const phase=byKey.get(webQuestionKey(c));
    if(phase)managed.set(id,phase);
  }
}
const needsRequest=id=>!managed.has(id)&&parents.includes(id)&&!taught.has(id)&&!pending.has(id);
function writeReview() {
  const feedback = feedbackRows(library);
  const list = cases.map(caseId=>{
    const c = loadCase(library,caseId);
    const origin=id=>c.lesson?.origins[id]?.source||c.challengers?.[id]?.source||(c.trial?.ids.includes(id)?"trial":"original");
    const sources={adapter:"千问专项权重",teacher:"DeepSeek",practice:"千问练习",original:"千问原作",trial:"千问经验试用"};
    const winners=c.selected.map(id=>sources[origin(id)]);
    return {caseId, product:c.product, lesson:!!c.lesson, winners,
      web:managed.get(caseId), pending:pending.has(caseId), request:needsRequest(caseId)?teacherRequest(library,caseId):null, current:c.version===version, selected:c.selected, rows:c.reviewed.map(r=>({
      id:r.id, scene:r.scene,
      source:c.lesson ? (c.lesson.origins[r.id].source==="teacher" ?
        "DeepSeek 场景 · 结构化摘录 "+c.lesson.references[c.lesson.origins[r.id].index-1] : c.lesson.origins[r.id].source==="practice"?"千问学习后新作":"千问独立候选") : sources[origin(r.id)], reason:r.reason, score:r.total, eligible:eligible(r),
      label:feedback.find(x=>x.f.caseId===caseId && x.f.id===r.id)?.f.verdict
    }))};
  });
  const html = `<!DOCTYPE html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>商品场景复核</title>
<style>body{max-width:950px;margin:auto;padding:4vw;background:#f6f6f1;color:#183134;font:16px/1.7 system-ui}header{position:sticky;top:0;background:#f6f6f1;padding:12px 0}h1{margin:0;font-size:24px}button,select,input{font:inherit;padding:6px;border:1px solid #93a6a2;border-radius:6px}button{background:#185a4f;color:white;float:right;cursor:pointer}article{padding:15px;background:white;border-radius:10px;margin:10px 0}small{color:#485857}input{width:60%;margin-left:10px}summary{cursor:pointer;padding:10px 0;font-weight:bold}p{margin:6px 0}</style>
<header><button id="save">下载本次评价</button><h1>商品场景复核</h1>只评生活场景是否贴合商品。模型分数仅供参考。<br><small>填写后下载评价文件，再用项目的反馈导入命令保存。本页不会上传数据或发布商品。</small></header>
<script>
const cases=${JSON.stringify(list).replaceAll("<","\\u003c")};
const rows=[];
function add(parent,tag,text){let e=document.createElement(tag);e.textContent=text;parent.appendChild(e);return e}
for(const c of cases){
 const d=add(document.body,'details','');d.open=c.current&&(c.lesson||c.selected.length>0);
 add(d,'summary',c.product+(c.lesson?' · 联合教学':' · 独立规划')+' · '+(c.selected.length?'已选 '+c.selected.length+' 条':'未成组')+' · '+c.caseId.slice(0,8));
 if(c.winners.length){const stats=add(d,'details','');add(stats,'summary','查看入选来源');add(stats,'p',c.winners.join(' · '))}
 if(c.web && !c.pending)add(d,'p','固定话题 · '+({ready:'等待脚本提问',waiting:'仅等原回答，不重复提交',held:'已暂停，请核对原话题',received:'已接收'}[c.web]));
 if(c.pending)add(d,'p','回答已入队，等待本机学习，无需再次提问。');
 if(c.request){
   const panel=add(d,'details','');add(panel,'summary','待教学 · 同一 DeepSeek 话题使用');
   add(panel,'p','只在原网页、原话题逐条提交。先核对关联码，等待上一条完整答复。遇验证或限流请暂停，按平台提示处理，勿刷新重发。');
   const txt=add(panel,'textarea',c.request.prompt);txt.readOnly=true;txt.rows=6;txt.style.width='96%';
   add(panel,'button','选择完整提问').onclick=()=>txt.select();
   const answer=add(panel,'textarea','');answer.rows=5;answer.style.width='96%';answer.placeholder='粘贴该话题返回的 JSON';
   add(panel,'button','下载老师回答').onclick=()=>{
     try{
       const parsed=JSON.parse(answer.value);
       if(parsed.ticket!==c.request.ticket||!Array.isArray(parsed.scenes)||parsed.scenes.length!==5)throw Error();
       const link=document.createElement('a');link.download='scene-teacher.json';
       link.href=URL.createObjectURL(new Blob([JSON.stringify(parsed)],{type:'application/json'}));link.click();
     }catch{alert('请核对本商品的关联码，粘贴原话题的完整 JSON 和五条 scenes')}
   };
   add(panel,'p','下载后在项目运行 npm run scene:learning -- learn ~/Downloads/scene-teacher.json');
 }
 for(const r of [...c.rows].sort((a,b)=>Number(c.selected.includes(b.id))-Number(c.selected.includes(a.id)))){
 const a=add(d,'article',''),s=r.scene;
 add(a,'strong',(c.selected.includes(r.id)?'入选 · ':'候选 · ')+r.id+'　'+s.consumerMoment);
 add(a,'p',[s.environment,s.interaction,s.mood].join(' / '));
 add(a,'small',r.score+' 分 · '+r.reason+(r.label?' · 已记录 '+r.label:''));add(a,'br','');
 if(r.source){const info=add(a,'details','');add(info,'summary','查看来源');add(info,'p',r.source)}
 const v=add(a,'select','');v.add(new Option('不更改',''));if(r.eligible)v.add(new Option('认可','accept'));v.add(new Option('不认可','reject'));
 const t=add(a,'input','');t.placeholder='选择评价后填写具体原因';t.maxLength=200;rows.push({caseId:c.caseId,id:r.id,v,t});
 }}
document.getElementById('save').onclick=()=>{
 const data=rows.filter(r=>r.v.value).map(r=>({caseId:r.caseId,id:r.id,verdict:r.v.value,reason:r.t.value.trim()}));
 if(!data.length||data.some(x=>!x.reason))return alert('请选择场景并填写理由');
 const link=document.createElement('a');link.download='scene-feedback.json';link.href=URL.createObjectURL(new Blob([JSON.stringify(data)],{type:'application/json'}));link.click();
};
</script></html>`;
  const dest=path.join(library,"场景复核.html");
  atomicWriteFile(dest,html);
  console.log(dest);
}

import {overview,importCompass,compareCovers,outcomes} from "../dist/src/autolist/scene-compass.js";
import {readRelease} from "../dist/src/autolist/scene-release.js";
import {learningStatus,preflight} from "./scene-readiness.mjs";

import {attributionReport,attributionState} from "./scene-attribution.mjs";
if(cmd==="check"){
  const report=await preflight(library);
  print(report);
  if(!report.environmentReady)process.exitCode=1;
}
else if(cmd==="compass"){
  const s=importCompass(library,file,JSON.parse(fs.readFileSync(process.argv[4],"utf8")));
  print({...s,attribution:attributionReport(library,s.key)});
}
else if(cmd==="attribution")print(attributionReport(library,file));
else if(cmd==="compare-covers")print(compareCovers(library,JSON.parse(fs.readFileSync(file,"utf8"))));
else if (cmd==="status") {
  const {rows,pairs,examples}=trainingData(library,version);
  const second=path.join(library,"second-review"),exp=path.join(library,"experience");
  const reviews=cases.map(id=>path.join(second,id+".json")).filter(f=>fs.existsSync(f)).map(f=>JSON.parse(fs.readFileSync(f,"utf8")).state);
  const reviewedTwice=reviews.filter(s=>s==="reviewed").length;
  const experience=fs.existsSync(exp)?fs.readdirSync(exp).filter(f=>f.endsWith(".json")).flatMap(f=>JSON.parse(fs.readFileSync(path.join(exp,f))).rows):[];
  const state=path.join(library,"image-training","state.json");
  const imageTraining=fs.existsSync(state)?JSON.parse(fs.readFileSync(state,"utf8")):{status:"collecting",train:0,holdout:0};
  print({library,version,attribution:attributionState(library),web:webStatus(library),learning:learningStatus(library),reviewFailures:reviews.filter(s=>s==="failed").length,compass:overview(library),attributed:outcomes(library).size,release:readRelease(library),imageTraining,reviewedTwice,experience:experience.length,retired:experience.filter(r=>r.streak>=2).length,worker:queueCounts(library),cases:cases.length,lessons:taught.size,pending:parents.filter(needsRequest).length,reviewed:rows.length,preferencePairs:pairs.length,approvedSets:examples.length});
} else if(cmd==="queue") {
  print(parents.filter(needsRequest).map(id=>({id,product:loadCase(library,id).product})));
} else if(cmd==="request") {
  if(managed.has(file))throw Error("该案例由固定话题脚本管理，请勿重复提问。");
  if(pending.has(file)) throw Error("该商品的回答已入队，等待本机学习，无需重复提问。");
  console.log(teacherRequest(library,file).prompt);
}
else if(cmd==="learn"){
  const reply=JSON.parse(fs.readFileSync(file,"utf8"));
  const matches=parents.filter(id=>teacherRequest(library,id).ticket===reply.ticket);
  if(matches.length!==1) throw Error("Unknown or ambiguous teacher ticket");
  print(enqueue(library,matches[0],reply));
} else if(cmd==="review") writeReview();
else if(cmd==="feedback"||cmd==="metrics"){
  const data=JSON.parse(fs.readFileSync(file,"utf8"));
  if(!Array.isArray(data)||!data.length)throw Error("Expected nonempty JSON array.");
  for(const row of data) {
    if(cmd==="feedback")reviewCase(library,row);
    else print(recordPerformance(library,row));
  }
  console.log("Recorded",data.length);
} else if(cmd==="export") print(exportDataset(library,version));
else if(cmd==="export-lessons") print(exportLessons(library,version));
else if(cmd==="train") print(trainRanker(library,version));
else throw Error("Use check|compass XLSX RECEIPT|compare-covers FILE|status|queue|request ID|learn FILE|review|feedback FILE|metrics FILE|export|export-lessons|train");
