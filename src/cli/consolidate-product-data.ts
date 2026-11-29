import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  buildCategoryProductConsolidationPlan,
  buildLinkModificationPlan,
  CORE_PRODUCT_FIELD_NAMES,
  extractFeishuCellText,
  mergeCoreProductFieldsAdditively,
  mergeTitleKeywords,
  ONLINE_STANDARD_PRODUCT_STATUS,
  resolveRefreshedStandardProductStatus,
  selectStandardProductStatusRefreshTargets,
  STANDARD_PRODUCT_STATUS_FIELD,
  type StandardProductStatus
} from "../autolist/product-data-consolidation-rules.js";
import {
  CATEGORY_PRODUCT_TABLE_NAMES,
  LINK_MODIFICATION_FIELD_NAMES,
  LISTING_INTAKE_TABLE_NAME,
  OBSOLETE_MAIN_IMAGE_FIELD_NAMES,
  resolveLinkModificationTable,
  resolveManagedProductTables
} from "../autolist/feishu-table-schema-rules.js";
import { assertFeishuAuthConfigReady, getTenantAccessToken } from "../feishu/auth.js";
import {
  createBitableRecord,
  deleteBitableField,
  deleteBitableRecord,
  listBitableFields,
  listBitableRecords,
  listBitableTables,
  resolveWikiNode,
  updateBitableRecord,
  type FeishuBitableRecord
} from "../feishu/client.js";
import { assertFeishuBitableConfigReady, loadFeishuBitableConfig } from "../feishu/config.js";
import { loadLocalFeishuAuthEnv } from "../feishu/local-auth.js";
import type { FeishuBitableConfig, FeishuBitableField, FeishuBitableTable } from "../feishu/types.js";
import { atomicWriteJson } from "../utils/atomic-file.js";
import { inspectPlatformSpuStatus } from "../business/publish-from-spu/platform-spu-query-action.js";

const DEFAULT_CONFIG_FILE = "input/feishu-bitable.config.json";
const DEFAULT_EVIDENCE_FILE = "data/auto-listing/consolidation/latest.json";
const DEFAULT_LOCK_FILE = "data/auto-listing/consolidation/active.lock.json";
const DEFAULT_STATUS_CHECKPOINT_FILE = "data/auto-listing/consolidation/status-checkpoint.json";
const WRONG_SOURCE_TABLE_NAME = "产品信息表";
const WRONG_SOURCE_FIELD_NAME = "沉淀来源记录ID";
const PRESERVED_LEGACY_PRODUCT_INFO_RECORD_IDS = new Set(["reczz28d8LGevr7U", "reczz28d8M0M0QXJ"]);
const STATUS_CHECKPOINT_VERSION = 1;
const STATUS_CHECKPOINT_FIELDS = [
  "用户认知名",
  "产品类目",
  "品牌",
  "SPU",
  STANDARD_PRODUCT_STATUS_FIELD,
  "导购短标题",
  ...CORE_PRODUCT_FIELD_NAMES
] as const;

function getArg(argv: string[], name: string, fallback: string): string {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 ? argv[index + 1] || fallback : fallback;
}

function acquireLock(lockFile: string): () => void {
  const resolved = path.resolve(lockFile);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  if (fs.existsSync(resolved)) {
    try {
      const existing = JSON.parse(fs.readFileSync(resolved, "utf8")) as { pid?: number };
      if (existing.pid) process.kill(existing.pid, 0);
      throw new Error(`Product data consolidation is already active: pid=${existing.pid || "unknown"}.`);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Product data consolidation is already active")) throw error;
      fs.unlinkSync(resolved);
    }
  }
  const fd = fs.openSync(resolved, "wx");
  fs.writeFileSync(fd, `${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }, null, 2)}\n`, "utf8");
  fs.closeSync(fd);
  return () => { if (fs.existsSync(resolved)) fs.unlinkSync(resolved); };
}

function exactTable(tables: FeishuBitableTable[], name: string): FeishuBitableTable {
  const matches = tables.filter((table) => table.tableName === name);
  if (matches.length !== 1) throw new Error(`Feishu table ${name} must resolve exactly once; found ${matches.length}.`);
  return matches[0];
}

function fieldMap(fields: FeishuBitableField[]): Map<string, FeishuBitableField> {
  return new Map(fields.map((field) => [field.fieldName, field]));
}

