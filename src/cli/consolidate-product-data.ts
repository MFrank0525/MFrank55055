import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  buildProductDataConsolidationPlan,
  CONSOLIDATION_SOURCE_RECORD_FIELD,
  extractFeishuCellText,
  ONLINE_STANDARD_PRODUCT_STATUS,
  resolveRefreshedStandardProductStatus,
  selectStandardProductStatusRefreshTargets,
  STANDARD_PRODUCT_STATUS_FIELD,
  type StandardProductStatus
} from "../autolist/product-data-consolidation-rules.js";
import {
  LISTING_INTAKE_TABLE_NAME,
  PRODUCT_SOURCE_TABLE_NAME,
  resolveManagedProductTables
} from "../autolist/feishu-table-schema-rules.js";
import { assertFeishuAuthConfigReady, getTenantAccessToken } from "../feishu/auth.js";
import {
  createBitableField,
  createBitableRecord,
  listBitableFields,
  listBitableRecords,
  listBitableTables,
  resolveWikiNode,
  updateBitableRecord
} from "../feishu/client.js";
import { assertFeishuBitableConfigReady, loadFeishuBitableConfig } from "../feishu/config.js";
import { loadLocalFeishuAuthEnv } from "../feishu/local-auth.js";
import type { FeishuBitableRecord } from "../feishu/client.js";
import type { FeishuBitableField } from "../feishu/types.js";
import { atomicWriteJson } from "../utils/atomic-file.js";
import { inspectPlatformSpuStatus } from "../business/publish-from-spu/platform-spu-query-action.js";

const DEFAULT_CONFIG_FILE = "input/feishu-bitable.config.json";
const DEFAULT_EVIDENCE_FILE = "data/auto-listing/consolidation/latest.json";
const DEFAULT_LOCK_FILE = "data/auto-listing/consolidation/active.lock.json";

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
  return () => {
    if (fs.existsSync(resolved)) fs.unlinkSync(resolved);
  };
}

function attachmentPayload(value: unknown): Array<{ file_token: string }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const token = String((item as Record<string, unknown>).file_token || "").trim();
    return token ? [{ file_token: token }] : [];
  });
}

function writableValue(value: unknown, type: number | undefined, fieldName: string): unknown {
  if (type === 1) return extractFeishuCellText(value);
  if (type === 17) {
    const payload = attachmentPayload(value);
    if (Array.isArray(value) && payload.length !== value.length) {
      throw new Error(`Attachment tokens are incomplete for consolidation field: ${fieldName}.`);
    }
    return payload;
  }
  throw new Error(`Unsupported Feishu field type for consolidation: ${fieldName} type=${type ?? "unknown"}.`);
}

function buildWritableFields(input: {
  listingRecord: FeishuBitableRecord;
  listingFields: Map<string, FeishuBitableField>;
  sourceFields: Map<string, FeishuBitableField>;
}): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const [fieldName, sourceField] of input.sourceFields) {
    if (fieldName === CONSOLIDATION_SOURCE_RECORD_FIELD) continue;
    const listingField = input.listingFields.get(fieldName);
    if (!listingField) continue;
    if (sourceField.type !== listingField.type) {
      throw new Error(`Feishu consolidation field type mismatch: ${fieldName}.`);
    }
    fields[fieldName] = writableValue(input.listingRecord.fields[fieldName], sourceField.type, fieldName);
  }
  fields[CONSOLIDATION_SOURCE_RECORD_FIELD] = input.listingRecord.recordId;
  return fields;
}

function fieldsEqual(
  sourceRecord: FeishuBitableRecord,
  desired: Record<string, unknown>,
  sourceFields: Map<string, FeishuBitableField>
): boolean {
  return Object.entries(desired).every(([fieldName, desiredValue]) => {
    const field = sourceFields.get(fieldName);
    const type = fieldName === CONSOLIDATION_SOURCE_RECORD_FIELD ? 1 : field?.type;
    return JSON.stringify(writableValue(sourceRecord.fields[fieldName], type, fieldName)) === JSON.stringify(desiredValue);
  });
}

