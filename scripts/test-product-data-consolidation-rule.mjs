import assert from "node:assert/strict";
import {
  buildProductDataConsolidationPlan,
  CONSOLIDATION_SOURCE_RECORD_FIELD,
  resolveRefreshedStandardProductStatus,
  selectStandardProductStatusRefreshTargets
} from "../dist/src/autolist/product-data-consolidation-rules.js";
import fs from "node:fs";

const text = (value) => [{ text: value, type: "text" }];
const listing = (recordId, name, status, spu = `SPU-${recordId}`) => ({
  recordId,
  fields: {
    用户认知名: text(name),
    产品类目: text("医疗器械"),
    SPU: text(spu),
    标品上线状态: text(status)
  },
  raw: {}
});
const source = (recordId, listingRecordId, name, status, spu) => ({
  recordId,
  fields: {
    用户认知名: text(name),
    产品类目: text("医疗器械"),
    SPU: text(spu),
    标品上线状态: text(status),
    ...(listingRecordId ? { [CONSOLIDATION_SOURCE_RECORD_FIELD]: listingRecordId } : {})
  },
  raw: {}
});

const records = [
  listing("online-new", "新品", "已上线"),
  listing("offline-new", "未上线新品", "未上线"),
  listing("deposited-now-offline", "历史产品", "审核不通过"),
  { recordId: "empty", fields: {}, raw: {} }
];
const plan = buildProductDataConsolidationPlan({
  listingRecords: records,
  sourceRecords: [source("source-existing", "deposited-now-offline", "历史产品", "已上线", "SPU-deposited-now-offline")]
});
assert.equal(plan.nonEmptyListingCount, 3);
assert.equal(plan.onlineListingCount, 1);
assert.equal(plan.ignoredEmptyListingCount, 1);
assert.deepEqual(plan.targets.map((target) => [target.listingRecord.recordId, target.operation]), [
  ["online-new", "create"],
  ["deposited-now-offline", "update"]
]);

const legacy = buildProductDataConsolidationPlan({
  listingRecords: [listing("legacy-listing", "历史唯一产品", "已上线", "LEGACY-SPU")],
  sourceRecords: [source("legacy-source", "", "历史唯一产品", "已上线", "LEGACY-SPU")]
});
assert.deepEqual(legacy.legacyBackfills, [{ sourceRecordId: "legacy-source", listingRecordId: "legacy-listing" }]);
assert.equal(legacy.targets[0].operation, "update");

const variants = buildProductDataConsolidationPlan({
  listingRecords: [
    listing("variant-a", "同名变体", "已上线", "SAME-SPU"),
    listing("variant-b", "同名变体", "已上线", "SAME-SPU")
  ],
  sourceRecords: []
});
assert.deepEqual(variants.targets.map((target) => target.listingRecord.recordId), ["variant-a", "variant-b"]);
assert.ok(variants.targets.every((target) => target.operation === "create"));

assert.throws(() => buildProductDataConsolidationPlan({
  listingRecords: [
    listing("duplicate-a", "同名变体", "已上线", "SAME-SPU"),
    listing("duplicate-b", "同名变体", "已上线", "SAME-SPU")
  ],
  sourceRecords: [source("legacy-ambiguous", "", "同名变体", "已上线", "SAME-SPU")]
}), /ambiguous across 2 selection records/);
assert.throws(() => buildProductDataConsolidationPlan({
  listingRecords: [listing("bad-status", "坏状态", "处理中")],
  sourceRecords: []
}), /unsupported 标品上线状态/);

assert.deepEqual(
  selectStandardProductStatusRefreshTargets(records).map((record) => record.recordId),
  ["offline-new", "deposited-now-offline"],
  "every non-online selection record must be rechecked before consolidation"
);
assert.equal(resolveRefreshedStandardProductStatus([]), "未上线");
assert.equal(resolveRefreshedStandardProductStatus([
  { exactBrand: true, exactSpu: true, rowText: "延草纲目 鄂械注准20252145804 审核中", publishActionable: false }
]), "未上线");
assert.equal(resolveRefreshedStandardProductStatus([
  { exactBrand: true, exactSpu: true, rowText: "延草纲目 鄂械注准20252145804 审核不通过", publishActionable: false }
]), "审核不通过");
assert.equal(resolveRefreshedStandardProductStatus([
  { exactBrand: true, exactSpu: true, rowText: "延草纲目 鄂械注准20252145804 发布商品", publishActionable: true }
]), "已上线");
assert.throws(() => resolveRefreshedStandardProductStatus([
  { exactBrand: true, exactSpu: true, rowText: "延草纲目 鄂械注准20252145804 状态未知", publishActionable: false }
]), /无法判定标品状态/);

const consolidationCli = fs.readFileSync("src/cli/consolidate-product-data.ts", "utf8");
const refreshIndex = consolidationCli.indexOf("refreshNonOnlineStandardProductStatuses");
const rereadIndex = consolidationCli.indexOf("refreshedListingRecords");
const planIndex = consolidationCli.indexOf("buildProductDataConsolidationPlan", rereadIndex);
assert.ok(refreshIndex >= 0, "consolidation must refresh non-online status through Doudian first");
assert.ok(rereadIndex > refreshIndex, "consolidation must re-read Feishu after status refresh");
assert.ok(planIndex > rereadIndex, "consolidation plan must be built only from re-read Feishu records");

const platformQueryAction = fs.readFileSync("src/business/publish-from-spu/platform-spu-query-action.ts", "utf8");
const inspectionStart = platformQueryAction.indexOf("export async function inspectPlatformSpuStatus");
const inspectionEnd = platformQueryAction.indexOf("export async function clickPlatformSpuQueryButton", inspectionStart);
const inspectionSource = platformQueryAction.slice(inspectionStart, inspectionEnd);
assert.match(inspectionSource, /ensurePlatformSpuTabActive/, "status inspection must query under 平台标品");
assert.doesNotMatch(
  inspectionSource,
  /clickNextPlatformSpuResultPageByDom/,
  "status inspection must decide from the first result page and never paginate"
);

console.log("product data consolidation rules passed");