function attachments(value: unknown): Array<{ file_token: string }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const token = item && typeof item === "object" ? String((item as Record<string, unknown>).file_token || "").trim() : "";
    return token ? [{ file_token: token }] : [];
  });
}

function writableValue(value: unknown, type: number | undefined, fieldName: string): unknown {
  if (type === 1) return extractFeishuCellText(value);
  if (type === 17) return attachments(value);
  throw new Error(`Unsupported Feishu field type for consolidation: ${fieldName} type=${type ?? "unknown"}.`);
}

function newCategoryFields(listing: FeishuBitableRecord, listingFields: Map<string, FeishuBitableField>, targetFields: Map<string, FeishuBitableField>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [name, target] of targetFields) {
    if ((OBSOLETE_MAIN_IMAGE_FIELD_NAMES as readonly string[]).includes(name)) continue;
    const source = listingFields.get(name);
    if (!source || source.type !== target.type) continue;
    if (source.type !== 1 && source.type !== 17) continue;
    result[name] = writableValue(listing.fields[name], target.type, name);
  }
  return result;
}

function existingCategoryFields(listing: FeishuBitableRecord, existing: FeishuBitableRecord): Record<string, unknown> {
  return mergeCoreProductFieldsAdditively(existing.fields, listing.fields);
}

function changed(existing: FeishuBitableRecord | undefined, desired: Record<string, unknown>, fields: Map<string, FeishuBitableField>): boolean {
  if (!existing) return true;
  return Object.entries(desired).some(([name, value]) => JSON.stringify(writableValue(existing.fields[name], fields.get(name)?.type, name)) !== JSON.stringify(value));
}

function listingSnapshotSha256(records: FeishuBitableRecord[]): string {
  const snapshot = records
    .map((record) => ({
      recordId: record.recordId,
      fields: Object.fromEntries(STATUS_CHECKPOINT_FIELDS.map((name) => [
        name,
        name === "白底图" ? attachments(record.fields[name]).map((item) => item.file_token) : extractFeishuCellText(record.fields[name])
      ]))
    }))
    .sort((left, right) => left.recordId.localeCompare(right.recordId));
  return crypto.createHash("sha256").update(JSON.stringify(snapshot)).digest("hex");
}

async function refreshNonOnlineStandardProductStatuses(input: {
  apply: boolean; appToken: string; listingTableId: string; listingRecords: FeishuBitableRecord[]; token: string;
}): Promise<{ projectedRecords: FeishuBitableRecord[]; checkedCount: number; changedCount: number; promotedOnlineCount: number; observations: Array<{ recordId: string; brand: string; spu: string; previousStatus: string; refreshedStatus: StandardProductStatus; evidenceScreenshot: string }> }> {
  const targets = selectStandardProductStatusRefreshTargets(input.listingRecords);
  const grouped = new Map<string, { brand: string; spu: string; records: FeishuBitableRecord[] }>();
  for (const record of targets) {
    const brand = extractFeishuCellText(record.fields["品牌"]);
    const spu = extractFeishuCellText(record.fields["SPU"]);
    if (!brand || !spu) throw new Error(`标品状态复检缺少品牌或 SPU：recordId=${record.recordId}。`);
    const key = `${brand}\u001f${spu}`;
    const group = grouped.get(key) || { brand, spu, records: [] };
    group.records.push(record);
    grouped.set(key, group);
  }
  const observations: Array<{ recordId: string; brand: string; spu: string; previousStatus: string; refreshedStatus: StandardProductStatus; evidenceScreenshot: string }> = [];
  for (const group of grouped.values()) {
    const identity = crypto.createHash("sha256").update(`${group.brand}\u001f${group.spu}`).digest("hex").slice(0, 16);
    const inspection = await inspectPlatformSpuStatus(path.resolve("data/auto-listing/consolidation/status-inspection", identity), { brand: group.brand, spu: group.spu, specificationMatch: "ignore" });
    const refreshedStatus = resolveRefreshedStandardProductStatus(inspection.rows);
    for (const record of group.records) observations.push({ recordId: record.recordId, brand: group.brand, spu: group.spu, previousStatus: extractFeishuCellText(record.fields[STANDARD_PRODUCT_STATUS_FIELD]), refreshedStatus, evidenceScreenshot: inspection.screenshotFile });
  }
  const changedRows = observations.filter((item) => item.previousStatus !== item.refreshedStatus);
  if (input.apply) for (const item of changedRows) await updateBitableRecord({ appToken: input.appToken, tableId: input.listingTableId, recordId: item.recordId, token: input.token, fields: { [STANDARD_PRODUCT_STATUS_FIELD]: item.refreshedStatus } });
  const statuses = new Map(observations.map((item) => [item.recordId, item.refreshedStatus]));
  const projectedRecords = input.listingRecords.map((record) => statuses.has(record.recordId) ? { ...record, fields: { ...record.fields, [STANDARD_PRODUCT_STATUS_FIELD]: statuses.get(record.recordId)! } } : record);
  return { projectedRecords, checkedCount: observations.length, changedCount: changedRows.length, promotedOnlineCount: changedRows.filter((item) => item.refreshedStatus === ONLINE_STANDARD_PRODUCT_STATUS).length, observations };
}

