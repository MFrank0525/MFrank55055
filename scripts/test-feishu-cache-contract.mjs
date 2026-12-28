import assert from "node:assert/strict";
import {
  FEISHU_CACHE_SCHEMA_VERSION,
  FEISHU_FIELD_MAP_VERSION,
  validateFeishuProductPayload
} from "../dist/src/feishu/cache-contract.js";
import { buildFeishuBatchFingerprint } from "../dist/src/autolist/feishu-batch-rules.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sanitizeFeishuProductRecord } from "../dist/src/feishu/product-records.js";
import { loadFeishuProductRuntimeRecord } from "../dist/src/autolist/feishu-products.js";
import { assertResumeFeishuRecordId, recoverArtifactsFromWordFiles } from "../dist/src/autolist/resume.js";
import { writeSimpleWordDocument } from "../dist/src/autolist/docx-lite.js";

const completeRecord = {
  recordId: "rec-1",
  userCognitionName: "认知名",
  genericName: "通用名",
  brand: "品牌",
  spu: "SPU-1",
  sellingPointText: "突出放大的有设计感的艺术字：标题一，尺寸略小一些的有设计感的艺术字：副标题一，官方正品，卖点一，卖点二，卖点三，卖点四，卖点五，图示产品的使用步骤，突出产品使用部位。",
  mainImageSceneCandidateText: Array.from({ length: 20 }, (_, i) => `独立场景${i + 1}`).join("\n"),
  mainImageHeadlineCandidateText: "标题一\n标题二",
  mainImageSubtitleCandidateText: "副标题一\n副标题二",
  mainImageSellingPointCandidateText: "卖点一\n卖点二\n卖点三\n卖点四\n卖点五",
  titleKeywordText: "关键词A,关键词B",
  titleSuffixText: "固定后缀",
  productPriceText: "129,99,79,59",
  specTemplate: "久光小泽",
  shortTitle: "短标题",
  productCategory: "医疗器械",
  qualificationImages: [{ fileToken: "q", name: "q.png", raw: {} }],
  detailExpansionImages: [{ fileToken: "d", name: "d.png", raw: {} }],
  whiteBackgroundImages: [{ fileToken: "w", name: "w.png", raw: {} }],
  rawFields: {}
};
const sanitizedRecord = sanitizeFeishuProductRecord(completeRecord);
assert.equal(
  buildFeishuBatchFingerprint([sanitizedRecord]),
  buildFeishuBatchFingerprint([completeRecord]),
  "Redacting Feishu file tokens must preserve a stable non-secret attachment identity"
);
assert.notEqual(
  buildFeishuBatchFingerprint([completeRecord]),
  buildFeishuBatchFingerprint([{
    ...completeRecord,
    qualificationImages: [{ ...completeRecord.qualificationImages[0], fileToken: "q-changed" }]
  }]),
  "Changing an attachment token must change the batch fingerprint even when name and size stay unchanged"
);
assert.notEqual(
  buildFeishuBatchFingerprint([completeRecord]),
  buildFeishuBatchFingerprint([{
    ...completeRecord,
    detailExpansionImages: [{ ...completeRecord.detailExpansionImages[0], fileToken: "d-changed" }]
  }]),
  "Changing a 详情页展开图 attachment must invalidate resumable batch identity"
);
assert.notEqual(
  buildFeishuBatchFingerprint([{ ...completeRecord, productCategory: "保健食品", shelfLife: 24, storageCondition: "常温" }]),
  buildFeishuBatchFingerprint([{ ...completeRecord, productCategory: "保健食品", shelfLife: 36, storageCondition: "阴凉干燥处" }]),
  "Changing Feishu 保质期 or 储藏条件 must invalidate resumable batch identity"
);

assert.throws(() => validateFeishuProductPayload({ records: [completeRecord] }), /schemaVersion/);
assert.throws(
  () => validateFeishuProductPayload({
    schemaVersion: FEISHU_CACHE_SCHEMA_VERSION,
    fieldMapVersion: FEISHU_FIELD_MAP_VERSION,
    batchFingerprint: "batch-1",
    records: [{ ...completeRecord, titleSuffixText: "" }]
  }),
  /titleSuffixText/
);

const valid = validateFeishuProductPayload({
  schemaVersion: FEISHU_CACHE_SCHEMA_VERSION,
  fieldMapVersion: FEISHU_FIELD_MAP_VERSION,
  batchFingerprint: buildFeishuBatchFingerprint([completeRecord]),
  records: [completeRecord]
});
assert.equal(valid.records.length, 1);
assert.equal(valid.batchFingerprint, buildFeishuBatchFingerprint([completeRecord]));
assert.throws(
  () => validateFeishuProductPayload({
    schemaVersion: FEISHU_CACHE_SCHEMA_VERSION,
    fieldMapVersion: FEISHU_FIELD_MAP_VERSION,
    batchFingerprint: "stale-download-before-fingerprint",
    records: [completeRecord]
  }),
  /batchFingerprint mismatch/,
  "Cache validation must reject a fingerprint that was not computed from the exact persisted records"
);
assert.match(
  fs.readFileSync("src/cli/feishu-bitable.ts", "utf8"),
  /batchFingerprint: buildFeishuBatchFingerprint\(assetRecords\)/,
  "Feishu asset refresh must fingerprint the final persisted records after attachment download normalization"
);