function reportHash(value: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

async function refreshNonOnlineStandardProductStatuses(input: {
  apply: boolean;
  appToken: string;
  listingTableId: string;
  listingRecords: FeishuBitableRecord[];
  token: string;
}): Promise<{
  projectedRecords: FeishuBitableRecord[];
  checkedCount: number;
  changedCount: number;
  promotedOnlineCount: number;
  observations: Array<{
    recordId: string;
    brand: string;
    spu: string;
    previousStatus: string;
    refreshedStatus: StandardProductStatus;
    evidenceScreenshot: string;
  }>;
}> {
  const targets = selectStandardProductStatusRefreshTargets(input.listingRecords);
  const grouped = new Map<string, { brand: string; spu: string; records: FeishuBitableRecord[] }>();
  for (const record of targets) {
    const brand = extractFeishuCellText(record.fields["品牌"]);
    const spu = extractFeishuCellText(record.fields["SPU"]);
    if (!brand || !spu) {
      throw new Error(`标品状态复检缺少品牌或 SPU：recordId=${record.recordId}。`);
    }
    const key = `${brand}\u001f${spu}`;
    const group = grouped.get(key) || { brand, spu, records: [] };
    group.records.push(record);
    grouped.set(key, group);
  }

  const observations: Array<{
    recordId: string;
    brand: string;
    spu: string;
    previousStatus: string;
    refreshedStatus: StandardProductStatus;
    evidenceScreenshot: string;
  }> = [];
  for (const group of grouped.values()) {
    const identity = crypto.createHash("sha256").update(`${group.brand}\u001f${group.spu}`).digest("hex").slice(0, 16);
    const inspection = await inspectPlatformSpuStatus(
      path.resolve("data/auto-listing/consolidation/status-inspection", identity),
      { brand: group.brand, spu: group.spu, specificationMatch: "ignore" }
    );
    const refreshedStatus = resolveRefreshedStandardProductStatus(inspection.rows);
    for (const record of group.records) {
      observations.push({
        recordId: record.recordId,
        brand: group.brand,
        spu: group.spu,
        previousStatus: extractFeishuCellText(record.fields[STANDARD_PRODUCT_STATUS_FIELD]),
        refreshedStatus,
        evidenceScreenshot: inspection.screenshotFile
      });
    }
  }

  const changed = observations.filter((item) => item.previousStatus !== item.refreshedStatus);
  if (input.apply) {
    for (const observation of changed) {
      await updateBitableRecord({
        appToken: input.appToken,
        tableId: input.listingTableId,
        recordId: observation.recordId,
        token: input.token,
        fields: { [STANDARD_PRODUCT_STATUS_FIELD]: observation.refreshedStatus }
      });
    }
  }
  const byRecordId = new Map(observations.map((item) => [item.recordId, item.refreshedStatus]));
  const projectedRecords = input.listingRecords.map((record) => {
    const refreshedStatus = byRecordId.get(record.recordId);
    return refreshedStatus
      ? { ...record, fields: { ...record.fields, [STANDARD_PRODUCT_STATUS_FIELD]: refreshedStatus } }
      : record;
  });
  return {
    projectedRecords,
    checkedCount: observations.length,
    changedCount: changed.length,
    promotedOnlineCount: changed.filter((item) => item.refreshedStatus === ONLINE_STANDARD_PRODUCT_STATUS).length,
    observations
  };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const apply = argv.includes("--apply");
  const dryRun = argv.includes("--dry-run");
  if (apply === dryRun) throw new Error("Use exactly one of --apply or --dry-run.");
  const configFile = getArg(argv, "config", DEFAULT_CONFIG_FILE);
  const evidenceFile = path.resolve(getArg(argv, "evidence", DEFAULT_EVIDENCE_FILE));
  const releaseLock = acquireLock(getArg(argv, "lock", DEFAULT_LOCK_FILE));
  try {
    loadLocalFeishuAuthEnv(configFile);
    const config = loadFeishuBitableConfig(configFile);
    assertFeishuAuthConfigReady();
    const token = await getTenantAccessToken();
    if (!config.appToken && config.wikiNodeToken) {
      const node = await resolveWikiNode(config.wikiNodeToken, token);
      if (node.objType && node.objType !== "bitable") throw new Error(`Feishu wiki node is not a bitable. obj_type=${node.objType}`);
      config.appToken = node.objToken;
    }
    assertFeishuBitableConfigReady(config);
    const tables = await listBitableTables(config.appToken, token);
    const managed = resolveManagedProductTables(tables);
    const listingTable = managed.find((table) => table.tableName === LISTING_INTAKE_TABLE_NAME)!;
    const sourceTable = managed.find((table) => table.tableName === PRODUCT_SOURCE_TABLE_NAME)!;
    const listingFieldList = await listBitableFields({ ...config, tableId: listingTable.tableId, viewId: undefined }, token);
    let sourceFieldList = await listBitableFields({ ...config, tableId: sourceTable.tableId, viewId: undefined }, token);
    const wouldCreateIdentityField = !sourceFieldList.some((field) => field.fieldName === CONSOLIDATION_SOURCE_RECORD_FIELD);
    const listingFields = new Map(listingFieldList.map((field) => [field.fieldName, field]));
    let sourceFields = new Map(sourceFieldList.map((field) => [field.fieldName, field]));
    if (!listingFields.has(STANDARD_PRODUCT_STATUS_FIELD)) {
      throw new Error(`Selection listing table is missing ${STANDARD_PRODUCT_STATUS_FIELD}.`);
    }
    const missingCommonFields = Object.values(config.fieldMap).filter((fieldName) =>
      fieldName && (!listingFields.has(fieldName) || !sourceFields.has(fieldName))
    );
    if (missingCommonFields.length) {
      throw new Error(`Consolidation tables are missing configured fields: ${missingCommonFields.join(", ")}.`);
    }
    const listingRecords = await listBitableRecords(config.appToken, listingTable.tableId, token);
    const sourceRecords = await listBitableRecords(config.appToken, sourceTable.tableId, token);
    const statusRefresh = await refreshNonOnlineStandardProductStatuses({
      apply,
      appToken: config.appToken,
      listingTableId: listingTable.tableId,
      listingRecords,
      token
    });
    const refreshedListingRecords = apply
      ? await listBitableRecords(config.appToken, listingTable.tableId, token)
      : statusRefresh.projectedRecords;
    for (const observation of statusRefresh.observations) {
      const refreshed = refreshedListingRecords.find((record) => record.recordId === observation.recordId);
      const readback = refreshed ? extractFeishuCellText(refreshed.fields[STANDARD_PRODUCT_STATUS_FIELD]) : "";
      if (readback !== observation.refreshedStatus) {
        throw new Error(
          `标品状态回写后读回不一致：recordId=${observation.recordId}; expected=${observation.refreshedStatus}; actual=${readback || "<missing>"}。`
        );
      }
    }
    if (apply && wouldCreateIdentityField) {
      await createBitableField({
        appToken: config.appToken,
        tableId: sourceTable.tableId,
        token,
        fieldName: CONSOLIDATION_SOURCE_RECORD_FIELD,
        type: 1
      });
      sourceFieldList = await listBitableFields({ ...config, tableId: sourceTable.tableId, viewId: undefined }, token);
      if (!sourceFieldList.some((field) => field.fieldName === CONSOLIDATION_SOURCE_RECORD_FIELD)) {
        throw new Error(`Failed to verify ${CONSOLIDATION_SOURCE_RECORD_FIELD} after creation.`);
      }
      sourceFields = new Map(sourceFieldList.map((field) => [field.fieldName, field]));
    }
    const plan = buildProductDataConsolidationPlan({ listingRecords: refreshedListingRecords, sourceRecords });
    const operations = plan.targets.map((target) => {
      const fields = buildWritableFields({ listingRecord: target.listingRecord, listingFields, sourceFields });
      return {
        ...target,
        fields,
        changed: !target.sourceRecord || !fieldsEqual(target.sourceRecord, fields, sourceFields)
      };
    });
    let createdCount = 0;
    let updatedCount = 0;
    let unchangedCount = operations.filter((operation) => !operation.changed).length;
    if (apply) {
      for (const operation of operations.filter((item) => item.changed)) {
        if (operation.sourceRecord) {
          await updateBitableRecord({
            appToken: config.appToken,
            tableId: sourceTable.tableId,
            recordId: operation.sourceRecord.recordId,
            token,
            fields: operation.fields
          });
          updatedCount += 1;
        } else {
          await createBitableRecord({ appToken: config.appToken, tableId: sourceTable.tableId, token, fields: operation.fields });
          createdCount += 1;
        }
      }
      const verifiedSourceRecords = await listBitableRecords(config.appToken, sourceTable.tableId, token);
      const byListingRecordId = new Map<string, FeishuBitableRecord[]>();
      for (const record of verifiedSourceRecords) {
        const id = extractFeishuCellText(record.fields[CONSOLIDATION_SOURCE_RECORD_FIELD]);
        if (id) byListingRecordId.set(id, [...(byListingRecordId.get(id) || []), record]);
      }
      for (const operation of operations) {
        const matches = byListingRecordId.get(operation.listingRecord.recordId) || [];
        if (matches.length !== 1) {
          throw new Error(`Post-consolidation identity verification failed for ${operation.listingRecord.recordId}: ${matches.length}.`);
        }
        if (extractFeishuCellText(matches[0].fields[STANDARD_PRODUCT_STATUS_FIELD]) !== operation.status) {
          throw new Error(`Post-consolidation status verification failed for ${operation.listingRecord.recordId}.`);
        }
        if (!fieldsEqual(matches[0], operation.fields, sourceFields)) {
          throw new Error(`Post-consolidation field verification failed for ${operation.listingRecord.recordId}.`);
        }
      }
    }
    const summary = {
      ok: true,
      mode: apply ? "apply" : "dry-run",
      checkedAt: new Date().toISOString(),
      selectionRecordCount: plan.nonEmptyListingCount,
      ignoredEmptySelectionCount: plan.ignoredEmptyListingCount,
      onlineSelectionCount: plan.onlineListingCount,
      existingSourceCount: sourceRecords.length,
      targetCount: operations.length,
      createCount: apply ? createdCount : operations.filter((operation) => !operation.sourceRecord).length,
      updateCount: apply ? updatedCount : operations.filter((operation) => operation.sourceRecord && operation.changed).length,
      unchangedCount,
      statusUpdateCount: operations.filter((operation) =>
        operation.sourceRecord && extractFeishuCellText(operation.sourceRecord.fields[STANDARD_PRODUCT_STATUS_FIELD]) !== operation.status
      ).length,
      legacyBackfillCount: plan.legacyBackfills.length,
      identityFieldCreated: apply && wouldCreateIdentityField,
      identityFieldWouldBeCreated: dryRun && wouldCreateIdentityField,
      onlineStatus: ONLINE_STANDARD_PRODUCT_STATUS,
      statusRefreshCheckedCount: statusRefresh.checkedCount,
      statusRefreshChangedCount: statusRefresh.changedCount,
      statusRefreshPromotedOnlineCount: statusRefresh.promotedOnlineCount
    };
    const evidence = {
      ...summary,
      ...(apply ? { statusRefreshObservations: statusRefresh.observations } : {}),
      summarySha256: reportHash(summary)
    };
    if (apply) atomicWriteJson(evidenceFile, evidence);
    if (argv.includes("--text")) {
      console.log(
        `沉淀${apply ? "完成" : "预检完成"}：先复检 ${summary.statusRefreshCheckedCount} 条未上线/审核不通过标品，` +
        `状态变化 ${summary.statusRefreshChangedCount} 条、转为已上线 ${summary.statusRefreshPromotedOnlineCount} 条；` +
        `再检查 ${summary.selectionRecordCount} 条有效选品，已上线 ${summary.onlineSelectionCount} 条，` +
        `新增 ${summary.createCount} 条，更新 ${summary.updateCount} 条，无变化 ${summary.unchangedCount} 条。`
      );
    } else {
      console.log(JSON.stringify(evidence, null, 2));
    }
  } finally {
    releaseLock();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