async function cleanupSchemas(input: { apply: boolean; appToken: string; token: string; categoryTables: FeishuBitableTable[]; linkTable: FeishuBitableTable; fieldsByTableId: Map<string, FeishuBitableField[]> }): Promise<{ obsoleteCategoryFields: number; unexpectedLinkFields: number }> {
  const obsolete: Array<{ table: FeishuBitableTable; field: FeishuBitableField }> = [];
  for (const table of input.categoryTables) for (const field of input.fieldsByTableId.get(table.tableId) || []) if ((OBSOLETE_MAIN_IMAGE_FIELD_NAMES as readonly string[]).includes(field.fieldName)) obsolete.push({ table, field });
  const allowed = new Set<string>(LINK_MODIFICATION_FIELD_NAMES);
  const unexpected = (input.fieldsByTableId.get(input.linkTable.tableId) || []).filter((field) => !allowed.has(field.fieldName));
  if (input.apply) {
    for (const item of obsolete) await deleteBitableField(input.appToken, item.table.tableId, item.field.fieldId, input.token);
    for (const field of unexpected) await deleteBitableField(input.appToken, input.linkTable.tableId, field.fieldId, input.token);
  }
  return { obsoleteCategoryFields: obsolete.length, unexpectedLinkFields: unexpected.length };
}

