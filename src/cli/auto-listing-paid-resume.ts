import fs from "node:fs";
import path from "node:path";
import { selectSinglePaidOwner } from "../autolist/listing-paid-recovery-rules.js";
import { buildAutoListingBusinessRuleFingerprint } from "../autolist/business-rule-fingerprint.js";
import { isPaidImagePolicyCompatibilityReason } from "../autolist/image-generation-rules.js";
import { getProductCategoryPlan } from "../autolist/product-category.js";
import { loadFeishuProductRecords } from "../autolist/feishu-products.js";
import {
  paidImageProductLedgerDir, readPaidImageProductLedger, readPaidImageSlotRecord,
  sha256File, sha256Text, type PaidImageSlotRecord
} from "../autolist/paid-image-submission-ledger.js";
import { rootDir, type AutoListingJobFile, type AutoListingResultFile } from "./auto-listing-controller-contract.js";
import { readJsonFile } from "./auto-listing-controller-runtime.js";

export function findOriginalPaidImageRun(sourceJob: AutoListingJobFile, progress?: Record<string, unknown>) {
  const batchFingerprint = progress?.batchFingerprint;
  const pending = progress?.pendingSourceImages;
  if (typeof batchFingerprint !== "string" || !batchFingerprint || progress?.batchComplete ||
      !Array.isArray(pending) || !pending[0] || !sourceJob.input?.feishuProductDataFile) return;
  const sourceImagePath = path.resolve(rootDir, pending[0]);
  const records = loadFeishuProductRecords(sourceJob.input.feishuProductDataFile).filter(record => {
    const file = record.whiteBackgroundImages?.[0]?.localFile;
    return file && path.resolve(rootDir, file) === sourceImagePath;
  });
  if (records.length !== 1) return;
  const record = records[0];
  const recordId = record.recordId;
  const ledgerRoot = path.resolve(rootDir, sourceJob.input.paidImageSubmissionLedgerDir || "data/auto-listing/paid-image-submissions");
  const productDir = paidImageProductLedgerDir(ledgerRoot, batchFingerprint, recordId);
  if (!fs.existsSync(productDir)) return;
  const product = readPaidImageProductLedger(productDir, {batchFingerprint, recordId});
  const plan = getProductCategoryPlan(record.productCategory);
  const perRound = plan.titleCount / plan.promptCount;
  if (product.expectedSlotCount !== plan.titleCount) throw new Error("paid image ledger product size mismatch");
  const slots = Array.from({length: plan.titleCount}, (_, i) => readPaidImageSlotRecord({productDir,slot:i+1}))
    .filter((slot): slot is PaidImageSlotRecord => Boolean(slot));
  if (!slots.some(slot => slot.state !== "completed") || slots.some(s => isPaidImagePolicyCompatibilityReason(s.reason || "") || /policy fallback/i.test(s.reason || ""))) return;
  const owner = selectSinglePaidOwner(slots);
  if (!owner) return;
  const {runId,taskId} = owner;
  const runtimeDir = path.resolve(rootDir, String(sourceJob.input.runtimeRootDir || "data/auto-listing/runs"), runId);
  if (fs.existsSync(path.join(runtimeDir, "publish-manifest.json"))) return;
  const resultFile = path.join(runtimeDir, "result.json");
  const hasResult = fs.existsSync(resultFile);
  const result = readJsonFile<AutoListingResultFile>(hasResult ? resultFile : path.join(runtimeDir, "state.json"));
  const businessRuleFingerprint = buildAutoListingBusinessRuleFingerprint();
  const task = result?.tasks?.find(t => t.taskId === taskId && t.sourceImagePath === sourceImagePath);
  const taskDir = path.join(runtimeDir, "tasks", taskId);
  const identity = readJsonFile<{feishuRecordId?: string; sourceImagePath?: string}>(path.join(taskDir,"reuse-identity.json"));
  const reference = path.join(taskDir, "main-image-layout-reference.png");
  if (result?.runId !== runId || ((hasResult || result.runtimeDir) && result.runtimeDir !== runtimeDir) || result.feishuBatchFingerprint !== batchFingerprint ||
      result.businessRuleFingerprint !== businessRuleFingerprint || !task ||
      (task.feishuProductRecord && task.feishuProductRecord.recordId !== recordId) ||
      identity?.feishuRecordId !== recordId || identity.sourceImagePath !== sourceImagePath ||
      sha256File(fs.existsSync(reference) ? reference : sourceImagePath) !== product.sourceImageDigest) {
    throw new Error("paid image identity conflict: original runtime or reference cannot be verified");
  }
  for (let i = 0; i < plan.promptCount; i++) {
    const roundDir = path.join(taskDir, "main-image-" + String(i + 1).padStart(2,"0"));
    const prompts = readJsonFile<Record<string,string>>(path.join(roundDir, "slot-prompts.json"));
    for (const slot of slots.filter(s => Math.floor((s.slot - 1) / perRound) === i)) {
      const prompt = prompts?.[String((slot.slot - 1) % perRound + 1)];
      if (!prompt || sha256Text(prompt) !== slot.promptDigest) {
        throw new Error("paid image slot identity conflict in original runtime for slot " + slot.slot);
      }
    }
  }
  return {
    sourceJob, runtimeDir, resultFile, runId, batchFingerprint, businessRuleFingerprint,
    task: {...task, feishuProductRecord: {recordId, productCategory:record.productCategory}}
  };
}
