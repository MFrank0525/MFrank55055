import assert from "node:assert/strict";
import { planFailedImageProbe, assertOriginalFailedPrompts, selectSinglePaidOwner } from "../dist/src/autolist/listing-paid-recovery-rules.js";
import { sha256Text } from "../dist/src/autolist/paid-image-submission-ledger.js";
import { resolveSupervisorRecoveryDelayMs, shouldConsumeSupervisorRecoveryAttempt } from "../dist/src/autolist/external-service-recovery-rules.js";
const reason = 'provider task failed: {"code":"video_generation_failed","message":"Task failed","error":{"message":"Task failed","code":"video_generation_failed"}}';
const now = Date.now();
const at = new Date(now).toISOString();
const slots = Array.from({length: 20}, (_, i) => ({
  slot: i+1, state: i===3 ? "completed" : "failed_after_acceptance", reason, updatedAt: at,
  owner: {runId: "run1", taskId:"image-001"}, promptDigest: sha256Text("p"+i), providerTaskId: "task"+i,
  audit: Array(3).fill({state:"failed_after_acceptance", at, reason})
}));
const prompts = slots.map((_,i) => "p"+i);
assert.deepEqual(selectSinglePaidOwner(slots), slots[0].owner);
assert.equal(selectSinglePaidOwner([{...slots[0],owner:{runId:"other",taskId:"image-001"}},...slots.slice(1)]), undefined);
assert.doesNotThrow(()=>assertOriginalFailedPrompts(slots, prompts));
assert.throws(()=>assertOriginalFailedPrompts(slots, ["changed",...prompts.slice(1)]), /identity conflict/);
assert.deepEqual(planFailedImageProbe(slots, now),{slot:1,deferMs:720000});
assert.deepEqual(planFailedImageProbe(slots, now+900000),{slot:1,deferMs:0});
const wait = "main_images_generated: paid image provider service circuit open for slot 1; retry after 720000ms";
assert.equal(resolveSupervisorRecoveryDelayMs({failureMessage:wait,externalServiceWaitAttempts:0}),720000);
assert.equal(shouldConsumeSupervisorRecoveryAttempt(wait),false);
for (const state of ["reserved","ambiguous","submitted","failed_before_acceptance"]) {
  assert.equal(planFailedImageProbe([{...slots[0],state}, ...slots.slice(1)], now),undefined);
}
for (const message of ["insufficient quota", "content_policy", "Task failed, Permission denied"]) {
  assert.equal(planFailedImageProbe([{...slots[0],reason:reason.replace("Task failed",message)}, ...slots.slice(1)],now),undefined);
}
assert.equal(planFailedImageProbe(slots.map(s=>s.slot<14?{...s,state:"completed"}:s),now),undefined);
assert.throws(()=>planFailedImageProbe([{...slots[0],audit:Array(6).fill(slots[0].audit[0])}, ...slots.slice(1)],now),/retry limit/);
console.log("paid image recovery evidence and cooldown passed");

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findOriginalPaidImageRun } from "../dist/src/cli/auto-listing-paid-resume.js";
import { buildAutoListingBusinessRuleFingerprint } from "../dist/src/autolist/business-rule-fingerprint.js";
import { buildFeishuBatchFingerprint } from "../dist/src/autolist/feishu-batch-rules.js";
import { FEISHU_CACHE_SCHEMA_VERSION, FEISHU_FIELD_MAP_VERSION } from "../dist/src/feishu/cache-contract.js";
import { initializePaidImageProductLedger, reservePaidImageSlot } from "../dist/src/autolist/paid-image-submission-ledger.js";
const root = fs.mkdtempSync(path.join(os.tmpdir(),"paid-owner-fixture-"));
try {
  const {runId,taskId} = slots[0].owner;
  const sourceImagePath = path.join(root,"white.png");
  fs.writeFileSync(sourceImagePath, "white");
  const record = JSON.parse(fs.readFileSync("scripts/fixtures/representative-feishu-product.json","utf8"));
  for (const key of ["whiteBackgroundImages","qualificationImages","detailExpansionImages"]) {
    record[key] = [{name:"white.png",fileToken:key,localFile:sourceImagePath,raw:{}}];
  }
  const batchFingerprint = buildFeishuBatchFingerprint([record]);
  const feishuProductDataFile = path.join(root,"products.json");
  const write = (file,data) => fs.writeFileSync(file, JSON.stringify(data));
  write(feishuProductDataFile, {schemaVersion:FEISHU_CACHE_SCHEMA_VERSION,fieldMapVersion:FEISHU_FIELD_MAP_VERSION,
    batchFingerprint,records:[record]});
  const job = {input:{feishuProductDataFile,paidImageSubmissionLedgerDir:root,runtimeRootDir:root}};
  const progress = {batchFingerprint,pendingSourceImages:[sourceImagePath]};
  const {productDir} = initializePaidImageProductLedger({rootDir:root,batchFingerprint,recordId:record.recordId,
    expectedSlotCount:20,providerIdentity:"fixture",sourceImageDigest:sha256Text("white")});
  const runtimeDir = path.join(root,runId);
  const taskDir = path.join(runtimeDir,"tasks",taskId);
  const roundDir = path.join(taskDir,"main-image-01");
  fs.mkdirSync(roundDir,{recursive:true});
  reservePaidImageSlot({productDir,slot:1,owner:{runId,taskId},promptDigest:sha256Text("one"),requestDigest:sha256Text("request")});
  write(path.join(runtimeDir,"result.json"),{runId,runtimeDir,feishuBatchFingerprint:batchFingerprint,
    businessRuleFingerprint:buildAutoListingBusinessRuleFingerprint(),tasks:[{taskId,sourceImagePath,status:"source_images_discovered"}]});
  const identity = path.join(taskDir,"reuse-identity.json");
  write(identity,{sourceImagePath,feishuRecordId:record.recordId});
  const promptFile = path.join(roundDir,"slot-prompts.json");
  write(promptFile,{1:"one"});
  assert.equal(findOriginalPaidImageRun(job,progress).runId,runId);
  fs.renameSync(path.join(runtimeDir,"result.json"),path.join(runtimeDir,"state.json"));
  assert.equal(findOriginalPaidImageRun(job,progress).runId,runId);
  assert.equal(findOriginalPaidImageRun(job,{...progress,batchComplete:true}),undefined);
  assert.equal(findOriginalPaidImageRun(job,{...progress,batchFingerprint:"other"}),undefined);
  write(promptFile,{1:"wrong"});
  assert.throws(()=>findOriginalPaidImageRun(job,progress),/identity conflict/);
  write(promptFile,{1:"one"});
  write(identity,{sourceImagePath,feishuRecordId:"other"});
  assert.throws(()=>findOriginalPaidImageRun(job,progress),/identity conflict/);
  write(identity,{sourceImagePath,feishuRecordId:record.recordId});
  fs.writeFileSync(sourceImagePath,"changed");
  assert.throws(()=>findOriginalPaidImageRun(job,progress),/identity conflict/);
  console.log("original paid run recovered despite overwritten preflight snapshot");
} finally {
  fs.rmSync(root,{recursive:true,force:true});
}
const mixed = slots.map(s => s.slot === 16 ? {...s, reason:reason.replaceAll("Task failed","没有按照预期生成图片，请重新调整提示词后重试")} : s);
assert.deepEqual(planFailedImageProbe(mixed,now+900000),{slot:1,deferMs:0});
const polling = [{...slots[0],state:"submitted",audit:[...slots[0].audit,{state:"reserved"},{state:"submitted"}]},...mixed.slice(1)];
assert.deepEqual(planFailedImageProbe(polling,now),{slot:1,deferMs:0});
import { resolveAutoListingControllerDryRunStartDecision } from "../dist/src/autolist/batch-continuation-rules.js";
assert.equal(resolveAutoListingControllerDryRunStartDecision("continue_current_batch"),"select_recovery");
assert.equal(resolveAutoListingControllerDryRunStartDecision("start_new_batch"),"rerun_current_batch");