async function cleanupWrongProductInfoResidue(input: { appToken: string; token: string; tables: FeishuBitableTable[]; config: FeishuBitableConfig }): Promise<{ deletedRecords: number; deletedIdentityField: boolean }> {
  const table = exactTable(input.tables, WRONG_SOURCE_TABLE_NAME);
  const [records, fields] = await Promise.all([
    listBitableRecords(input.appToken, table.tableId, input.token),
    listBitableFields({ ...input.config, appToken: input.appToken, tableId: table.tableId, viewId: undefined }, input.token)
  ]);
  const wrongRows = records.filter((record) => extractFeishuCellText(record.fields[WRONG_SOURCE_FIELD_NAME]) && !PRESERVED_LEGACY_PRODUCT_INFO_RECORD_IDS.has(record.recordId));
  const backup = path.resolve(`data/auto-listing/consolidation/wrong-product-info-backup-${Date.now()}.json`);
  atomicWriteJson(backup, { tableName: WRONG_SOURCE_TABLE_NAME, records });
  for (const record of wrongRows) await deleteBitableRecord({ appToken: input.appToken, tableId: table.tableId, recordId: record.recordId, token: input.token });
  const identityField = fields.find((field) => field.fieldName === WRONG_SOURCE_FIELD_NAME);
  if (identityField) await deleteBitableField(input.appToken, table.tableId, identityField.fieldId, input.token);
  const readback = await listBitableRecords(input.appToken, table.tableId, input.token);
  if (readback.some((record) => wrongRows.some((wrong) => wrong.recordId === record.recordId))) throw new Error("Wrong 产品信息表 residue cleanup did not verify.");
  return { deletedRecords: wrongRows.length, deletedIdentityField: Boolean(identityField) };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const apply = argv.includes("--apply");
  const dryRun = argv.includes("--dry-run");
  const resumeAfterStatusCheck = argv.includes("--resume-after-status-check");
  if (apply === dryRun) throw new Error("Use exactly one of --apply or --dry-run.");
  const configFile = getArg(argv, "config", DEFAULT_CONFIG_FILE);
  const releaseLock = acquireLock(getArg(argv, "lock", DEFAULT_LOCK_FILE));
  try {
    loadLocalFeishuAuthEnv(configFile);
    const config = loadFeishuBitableConfig(configFile);
    assertFeishuAuthConfigReady();
    const token = await getTenantAccessToken();
    if (!config.appToken && config.wikiNodeToken) config.appToken = (await resolveWikiNode(config.wikiNodeToken, token)).objToken;
    assertFeishuBitableConfigReady(config);
    const tables = await listBitableTables(config.appToken, token);
    const managed = resolveManagedProductTables(tables);
    const listingTable = exactTable(managed, LISTING_INTAKE_TABLE_NAME);
    const categoryTables = CATEGORY_PRODUCT_TABLE_NAMES.map((name) => exactTable(managed, name));
    const linkTable = resolveLinkModificationTable(tables);
    const allTables = [listingTable, ...categoryTables, linkTable];
    const fieldsByTableId = new Map<string, FeishuBitableField[]>();
    const recordsByTableId = new Map<string, FeishuBitableRecord[]>();
    for (const table of allTables) {
      fieldsByTableId.set(table.tableId, await listBitableFields({ ...config, tableId: table.tableId, viewId: undefined }, token));
      recordsByTableId.set(table.tableId, await listBitableRecords(config.appToken, table.tableId, token));
    }
    const listingRecords = recordsByTableId.get(listingTable.tableId)!;
    const statusCheckpointFile = path.resolve(getArg(argv, "status-checkpoint", DEFAULT_STATUS_CHECKPOINT_FILE));
    let statusRefresh: Awaited<ReturnType<typeof refreshNonOnlineStandardProductStatuses>>;
    if (resumeAfterStatusCheck) {
      if (!fs.existsSync(statusCheckpointFile)) throw new Error(`Status checkpoint is required for resume: ${statusCheckpointFile}.`);
      const checkpoint = JSON.parse(fs.readFileSync(statusCheckpointFile, "utf8")) as {
        version?: number;
        appTokenSha256?: string;
        listingTableId?: string;
        listingSnapshotSha256?: string;
        checkedCount?: number;
        changedCount?: number;
        promotedOnlineCount?: number;
      };
      const expectedAppTokenHash = crypto.createHash("sha256").update(config.appToken).digest("hex");
      if (
        checkpoint.version !== STATUS_CHECKPOINT_VERSION ||
        checkpoint.appTokenSha256 !== expectedAppTokenHash ||
        checkpoint.listingTableId !== listingTable.tableId ||
        checkpoint.listingSnapshotSha256 !== listingSnapshotSha256(listingRecords)
      ) {
        throw new Error("Selection snapshot no longer matches the completed status check. Start a new consolidation instead of resuming.");
      }
      statusRefresh = { projectedRecords: listingRecords, checkedCount: checkpoint.checkedCount || 0, changedCount: checkpoint.changedCount || 0, promotedOnlineCount: checkpoint.promotedOnlineCount || 0, observations: [] };
    } else {
      statusRefresh = await refreshNonOnlineStandardProductStatuses({ apply, appToken: config.appToken, listingTableId: listingTable.tableId, listingRecords, token });
      if (apply) atomicWriteJson(statusCheckpointFile, {
        version: STATUS_CHECKPOINT_VERSION,
        completedAt: new Date().toISOString(),
        appTokenSha256: crypto.createHash("sha256").update(config.appToken).digest("hex"),
        listingTableId: listingTable.tableId,
        listingSnapshotSha256: listingSnapshotSha256(statusRefresh.projectedRecords),
        checkedCount: statusRefresh.checkedCount,
        changedCount: statusRefresh.changedCount,
        promotedOnlineCount: statusRefresh.promotedOnlineCount
      });
    }
    const refreshedListingRecords = apply ? await listBitableRecords(config.appToken, listingTable.tableId, token) : statusRefresh.projectedRecords;
    for (const item of statusRefresh.observations) {
      const record = refreshedListingRecords.find((candidate) => candidate.recordId === item.recordId);
      if (!record || extractFeishuCellText(record.fields[STANDARD_PRODUCT_STATUS_FIELD]) !== item.refreshedStatus) throw new Error(`标品状态回写后读回不一致：recordId=${item.recordId}。`);
    }
    const schemaCleanup = await cleanupSchemas({ apply, appToken: config.appToken, token, categoryTables, linkTable, fieldsByTableId });
    if (apply) for (const table of [...categoryTables, linkTable]) fieldsByTableId.set(table.tableId, await listBitableFields({ ...config, tableId: table.tableId, viewId: undefined }, token));
    const categoryRecordsByName = new Map(categoryTables.map((table) => [table.tableName, recordsByTableId.get(table.tableId)!]));
    const categoryPlan = buildCategoryProductConsolidationPlan({ listingRecords: refreshedListingRecords, recordsByTableName: categoryRecordsByName });
    const listingFields = fieldMap(fieldsByTableId.get(listingTable.tableId)!);
    const categoryOperations = categoryPlan.targets.map((target) => {
      const table = exactTable(categoryTables, target.tableName);
      const targetFields = fieldMap(fieldsByTableId.get(table.tableId)!);
      const base = target.sourceRecord ? existingCategoryFields(target.listingRecord, target.sourceRecord) : newCategoryFields(target.listingRecord, listingFields, targetFields);
      const fields = target.listingRecords.slice(1).reduce((merged, listingRecord) => ({ ...merged, ...mergeCoreProductFieldsAdditively(merged, listingRecord.fields) }), base);
      return { ...target, table, fields, changed: changed(target.sourceRecord, fields, targetFields) };
    });
    let categoryCreated = 0, categoryUpdated = 0;
    if (apply) for (const operation of categoryOperations.filter((item) => item.changed)) {
      if (operation.sourceRecord) { await updateBitableRecord({ appToken: config.appToken, tableId: operation.table.tableId, recordId: operation.sourceRecord.recordId, token, fields: operation.fields }); categoryUpdated += 1; }
      else { await createBitableRecord({ appToken: config.appToken, tableId: operation.table.tableId, token, fields: operation.fields }); categoryCreated += 1; }
    }
    const linkRecords = recordsByTableId.get(linkTable.tableId)!;
    const linkPlan = buildLinkModificationPlan({ listingRecords: refreshedListingRecords, linkRecords });
    const linkFields = fieldMap(fieldsByTableId.get(linkTable.tableId)!);
    const linkOperations = linkPlan.targets.map((target) => {
      const title = extractFeishuCellText(target.listingRecord.fields["导购短标题"]);
      const keywords = target.listingRecords.reduce((merged, listingRecord) => mergeTitleKeywords(merged, listingRecord.fields["标题关键词"]), target.linkRecord?.fields["标题关键词"]);
      const fields = target.linkRecord ? { 标题关键词: keywords } : { 导购短标题: title, 标题关键词: keywords };
      return { ...target, fields, changed: changed(target.linkRecord, fields, linkFields) };
    });
    let linkCreated = 0, linkUpdated = 0;
    if (apply) for (const operation of linkOperations.filter((item) => item.changed)) {
      if (operation.linkRecord) { await updateBitableRecord({ appToken: config.appToken, tableId: linkTable.tableId, recordId: operation.linkRecord.recordId, token, fields: operation.fields }); linkUpdated += 1; }
      else { await createBitableRecord({ appToken: config.appToken, tableId: linkTable.tableId, token, fields: operation.fields }); linkCreated += 1; }
    }
    if (apply) {
      for (const table of categoryTables) recordsByTableId.set(table.tableId, await listBitableRecords(config.appToken, table.tableId, token));
      const verifiedPlan = buildCategoryProductConsolidationPlan({ listingRecords: refreshedListingRecords, recordsByTableName: new Map(categoryTables.map((table) => [table.tableName, recordsByTableId.get(table.tableId)!])) });
      if (verifiedPlan.targets.some((target) => !target.sourceRecord)) throw new Error("Category consolidation post-verification found missing online products.");
      for (const verified of verifiedPlan.targets) {
        const operation = categoryOperations.find((candidate) => candidate.listingRecord.recordId === verified.listingRecord.recordId);
        if (!operation || !verified.sourceRecord) throw new Error(`Category consolidation verification cannot resolve ${verified.listingRecord.recordId}.`);
        const targetFields = fieldMap(fieldsByTableId.get(operation.table.tableId)!);
        if (changed(verified.sourceRecord, operation.fields, targetFields)) throw new Error(`Category consolidation additive field verification failed for ${verified.listingRecord.recordId}.`);
      }
      const verifiedLinks = buildLinkModificationPlan({ listingRecords: refreshedListingRecords, linkRecords: await listBitableRecords(config.appToken, linkTable.tableId, token) });
      if (verifiedLinks.targets.some((target) => !target.linkRecord)) throw new Error("Link modification post-verification found missing exact short titles.");
      for (const verified of verifiedLinks.targets) {
        const operation = linkOperations.find((candidate) => candidate.listingRecord.recordId === verified.listingRecord.recordId);
        if (!operation || !verified.linkRecord || changed(verified.linkRecord, operation.fields, linkFields)) throw new Error(`Link keyword additive verification failed for ${verified.listingRecord.recordId}.`);
      }
      const verifiedLinkFields = await listBitableFields({ ...config, tableId: linkTable.tableId, viewId: undefined }, token);
      if (verifiedLinkFields.some((field) => !(LINK_MODIFICATION_FIELD_NAMES as readonly string[]).includes(field.fieldName))) throw new Error("抖店链接修改 schema cleanup did not verify.");
      for (const table of categoryTables) {
        const verifiedFields = await listBitableFields({ ...config, tableId: table.tableId, viewId: undefined }, token);
        if (verifiedFields.some((field) => (OBSOLETE_MAIN_IMAGE_FIELD_NAMES as readonly string[]).includes(field.fieldName))) throw new Error(`${table.tableName} obsolete field cleanup did not verify.`);
      }
    }
    const wrongResidueCleanup = apply ? await cleanupWrongProductInfoResidue({ appToken: config.appToken, token, tables, config }) : { deletedRecords: 0, deletedIdentityField: false };
    const summary = {
      ok: true, mode: apply ? "apply" : "dry-run", checkedAt: new Date().toISOString(), selectionRecordCount: categoryPlan.nonEmptyListingCount,
      onlineSelectionCount: categoryPlan.onlineListingCount, statusRefreshCheckedCount: statusRefresh.checkedCount, statusRefreshChangedCount: statusRefresh.changedCount,
      statusRefreshPromotedOnlineCount: statusRefresh.promotedOnlineCount, categoryCreateCount: apply ? categoryCreated : categoryOperations.filter((item) => !item.sourceRecord).length,
      categoryUpdateCount: apply ? categoryUpdated : categoryOperations.filter((item) => item.sourceRecord && item.changed).length,
      categoryUnchangedCount: categoryOperations.filter((item) => !item.changed).length, linkCreateCount: apply ? linkCreated : linkOperations.filter((item) => !item.linkRecord).length,
      linkUpdateCount: apply ? linkUpdated : linkOperations.filter((item) => item.linkRecord && item.changed).length, linkUnchangedCount: linkOperations.filter((item) => !item.changed).length,
      obsoleteCategoryFieldsRemovedOrPlanned: schemaCleanup.obsoleteCategoryFields, unexpectedLinkFieldsRemovedOrPlanned: schemaCleanup.unexpectedLinkFields,
      wrongProductInfoRecordsDeleted: wrongResidueCleanup.deletedRecords, wrongProductInfoIdentityFieldDeleted: wrongResidueCleanup.deletedIdentityField
    };
    const evidence = { ...summary, ...(apply ? { statusRefreshObservations: statusRefresh.observations } : {}), summarySha256: crypto.createHash("sha256").update(JSON.stringify(summary)).digest("hex") };
    if (apply) atomicWriteJson(path.resolve(getArg(argv, "evidence", DEFAULT_EVIDENCE_FILE)), evidence);
    if (apply && fs.existsSync(statusCheckpointFile)) fs.unlinkSync(statusCheckpointFile);
    if (argv.includes("--text")) console.log(`沉淀${apply ? "完成" : "预检完成"}：复检 ${summary.statusRefreshCheckedCount} 条；3张类目表新增 ${summary.categoryCreateCount}、增量更新 ${summary.categoryUpdateCount}；链接修改表按导购短标题精确匹配新增 ${summary.linkCreateCount}、关键词增量更新 ${summary.linkUpdateCount}。`);
    else console.log(JSON.stringify(evidence, null, 2));
  } finally { releaseLock(); }
}

main().catch((error) => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
