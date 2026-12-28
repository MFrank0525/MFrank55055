import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { archiveObsoleteRuntimeArtifacts } from "../dist/src/autolist/runtime-artifact-lifecycle.js";
import { LOCKED_FEISHU_CACHE_NAME, promoteFeishuListingCandidate, resolveLockedFeishuCache } from "../dist/src/autolist/locked-feishu-cache.js";
import { buildFeishuBatchFingerprint } from "../dist/src/autolist/feishu-batch-rules.js";
import { FEISHU_CACHE_SCHEMA_VERSION, FEISHU_FIELD_MAP_VERSION } from "../dist/src/feishu/cache-contract.js";
import { planListingTargets } from "../dist/src/autolist/listing-source-preflight.js";
import { assertNewListingTargetsAvailable } from "../dist/src/autolist/listing-duplicate-preflight.js";
import { getShopSpecs } from "../dist/src/autolist/product-category.js";
import { assertPaidMainImageIntegrity, savePaidMainImageIntegrity } from "../dist/src/autolist/paid-main-image-integrity.js";
import { initializePaidImageProductLedger, recordPaidImageCompleted, recordPaidImageSubmitted, reservePaidImageSlot } from "../dist/src/autolist/paid-image-submission-ledger.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "listing-safety-"));
try {
  const record = JSON.parse(fs.readFileSync("scripts/fixtures/representative-feishu-product.json", "utf8"));
  for (const field of ["whiteBackgroundImages", "qualificationImages", "detailExpansionImages"]) {
    record[field] = [{name: field + ".png", fileToken: field, raw: {}}];
  }
  const batchFingerprint = buildFeishuBatchFingerprint([record]);
  const exportRecord = (file, item) => fs.writeFileSync(file, JSON.stringify({
    schemaVersion: FEISHU_CACHE_SCHEMA_VERSION, fieldMapVersion: FEISHU_FIELD_MAP_VERSION,
    batchFingerprint, records: [item]
  }));
  const canonicalFile = path.join(dir, "feishu.json");
  exportRecord(canonicalFile, record);

  const runsDir = path.join(dir, "runs");
  const oldRun = path.join(runsDir, "old");
  const runtimeDir = path.join(runsDir, "new");
  fs.mkdirSync(oldRun, { recursive: true });
  fs.mkdirSync(runtimeDir);
  fs.writeFileSync(path.join(oldRun, "state.json"), JSON.stringify({ status: "failed", feishuBatchFingerprint: "old", businessRuleFingerprint: "old" }));
  fs.writeFileSync(path.join(runtimeDir, "state.json"), JSON.stringify({ feishuBatchFingerprint: batchFingerprint, businessRuleFingerprint: "current" }));
  const input = { runtimeDir, canonicalFile, resume: false };
  const locked = resolveLockedFeishuCache(input);
  assert.equal(path.basename(locked), LOCKED_FEISHU_CACHE_NAME);
  const changed = { ...record, productPriceText: "129,109,79,59" };
  exportRecord(canonicalFile, changed);
  assert.equal(resolveLockedFeishuCache({ ...input, resume: true }), locked);
  assert.equal(JSON.parse(fs.readFileSync(locked)).records[0].productPriceText, record.productPriceText);
  assert.throws(() => resolveLockedFeishuCache(input), /already owns/);
  assert.throws(() => resolveLockedFeishuCache({ ...input, runtimeDir: oldRun, resume: true }), /original locked/);
  assert.throws(() => planListingTargets({ ...record, titleKeywordText: "唯一关键词" }), /1\/20/);
  assert.throws(() => planListingTargets({ ...record, productPriceText: "129,99" }), /cardinality/);
  assert.equal(planListingTargets(record).length, 20);

  const ledgerRoot = path.join(dir, "ledger");
  const oldLedger = path.join(ledgerRoot, "old-paid");
  fs.mkdirSync(oldLedger, { recursive: true });
  const transition = {
    runsDir, archiveRoot: path.join(dir, "archive"), ledgerRoot,
    currentBatchFingerprint: batchFingerprint, currentBusinessRuleFingerprint: "current"
  };
  assert.throws(() => archiveObsoleteRuntimeArtifacts(transition), /旧付费账本/);
  assert.ok(fs.existsSync(oldRun));
  fs.renameSync(oldLedger, path.join(dir, "reconciled-fixture"));
  const publishAttempt = path.join(oldRun, "publish", "attempt");
  fs.mkdirSync(publishAttempt, { recursive: true });
  fs.writeFileSync(path.join(publishAttempt, "publish-submit-attempt.json"), '{"state":"attempted_or_unknown"}');
  assert.throws(() => archiveObsoleteRuntimeArtifacts(transition), /未核清的生图或发布记录/);
  fs.writeFileSync(path.join(publishAttempt, "publish-submit-attempt.json"), '{"state":"not_attempted"}');
  const [archive] = archiveObsoleteRuntimeArtifacts(transition);
  assert.ok(fs.existsSync(path.join(archive, "state.json")));
  assert.ok(fs.existsSync(locked));
  assert.equal(fs.existsSync(oldRun), false);

  const candidateFile = path.join(dir, "candidate.json");
  exportRecord(candidateFile, record);
  const guardedRoot = path.join(dir, "data", "auto-listing");
  const currentLedger = path.join(guardedRoot, "paid-image-submissions", `${batchFingerprint}-current`);
  fs.mkdirSync(currentLedger, { recursive: true });
  const promotion = { rootDir: dir, canonicalFile, candidateFile };
  promoteFeishuListingCandidate(promotion);
  assert.equal(JSON.parse(fs.readFileSync(canonicalFile)).records[0].productPriceText, changed.productPriceText);
  fs.renameSync(currentLedger, path.join(dir, "confirmed-current-ledger"));
  promoteFeishuListingCandidate(promotion);
  assert.equal(JSON.parse(fs.readFileSync(canonicalFile)).records[0].productPriceText, record.productPriceText);
  const archiveRoot = path.join(guardedRoot, "recovery-archives");
  const cacheArchive = fs.readdirSync(archiveRoot).find((name) => name.startsWith("feishu-cache-"));
  assert.equal(JSON.parse(fs.readFileSync(path.join(archiveRoot, cacheArchive, "products.json"))).records[0].productPriceText, changed.productPriceText);

  const identity = { taskDir: runtimeDir, taskId: "image-001", batchFingerprint, recordId: record.recordId, ledgerRoot };
  const { productDir } = initializePaidImageProductLedger({
    rootDir: ledgerRoot, batchFingerprint, recordId: record.recordId,
    expectedSlotCount: 20, providerIdentity: "fixture", sourceImageDigest: "fixture-source"
  });
  const productFolder = path.join(dir, "01shop", "fixture-product");
  fs.mkdirSync(productFolder, { recursive: true });
  const imageFile = path.join(productFolder, "image.png");
  const rawImageFile = path.join(runtimeDir, "raw.png");
  fs.copyFileSync("input/fixed-main-images/辅助图02.png", rawImageFile);
  fs.copyFileSync(rawImageFile, imageFile);
  reservePaidImageSlot({
    productDir, slot: 1, requestDigest: "request", promptDigest: "prompt",
    owner: { runId: "test", taskId: identity.taskId, pid: process.pid }
  });
  recordPaidImageSubmitted({ productDir, slot: 1, providerTaskId: "task_fixture" });
  recordPaidImageCompleted({ productDir, slot: 1, sourceFile: rawImageFile });
  const artifact = { generatedFiles: [{ promptIndex: 1, rawImageFile, imageFile, productFolder }] };
  savePaidMainImageIntegrity(identity, artifact);
  assert.doesNotThrow(() => assertPaidMainImageIntegrity(identity, artifact));
  fs.appendFileSync(imageFile, "tampered");
  assert.throws(() => assertPaidMainImageIntegrity(identity, artifact), /differs from the verified paid publish file/);

  const shopRootDir = path.join(dir, "shops");
  for (const shop of getShopSpecs()) fs.mkdirSync(path.join(shopRootDir, shop.shopCode + shop.watermarkText), { recursive: true });
  const queried = [];
  const duplicateCheck = {
    record, runtimeDir, runtimeRootDir: runsDir, shopRootDir, taskId: "image-001", assertNotPaused() {},
    verify: async ({title, shopFolder}) => {
      queried.push({title, shopFolder});
      return {found: queried.length === 2, countText: queried.length === 2 ? "共1条" : "共0条"};
    }
  };
  await assert.rejects(() => assertNewListingTargetsAvailable(duplicateCheck), /existing_listing_conflict/);
  assert.equal(queried.length, 2);
  assert.equal(queried[0].title, planListingTargets(record)[0].title);
  assert.match(path.basename(queried[1].shopFolder), /^02/);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log("Listing archive, source lock, paid preflight, duplicate and image integrity guards passed.");
