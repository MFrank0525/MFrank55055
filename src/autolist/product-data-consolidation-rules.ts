import type { FeishuBitableRecord } from "../feishu/client.js";

export const CONSOLIDATION_SOURCE_RECORD_FIELD = "沉淀来源记录ID";
export const STANDARD_PRODUCT_STATUS_FIELD = "标品上线状态";
export const ONLINE_STANDARD_PRODUCT_STATUS = "已上线";
export const STANDARD_PRODUCT_STATUSES = [ONLINE_STANDARD_PRODUCT_STATUS, "未上线", "审核不通过"] as const;
export type StandardProductStatus = typeof STANDARD_PRODUCT_STATUSES[number];

export interface StandardProductPlatformStatusRow {
  exactBrand: boolean;
  exactSpu: boolean;
  rowText: string;
  publishActionable: boolean;
}

export interface ProductDataConsolidationTarget {
  listingRecord: FeishuBitableRecord;
  sourceRecord?: FeishuBitableRecord;
  status: string;
  operation: "create" | "update";
}

export interface ProductDataConsolidationPlan {
  nonEmptyListingCount: number;
  onlineListingCount: number;
  ignoredEmptyListingCount: number;
  legacyBackfills: Array<{ sourceRecordId: string; listingRecordId: string }>;
  targets: ProductDataConsolidationTarget[];
}

export function extractFeishuCellText(value: unknown): string {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value).trim();
  if (!Array.isArray(value)) return "";
  return value.map((item) => {
    if (typeof item === "string" || typeof item === "number") return String(item);
    if (item && typeof item === "object" && typeof (item as Record<string, unknown>).text === "string") {
      return String((item as Record<string, unknown>).text);
    }
    return "";
  }).join("").trim();
}

function identity(record: FeishuBitableRecord): string {
  return ["产品类目", "用户认知名", "SPU"]
    .map((fieldName) => extractFeishuCellText(record.fields[fieldName]))
    .join("\n");
}

function isEmptyListingRecord(record: FeishuBitableRecord): boolean {
  return !["用户认知名", "产品类目", "SPU", STANDARD_PRODUCT_STATUS_FIELD]
    .some((fieldName) => extractFeishuCellText(record.fields[fieldName]));
}

export function selectStandardProductStatusRefreshTargets(
  listingRecords: FeishuBitableRecord[]
): FeishuBitableRecord[] {
  return listingRecords.filter((record) => {
    if (isEmptyListingRecord(record)) return false;
    const status = extractFeishuCellText(record.fields[STANDARD_PRODUCT_STATUS_FIELD]);
    return status === "未上线" || status === "审核不通过";
  });
}

export function resolveRefreshedStandardProductStatus(
  rows: StandardProductPlatformStatusRow[]
): StandardProductStatus {
  const exactRows = rows.filter((row) => row.exactBrand && row.exactSpu);
  if (!exactRows.length) return "未上线";
  if (exactRows.some((row) => row.publishActionable || /(?:^|\s)已上线(?:\s|$)|发布商品/u.test(row.rowText))) {
    return "已上线";
  }
  if (exactRows.some((row) => /审核不通过|审核驳回|已驳回|不予通过/u.test(row.rowText))) {
    return "审核不通过";
  }
  if (exactRows.every((row) => /审核中|待审核|未上线|待发布|申请中/u.test(row.rowText))) {
    return "未上线";
  }
  throw new Error(
    `无法判定标品状态：${exactRows.map((row) => row.rowText.replace(/\s+/g, " ").trim()).join(" | ").slice(0, 800)}`
  );
}

export function buildProductDataConsolidationPlan(input: {
  listingRecords: FeishuBitableRecord[];
  sourceRecords: FeishuBitableRecord[];
}): ProductDataConsolidationPlan {
  const listingRecords = input.listingRecords.filter((record) => !isEmptyListingRecord(record));
  const ignoredEmptyListingCount = input.listingRecords.length - listingRecords.length;
  const allowedStatuses = new Set<string>(STANDARD_PRODUCT_STATUSES);
  for (const record of listingRecords) {
    const status = extractFeishuCellText(record.fields[STANDARD_PRODUCT_STATUS_FIELD]);
    const missingIdentity = ["用户认知名", "产品类目", "SPU"].filter(
      (fieldName) => !extractFeishuCellText(record.fields[fieldName])
    );
    if (missingIdentity.length) {
      throw new Error(`Selection listing record ${record.recordId} is missing consolidation identity fields: ${missingIdentity.join(", ")}.`);
    }
    if (!allowedStatuses.has(status)) {
      throw new Error(`Selection listing record ${record.recordId} has unsupported 标品上线状态: ${status || "[empty]"}.`);
    }
  }

  const listingByLegacyIdentity = new Map<string, FeishuBitableRecord[]>();
  for (const record of listingRecords) {
    const key = identity(record);
    listingByLegacyIdentity.set(key, [...(listingByLegacyIdentity.get(key) || []), record]);
  }
  const sourceByListingRecordId = new Map<string, FeishuBitableRecord>();
  const legacyBackfills: Array<{ sourceRecordId: string; listingRecordId: string }> = [];
  for (const sourceRecord of input.sourceRecords) {
    const listingRecordId = extractFeishuCellText(sourceRecord.fields[CONSOLIDATION_SOURCE_RECORD_FIELD]);
    if (listingRecordId) {
      if (sourceByListingRecordId.has(listingRecordId)) {
        throw new Error(`Product source contains duplicate ${CONSOLIDATION_SOURCE_RECORD_FIELD}: ${listingRecordId}.`);
      }
      sourceByListingRecordId.set(listingRecordId, sourceRecord);
      continue;
    }
    const candidates = listingByLegacyIdentity.get(identity(sourceRecord)) || [];
    if (candidates.length === 1) {
      const candidate = candidates[0];
      if (sourceByListingRecordId.has(candidate.recordId)) {
        throw new Error(`Product source legacy identity resolves more than once: ${candidate.recordId}.`);
      }
      sourceByListingRecordId.set(candidate.recordId, sourceRecord);
      legacyBackfills.push({ sourceRecordId: sourceRecord.recordId, listingRecordId: candidate.recordId });
    } else if (candidates.length > 1) {
      throw new Error(
        `Product source legacy record ${sourceRecord.recordId} is ambiguous across ${candidates.length} selection records; add ${CONSOLIDATION_SOURCE_RECORD_FIELD} before consolidation.`
      );
    }
  }

  const targets: ProductDataConsolidationTarget[] = [];
  for (const listingRecord of listingRecords) {
    const status = extractFeishuCellText(listingRecord.fields[STANDARD_PRODUCT_STATUS_FIELD]);
    const sourceRecord = sourceByListingRecordId.get(listingRecord.recordId);
    if (!sourceRecord && status !== ONLINE_STANDARD_PRODUCT_STATUS) continue;
    targets.push({
      listingRecord,
      sourceRecord,
      status,
      operation: sourceRecord ? "update" : "create"
    });
  }
  return {
    nonEmptyListingCount: listingRecords.length,
    onlineListingCount: listingRecords.filter((record) =>
      extractFeishuCellText(record.fields[STANDARD_PRODUCT_STATUS_FIELD]) === ONLINE_STANDARD_PRODUCT_STATUS
    ).length,
    ignoredEmptyListingCount,
    legacyBackfills,
    targets
  };
}
