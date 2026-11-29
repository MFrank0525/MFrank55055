import assert from "node:assert/strict";
import {
  auditLinkModificationTableSchema,
  auditManagedProductTableSchemas,
  CATEGORY_PRODUCT_TABLE_NAMES,
  LINK_MODIFICATION_TABLE_NAME,
  LISTING_INTAKE_TABLE_NAME,
  resolveManagedProductTables
} from "../dist/src/autolist/feishu-table-schema-rules.js";

const tables = [LISTING_INTAKE_TABLE_NAME, ...CATEGORY_PRODUCT_TABLE_NAMES, LINK_MODIFICATION_TABLE_NAME].map((tableName, index) => ({ tableId: `t${index}`, tableName, raw: {} }));
const field = (fieldName) => ({ fieldId: fieldName, fieldName, type: 1, raw: {} });
const valid = ["用户认知名", "主图主标题", "主图副标题", "主图卖点"].map(field);
const fieldsByTableId = new Map(tables.slice(0, 4).map((table) => [table.tableId, valid]));
assert.equal(auditManagedProductTableSchemas({ tables, fieldsByTableId, requiredFieldNames: valid.map((item) => item.fieldName) }).ok, true);
assert.throws(() => resolveManagedProductTables(tables.filter((table) => table.tableName !== "非处方药类目产品表")), /must resolve exactly once/);

const obsoleteFields = new Map(fieldsByTableId);
obsoleteFields.set("t1", [...valid, field("主图指令")]);
const obsoleteAudit = auditManagedProductTableSchemas({ tables, fieldsByTableId: obsoleteFields, requiredFieldNames: valid.map((item) => item.fieldName) });
assert.equal(obsoleteAudit.ok, false);
assert.match(obsoleteAudit.errors.join("\n"), /医疗器械类目产品表 contains obsolete fields: 主图指令/);

const linkValid = new Map([["t4", [field("导购短标题"), field("标题关键词")]]]);
assert.equal(auditLinkModificationTableSchema({ tables, fieldsByTableId: linkValid }).ok, true);
const linkInvalid = new Map([["t4", [field("导购短标题"), field("标题关键词"), field("用户认知名")]]]);
assert.match(auditLinkModificationTableSchema({ tables, fieldsByTableId: linkInvalid }).errors.join("\n"), /unexpected fields: 用户认知名/);
console.log("Feishu managed table schema rule passed");
