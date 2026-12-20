import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import {digest} from "../dist/src/autolist/scene-learning.js";
import {webDirectory} from "../dist/src/autolist/scene-web-queue.js";
import {queueExam} from "./commerce-teacher.mjs";
import {markTeacherYield,webTick,webJobs,settleReply} from "./scene-web.mjs";
import {submit} from "./scene-web-browser.mjs";

const base=fs.mkdtempSync(path.join(os.tmpdir(),"teacher-yield-"));
const url="https://chat.deepseek.com/a/chat/s/offline";
const exam={key:digest("stored"),ticket:"a".repeat(24),prompt:"offline fixture only"};
function fixture(id,kind="commerce"){
  const root=path.join(base,id),dir=webDirectory(root);
  const s={now:1000,draft:"",fills:0,sends:0,connections:0,state:{count:2,last:"ready",previous:"intro",answer:true}};
  const key=queueExam(root,exam,s.now,kind);
  const job=()=>webJobs(root).find(j=>j.key===key);
  fs.writeFileSync(path.join(dir,"topic.json"),JSON.stringify({url}));
  const specialty=()=>({...exam,receive:()=>"receipt"});
  const io={now:()=>s.now,withTab:async work=>{s.connections++;return work({})},
    inspect:async()=>s.state,specialty,scenePair:specialty,submit:async(_,address,prompt,state,commit,plan,guard)=>{
      if(!guard.resumeDraft){
        assert.equal(s.draft,"");
        s.draft=prompt;
        s.fills++;
        guard.filled();
      }
      if(s.draft!==prompt)throw Error("draft-changed");
      s.before?.();
      commit(plan);
      s.sends++;
      s.draft="";
      s.after?.();
    }};
  const tick=signal=>webTick(root,io,signal);
  return {s,io,root,dir,job,tick};
}
try{
  const {s,io,root,dir,job,tick}=fixture("written","scene-pair");
  const stop=new AbortController();
  s.before=()=>stop.abort();
  assert.equal(await tick(stop.signal),"yielded");
  assert.equal(job().phase,"ready");
  assert.ok(job().draftProof&&!JSON.stringify(job()).includes(exam.prompt));
  assert.equal(s.sends,0);
  // An already typed exercise must not be displaced by a later formal ballot.
  queueExam(root,{...exam,key:digest("next")},++s.now);
  delete s.before;
  const post=new AbortController();
  s.after=()=>post.abort();
  assert.equal(await tick(post.signal),"yielded");
  assert.equal(job().phase,"waiting");
  assert.equal(s.fills,1);assert.equal(s.sends,1);
  const stamp=job().attempted;
  s.now+=60*60_000;
  markTeacherYield(root,s.now);
  s.now+=30*60_000;
  assert.equal(s.connections,2);
  s.state={count:4,answer:true,last:"reply",previous:exam.prompt};
  assert.equal(await tick(),"settling");
  const settle=new AbortController();
  assert.equal(await settleReply(root,io,settle.signal,async()=>{
    settle.abort();settle.signal.throwIfAborted();
  }),"yielded");
  s.now+=40*60_000;
  assert.equal(await tick(),"received");
  assert.equal(job().attempted,stamp);
  assert.equal(s.fills,1);assert.equal(s.sends,1);
  const immediate=fixture("before-abort-check");
  immediate.s.before=()=>{
    const lease=path.join(immediate.root,"foreground",process.pid+"-"+"a".repeat(36));
    fs.mkdirSync(path.dirname(lease));fs.writeFileSync(lease,"");
  };
  assert.equal(await immediate.tick(),"yielded");
  assert.equal(immediate.s.sends,0);
  assert.equal(immediate.job().phase,"ready");
  const timeout=fixture("elapsed");
  assert.equal(await timeout.tick(),"waiting");
  timeout.s.now+=12*60_000;
  markTeacherYield(timeout.root,timeout.s.now);
  timeout.s.now+=50*60_000;
  markTeacherYield(timeout.root,timeout.s.now);
  assert.equal(await timeout.tick(),"waiting");
  timeout.s.now+=4*60_000;
  assert.equal(await timeout.tick(),"held");
  assert.equal(timeout.job().reason,"timeout");
  const held=timeout.job();
  markTeacherYield(timeout.root,timeout.s.now);
  assert.deepEqual(timeout.job(),held);
  for(const how of ["manual","same-length-edit","context","platform-hold","missing"]){
    const f=fixture(how),ctrl=new AbortController();
    f.s.before=()=>ctrl.abort();
    assert.equal(await f.tick(ctrl.signal),"yielded");
    delete f.s.before;
    if(how==="manual"){
      fs.writeFileSync(path.join(f.dir,"pause"),"");
      assert.equal(await f.tick(),"idle");
    }else{
      if(how==="same-length-edit")f.s.draft=exam.prompt.replace("only","edit");
      if(how==="context")f.s.state.last="changed";
      if(how==="platform-hold")f.io.inspect=async()=>{throw Error(how)};
      if(how==="missing")f.s.draft="";
      assert.equal(await f.tick(),"held");
      assert.equal(f.job().reason,how==="platform-hold"?how:"draft-changed");
    }
    assert.equal(f.s.fills,1);assert.equal(f.s.sends,0);
  }
  // Test the real validation routine with a local object. No browser session is opened.
  const page={url:()=>url,locator:()=>({count:async()=>1,inputValue:async()=>"manual edit",
    evaluateAll:async()=>false}),evaluate:async()=>({...s.state,signed:true})};
  await assert.rejects(submit(page,url,exam.prompt,s.state,()=>assert.fail(),null,{resumeDraft:true}),/draft-changed/);
  assert.equal(fs.existsSync(path.join(dir,"owner.json")),false);
  console.log("Teacher production preemption, exact draft recovery, timer suspension and single send passed");
}finally{fs.rmSync(base,{recursive:true,force:true})}