const root = fs.mkdtempSync(path.join(os.tmpdir(), "listing-locked-cache-"));
try {
  const productDataFile = path.join(root, "products.json");
  const runtimeDir = path.join(root, "run");
  const taskId = "image-001";
  const first = path.join(root, "rec-1.png");
  const second = path.join(root, "rec-2.png");
  const row = (recordId, localFile) => ({
    ...completeRecord, recordId,
    whiteBackgroundImages: [{ ...completeRecord.whiteBackgroundImages[0], localFile, fileToken: recordId }]
  });
  const cache = records => {
    const batchFingerprint = buildFeishuBatchFingerprint(records);
    fs.writeFileSync(productDataFile, JSON.stringify({ ...valid, records, batchFingerprint }));
    return batchFingerprint;
  };
  const original = [row("rec-1", first), row("rec-2", second)];
  const lockedBatchFingerprint = cache(original);
  const base = { productDataFile, runtimeDir, taskId, sourceImagePath: first };
  const locked = { ...base, lockedBatchFingerprint, expectedRecordId: "rec-1" };
  const load = changes => loadFeishuProductRuntimeRecord({ ...locked, ...changes });

  // A self-consistent cache for another batch can retain the very same source path.
  cache([original[0], { ...original[1], spu: "SPU-changed" }]);
  assert.throws(() => load(), /locked.*batch.*fingerprint/i);
  assert.equal(fs.existsSync(runtimeDir), false);
  const wordFile = path.join(runtimeDir, "tasks", taskId, "poster-word-files", "主图提示词01.docx");
  fs.mkdirSync(path.dirname(wordFile), { recursive: true });
  writeSimpleWordDocument(wordFile, ["卖点", "场景"]);
  const recover = () => recoverArtifactsFromWordFiles({ ...locked, feishuProductDataFile: productDataFile });
  assert.throws(recover, /locked.*batch.*fingerprint/i);

  // Attachment paths are intentionally absent from the fingerprint.
  assert.equal(cache([row("rec-1", second), row("rec-2", first)]), lockedBatchFingerprint);
  assert.throws(() => load(), /record ID mismatch/i);
  assert.throws(recover, /record ID mismatch/i);
  assert.equal(cache([original[0], row("rec-2", path.join(root, "dir", "..", "rec-1.png"))]), lockedBatchFingerprint);
  assert.throws(() => load(), /share one local white background/);
  const duplicatePath = cache([{ ...original[0], whiteBackgroundImages: [...original[0].whiteBackgroundImages, ...original[0].whiteBackgroundImages] }]);
  assert.throws(() => load({ lockedBatchFingerprint: duplicatePath }), /white background/i);
  const duplicateId = cache([original[0], row("rec-1", second)]);
  assert.throws(() => load({ lockedBatchFingerprint: duplicateId }), /unique product record ID/i);
  cache(original);
  const unrelated = path.join(root, "other", "rec-1.png");
  assert.throws(() => load({ sourceImagePath: unrelated }), /white background/i);
  const single = cache([original[0]]);
  assert.throws(() => load({ sourceImagePath: second, lockedBatchFingerprint: single }), /white background/i);
  assert.equal(fs.existsSync(path.join(runtimeDir, "tasks", taskId, "feishu-selling-points")), false);
  assert.equal(loadFeishuProductRuntimeRecord({ ...base, sourceImagePath: second }).record.recordId, "rec-1");
  assert.equal(cache(original.map(sanitizeFeishuProductRecord)), lockedBatchFingerprint);
  assert.equal(load().record.recordId, "rec-1");
  const stateFile = path.join(runtimeDir, "state.json");
  const resultFile = path.join(runtimeDir, "result.json");
  const checkpoint = (recordId, id = taskId) => JSON.stringify({
    tasks: [{ taskId: id, sourceImagePath: first, feishuProductRecord: { recordId } }]
  });
  const verifyResume = () => assertResumeFeishuRecordId({ stateFile, resultFile, taskId, sourceImagePath: first, expectedRecordId: "rec-1" });
  fs.writeFileSync(stateFile, checkpoint("rec-1"));
  fs.writeFileSync(resultFile, checkpoint("rec-2"));
  assert.throws(verifyResume, /record ID mismatch/i);
  fs.writeFileSync(resultFile, checkpoint("rec-1"));
  assert.doesNotThrow(verifyResume);
  fs.writeFileSync(stateFile, checkpoint("rec-2"));
  assert.throws(verifyResume, /record ID mismatch/i);
  fs.writeFileSync(stateFile, checkpoint("rec-2", "image-002"));
  assert.throws(verifyResume, /record ID mismatch/i);
  const correction = {
    version: 1, lockedBatchFingerprint, liveCandidateFingerprint: "candidate",
    recordId: "rec-1", field: "specTemplate", previousValue: completeRecord.specTemplate,
    currentValue: "修正模板", verifiedOnlyChangedScalarField: true, publishSubmitAttemptState: "not_attempted",
    canonicalTargetKey: "target"
  };
  assert.equal(load({ sourceCorrection: correction }).record.specTemplate, correction.currentValue);
  assert.equal(load().record.specTemplate, completeRecord.specTemplate);
  assert.throws(() => load({ sourceCorrection: { ...correction, recordId: "rec-2" } }), /locked source record/i);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log("feishu cache contract passed");
