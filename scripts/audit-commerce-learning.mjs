import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
import {fileURLToPath} from "node:url";
import {getOrderedShopCodes} from "../dist/src/autolist/shop-rules.js";
import {cursor} from "../dist/src/autolist/shop-study-rules.js";
import {root,vault,load,read} from "./shop-study-collect.mjs";
import {store,verifyReplay} from "./commerce-training.mjs";
import {partitionHistory} from "./commerce-curriculum.mjs";
import {inventory} from "./commerce-audit.mjs";
import {checkTensors,tensorBytes} from "./commerce-tensor-audit.mjs";
import {proposal,confirmed,secondFile} from "./shop-study-second.mjs";
import {currentUse} from "./commerce-deployment.mjs";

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
    ...(run.review?["initial.safetensors"]:[])]){
    const id=records.get("commerce/runs/"+run.key+"/"+file);
    assert.match(id,/^[a-f0-9]{64}$/);
    assert.equal(id,sha(fs.readFileSync(path.join(vault,"objects",id))));
    assert.equal(id,sha(fs.readFileSync(path.join(store,"runs",run.key,file))));
    if(file==="adapter.safetensors")assert.equal(id,run.adapter);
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
  for(const s of runs){
    const file=path.join(store,"runs",s.key,"initial.safetensors");
    if(fs.existsSync(file))init.set(tensorBytes(fs.readFileSync(file)).hash,file);
  }
  for(const s of runs){
    const dir=path.join(store,"runs",s.key);
    archiveProof(s);
    const data=read(path.join(dir,"dataset.json"));
    const {r,checks:score}=verifyReplay(data,dir);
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
  partitionHistory(used);
  const receipts=names("training/receipts").map(n=>paired("training/receipts/"+n));
  for(const item of receipts){
    assert.equal(item.missing.length,0);
    if(item.kind==="observation")assert.equal(item.before,item.after);
  }
  const enabled=load("training/enabled.json");
  if(enabled?.enabled){
    const active=paired("training/state.json");
    assert.ok(currentUse(active.deployment));
    assert.equal(active.active,enabled.key);
    assert.equal(active.deployment.adapter,enabled.adapter);
    assert.ok(enabled.allowed.length&&enabled.allowed.every(k=>active.deployment.allowed.includes(k)));
    const approved=runs.find(r=>r.key===enabled.key);
    assert.ok(approved?.checks.qualified&&enabled.allowed.every(k=>approved.checks.allowed.includes(k)));
  }
  const proof=names("training/restore").map(n=>paired("training/restore/"+n));
  const vaultOnly=proof.filter(v=>v.vaultOnly&&runs.some(r=>r.key===v.run&&r.adapter===v.adapter&&r.final===v.final&&v.matched===r.checked));
  return {ok:true,completed:sequence.completed.length,shop:sequence.code,timedWaits:timing.length,
    measuredObservations:receipts.filter(r=>r.kind==="observation").length,
    files:all.weights.length,trained:runs.length,uniqueParameters:unique.size,recomputedDeltas:verifiedDeltas,
    coldReplayRows:evaluated,independentOcrRows:checks,restoredFromVault:vaultOnly.map(v=>v.matched),
    enabled:enabled?.enabled===true,pausedForPlatform:fs.existsSync(path.join(root,"hold"))};
}
if(process.argv[1]===fileURLToPath(import.meta.url))console.log(JSON.stringify(auditLearning(),null,2));
