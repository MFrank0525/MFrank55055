import assert from "node:assert/strict";
import fs from "node:fs";
import {
  buildCategoryProductConsolidationPlan,
  buildLinkModificationPlan,
  mergeCoreProductFieldsAdditively,
  resolveRefreshedStandardProductStatus,
  selectStandardProductStatusRefreshTargets
} from "../dist/src/autolist/product-data-consolidation-rules.js";

const text = (value) => [{ text: value, type: "text" }];
const listing = (recordId, name, status, spu, shortTitle, keywords = "关键词A") => ({ recordId, fields: { 用户认知名: text(name), 产品类目: text("医疗器械"), SPU: text(spu), 标品上线状态: text(status), 导购短标题: text(shortTitle), 标题关键词: text(keywords) }, raw: {} });
const source = (recordId, name, spu, fields = {}) => ({ recordId, fields: { 用户认知名: text(name), SPU: text(spu), ...fields }, raw: {} });

const records = [listing("online-existing", "产品A", "已上线", "SPU-A", "短标题A", "新词，旧词"), listing("online-new", "产品B", "已上线", "SPU-B", "短标题AB", "另一个词"), listing("offline", "产品C", "未上线", "SPU-C", "短标题C")];
const recordsByTableName = new Map([["医疗器械类目产品表", [source("existing", "产品A", "SPU-A", { 标题关键词: text("旧词"), 主图主标题: text("原标题") })]], ["非处方药类目产品表", []], ["蓝帽保健食品产品表", []]]);
const categoryPlan = buildCategoryProductConsolidationPlan({ listingRecords: records, recordsByTableName });
assert.equal(categoryPlan.onlineListingCount, 2);
assert.deepEqual(categoryPlan.targets.map((target) => [target.listingRecord.recordId, target.operation]), [["online-existing", "update"], ["online-new", "create"]]);
const groupedCategory = buildCategoryProductConsolidationPlan({ listingRecords: [records[1], { ...records[1], recordId: "same-product-second" }], recordsByTableName });
assert.equal(groupedCategory.targets.length, 1, "same exact category product identity must consolidate into one source row");
assert.equal(groupedCategory.targets[0].listingRecords.length, 2);
assert.throws(
  () => buildCategoryProductConsolidationPlan({
    listingRecords: [records[0]],
    recordsByTableName: new Map([
      ["医疗器械类目产品表", [source("duplicate-a", "产品A", "SPU-A"), source("duplicate-b", "产品A", "SPU-A")]],
      ["非处方药类目产品表", []],
      ["蓝帽保健食品产品表", []]
    ])
  }),
  /duplicate exact 用户认知名 \+ SPU rows/,
  "ambiguous category rows must fail closed instead of deleting possibly unique data"
);

const merged = mergeCoreProductFieldsAdditively(
  { 白底图: [{ file_token: "old" }], 主图主标题: text("原标题"), 主图副标题: text("原副标题"), 主图卖点: text("原卖点"), 标题关键词: text("旧词") },
  { 白底图: [{ file_token: "old" }, { file_token: "new" }], 主图主标题: text("新标题"), 主图副标题: text("原副标题"), 主图卖点: text("新卖点"), 标题关键词: text("新词，旧词"), 用户认知名: text("不得覆盖") }
);
assert.deepEqual(merged.白底图, [{ file_token: "old" }, { file_token: "new" }]);
assert.equal(merged.主图主标题, "原标题\n新标题");
assert.equal(merged.标题关键词, "旧词，新词");
assert.equal("用户认知名" in merged, false);

const links = [{ recordId: "link-a", fields: { 导购短标题: text("短标题A"), 标题关键词: text("旧词") }, raw: {} }];
const linkPlan = buildLinkModificationPlan({ listingRecords: records, linkRecords: links });
assert.deepEqual(linkPlan.targets.map((target) => [target.listingRecord.recordId, target.operation]), [["online-existing", "update"], ["online-new", "create"]], "similar but non-identical short titles must create a new row");
const grouped = buildLinkModificationPlan({ listingRecords: [records[0], { ...records[0], recordId: "same-title-second", fields: { ...records[0].fields, SPU: text("SPU-D") } }], linkRecords: links });
assert.equal(grouped.targets.length, 1, "multiple online products with the same exact short title must union into one link row");
assert.equal(grouped.targets[0].listingRecords.length, 2);
assert.throws(() => buildLinkModificationPlan({ listingRecords: [records[0]], linkRecords: [...links, { ...links[0], recordId: "duplicate" }] }), /duplicate exact 导购短标题/);

assert.deepEqual(selectStandardProductStatusRefreshTargets(records).map((record) => record.recordId), ["offline"]);
assert.equal(resolveRefreshedStandardProductStatus([]), "未上线");
assert.equal(resolveRefreshedStandardProductStatus([{ exactBrand: true, exactSpu: true, rowText: "审核不通过", publishActionable: false }]), "审核不通过");
assert.equal(resolveRefreshedStandardProductStatus([{ exactBrand: true, exactSpu: true, rowText: "发布商品", publishActionable: true }]), "已上线");

const cli = fs.readFileSync("src/cli/consolidate-product-data.ts", "utf8");
const refreshIndex = cli.indexOf("refreshNonOnlineStandardProductStatuses");
const rereadIndex = cli.indexOf("refreshedListingRecords", cli.indexOf("async function main"));
const categoryIndex = cli.indexOf("buildCategoryProductConsolidationPlan", rereadIndex);
const linkIndex = cli.indexOf("buildLinkModificationPlan", categoryIndex);
assert.ok(refreshIndex >= 0 && rereadIndex > refreshIndex && categoryIndex > rereadIndex && linkIndex > categoryIndex);
assert.doesNotMatch(cli, /PRODUCT_SOURCE_TABLE_NAME/);
assert.match(cli, /listingSnapshotSha256/);
assert.doesNotMatch(cli, /duplicateSourceRecords/);

const platform = fs.readFileSync("src/business/publish-from-spu/platform-spu-query-action.ts", "utf8");
const start = platform.indexOf("export async function inspectPlatformSpuStatus");
const end = platform.indexOf("export async function clickPlatformSpuQueryButton", start);
const inspection = platform.slice(start, end);
assert.match(inspection, /ensurePlatformSpuTabActive/);
assert.doesNotMatch(inspection, /clickNextPlatformSpuResultPageByDom/);
console.log("product data consolidation rules passed");
