import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {digest,saveCase} from "../dist/src/autolist/scene-learning.js";
import {webDirectory,webQuestionKey} from "../dist/src/autolist/scene-web-queue.js";
import {recordSceneImages} from "../dist/src/autolist/scene-feedback-action.js";
import {captureCase,captureImages,flushCaptures} from "../dist/src/autolist/scene-capture-action.js";
import {captureStats,captureLines} from "../dist/src/autolist/scene-capture-report.js";

const root=fs.mkdtempSync(path.join(os.tmpdir(),"production-capture-"));
const prompts=["甲","乙","丙","丁","戊"];
const original={batch:"private-batch",record:"private-record",taskId:"private-task",revision:"private-revision",
  product:"private-product",task:"private-need",version:"v1",promptHash:digest(JSON.stringify(prompts)),
  selected:prompts,reviewed:[],rejected:[]};
const slots=Array.from({length:20},(_,i)=>({slot:i+1,round:Math.floor(i/4)+1,
  shop:String(i+1),prompt:"private-prompt",rawImageDigest:digest("raw"+i),imageDigest:digest("published"+i)}));
const messages=[];
const warn=console.warn;
console.warn=(...a)=>messages.push(a.join(" "));
try{
  saveCase(root,original);
  assert.equal(captureStats(root).cases,0,"Never fabricate earlier receipts");
  captureCase(root,{...original,taskId:"simulate-0"},false);
  captureCase(root,{...original,record:undefined},false);
  await flushCaptures();
  assert.equal(captureStats(root).cases,0);
  const first=captureCase(root,original,true);
  assert.equal(typeof first,"string");
  assert.equal(first,captureCase(root,original,true));
  const repeated={...original,batch:"private-next"};
  const second=captureCase(root,repeated,true);
  assert.notEqual(first,second);
  await flushCaptures();
  let s=captureStats(root);
  assert.equal(s.cases,2);
  assert.equal(s.waitingImages,2);
  assert.equal(s.openQuestions,1,"Unchanged facts reuse a question across batches");
  const record=()=>recordSceneImages(root,first,{...original,prompts},slots);
  const key=captureImages(root,original,first,record);
  assert.equal(captureImages(root,original,first,record),key);
  assert.equal(captureImages(root,repeated,second,()=>{throw Error("private-error")}),undefined);
  let unexpected=false;
  assert.equal(captureImages(root,original,undefined,()=>{unexpected=true}),undefined);
  assert.equal(unexpected,false);
  await flushCaptures();
  s=captureStats(root);
  assert.equal(s.sets,1);assert.equal(s.slots,20);assert.equal(s.verified,0);
  assert.equal(s.imageFailures,1);assert.equal(s.missingCases,1);assert.equal(s.waitingImages,1);
  const q=path.join(webDirectory(root),"questions",webQuestionKey(original)+".json");
  const item=JSON.parse(fs.readFileSync(q,"utf8"));
  fs.writeFileSync(q,JSON.stringify({...item,phase:"held"}));
  assert.equal(captureStats(root).held,1);
  fs.writeFileSync(q,JSON.stringify({...item,phase:"received"}));
  assert.equal(captureStats(root).received,1);
  fs.writeFileSync(q,JSON.stringify({...item,caseId:"a".repeat(64)}));
  assert.equal(captureStats(root).invalidQuestions,1);
  fs.writeFileSync(path.join(root,"images",key+".json"),"{}");
  assert.equal(captureStats(root).sets,0);
  assert.equal(captureStats(root).invalidSets,1);
  const receipts=path.join(root,"production-capture");
  for(const name of fs.readdirSync(receipts))assert.doesNotMatch(fs.readFileSync(path.join(receipts,name),"utf8"),/private-|甲/);
  fs.writeFileSync(path.join(receipts,digest("broken")+".json"),"{}");
  assert.equal(captureStats(root).invalid,1);
  assert.doesNotMatch(captureLines(root).join("\n"),/private-/);

  const partial=path.join(root,"partial");
  captureCase(partial,{...original,selected:["甲"]},false);
  captureCase(partial,original,false);
  captureImages(partial,repeated,first,()=>key);
  await flushCaptures();
  const pending=captureStats(partial);
  assert.equal(pending.incomplete,1);
  assert.equal(pending.waitingImages,1);
  assert.equal(pending.disabled,2);
  assert.equal(pending.invalid,1,"Mismatched batch cannot claim an archived set");
  assert.equal(pending.sets,0);

  const blocked=path.join(root,"failures");
  fs.mkdirSync(blocked);
  fs.writeFileSync(path.join(blocked,"web-teacher"),"-");
  assert.equal(captureCase(blocked,original,true),first);
  fs.renameSync(path.join(blocked,"cases"),path.join(blocked,"saved"));
  fs.writeFileSync(path.join(blocked,"cases"),"-");
  assert.equal(captureCase(blocked,original,true),undefined);
  await flushCaptures();
  assert.equal(captureStats(blocked).queueFailures,1);
  assert.equal(captureStats(blocked).caseFailures,1);
  fs.writeFileSync(path.join(root,"unwritable"),"-");
  captureCase(path.join(root,"unwritable"),original,true);
  await flushCaptures();
  assert.ok(messages.length>0);
  assert.doesNotMatch(messages.join(" "),/private-|ENOENT|ENOTDIR/);
  console.log("Production learning receipts, lineage, omissions, queue deduplication and failure isolation passed");
}finally{
  console.warn=warn;
  await flushCaptures();
  fs.rmSync(root,{recursive:true,force:true});
}
