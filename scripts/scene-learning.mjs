import fs from "node:fs";
import path from "node:path";
import { library, loadCase, reviewCase, feedbackRows } from "../dist/src/autolist/scene-learning.js";
import { recordPerformance } from "../dist/src/autolist/scene-feedback-action.js";
import { trainRanker, exportDataset, trainingData } from "../dist/src/autolist/scene-training.js";
import { LOCAL_QWEN_SCENE_PLANNER_VERSION as version } from "../dist/src/autolist/qwen-scene-planner.js";
import { eligible } from "../dist/src/autolist/scene-selection-rules.js";
import { atomicWriteFile } from "../dist/src/utils/atomic-file.js";

const [cmd="status",file] = process.argv.slice(2);
const print = obj => console.log(JSON.stringify(obj,null,2));
const dir = path.join(library,"cases");
const cases = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter(x => /^[a-f0-9]{64}\.json$/.test(x))
  .map(x => x.slice(0,-5)).sort((a,b)=>fs.statSync(path.join(dir,b+".json")).mtimeMs-fs.statSync(path.join(dir,a+".json")).mtimeMs);

function writeReview() {
  const feedback = feedbackRows(library);
  const list = cases.map(caseId=>{
    const c = loadCase(library,caseId);
    return {caseId, product:c.product, current:c.version===version, selected:c.selected, rows:c.reviewed.map(r=>({
      id:r.id, scene:r.scene, reason:r.reason, score:r.total, eligible:eligible(r),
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
 const d=add(document.body,'details','');d.open=c.selected.length>0&&c.current;
 add(d,'summary',c.product+' · '+(c.selected.length?'已选 '+c.selected.length+' 条':'未成组')+' · '+c.caseId.slice(0,8));
 for(const r of [...c.rows].sort((a,b)=>Number(c.selected.includes(b.id))-Number(c.selected.includes(a.id)))){
 const a=add(d,'article',''),s=r.scene;
 add(a,'strong',(c.selected.includes(r.id)?'入选 · ':'候选 · ')+r.id+'　'+s.consumerMoment);
 add(a,'p',[s.environment,s.interaction,s.mood].join(' / '));
 add(a,'small',r.score+' 分 · '+r.reason+(r.label?' · 已记录 '+r.label:''));add(a,'br','');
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

if (cmd==="status") {
  const {rows,pairs,examples}=trainingData(library,version);
  print({library,version,cases:cases.length,reviewed:rows.length,preferencePairs:pairs.length,approvedSets:examples.length});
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
else if(cmd==="train") print(trainRanker(library,version));
else throw Error("Use status|review|feedback FILE|metrics FILE|export|train");
