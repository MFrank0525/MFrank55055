// Keep both production signals and learning data in a throwaway home, without
// touching a live controller, browser, queue or model.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {setTimeout as delay} from "node:timers/promises";

const base=fs.mkdtempSync(path.join(os.tmpdir(),"listing-priority-"));
const cwd=process.cwd(),home=process.env.HOME;
try{
  process.chdir(base);
  process.env.HOME=base;
  const {library}=await import("../dist/src/autolist/scene-learning.js");
  const {modelBusy,foreground}=await import("../dist/src/autolist/scene-priority-action.js");
  const {background,root,busy}=await import("./shop-study-collect.mjs");
  const {tick,scheduledPass}=await import("./scene-worker.mjs");
  const {offline}=await import("./scene-exam.mjs");
  assert.equal(library,path.join(base,"MFrank55055-scene-models/learning"));
  assert.equal(root,path.join(base,"MFrank55055-commerce"));
  const control=path.join(base,"data/auto-listing/control");
  const job=path.join(control,"auto-listing-controller-job.json");
  const child=path.join(control,"auto-listing-child.json");
  const browser=path.join(control,"doudian-browser-owner.json");
  const priority=path.join(root,"service-priority.json");
  const save=(f,s)=>fs.writeFileSync(f,JSON.stringify(s));
  const read=f=>JSON.parse(fs.readFileSync(f,"utf8"));
  for(const dir of [control,root,path.join(library,"images")])fs.mkdirSync(dir,{recursive:true});
  const live={pid:process.pid},running={...live,status:"running"};
  const dead=spawnSync(process.execPath,["-e",""]).pid;
  assert.ok(dead>1);
  assert.equal(busy(),false);
  let count=0;
  const work={train:async()=>{count++;return "trained"},release:async()=>"empty"};
  save(job,running);
  assert.equal(modelBusy(library,0),true,"publication without a foreground Qwen call must stop training");
  assert.equal(await tick(library,work),"busy");
  await scheduledPass(root);
  assert.equal(read(priority).reason,"controller");
  for(const k of ["study","teacher","specialist","local"])assert.equal(fs.existsSync(path.join(root,"service-"+k+".json")),false);
  assert.equal(await background(async()=>assert.fail()),"busy");
  assert.equal(count,0);
  for(const status of ["completed","failed","cancelled"]){
    save(job,{...live,status});
    assert.equal(modelBusy(library,0),false);
  }
  for(const [f,reason] of [[child,"child"],[browser,"browser"]]){
    save(f,live);
    assert.equal(modelBusy(library,0),true);
    await scheduledPass(root);
    assert.equal(read(priority).reason,reason);
    save(f,{pid:dead});
    assert.equal(busy(),false);
    assert.equal(read(f).pid,dead,"the learner does not own production lock cleanup");
    fs.unlinkSync(f);
  }
  save(job,{status:"running",pid:dead});
  assert.equal(modelBusy(library,0),false);
  fs.writeFileSync(job,"{");
  assert.equal(modelBusy(library,0),true);
  save(job,{status:"completed"});
  await foreground(library,async()=>assert.equal(await tick(library,work),"busy"));
  assert.equal(modelBusy(library,0),false);
  assert.ok(busy(),"allow the production model to settle");
  fs.utimesSync(path.join(library,"foreground"),new Date(0),new Date(0));
  const interrupt=async signal=>{
    save(job,running);
    await delay(2500,null,{signal});
    assert.fail("a running task did not yield");
  };
  assert.equal(await background(interrupt),"yielded");
  assert.equal(fs.existsSync(path.join(root,"worker.lock")),false);
  save(job,{status:"completed"});
  await assert.rejects(offline(library,interrupt),e=>e.name==="AbortError");
  save(job,{status:"completed"});
  assert.equal(await tick(library,work),"train");
  assert.equal(count,1);
  assert.equal(await background(async()=>"resumed"),"resumed");
  const {runPython}=await import("./commerce-training.mjs");
  const python=path.join(library,"../venv/bin/python");
  fs.mkdirSync(path.dirname(python),{recursive:true});
  fs.symlinkSync(spawnSync("python3",["-c","import sys;print(sys.executable)"],{encoding:"utf8"}).stdout.trim(),python);
  fs.mkdirSync("scripts");
  fs.writeFileSync("scripts/commerce-lora.py",[
    "import os, time, sys",
    "if sys.argv[1] == 'train':",
    "    open('started','w').write(str(os.getpid()))",
    "    time.sleep(5)",
    "else: print('resumed')"
  ].join("\n"));
  const sent=Date.now();
  const task=background(signal=>runPython("train",base,signal));
  for(let i=0;i<120&&!fs.existsSync("started");i++)await delay(20);
  assert.ok(fs.existsSync("started"));
  const pid=Number(fs.readFileSync("started","utf8"));
  save(job,running);
  const start=Date.now();
  assert.equal(await task,"yielded");
  const lag=Date.now()-start;
  assert.ok(Date.now()-sent<5000);
  assert.throws(()=>process.kill(pid,0),e=>e.code==="ESRCH");
  save(job,{status:"completed"});
  assert.equal(await background(s=>runPython("replay",base,s)),"resumed");
  console.log("Isolated Python worker released in",lag,"ms");
  // Blocking backup loops cannot depend on a JS interval firing.
  const {archive}=await import("./shop-study-backup.mjs");
  fs.mkdirSync("learning/cases",{recursive:true});
  save("learning/cases/tmp.json",{x:1});
  const paused=await background(async signal=>{
    save(job,running);
    archive(base,path.join(base,"archive"),signal);
    return "missed";
  });
  assert.equal(paused,"yielded");
  save(job,{status:"completed"});
  const {priorityGate}=await import("./learning-priority.mjs");
  assert.equal(await priorityGate(root,library),false);
  assert.ok(read(priority).resumedAt>=read(priority).deferredAt);
  assert.equal(read(priority).reason,"idle");
  fs.writeFileSync(path.join(root,"pause"),"");
  assert.equal(await priorityGate(root,library),true);
  assert.equal(read(priority).reason,"manual");
  assert.equal(await tick(library,work),"busy");
  console.log("Learning production preemption, interrupted inference, stale leases and automatic idle resumption passed");
}finally{
  process.chdir(cwd);
  if(home===undefined)delete process.env.HOME;else process.env.HOME=home;
  fs.rmSync(base,{recursive:true,force:true});
}
